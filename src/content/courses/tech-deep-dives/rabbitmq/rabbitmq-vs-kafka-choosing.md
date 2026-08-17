---
title: "RabbitMQ vs Kafka: Choosing"
description: "Smart broker vs distributed log: a decision framework for the most common messaging trade-off question in senior interviews."
order: 3
status: complete
chapterType: concept
difficulty: intermediate
tags: [rabbitmq, kafka, messaging, trade-offs, decision-framework]
companies: [Amazon, Uber, LinkedIn, Stripe, Shopify, Confluent]
---

## What & Why

"RabbitMQ or Kafka?" is asked, in some form, in most senior systems interviews — and the failure mode is answering with a *favourite* instead of a *framework*. A staff-level answer names the workload's dominant axis, picks the tool that fits it, and states the *loser's specific cost*. "I'd use Kafka because it's more scalable" is a junior answer; "this is per-message task work with retries, so RabbitMQ — Kafka has no per-message ack, so failed-message retry means offset gymnastics" is a senior one.

The two technologies embody **opposite architectural bets**:

- **RabbitMQ — smart broker, dumb consumer.** Routing, retries, and per-message state live in the broker. A message is *deleted when acknowledged*. The broker does work so consumers don't.
- **Kafka — dumb broker, smart consumer.** The broker is an append-only, partitioned, replicated log that does almost nothing but store and serve bytes by offset. Consumers track their own position, do their own filtering, and *messages are retained* (by time/size) regardless of consumption.

Everything else follows from that one difference.

> **Interview tip:** Compress the whole framework into one sentence you can say early: "RabbitMQ is a smart broker that deletes on ack — great for task queues and routing; Kafka is a replayable log that retains — great for event streaming and multiple independent readers." Then map it to *this* problem.

## How It Works

### The decision axes

Walk them one at a time — each is a place an interviewer can push.

**1. Message lifetime.** RabbitMQ deletes a message once it's acked; it's a *transient* delivery mechanism. Kafka *retains* messages for a configured window (hours to forever) independent of who read them; it's *storage you subscribe to*. This is the single most consequential difference — it dictates replay.

**2. Replay.** Because Kafka retains by offset, a *new* consumer can start at offset 0 and read all of last week's events; an existing one can rewind. RabbitMQ has no replay for queues — once acked and deleted, it's gone. (RabbitMQ *Streams* add replay, narrowing this gap.)

**3. Routing.** RabbitMQ routes *server-side* via exchanges/bindings — topic patterns, fanout, headers, content-based routing, all declarative. Kafka has no routing: a producer picks a topic (and partition via key); *consumers* filter. Complex "send this to those three services by content" is trivial in RabbitMQ, application code in Kafka.

**4. Ordering scope.** Kafka guarantees strict order *within a partition* (keyed messages to the same partition stay ordered). RabbitMQ guarantees order within a single queue to a single consumer, but competing consumers + redelivery break global order. Neither gives you total order across everything without sacrificing parallelism.

**5. Fan-out cost.** In Kafka, N consumer groups read the *same* stored log — fan-out is nearly free (no data duplication). In RabbitMQ, each subscribing queue holds its *own copy* of the message; fanning out to many queues multiplies storage and work.

**6. Throughput ceiling.** Kafka's sequential-disk-log design and partition-level parallelism push into millions of msg/s per cluster. RabbitMQ handles tens of thousands per queue comfortably (more with sharding), but per-message routing and acking cost more per message. For raw firehose volume, Kafka.

**7. Acknowledgement model.** RabbitMQ acks *per message* — ack, nack, requeue, dead-letter, each individually. Kafka commits an *offset* — "I've processed up to position N in this partition." There's no "retry message 5 but not 6": a poison message at offset 5 blocks or gets skipped as a batch decision.

```mermaid
flowchart TB
  subgraph RMQ["RabbitMQ — smart broker"]
    PR[Producer] --> EX{Exchange<br/>routes} --> Q1[(queue)] --> CR[Consumer<br/>acks per-msg,<br/>deleted on ack]
  end
  subgraph KAF["Kafka — dumb log"]
    PK[Producer] --> LOG[("Partitioned log<br/>retained, replayable")]
    LOG --> G1[Consumer group A<br/>own offset]
    LOG --> G2[Consumer group B<br/>own offset]
  end
```

### Workload mapping

