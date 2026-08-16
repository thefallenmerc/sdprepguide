---
title: "Queues vs Streams"
description: "The RabbitMQ vs Kafka mental model: destructive consumption vs a replayable log, smart broker vs smart consumer, and a decision framework for picking one."
order: 1
status: complete
chapterType: pattern
difficulty: intermediate
tags: [kafka, rabbitmq, message-queue, event-streaming, consumer-groups]
companies: [LinkedIn, Uber, Zomato, Shopify, Swiggy]
---

## What & Why

Almost every asynchronous design in an interview eventually hits the question: *"Kafka or RabbitMQ/SQS?"* Candidates who answer with brand names lose points; candidates who answer with the underlying **data-structure difference** sound like staff engineers. That difference is:

- A **queue** is a *task distributor*. A message is delivered to **one** consumer, the broker tracks per-message delivery state (unacked, redelivered, dead-lettered), and an acknowledged message is **destroyed**. The queue's job is to be empty.
- A **stream** is a *replayable, append-only log*. Messages are **retained** for a configured window regardless of consumption. Consumers don't delete anything — each consumer group tracks its own **offset** (a cursor into the log). The log's job is to be a durable record.

Everything else — throughput profiles, fan-out behavior, replay, ordering, routing — falls out of that one distinction. This chapter builds the mental model; the [distributed message queue design problem](/courses/system-design/infrastructure-problems/design-a-distributed-message-queue/) covers building one from scratch, and [delivery semantics & ordering](/courses/system-design-patterns/messaging-and-eda/delivery-semantics-and-ordering/) covers the guarantees layer.

> **Interview tip:** Open with "queues are about *work*, logs are about *facts*." A work item should be done once and discarded; a fact (order placed, payment captured) may be needed by many consumers, at different times, possibly again after a bug fix.

## How It Works

### Queue semantics: smart broker, dumb consumer

In the RabbitMQ/SQS model, the broker is stateful and clever:

