---
title: "Design a Distributed Message Queue (Kafka)"
description: "Building Kafka from scratch: partitioned append-only logs, consumer groups, ISR replication, and what exactly-once really means."
order: 1
status: complete
chapterType: problem
difficulty: advanced
tags: [kafka, message-queue, replication, log, consumer-groups]
companies: [Confluent, LinkedIn, Uber, Amazon, Atlassian]
---

## Problem Statement

Design a durable, horizontally scalable pub/sub message queue in the style of Apache Kafka: producers append messages to named topics, consumers read them at their own pace (possibly hours later, possibly replaying from the beginning), and no acknowledged message is lost even when machines die.

This is the infrastructure problem underneath half the other problems in this course — event pipelines, job schedulers, CDC, metrics. Interviewers ask it to see whether you understand the internals everyone else's architecture takes for granted: why an append-only log beats a B-tree queue, where the ordering guarantee actually ends, and what `acks=all` really buys you. Drawing a box labeled "Kafka" is precisely what you are not allowed to do here.

## Functional Requirements

- **Produce**: `produce(topic, key, value)` appends a message; messages with the same key must be totally ordered relative to each other.
- **Consume**: consumers join a named **consumer group**; each message is delivered to exactly one consumer within a group, but every group gets its own full copy of the stream (pub/sub fan-out).
- **Replay**: a consumer can rewind to any offset still within the retention window (e.g. 7 days) and re-read.
- **Topics and partitions**: topics are created with a partition count; partitions are the unit of parallelism and ordering.
- **Offset management**: the system tracks each group's consumption position durably.

Out of scope (say so): per-message priorities, delayed delivery, and broker-side filtering — those belong to task queues (SQS/RabbitMQ-style), and conflating the two is a common junior mistake.

## Non-Functional Requirements

- **Throughput first**: millions of messages/sec cluster-wide; single-partition sequential throughput matters more than fancy features.
- **Durability**: an acknowledged message survives the loss of any single broker (replication factor 3, configurable ack levels).
- **Latency**: p99 produce-to-ack < 10 ms with `acks=all`; end-to-end produce-to-consume < 100 ms under normal load.
- **Ordering**: guaranteed **per partition only**. State this explicitly — it is the single most load-bearing sentence in the design. There is no cross-partition or cross-topic ordering.
- **Backpressure-safe**: a slow consumer must never destabilize brokers or other consumers.

> **Interview tip:** Lead with "ordering is per-partition, and the key→partition mapping is where that guarantee is created." Every later decision — partition count, keying strategy, why adding partitions breaks key ordering — hangs off that one sentence, and interviewers listen for it.

## Capacity Estimation

Target workload: 1 M messages/sec average, 1 KB average message, 3 M/sec peak, 7-day retention, replication factor 3.

**Ingest bandwidth**

- Average: `1M msg/s × 1 KB = 1 GB/s` logical ingest. With RF=3: **3 GB/s** of cluster write bandwidth.
- Peak: 3 GB/s logical → 9 GB/s replicated. At ~10 Gbps (≈1.2 GB/s) usable NIC per broker and network as the bottleneck (each broker both receives producer traffic and sends/receives replication + consumer fetches), budget ~400 MB/s of produce ingest per broker → **~25 brokers** at peak, provision 30.

**Partition count**

- A single partition on NVMe with batched sequential appends sustains roughly 30–50 MB/s comfortably (the real ceiling is usually the per-partition ordering serialization, not the disk). At 1 KB messages, call it ~30 K msg/s per partition.
- `3M peak msg/s ÷ 30K per partition = 100 partitions` minimum; provision **200–300** for headroom and consumer parallelism (max useful consumers in a group = partition count). Do not provision 10,000 "to be safe" — each partition costs leader metadata, file handles, and recovery time.

**Retention storage**

- `1 GB/s × 86,400 s × 7 days ≈ 605 TB` logical; ×3 replication ≈ **1.8 PB**.
- Across 30 brokers: **~60 TB/broker** — this, not IOPS, is why real clusters are often disk-bound and why tiered storage (offloading old segments to S3) exists.

**Why this is cheap per node**: appends are sequential writes coalesced by the OS page cache; consumers reading near the tail are served from page cache via zero-copy `sendfile` without the data ever entering the JVM heap. Random I/O never appears on the hot path — that is the entire trick.

## API Design

```
# Producer
produce(topic, key, value, acks=all) -> (partition, offset)
  # partition = hash(key) % num_partitions; null key -> sticky round-robin

# Consumer (pull-based)
subscribe(group_id, topics)
poll(max_bytes, max_wait_ms) -> [(topic, partition, offset, key, value)]
commit(group_id, {partition: offset})     # sync or async

# Admin
create_topic(name, partitions, replication_factor, retention_ms)
describe_group(group_id) -> {members, assignments, lag_per_partition}
```