| Workload | Pick | Why |
|---|---|---|
| Background job / task queue | **RabbitMQ** | Per-message ack, retry, DLQ, priority — all native |
| RPC / request-reply | **RabbitMQ** | Reply queues + `correlation_id`; transient by nature |
| Complex content-based routing | **RabbitMQ** | Topic/headers exchanges do it declaratively |
| Per-message delay / priority | **RabbitMQ** | TTL+DLX retry, priority queues |
| Event streaming / event sourcing | **Kafka** | Retained, ordered, replayable log |
| Multiple independent consumers of same data | **Kafka** | Free fan-out via consumer groups |
| Replay / reprocessing (backfills, new service) | **Kafka** | Offset rewind |
| Very high throughput ingest (clickstream, logs, metrics) | **Kafka** | Sequential-log throughput |
| Stream processing (joins, windows, aggregations) | **Kafka** | Kafka Streams / Flink ecosystem |

### The comparison table

| Dimension | RabbitMQ | Kafka |
|---|---|---|
| Model | Smart broker, per-message queue | Dumb broker, partitioned log |
| Message lifetime | Deleted on ack | Retained by time/size |
| Replay | No (Streams: yes) | Yes (offset rewind) |
| Routing | Server-side (exchanges/bindings) | None — consumer filters |
| Ordering | Per queue → single consumer | Per partition |
| Fan-out | Copy per queue (costly) | Shared log (cheap) |
| Ack unit | Per message (ack/nack/DLQ) | Per-partition offset commit |
| Retry / DLQ | Native (DLX + TTL) | App-level (retry topics) |
| Throughput | 10s of thousands/s per queue | Millions/s per cluster |
| Typical latency | Low, sub-ms to ms | Low ms, tuned for throughput |
| HA model | Quorum queues (Raft per queue) | ISR replication per partition |

## Variations & Alternatives

**The field is converging from both sides**, and naming this is a strong signal:

- **RabbitMQ Streams** bring Kafka-like retained, replayable logs into RabbitMQ — so "I need replay" no longer forces Kafka if you're otherwise a RabbitMQ shop.
- **Kafka Queues (KIP-932, "share groups")** bring RabbitMQ-like per-message consumption and cooperative acking to Kafka — so "I need a work queue" no longer forces RabbitMQ. Shipped as early access in Kafka 4.0.

The clean dichotomy is blurring; the *reasoning* (delete-on-ack vs retained-log) still holds.

- **Third options interviewers accept when "neither" is right:** **NATS JetStream** (lightweight, fast, simpler ops), **Apache Pulsar** (tiered storage, unified queue+stream, geo-replication), **AWS SQS/SNS** (fully managed, no cluster to run — often the pragmatic default in an AWS shop), **Redis Streams** (when you already run Redis and volumes are modest).

## Where It Shows Up in Interviews

