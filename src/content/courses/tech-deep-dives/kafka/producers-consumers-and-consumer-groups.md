---
title: "Producers, Consumers & Consumer Groups"
description: "The client-side machinery that decides your pipeline's behavior: producer batching/acks/partitioners, the consumer poll loop, consumer-group rebalancing (eager vs cooperative-sticky), offset commit strategies, and __consumer_offsets."
order: 2
status: complete
chapterType: concept
difficulty: intermediate
tags: [kafka, consumer-groups, offsets, batching, rebalancing, partitioner]
companies: [LinkedIn, Uber, Stripe, DoorDash, Datadog, Shopify]
---

## What & Why

Kafka's brokers are deliberately simple; **the interesting behavior lives in the clients.** Partition assignment, offset commits, batching, and rebalances are all client-side decisions, and that is exactly where most production incidents originate — a consumer that pauses too long triggers a rebalance storm, an auto-commit races a crash and duplicates work, a bad partitioner creates a hot partition. If the [architecture chapter](/courses/tech-deep-dives/kafka/kafka-architecture-internals/) explained the log, this one explains the machinery that reads and writes it.

The other reason this matters: **the consumer group is Kafka's unit of horizontal scale, and it has a hard ceiling.** A consumer group can have at most as many *active* consumers as the topic has partitions. Understanding why — and what to do about it — separates people who have run Kafka from people who have only drawn it on a whiteboard.

> **Interview tip:** When asked "how do you scale Kafka consumers?", the complete answer is "add consumers up to the partition count, then add partitions — but adding partitions rehashes keys, so plan partition count for peak throughput up front." That sentence signals real operational experience.

## How It Works

### The producer path

A producer doesn't send one record per network call. It accumulates records into per-partition **batches** in an in-memory buffer, and a background I/O thread ships them. The knobs:

| Setting | Effect |
|---|---|
| `batch.size` | max bytes per partition batch (default 16 KiB) |
| `linger.ms` | how long to wait for a batch to fill before sending (default 0) |
| `compression.type` | `lz4`/`zstd`/`snappy` — compresses the whole batch, big throughput win |
| `acks` | durability: `0`, `1`, or `all` (see architecture chapter) |
| `max.in.flight.requests.per.connection` | pipelining depth per broker connection |

Setting `linger.ms=5–20` deliberately trades a few ms of latency for far larger, compressed batches — usually a big throughput and cost win.

**Partitioner.** With a key, the record goes to `murmur2(key) % numPartitions`, so a given key is always on the same partition (per-key ordering). With a null key, modern clients use the **sticky partitioner**: fill one partition's batch, then switch, which produces bigger batches than naive round-robin while still spreading load over time.

**Ordering caveat with retries.** If `max.in.flight.requests.per.connection > 1` and retries are enabled, a failed-then-retried batch can land *after* a later batch, reordering records within a partition. The **idempotent producer** (`enable.idempotence=true`, default since Kafka 3.0) fixes this with sequence numbers so the broker rejects out-of-order/duplicate batches — it preserves ordering even with 5 in-flight requests. Details in [delivery guarantees](/courses/tech-deep-dives/kafka/delivery-guarantees-and-transactions/).

### The consumer poll loop

A consumer is a single-threaded loop calling `poll()`:

```python
while running:
    records = consumer.poll(timeout_ms=1000)   # fetch a batch
    for r in records:
        process(r)                              # your work
    consumer.commit()                           # advance offset (manual)
```

`poll()` does far more than fetch records — it sends heartbeats, participates in rebalances, and fetches. Two independent timeouts govern liveness:

- **`session.timeout.ms`** (default 45s) — if the broker's group coordinator doesn't get a heartbeat within this window, the consumer is considered dead. Heartbeats run on a background thread, so a slow `process()` doesn't miss them.
- **`max.poll.interval.ms`** (default 5 min) — the max time allowed *between* `poll()` calls. If your `process()` loop takes longer than this, the consumer is kicked from the group even though heartbeats are fine. This is the timeout that catches "my handler blocked on a slow downstream."

> **Pitfall:** The #1 cause of rebalance storms is a `process()` step that occasionally exceeds `max.poll.interval.ms` (a slow DB call, a GC pause, a large batch). The consumer gets evicted, its partitions get reassigned, work is reprocessed, and the cycle can repeat. Fix by lowering `max.poll.records`, moving slow work off the poll thread, or raising the interval.

### Consumer groups and the assignment ceiling