Design notes worth saying aloud:

- **Consumers pull, brokers don't push.** `poll` supports long-polling (`max_wait_ms`) so it degrades to push-like latency when data is available, but the consumer controls its own intake rate — backpressure is free.
- **Offsets are consumer state, not broker state.** The broker never tracks "delivered/undelivered" per message (that per-message bookkeeping is what makes RabbitMQ-style brokers slow at scale). A group's position is a single number per partition, itself stored in an internal compacted topic (`__consumer_offsets`).
- `acks` ∈ {0, 1, all} is the durability dial per produce request — covered in Deep Dives.

## Data Model

**A partition is an append-only log on disk**, physically split into segment files:

```
topic-orders/partition-7/
  00000000000000000000.log     # segment: [offset][size][crc][timestamp][key][value]
  00000000000000000000.index   # sparse: relative_offset -> byte position (every ~4 KB)
  00000000000524288000.log     # rolled at ~1 GB or by time
  00000000000524288000.index
```

- Messages are **immutable**; a message is addressed by `(topic, partition, offset)` where offset is a monotonically increasing 64-bit sequence per partition.
- The **sparse offset index** makes `fetch(offset=N)` a binary search in a small index followed by one short sequential scan — O(log segments) without indexing every message.
- Retention = deleting whole segment files from the head. Deletion is a file unlink, never a per-message compaction of a B-tree — another reason the log wins.