- **Directly:** "Would you use RabbitMQ or Kafka here, and why?" — the framework above, applied.
- **Disguised:** "How would your microservices communicate asynchronously?" — you're expected to justify the pick against the workload and name the loser's cost. Frame it with the [queues-vs-streams pattern](/courses/system-design-patterns/messaging-and-eda/queues-vs-streams/), which is the vendor-neutral version of this same choice.
- **The classic trap:** using **Kafka as a job queue** (no per-message ack → clumsy retries, head-of-line blocking on a poison message) or **RabbitMQ as an event store** (no replay → a new consumer can't read history). Interviewers plant these to see if you understand the deletion-vs-retention line. See [delivery semantics](/courses/system-design-patterns/messaging-and-eda/delivery-semantics-and-ordering/) for the ordering/exactly-once nuance both hinge on.

## Trade-offs & Failure Modes

> **Pitfall — Kafka for a trickle of jobs.** Choosing Kafka for 50 msg/s of background email means running (or paying for) a partitioned, replicated log cluster, then hand-building retry topics and DLQ logic that RabbitMQ gives you for free — plus poison-message head-of-line blocking. Operational overkill and awkward semantics.

> **Pitfall — RabbitMQ for clickstream analytics.** No replay means a new analytics consumer can't backfill history; and fanning the firehose to several analytics queues *duplicates* the data per consumer, multiplying storage and load. This is exactly what Kafka's shared, retained log is for.

> **Deep dive — the organisational reality.** In a real interview, "which is already running in production?" often outranks the technical fit. Introducing a *second* messaging system doubles your on-call surface, monitoring, and expertise burden. A senior answer acknowledges this: "Technically this is borderline, but the team already operates Kafka at scale, so I'd use Kafka Queues rather than stand up RabbitMQ for one workload." Saying the trade-off out loud — and that you'd avoid a second system without strong justification — is the mature move.

## Interview Follow-up Questions

**Q: A new consumer needs last week's events — how does each system handle it?**
Kafka: trivial — the events are still in the retained log, so the new consumer group starts at the earliest offset (or a timestamp) and reads history, then catches up to live. RabbitMQ (classic queues): impossible — acked messages were deleted; the new consumer only sees messages published *after* it binds. You'd need RabbitMQ Streams (retained) or a separate event store. This is the clearest "retention vs deletion" discriminator.

**Q: How does each implement "retry this failed message in 5 minutes"?**
RabbitMQ: native — nack the message into a retry queue with a 5-minute TTL and a DLX pointing back at the work exchange; it dead-letters home when it expires. Kafka: no per-message retry or delay — you publish the failed record to a dedicated `retry-5m` topic and run a consumer that waits/reprocesses (the "retry topic" pattern), or use a delay/scheduler externally. RabbitMQ makes this a topology; Kafka makes it application plumbing.

**Q: Both claim ordering — precisely which scope does each guarantee?**
Kafka: strict order *within a single partition*. Messages with the same key hash to the same partition and stay ordered; across partitions there's no order. RabbitMQ: order within *one queue delivered to one consumer* — but as soon as you add competing consumers or a message is redelivered after a nack, global order breaks. Neither offers total order across a parallel workload without giving up parallelism.

**Q: When would you deliberately pick neither?**
When a managed service removes the operational burden that dominates the decision: SQS/SNS in an AWS-only shop for straightforward queue + fanout, or NATS JetStream when you want speed and simplicity without Kafka's operational weight. Or when volumes are tiny and you already run Redis — Redis Streams may be "good enough" without a new system. The meta-point: don't add a broker you have to operate if a managed one fits.

**Q: Does Kafka Queues (KIP-932) make RabbitMQ obsolete?**
No — it narrows one gap (per-message acking / work-queue semantics on Kafka), which is useful if you're already a Kafka shop and want to avoid a second system. But RabbitMQ still wins on rich server-side routing (topic/headers/content-based), low-latency RPC, native priority queues, and operational simplicity for pure task workloads. Convergence reduces the number of forced choices; it doesn't collapse the two designs into one.

**Q: How do their HA/replication models differ?**
RabbitMQ quorum queues run an independent **Raft** group per queue, confirming on a majority. Kafka replicates each **partition** to a set of brokers (the ISR) and, with `acks=all` + `min.insync.replicas`, confirms once the in-sync set has it. Both are quorum-style and CP-leaning under partition. Kafka scales one topic across many partitions/brokers for throughput; RabbitMQ's per-queue Raft is conceptually simpler but each queue pays its own consensus overhead — see the [clustering chapter](/courses/tech-deep-dives/rabbitmq/clustering-and-quorum-queues/).

**Q: Why is fan-out "free" in Kafka but "costly" in RabbitMQ?**
Kafka stores one copy of the log; N consumer groups each track their own offset *into the same bytes* — no duplication, reads are cheap sequential scans. RabbitMQ delivers copies into *separate queues*, so fanning one message to five subscribers materialises five independent messages the broker must store, route, and ack. For high-volume, many-reader scenarios that difference dominates.

## Resources

- [Jack Vanlightly — RabbitMQ vs Kafka series](https://jack-vanlightly.com/blog/2017/12/4/rabbitmq-vs-kafka-series-introduction) — the deepest, most balanced public comparison; written by someone who worked on both. Start here.
- [Confluent — Kafka vs RabbitMQ](https://www.confluent.io/blog/kafka-vs-rabbitmq-when-to-use-kafka/) — the log-vendor's framing; read critically for the retention/replay strengths.
- [CloudAMQP — When to use RabbitMQ or Kafka](https://www.cloudamqp.com/blog/when-to-use-rabbitmq-or-apache-kafka.html) — the broker-vendor's counter-framing; the pair gives you both sides.
- [KIP-932: Queues for Kafka](https://cwiki.apache.org/confluence/display/KAFKA/KIP-932%3A+Queues+for+Kafka) — the share-groups proposal; cite it to show the field is converging.
- [RabbitMQ Streams documentation](https://www.rabbitmq.com/docs/streams) — the other half of the convergence: replay inside RabbitMQ.
- [AWS — SQS vs Kinesis vs MSK decision guide](https://aws.amazon.com/blogs/aws/) — useful for the "pick a managed option instead" branch of the answer.
- [Kafka: The Definitive Guide (free O'Reilly ebook via Confluent)](https://www.confluent.io/resources/kafka-the-definitive-guide/) — the canonical Kafka mental model, so your comparison is grounded in how the log actually works.
