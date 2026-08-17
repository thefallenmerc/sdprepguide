---
title: "AMQP Model"
description: "Exchanges, bindings, queues, acks, prefetch, and dead-lettering — the smart-broker routing model that Kafka deliberately doesn't have."
order: 1
status: complete
chapterType: concept
difficulty: intermediate
tags: [rabbitmq, amqp, routing, queues, dead-letter, publisher-confirms]
companies: [Amazon, Stripe, Shopify, Cloudflare, Instacart, Robinhood]
---

## What & Why

RabbitMQ is the reference implementation of the **smart broker, dumb consumer** design. All the interesting decisions — where a message goes, when it is retried, when it dies — live server-side in the broker. A consumer just opens a connection, subscribes to a queue, and processes whatever arrives. This is the exact inverse of Kafka, where the broker is a dumb append-only log and every consumer tracks its own offset and does its own filtering.

That single architectural bet is why RabbitMQ keeps winning the same class of interview problems: **task queues, RPC, and per-message routing.** When the design needs "route *this* event to *these three* services by content," or "retry this failed payment in 5 minutes, then give up after 4 tries," RabbitMQ expresses it declaratively in broker topology instead of consumer code.

The protocol underneath is **AMQP 0-9-1** (Advanced Message Queuing Protocol). Note the version: AMQP 1.0 is a *different, incompatible* protocol that RabbitMQ also speaks via a plugin, but the 0-9-1 model — exchanges, bindings, queues — is the one every RabbitMQ interview means.

> **Interview tip:** Open any RabbitMQ answer by naming the design philosophy — "smart broker, routing in the topology, consumers stay thin." It signals you understand *why* you'd reach for it over Kafka, not just that you've used it.

## How It Works

### The AMQP triangle

A message never goes directly to a queue. Producers publish to an **exchange**; the exchange uses **bindings** to decide which **queues** get a copy; consumers read from queues.

```mermaid
flowchart LR
  P[Producer] -->|"basic.publish<br/>routing_key"| X{Exchange}
  X -->|binding: order.*| Q1[(orders queue)]
  X -->|binding: order.paid| Q2[(billing queue)]
  X -->|binding: order.#| Q3[(audit queue)]
  Q1 --> C1[Consumer A]
  Q2 --> C2[Consumer B]
  Q3 --> C3[Consumer C]
```

The producer is fully decoupled from consumers — it knows only the exchange name and a routing key. Adding a fourth downstream service is a new binding, zero producer changes.

**Connections vs channels.** A client opens one TCP **connection** to the broker, then multiplexes many lightweight **channels** over it. Channels are the unit of concurrency: each thread or coroutine gets its own channel, because a channel is *not* thread-safe. Opening a connection per operation is the classic performance anti-pattern — the TLS + AMQP handshake is expensive; channels are cheap.

### Exchange types

The exchange type is the routing algorithm. Four ship in the box:

| Type | Routing rule | Use it for |
|------|-------------|-----------|
| **direct** | queue's binding key == message's routing key (exact) | Work queues, routing by a single discrete value (log level, region) |
| **topic** | routing key matched against a dotted pattern with wildcards | Content-based routing: `order.*.eu`, `*.critical` |
| **fanout** | ignore routing key, copy to every bound queue | Broadcast / pub-sub — every subscriber gets everything |
| **headers** | match on message header attributes, not routing key | Routing on multiple structured attributes; rare in practice |

Topic wildcards: `*` matches exactly one word (dot-delimited), `#` matches zero or more words. A binding `logs.#` catches `logs.auth.error` and `logs`; `logs.*.error` catches `logs.auth.error` but not `logs.error`.

```mermaid
flowchart TB
  subgraph topic["topic exchange: 'events'"]
    direction LR
    K["routing key:<br/>order.paid.eu"]
  end
  K -->|"order.paid.*"| EU[(eu-billing)]
  K -->|"order.#"| ALL[(all-orders)]
  K -.->|"order.shipped.*<br/>no match"| SKIP[(shipping)]
```

> **Deep dive:** The **default exchange** is a nameless direct exchange (`""`) to which every queue is *automatically* bound by its own name. That's why `channel.basic_publish(exchange="", routing_key="my_queue")` "just works" and looks like publishing straight to a queue. It's still going through an exchange — there's no such thing as publishing to a queue directly in AMQP.

### Delivery mechanics: acks, prefetch, confirms

Three separate reliability mechanisms are constantly confused in interviews. Keep them distinct:

**1. Consumer acknowledgements (`basic.ack` / `nack` / `reject`).** When a consumer reads a message it is *unacknowledged* — the broker holds it, invisible to others, until the consumer acks. If the consumer dies first, the broker redelivers to another consumer (with the `redelivered` flag set). Use **manual acks**: ack *after* the work succeeds, so a crash mid-work means redelivery, not loss. Auto-ack ("ack on delivery") trades safety for speed and drops messages on any consumer crash.