**Cluster metadata** (managed by a Raft-based controller quorum, as in Kafka's KRaft mode): topic → partition list; partition → replica set, current **leader**, and **ISR** (in-sync replica set); broker liveness. Consumer group state (membership, assignments, committed offsets) lives in internal topics, making the coordinator itself recoverable by replay.

## High-Level Design

```mermaid
flowchart TB
  P1[Producer] -->|"hash(key) → partition"| L0
  P2[Producer] --> L1
  subgraph B1 [Broker 1]
    L0[P0 leader]
    F1a[P1 follower]
  end
  subgraph B2 [Broker 2]
    L1[P1 leader]
    F0a[P0 follower]
  end
  subgraph B3 [Broker 3]
    F0b[P0 follower]
    F1b[P1 follower]
  end
  L0 -.->|replicate| F0a
  L0 -.->|replicate| F0b
  L1 -.->|replicate| F1a
  L1 -.->|replicate| F1b
  CTRL[Controller quorum - Raft] -->|leader election, ISR tracking| B1 & B2 & B3
  subgraph CG [Consumer group: billing]
    C1[Consumer A ← P0]
    C2[Consumer B ← P1]
  end
  L0 -->|pull fetch| C1
  L1 -->|pull fetch| C2
```

The write path: a producer batches messages per partition, sends to that partition's **leader** broker, which appends to the local log; **followers** pull from the leader (replication is itself a consume). The leader advances the **high watermark** to the minimum offset replicated by all ISR members; consumers can only read up to the high watermark, so they never see a message that could be lost in a failover.

The read path: consumers in a group are assigned disjoint partition sets by a **group coordinator** (one broker per group, chosen by hashing the group id). Each consumer long-polls its leaders, processes batches, and commits offsets. Reads near the tail hit page cache; a lagging consumer reading day-old data hits disk sequentially without disturbing tail readers.

```mermaid
sequenceDiagram
  participant P as Producer
  participant L as Leader (P0)
  participant F1 as Follower 1
  participant F2 as Follower 2
  P->>L: produce batch (acks=all)
  L->>L: append to log (offset 100-149)
  F1->>L: fetch(from=100)
  F2->>L: fetch(from=100)
  L-->>F1: records 100-149
  L-->>F2: records 100-149
  F1->>L: fetch(from=150)  # implicit ack of 100-149
  F2->>L: fetch(from=150)
  L->>L: advance high watermark to 150
  L-->>P: ack (partition=0, base_offset=100)
```

**Delivery semantics** — know this table cold:

| Semantics | How | Cost | Failure behavior |
|---|---|---|---|
| At-most-once | `acks=0`, or commit offset **before** processing | Cheapest, lowest latency | Messages silently lost on crash |
| At-least-once | `acks=all` + commit offset **after** processing | Duplicates on retry/crash between process and commit | Default; consumers must be idempotent |
| "Exactly-once" | Idempotent producer (per-partition sequence numbers dedupe broker-side retries) + transactions (atomic produce-to-N-partitions + offset commit) | Coordinator round-trips, ~ms added latency, consumers must use `read_committed` | Exactly-once **stream processing within the system** |

> **Pitfall:** "Exactly-once" here means exactly-once *effects inside the Kafka ecosystem* — consume-transform-produce loops. The moment a consumer calls an external API or writes to a non-transactional DB, you are back to at-least-once plus idempotency at that boundary. Saying "we'll just turn on exactly-once" without this caveat is an instant credibility hit in a staff loop.

## Deep Dives & Bottlenecks

**Replication, ISR, and what `acks=all` actually guarantees.** The ISR is the set of replicas within `replica.lag.time.max.ms` of the leader. `acks=all` means "acked by every *current ISR member*" — not all replicas. If two followers fall behind and get evicted, ISR = {leader} and `acks=all` degrades to `acks=1` silently. The guard is `min.insync.replicas=2`: with RF=3, the leader now *rejects* writes when ISR shrinks below 2, trading availability for durability. On leader failure, the controller elects a new leader **from the ISR**, which by construction has every high-watermark-committed message. Enabling **unclean leader election** (electing an out-of-ISR replica when no ISR member survives) reopens availability at the price of losing the tail of acknowledged messages — name the trade-off, pick durability by default.

**Consumer group rebalancing.** Classic ("eager") rebalancing is stop-the-world: any membership change (deploy, crash, scale-out) makes *every* consumer revoke *all* partitions, rejoin, and receive a new assignment — seconds of full-group pause, and cascading rebalances if slow consumers miss the rejoin deadline. Fixes worth naming: **incremental cooperative rebalancing** (only the partitions that actually move are revoked, in a two-phase protocol) and **static membership** (a restarting consumer reclaims its old assignment within `session.timeout` without triggering a rebalance at all). Commit strategy interacts here: commit after processing each batch (at-least-once), and make handlers idempotent because a rebalance can reassign a partition whose last batch was processed but not yet committed.

**Partition hot-spotting.** `hash(key)` concentrates traffic when key cardinality is skewed — one celebrity user id can pin a partition at its throughput ceiling while siblings idle. Mitigations, in order of preference: (1) pick a higher-cardinality key if ordering only matters at a finer grain; (2) **composite keys** (`user_id + shard_salt`, fan back in at read time), which deliberately sacrifices per-user ordering; (3) for null-key traffic, sticky round-robin batching. Note the trap: **adding partitions changes `hash(key) % N`**, silently breaking ordering for in-flight keys — plan partition counts up front or migrate via a new topic.

**Log compaction.** For changelog-style topics (latest value per key — e.g. `__consumer_offsets` itself, or CDC streams), retention-by-time is wrong; instead a background compactor rewrites old segments keeping only the last record per key, plus tombstones (null value) to delete. This turns a topic into a durable, replayable KV snapshot — the same log/table duality that powers the [distributed KV store's](/courses/system-design/foundational-problems/design-a-distributed-key-value-store/) WAL, seen from the other side.

**Backpressure and slow consumers.** Because consumers pull, a slow consumer harms only itself — lag grows, but brokers do no per-consumer buffering. The real failure modes: (1) lag exceeds retention → data loss for that group; alert on `lag_seconds` vs retention, not raw message count; (2) a lagging consumer's reads fall out of page cache and hit disk, stealing IOPS from replication — mitigate with fetch throttling/quotas per client; (3) one slow *partition handler* inside a consumer stalls its whole poll loop → decouple polling from processing with a bounded in-process queue, pausing fetches for that partition when full.

**Large messages.** A 100 MB payload wrecks batching, page-cache locality, and rebalance times. The standard answer is the **claim-check pattern**: write the blob to object storage, enqueue a pointer + checksum. Keep broker `max.message.bytes` at single-digit MB.

> **Deep dive:** Why is this so much faster than a B-tree-backed queue (or a DB table used as a queue)? Four compounding effects: sequential appends instead of random writes; the page cache as the entire caching strategy (no double-buffering in heap); zero-copy `sendfile` from cache to socket; and per-group offsets replacing per-message delivery state. A DB-as-queue does per-row locking, index maintenance, and delete churn on every message — the log does none of them.

## Trade-offs

| Decision | Chose | Rejected | Why |
|---|---|---|---|
| Consumer model | Pull + long poll | Broker push | Free backpressure, consumer-controlled batching; push overruns slow consumers or forces broker-side buffering |
| Delivery default | At-least-once + idempotent consumers | Exactly-once everywhere | EOS costs latency and only holds inside the system; idempotency is needed at external boundaries anyway |
| Ordering scope | Per partition | Global ordering | Global order = single writer = no horizontal scaling; per-key order via keying covers real use cases |
| Broker state | Dumb broker, smart clients (offsets client-side) | Broker tracks per-message delivery | Per-message state is the scalability killer in traditional brokers |
| Partition count | Provision modestly high up front | Add partitions on demand | Repartitioning breaks `hash % N` key ordering; excess partitions cost metadata, recovery time, and end-to-end latency |
| Storage | Local log + (optionally) tiered object storage | All-local retention | 1.8 PB on broker disks is the cost driver; tiering old segments to S3 decouples retention from broker count |

## Interview Follow-up Questions

**"A partition leader dies with a follower 100 messages behind — what happens under each ack setting?"**
With `acks=all` + `min.insync.replicas=2`, that follower was outside the ISR (or those 100 messages were never committed past the high watermark), so no *acknowledged* message is lost — the new leader is elected from the ISR. With `acks=1`, up to those 100 leader-only messages are acknowledged-then-lost. With `acks=0`, the producer never knew either way.

**"Why can Kafka saturate disks that would crawl under a B-tree-backed queue?"**
All writes are sequential appends batched through the page cache; reads near the tail are zero-copy cache hits; deletes are segment unlinks. A B-tree queue pays random I/O, per-message index maintenance, and delete/vacuum churn — orders of magnitude more IOPS for the same throughput.

**"One consumer in a group of 50 is slow — what happens to the others?"**
Nothing, structurally: partitions are assigned disjointly, so only the slow consumer's partitions accrue lag. The dangers are second-order: if it's slow enough to miss `max.poll.interval.ms` it's ejected, triggering a rebalance that pauses others (mitigate with cooperative rebalancing), and its lagging disk reads can contend with replication I/O.

**"How do you guarantee order for events about the same user?"**
Key by `user_id` so all their events land in one partition, set `max.in.flight.requests=1` or enable the idempotent producer (which preserves order under retries), and never resize the partition count for that topic without a keyed re-migration.

**"Producer retries after a timeout but the broker actually persisted the first attempt — now what?"**
Without idempotence: a duplicate at a new offset — consumers must dedupe. With the idempotent producer, each batch carries `(producer_id, sequence)` per partition; the broker detects the replayed sequence and acks without re-appending — exactly-once *per partition per producer session*.

**"When would you pick SQS or RabbitMQ over this design?"**
When you need per-message features — individual acks with redelivery, delay queues, priorities, dead-letter routing — at modest throughput, or want zero operational burden. The log design wins on throughput, replay, and multi-subscriber fan-out; task-queue brokers win on per-message workflow semantics.

**"Retention is 7 days but legal wants 2 years of one topic — do you scale the cluster 100×?"**
No — tiered storage: keep recent segments on broker NVMe for tail latency, offload sealed segments to object storage, and serve historical fetches from S3 at higher latency. Retention stops being coupled to broker count.

## Resources

- [The Log: What every software engineer should know about real-time data's unifying abstraction — Jay Kreps](https://engineering.linkedin.com/distributed-systems/log-what-every-software-engineer-should-know-about-real-time-datas-unifying-abstraction) — the essay that reframes the log as *the* primitive; the mental model this whole chapter is built on.
- [Kafka official documentation — Design section](https://kafka.apache.org/documentation/#design) — primary source for page cache, zero-copy, ISR, and the exact semantics of acks and the high watermark.
- [Exactly-Once Semantics Are Possible: Here's How Kafka Does It — Confluent](https://www.confluent.io/blog/exactly-once-semantics-are-possible-heres-how-apache-kafka-does-it/) — the honest, detailed account of idempotent producers and transactions, including what EOS does *not* cover.
- [Incremental Cooperative Rebalancing — Confluent](https://www.confluent.io/blog/incremental-cooperative-rebalancing-in-kafka/) — why stop-the-world rebalances hurt and exactly how the cooperative protocol fixes them.
- [KIP-500: Replace ZooKeeper with a Self-Managed Metadata Quorum](https://cwiki.apache.org/confluence/display/KAFKA/KIP-500%3A+Replace+ZooKeeper+with+a+Self-Managed+Metadata+Quorum) — the KRaft design doc; great for articulating why external coordination was a bottleneck.
- [RabbitMQ vs Kafka Part 6: Fault Tolerance with Kafka — Jack Vanlightly](https://jack-vanlightly.com/blog/2018/9/2/rabbitmq-vs-kafka-part-6-fault-tolerance-and-high-availability-with-kafka) — the clearest walkthrough of ISR failure scenarios, message-by-message.
- [Kafka async queuing with consumer proxy — Uber Engineering](https://www.uber.com/blog/kafka-async-queuing-with-consumer-proxy/) — what breaks when you need per-message semantics *on top of* a log, at Uber scale.