1. Producer publishes; the broker may run **routing logic** (RabbitMQ exchanges: direct, topic, fanout, headers) to decide which queue(s) get a copy.
2. The broker **pushes** messages to consumers (or consumers poll in SQS), tracking each message's state: in-flight, acked, nacked, redelivery count.
3. On **ack**, the message is deleted. On **nack**/timeout (SQS's *visibility timeout*), the broker redelivers — possibly to a different consumer.
4. Per-message features live broker-side: priorities, per-message TTL, delayed delivery, [dead-letter routing](/courses/system-design-patterns/messaging-and-eda/dead-letter-queues-and-poison-pills/).

Because the broker owns delivery state for every individual message, it can do fine-grained things (selective retry, priority, fair dispatch with prefetch limits) — but that per-message bookkeeping is exactly what caps throughput and makes replay impossible: the data is gone after ack.

### Stream semantics: dumb broker, smart consumer

Kafka inverts the responsibility. The broker is deliberately simple:

- A topic is split into **partitions**; each partition is an ordered, immutable log segment on disk. Writes are sequential appends; reads are sequential scans served largely via page cache and zero-copy `sendfile` — which is why a modest broker sustains hundreds of MB/s.
- The broker stores no per-message state. The only consumer-related state is one number per (consumer group, partition): the **committed offset**.
- Consumers **pull**, control their own pace (natural backpressure), and commit offsets when they choose. Rewinding is just writing a smaller offset.
- Retention is time- or size-based (`retention.ms`), or **compacted** (keep latest record per key — a changelog, the basis of [CDC](/courses/system-design-patterns/messaging-and-eda/change-data-capture/) pipelines).

```mermaid
flowchart TB
  subgraph Queue["Queue model (RabbitMQ / SQS)"]
    P1[Producer] --> B1[Broker: per-message state]
    B1 -->|deliver + delete on ack| C1[Consumer A]
    B1 -->|redeliver on nack| C2[Consumer B]
  end
  subgraph Log["Log model (Kafka)"]
    P2[Producer] --> L[("Partitioned log (retained)")]
    L -->|offset 1042| G1[Group: billing]
    L -->|offset 977| G2[Group: analytics]
    L -->|offset 0 - replay| G3[Group: backfill]
  end
```

### Competing consumers on each model

Both models scale consumption horizontally, but differently:

- **Queue:** add consumers to the same queue; the broker load-balances *individual messages* across them. Parallelism is limited only by how many consumers you run. No ordering survives this.
- **Stream:** consumers in a **consumer group** are assigned whole *partitions*. Parallelism is capped at the partition count; within a partition, one consumer processes strictly in order. Adding a 13th consumer to a 12-partition topic does nothing.

> **Pitfall:** In Kafka, one slow message stalls its entire partition (head-of-line blocking) because the consumer can't ack "message 5 but not message 3" — the offset is a single cursor. Queues don't have this problem; they have per-message acks instead.

### Replay: the killer stream feature

Because the log is retained, a stream lets you **reprocess history**:

- A consumer bug corrupted derived data? Fix the code, reset the group's offset to before the bug, rebuild. With a queue, those messages were deleted on ack — the data is unrecoverable without a separate archive.
- Launching a new service (search indexer, fraud model) that needs the last 30 days of events? Point a new consumer group at offset 0.
- Blue/green consumer deploys: run the new version as a shadow group over the same data and diff outputs before cutover.

This is why event-driven architectures standardize on logs for *domain events*: the log doubles as an audit trail and a bootstrap source, feeding patterns like [event sourcing](/courses/system-design-patterns/messaging-and-eda/event-sourcing/).

## Variations & Alternatives

| | RabbitMQ (classic queues) | Kafka |
|---|---|---|
| Core abstraction | Queue (destructive consume) | Partitioned log (retained) |
| Broker role | Smart: routing, per-message state | Dumb: append, serve byte ranges |
| Delivery | Push (prefetch-limited) | Pull |
| Consumer state | Broker tracks acks per message | Consumer group commits one offset per partition |
| Replay | No (message gone after ack) | Yes (seek to any retained offset) |
| Fan-out to N readers | N bound queues = N copies of data | 1 copy, N consumer groups with independent offsets |
| Ordering | Lost with competing consumers | Per-partition (per-key with keyed partitioning) |
| Per-message retry/DLQ | Native (nack, redelivery count, DLX) | DIY (retry topics, pause/seek) |
| Priority / delayed delivery | Native | Not native (delay topics as workaround) |
| Routing | Rich (exchange types, bindings, headers) | None broker-side; filter in consumer or via stream processor |
| Typical throughput ceiling | Tens of thousands msg/s per node | Millions msg/s per broker (sequential I/O, batching) |
| Retention | Until consumed (or TTL) | Days/weeks, or forever with compaction |

Other points on the spectrum:

- **SQS / Google Pub/Sub:** managed queue semantics (visibility timeout, per-message ack) with effectively infinite elasticity — the pragmatic default on AWS/GCP when you don't need replay.
- **Redis Streams:** a lightweight log with consumer groups and per-entry acks (`XACK`, pending-entries list) — a genuine middle ground for modest scale.
- **Redpanda / Pulsar:** Kafka-protocol log without ZooKeeper (Redpanda); Pulsar layers both semantics — subscriptions can be exclusive/failover (stream-like) or *shared* (queue-like, per-message acks) over the same BookKeeper log.

### Hybrid realities: the models are converging

- **Kafka consumer groups already act like queues** for many workloads: one group, N consumers, each message processed once per group. Kafka 4.x **share groups** (KIP-932, "Queues for Kafka") go further — per-record acks and more consumers than partitions — as does Confluent's Parallel Consumer.
- **RabbitMQ Streams** (3.9+) bolt a retained, offset-addressable log onto RabbitMQ, with non-destructive reads and replay.

So the interview answer is rarely "Kafka *can't* do task queues" — it's "which semantics are *native*, and how much machinery am I signing up to build?"

## Where It Shows Up in Interviews

The choice surfaces the moment you draw an async arrow in any design:

- **Order processing / payment pipelines:** durable facts, multiple downstream consumers, audit needs → log. But the *email-sending worker pool* hanging off it → queue semantics.
- **Notification systems:** the dispatch-to-devices work is a classic task queue (retry per message, priorities); the "notification requested" event feed upstream is a stream.
- **Analytics / activity feeds / CDC:** high-throughput, multi-reader, replayable → stream, almost always.
- **Web crawler / video transcoding:** pure work distribution with per-item retry → queue.

A reliable decision framework to say out loud:

| Use case | Pick | Why |
|---|---|---|
| Task/job queue (emails, thumbnails, retries matter per item) | Queue (SQS/RabbitMQ) | Per-message ack, DLQ, priority; no replay needed |
| Event bus between microservices | Stream (or SNS→SQS fan-out) | Many independent consumers, add readers without touching producers |
| Audit log / source of truth for events | Stream with long retention | Retention *is* the requirement |
| Stream processing (aggregations, joins, fraud scoring) | Stream | Offsets + partitions are what Flink/Kafka Streams are built on |
| RPC-ish request/reply, complex routing | Queue (RabbitMQ) | Reply-to queues, header routing |
| Low ops budget, cloud-native | Managed (SQS/SNS, Pub/Sub) | Semantics matter more than the logo; ops cost dominates |

> **Deep dive:** Interviewers often push "you picked Kafka — what breaks if you need per-message retry and priority?" Strong answer: per-message retry breaks the single-offset model, so you build **retry topics** (`orders.retry.5m`, `orders.retry.1h`) with delayed consumers plus a DLQ topic — the pattern Uber documented for its consumer framework. Priority doesn't exist at all; you fake it with separate topics per priority tier and weighted consumption.

## Trade-offs & Failure Modes

**Queues:**

- **No replay, no history.** Ack is destruction. A consumer bug that acks-then-corrupts loses data permanently unless you archived elsewhere.
- **Unbounded growth under consumer lag** hurts brokers that index per-message state; deep RabbitMQ queues degrade delivery throughput (classic queues page to disk badly — one reason quorum queues exist).
- **Fan-out duplicates data:** N interested services = N bound queues = N stored copies of every message.
- **Poison messages** cycle through redelivery forever without a max-delivery + DLQ policy.

**Streams:**

- **Head-of-line blocking** within a partition: one stuck message halts that partition for the group.
- **Rebalancing pauses:** consumer joins/leaves trigger partition reassignment; with eager rebalancing the whole group stops consuming (mitigated by cooperative/incremental rebalancing and static membership, but still a real availability blip).
- **Partition count is a semi-permanent decision:** it caps group parallelism, and *increasing* it breaks key→partition mapping, silently breaking per-key ordering for in-flight data.
- **Hot partitions** when keys are skewed (one celebrity user, one big tenant) — one partition lags while others idle.
- **Operational weight:** a Kafka cluster (controllers, ISR management, tiered storage) is a much bigger ops commitment than an SQS queue.

> **Pitfall:** "Kafka is faster, so use Kafka" is a red flag. Kafka's throughput comes from *dropping* per-message features. If your requirement list includes per-message retry, priority, and delayed delivery, you'd be rebuilding a queue on top of a log — slower and buggier than just using a queue.

## Interview Follow-up Questions

**Q: A consumer bug has been writing wrong data for 6 hours. Compare recovery on SQS vs Kafka.**
A: On Kafka: fix the consumer, reset the group's offsets to a timestamp 6 hours back (`kafka-consumer-groups --reset-offsets --to-datetime`), reprocess idempotently. On SQS the messages were deleted on ack — you can only recover if you separately archived them (e.g., a parallel Firehose→S3 tap); otherwise the data is gone. This asymmetry is the strongest single argument for logs as the system of record.

**Q: How do you get queue-like work distribution out of Kafka?**
A: A consumer group already gives once-per-group processing, load-balanced by partition. Its limits: parallelism capped at partition count and no per-message ack. If those bite, use share groups (KIP-932) or the Parallel Consumer for per-record acking, or put a real queue downstream of the topic.

**Q: You need strict ordering for all events of an order, but 50k orders/sec overall. Queue or stream?**
A: Stream with `order_id` as the partition key: per-key ordering preserved, throughput scaled by spreading keys over partitions. A single queue gives global order only with one consumer (doesn't scale); competing consumers destroy ordering entirely. (SQS FIFO message groups are the queue-world equivalent of keyed partitions, at much lower throughput per group.)

**Q: How does backpressure differ between the two models?**
A: Pull-based streams have implicit backpressure — a slow consumer just lags, measurable as offset lag, and the broker is unaffected since retention is time-based. Push-based queues need explicit flow control (prefetch/credit limits); a slow consumer causes queue depth growth, which can degrade the broker itself. Corollary: in Kafka the metric to alarm on is *consumer lag vs retention* — if lag exceeds the retention window, you silently lose data.

**Q: When does SQS beat both Kafka and RabbitMQ?**
A: When the workload is a task queue without replay/ordering needs and the team is small: SQS gives near-infinite elasticity, per-message visibility timeout, native DLQs, and zero broker operations. The honest staff-level framing: undifferentiated ops work is the highest cost in most systems, and SQS eliminates it.

**Q: What breaks if you double a topic's partition count?**
A: Existing key→partition assignments change (hash mod N), so per-key ordering is broken across the boundary — old events for a key sit in the old partition while new ones land elsewhere. Compacted topics also end up with stale values in old partitions. Plan partition counts with headroom, or migrate via a new topic and a replay.

**Q: Does a stream give exactly-once?**
A: No broker gives exactly-once *delivery*; Kafka offers exactly-once *processing* within its ecosystem via idempotent producers + transactions, and everything else relies on at-least-once plus idempotent consumers — covered in depth in [exactly-once semantics](/courses/system-design-patterns/consensus-and-coordination/exactly-once-semantics/).

## Resources

- [Kafka official design docs](https://kafka.apache.org/documentation/#design) — the primary source for the log abstraction, sequential I/O, zero-copy, and why the broker stays dumb; interviewers quote this page.
- [Jack Vanlightly — "RabbitMQ vs Kafka" series](https://jack-vanlightly.com/blog/2017/12/4/rabbitmq-vs-kafka-part-1-messaging-topologies) — the most technically honest multi-part comparison written; part 1 (topologies) and part 2 (semantics) map exactly to this chapter.
- [Martin Kleppmann — "Turning the database inside-out"](https://martin.kleppmann.com/2015/03/04/turning-the-database-inside-out.html) — the talk that reframes the log as the system of record; the intellectual foundation for choosing streams.
- [KIP-932: Queues for Kafka (share groups)](https://cwiki.apache.org/confluence/display/KAFKA/KIP-932%3A+Queues+for+Kafka) — read the motivation section to speak fluently about the models converging.
- [Uber Engineering — Kafka consumer retry/DLQ architecture](https://www.uber.com/blog/reliable-reprocessing/) — the canonical retry-topic + DLQ pattern for building queue-like redelivery on a log.
- [CloudAMQP — RabbitMQ vs Kafka guide](https://www.cloudamqp.com/blog/when-to-use-rabbitmq-or-apache-kafka.html) — written by a RabbitMQ hosting company yet fair; good for the routing/feature side of the table.
- [RabbitMQ Streams documentation](https://www.rabbitmq.com/docs/streams) — see exactly what log semantics RabbitMQ added: retention, offset tracking, non-destructive reads.