Consumers with the same `group.id` form a **consumer group**; the group's members divide the topic's partitions among themselves, each partition owned by exactly one consumer. The **group coordinator** (a broker) manages membership, and one consumer acts as **group leader** to compute the assignment using a pluggable **assignor**.

Because each partition goes to one consumer, **extra consumers beyond the partition count sit idle.** A 6-partition topic with 12 consumers → 6 work, 6 are hot spares.

```mermaid
flowchart LR
  subgraph Topic["Topic: events (4 partitions)"]
    p0[P0]
    p1[P1]
    p2[P2]
    p3[P3]
  end
  subgraph Group["Consumer group: workers"]
    c1[Consumer 1]
    c2[Consumer 2]
    c3[Consumer 3 idle]
  end
  p0 --> c1
  p1 --> c1
  p2 --> c2
  p3 --> c2
  c3 -.no partitions.-> Group
```

Different groups are fully independent — each maintains its own offsets and reads the whole topic, which is how one topic feeds analytics, billing, and search simultaneously.

### Offsets and `__consumer_offsets`

A consumer's position is its **committed offset**, stored in the internal, compaction-cleaned topic **`__consumer_offsets`** (keyed by group/topic/partition, so compaction keeps the latest). Commit strategies:

| Strategy | Behavior | Risk |
|---|---|---|
| **Auto-commit** (`enable.auto.commit=true`) | commits every `auto.commit.interval.ms` (5s) in the background | duplicates on crash (committed ahead of processing) or loss (if commit lands before processing but you crash after) |
| **Manual sync** (`commitSync`) | blocks until broker confirms | slower, but deterministic |
| **Manual async** (`commitAsync`) | fire-and-forget | faster, no retry on failure |

The durable pattern is **process, then commit** (`commitSync` after work) → **at-least-once**: if you crash after processing but before committing, you reprocess, so make processing idempotent. The reverse, **commit then process**, gives at-most-once and drops work on crash. Auto-commit's exact behavior is subtle precisely because the background commit isn't synchronized with your processing.

> **Deep dive:** With auto-commit, the window is: `poll()` returns 100 records, you process 40, the 5-second auto-commit fires and commits the offset of record 100 (auto-commit commits the *last polled* offset, not the last *processed* one), then you crash. On restart you resume at 100 and silently skip records 41–100 → **data loss**. This is why serious pipelines disable auto-commit and commit explicitly after processing.

### Rebalancing: eager vs. cooperative

When membership changes (a consumer joins, leaves, or times out), the group **rebalances** to redistribute partitions.

- **Eager rebalancing** (the original protocol): every consumer *revokes all* its partitions, then the group recomputes and reassigns from scratch. This is **stop-the-world** — the entire group stops processing during the rebalance, even partitions that weren't going to move.
- **Cooperative (incremental) rebalancing** (KIP-429, `cooperative-sticky` assignor): only the partitions that actually need to move are revoked; everyone else keeps processing. Rebalances become incremental and far less disruptive — critical for large groups where a rolling deploy would otherwise cause repeated global pauses.

**Static membership** (`group.instance.id`, KIP-345) is the complementary trick: a consumer that restarts within `session.timeout.ms` keeps its identity and its partitions, so a rolling restart or transient crash triggers *no* rebalance at all. Combine cooperative-sticky + static membership for smooth deploys.

## Variations & Alternatives

| Assignor | Behavior | Use when |
|---|---|---|
| **Range** | per-topic contiguous ranges | default; can skew across multiple topics |
| **RoundRobin** | evenly across all partitions | more even, but full reshuffle on change |
| **Sticky** | even + minimizes movement | reduce churn on rebalance |
| **CooperativeSticky** | sticky + incremental (no stop-the-world) | production default for large groups |

- **Kafka Streams** manages consumers, state stores, and partition assignment for you — prefer it over hand-rolled consumers for stateful stream processing.
- **Share groups (KIP-932, "Queues for Kafka")** add classic queue semantics — many consumers cooperatively consuming one partition with per-record acknowledgment — lifting the "consumers ≤ partitions" ceiling for work-queue use cases. Landing across Kafka 4.x, and increasingly a follow-up question.

## Where It Shows Up in Interviews

- **"How do you scale consumers?"** → partition ceiling, then add partitions (with the rehash caveat), then consider share groups.
- **"One consumer is slow and stalls a partition."** → head-of-line blocking; options are more partitions, moving slow work off the poll thread, a bounded concurrency pool per partition, or routing poison pills to a DLQ.
- **"Ensure ordered processing per user."** → key by user ID so all their events land on one partition; accept that throughput per user is bounded by one partition.
- **"When do you duplicate vs. lose messages?"** → the commit-ordering table above, cold.