- `basic.ack` — done, delete it.
- `basic.nack` / `basic.reject` with `requeue=true` — put it back on the queue (retries immediately, can hot-loop).
- `basic.nack` with `requeue=false` — dead-letter it (the safe failure path).

**2. Prefetch (QoS, `basic.qos(prefetch_count=N)`).** The backpressure knob. It caps how many *unacked* messages the broker pushes to one consumer at a time. This is the single most important tuning parameter in RabbitMQ:

- `prefetch=1` — the broker hands out one message, waits for the ack before sending the next. Perfect load balancing across uneven task durations, but a full network round-trip per message caps throughput.
- `prefetch=unlimited` (the default!) — the broker dumps the whole queue at the first consumer, which hoards messages while others starve. A latency-and-fairness disaster for slow tasks.
- Real answer: a small value (e.g. 10–50) for slow/uneven tasks, higher for fast uniform ones. Tune to `ceil(round_trip_time / processing_time)` as a starting heuristic.

**3. Publisher confirms (`confirm.select`).** Producer-side safety. A successful `basic.publish` returns *nothing* — AMQP publish is fire-and-forget by default, so a broker crash mid-publish loses the message silently. With confirms enabled, the broker sends `basic.ack` back to the *producer* once the message is safely persisted to all durable queues (or `basic.nack` if it couldn't be). This is what makes end-to-end at-least-once delivery possible.

> **Pitfall:** "We use durable queues and persistent messages, so nothing is lost." Wrong — without publisher confirms, a message can be accepted by `basic.publish` and then lost if the broker crashes before it's written to disk. Confirms close the producer→broker gap; acks close the broker→consumer gap. You need *both*.

### Reliability plumbing

- **Durability + persistence.** A *durable queue* survives broker restart (its definition is on disk). A *persistent message* (`delivery_mode=2`) is written to disk. You need both: a persistent message in a non-durable queue vanishes when the queue does. (Quorum queues, covered in the [clustering chapter](/courses/tech-deep-dives/rabbitmq/clustering-and-quorum-queues/), are always durable and always persist.)
- **Dead-letter exchanges (DLX).** A queue can name an exchange to route messages to when they are rejected (`nack requeue=false`), expire (TTL), or exceed a length limit. This is how poison messages leave the hot path instead of cycling forever. See the [dead-letter-queues pattern](/courses/system-design-patterns/messaging-and-eda/dead-letter-queues-and-poison-pills/).
- **TTL.** Per-message or per-queue time-to-live. Combined with a DLX it builds **delayed retry**: reject a failed message into a "retry" queue with a 30s TTL and a DLX pointing *back* at the work queue. The message sits 30s, expires, dead-letters home — a delay without a scheduler.
- **Priority queues.** Declare `x-max-priority`; higher-priority messages jump the line. Works only within a single queue and only if the consumer isn't already saturated (prefetch matters).

```mermaid
flowchart LR
  W[(work queue)] -->|nack requeue=false| DLX{dead-letter<br/>exchange}
  DLX --> R[("retry queue<br/>TTL=30s")]
  R -->|TTL expires,<br/>dead-letters back| W2{work<br/>exchange}
  W2 --> W
  W -->|exceeds N retries| DEAD[(parking-lot DLQ)]
```

## Variations & Alternatives

- **RabbitMQ Streams** add Kafka-like log semantics (append-only, replayable, offset-based) *inside* RabbitMQ — for when you need retention/replay but want one broker. Contrast with the AMQP queue model in [queues vs streams](/courses/system-design-patterns/messaging-and-eda/queues-vs-streams/).
- **Protocol plugins.** RabbitMQ also speaks MQTT (IoT), STOMP, and AMQP 1.0 through plugins, all landing in the same queues.
- **Cloud substitutes.** AWS **SQS + SNS** map roughly onto queue + fanout: SNS topic (fanout) → many SQS queues (durable buffers). You lose topic/headers routing flexibility and get managed scaling in return. Google Pub/Sub and Azure Service Bus occupy similar ground.

## Where It Shows Up in Interviews

- **Background-job systems** — email/SMS senders, image thumbnailing, webhook delivery. The expected answer is a work queue with manual ack, tuned prefetch, and a DLX-based retry topology. This is the backbone of the [notification-system problem](/courses/system-design/messaging-and-realtime/design-a-notification-system/).
- **Content-based routing** — "route order events to inventory, billing, and analytics." Topic exchange, three bindings, done — and you can add a consumer with no producer change.
- **RPC over messaging** — request queue + per-caller reply queue with a `correlation_id`. Rare to build now, common to be asked about.

## Trade-offs & Failure Modes

| Failure mode | Cause | Mitigation |
|---|---|---|
| Unbounded queue growth | Consumers lag producers | Memory/disk alarms → **flow control** (broker back-pressures publishers); queue length limits with DLX overflow |
| Duplicate processing | Redelivery after consumer crash (at-least-once) | **Idempotent consumers** — dedup on a business key; see [delivery semantics](/courses/system-design-patterns/messaging-and-eda/delivery-semantics-and-ordering/) |
| Poison message loop | `nack requeue=true` on a message that always fails | DLX + delivery-count cap; never infinite-requeue |
| One consumer hoards work | `prefetch` unlimited (default) | Set a bounded prefetch |
| Silent message loss | No publisher confirms | Enable `confirm.select`, handle nacks |

> **Deep dive:** RabbitMQ's **flow control** is the failure mode people forget. When memory crosses `vm_memory_high_watermark` (default 40% of RAM), the broker *blocks publishing connections* — TCP back-pressure all the way to producers. Your producer's `basic.publish` just... hangs. In a design discussion, naming this shows you know the broker protects itself before it OOMs, and that a slow consumer eventually stalls producers unless you bound queues.

## Interview Follow-up Questions

**Q: Design a retry topology with exponential backoff using only exchanges, TTLs, and DLXs.**
Use a chain (or per-message TTL): work queue dead-letters failures into `retry.30s`, `retry.2m`, `retry.10m` queues, each with the matching TTL and a DLX pointing back at the work exchange. Track attempt count in a header; after the last tier, dead-letter to a terminal parking-lot queue for manual inspection. No scheduler, no cron — the broker's TTL machinery *is* the delay.

**Q: What do publisher confirms guarantee that a successful `basic.publish` doesn't?**
Plain `basic.publish` is fire-and-forget; it returns before the broker has persisted anything. Confirms make the broker send back a `basic.ack` only after the message is safely enqueued on (and fsync'd for) all durable target queues — so the producer *knows* it landed and can retry on `nack`. It closes the producer→broker loss window that durability alone doesn't.

**Q: When does a message get lost even with durable queues and persistent messages?**
Several ways: (1) no publisher confirms and the broker crashes between accepting the publish and writing to disk; (2) auto-ack consumer crashes after delivery but before processing; (3) a persistent message routed to a *non-durable* queue, which is destroyed on restart; (4) with classic (non-quorum) queues, a broker failover before the message replicated. Durability protects one node's disk, not the in-flight gaps around it.

**Q: Why are channels, not connections, the unit of concurrency?**
A TCP connection + AMQP handshake (and TLS) is expensive to establish and keep. Channels are virtual connections multiplexed over one TCP connection — cheap to open, one per thread. But a channel is *not* thread-safe, so sharing one across threads corrupts the framing. Rule: one connection per process, one channel per thread.

**Q: A consumer is processing slowly and the queue is growing. Walk through what happens.**
Unacked messages accumulate up to the prefetch limit per consumer, then the queue backs up. As memory/disk crosses the high watermark, the broker raises an alarm and engages flow control, blocking publisher connections (their publishes hang). If you'd set a queue max-length with a DLX, overflow messages dead-letter instead of blocking. The design fix is bounded queues + autoscaling consumers + backpressure the producers can tolerate.

**Q: direct vs topic vs fanout — how do you choose?**
Fanout when every subscriber needs every message (broadcast). Direct when you route by one exact discrete key (a work queue, or by region/level). Topic when routing depends on a hierarchical/pattern match over several dimensions (`order.paid.eu`). Headers only when you must match on multiple non-key attributes — it's slower and rarely worth it.

**Q: What's the difference between `basic.reject` and `basic.nack`?**
Functionally similar, but `basic.reject` handles exactly one message, while `basic.nack` can reject *multiple* at once (`multiple=true`) — a batch-ack optimization. Both take a `requeue` flag; `requeue=false` is what triggers dead-lettering.

## Resources

- [RabbitMQ Tutorials 1–6](https://www.rabbitmq.com/tutorials) — the canonical hands-on path: hello-world → work queues → pub/sub → routing → topics → RPC. Do all six; each maps to an interview scenario.
- [AMQP 0-9-1 Model Explained](https://www.rabbitmq.com/tutorials/amqp-concepts) — the authoritative reference on exchanges, bindings, and the default exchange.
- [Reliability Guide](https://www.rabbitmq.com/docs/reliability) — exactly which failures durability, confirms, and acks each cover; read before claiming "nothing is lost."
- [Consumer Prefetch](https://www.rabbitmq.com/docs/consumer-prefetch) — the QoS tuning reference, with the throughput-vs-fairness math.
- [CloudAMQP: 13 Common RabbitMQ Mistakes](https://www.cloudamqp.com/blog/part4-rabbitmq-13-common-errors.html) — connection-per-message, unbounded prefetch, missing DLX — the production gotchas interviewers probe.
- [Dead Letter Exchanges](https://www.rabbitmq.com/docs/dlx) — the mechanics behind every retry/parking-lot topology.
- [Publisher Confirms and Consumer Acknowledgements](https://www.rabbitmq.com/docs/confirms) — the definitive treatment of both ack loops in one page.