## Trade-offs & Failure Modes

- **Rebalance storms.** Slow poll loops → evictions → reassignment → reprocessing → more slowness. Mitigate with cooperative-sticky, static membership, smaller `max.poll.records`, and off-thread slow work.
- **Duplicate vs. lost processing.** Determined entirely by commit ordering; pick process-then-commit + idempotency for at-least-once.
- **Head-of-line blocking.** One poison-pill or slow record blocks its whole partition. Route bad records to a dead-letter topic instead of retrying forever ([DLQ patterns](/courses/system-design-patterns/messaging-and-eda/dead-letter-queues-and-poison-pills/)).
- **Assignment skew.** With multiple topics and the range assignor, low-numbered partitions can pile onto the first consumer. Round-robin or sticky evens it out.
- **Idle over-provisioning.** Consumers beyond partition count are pure standby — fine for fast failover, wasteful if you expected them to add throughput.

## Interview Follow-up Questions

**Q: Exactly when do you lose vs. duplicate a message with auto-commit?**
Auto-commit commits the last *polled* offset every 5s regardless of processing progress. If it commits before you finish processing and you then crash, you skip the unprocessed records → **loss**. If you process, don't yet hit a commit tick, and crash, you reprocess on restart → **duplicate**. The non-determinism is why serious pipelines commit manually after processing.

**Q: How does cooperative rebalancing beat the eager protocol?**
Eager revokes all partitions from all consumers and reassigns from scratch — stop-the-world. Cooperative revokes only the partitions that must move, so unaffected consumers keep processing; rebalances become incremental and cheap, which matters enormously during rolling deploys of large groups.

**Q: 12 consumers, one group, a 6-partition topic — what happens?**
6 consumers each own one partition and do work; the other 6 are assigned nothing and idle as hot standbys. Adding consumers past the partition count adds no throughput.

**Q: `session.timeout.ms` vs. `max.poll.interval.ms`?**
`session.timeout.ms` bounds heartbeat liveness (heartbeats run on a background thread, so it catches a dead/partitioned consumer). `max.poll.interval.ms` bounds progress — the max gap between `poll()` calls — so it catches a consumer stuck in slow processing. Different failure modes; both evict the consumer.

**Q: How do you get per-entity ordering without killing throughput?**
Key by the entity ID so all of one entity's events share a partition (ordered), while different entities spread across partitions (parallel). Throughput per entity is capped by a single partition, which is almost always fine.

**Q: How do you deploy a new consumer version without a stop-the-world rebalance?**
Use the `cooperative-sticky` assignor plus static membership (`group.instance.id`) and roll instances one at a time within `session.timeout.ms`. Static membership means a quick restart keeps the same partitions and triggers no rebalance; cooperative-sticky makes any unavoidable movement incremental.

**Q: What is `__consumer_offsets` and why is it compacted?**
It's the internal topic where committed offsets are stored, keyed by (group, topic, partition). Log compaction keeps only the latest offset per key, so it's a compact, replayable snapshot of every group's position rather than an ever-growing history.

## Resources

- [Confluent: Consumer group protocol & rebalancing](https://developer.confluent.io/courses/architecture/consumer-group-protocol/) — clear visual walkthrough of coordinators, assignors, and rebalance flow.
- [KIP-429: Incremental Cooperative Rebalancing](https://cwiki.apache.org/confluence/display/KAFKA/KIP-429%3A+Kafka+Consumer+Incremental+Rebalance+Protocol) — the design that killed stop-the-world rebalances; read it to explain the mechanism precisely.
- [KIP-345: Static Membership](https://cwiki.apache.org/confluence/display/KAFKA/KIP-345%3A+Introduce+static+membership+protocol+to+reduce+consumer+rebalances) — why `group.instance.id` avoids rebalances on restart.
- [KIP-932: Queues for Kafka (share groups)](https://cwiki.apache.org/confluence/display/KAFKA/KIP-932%3A+Queues+for+Kafka) — the queue-semantics feature that lifts the consumer/partition ceiling; a live interview topic.
- [Kafka Producer configs reference](https://kafka.apache.org/documentation/#producerconfigs) — authoritative list of `batch.size`, `linger.ms`, `acks`, `enable.idempotence`, and friends.
- [Confluent: Optimizing Kafka producers & consumers](https://www.confluent.io/blog/kafka-fastest-messaging-system/) — practical tuning of batching, compression, and commit strategy with real numbers.
