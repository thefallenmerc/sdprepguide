---
title: "Kafka Architecture Internals"
description: "Brokers, topics, partitions, ISR replication, the log-segment storage engine (page cache + zero-copy sendfile), and the KRaft controller that replaced ZooKeeper — what actually happens inside a Kafka cluster."
order: 1
status: complete
chapterType: concept
difficulty: intermediate
tags: [kafka, messaging, partitioning, replication, kraft, commit-log]
companies: [LinkedIn, Confluent, Uber, Netflix, Cloudflare, Stripe]
---

## What & Why

Kafka is a **distributed, partitioned, replicated commit log** that you read and write over the network. The single most important sentence in any Kafka interview is: *it is a log, not a queue.* A traditional queue deletes a message once a consumer acknowledges it; Kafka appends every message to an ordered, immutable log and keeps it until a **retention policy** (time or size), not consumption, removes it. Consumers track their own position (an **offset**) into that log. That one design decision — moving read position out of the broker and into the consumer — is why Kafka gives you replay, multiple independent consumer groups over the same data, and throughput in the millions of messages per second.

This "dumb broker, smart consumer" model is the opposite of RabbitMQ or SQS, where the broker tracks per-message delivery state. Kafka's broker does almost nothing per message beyond appending bytes and serving byte ranges, which is exactly why it is fast. If you want the deeper contrast between the two shapes, read [Queues vs. Streams](/courses/system-design-patterns/messaging-and-eda/queues-vs-streams/); if you want the ground-up design exercise, work through [Design a Distributed Message Queue](/courses/system-design/infrastructure-problems/design-a-distributed-message-queue/).

Kafka shows up in system-design answers as the backbone for event sourcing, change-data-capture pipelines, async fan-out, metrics ingestion, and stream processing. When you name-drop it, the interviewer's next question is almost always "okay, how does it actually work?" This chapter is that answer.

> **Interview tip:** Lead with the log abstraction. "Kafka is an append-only log, partitioned for parallelism and replicated for durability; consumers hold their own offset" earns more credit in ten seconds than a diagram full of boxes.

## How It Works

### Brokers, topics, partitions

A **broker** is a single Kafka server. A **cluster** is a set of brokers. A **topic** is a named stream of records; it is a purely logical grouping. The physical unit is the **partition**: an ordered, append-only sequence of records identified by a monotonically increasing offset. A topic with 12 partitions is 12 independent logs that can live on 12 different brokers.

The partition is simultaneously the unit of:

- **Parallelism** — each partition is consumed by at most one consumer in a group, so partition count is your parallelism ceiling.
- **Ordering** — Kafka guarantees order *within* a partition and gives you **no ordering guarantee across partitions**.
- **Placement** — partitions (and their replicas) are spread across brokers for load balancing.

Records are routed to a partition by the producer's partitioner: `hash(key) % numPartitions` when a key is present, or a sticky/round-robin assignment when the key is null. This is why "put the same entity's events on the same key" is the standard trick for per-entity ordering.

```mermaid
flowchart TB
  P1[Producer] -->|key=user-42| T
  P2[Producer] -->|key=user-99| T
  subgraph T[Topic: orders]
    direction LR
    Pa[Partition 0<br/>offsets 0..n]
    Pb[Partition 1<br/>offsets 0..n]
    Pc[Partition 2<br/>offsets 0..n]
  end
  Pa --> CG1[Consumer A]
  Pb --> CG2[Consumer B]
  Pc --> CG2
```

### Replication, ISR, and the high watermark

Each partition has one **leader** replica and zero or more **follower** replicas on other brokers, set by the topic's **replication factor** (typically 3 in production). All reads and writes go to the leader; followers continuously fetch from the leader to stay caught up.

The set of replicas that are caught up "enough" is the **in-sync replica set (ISR)**. A follower stays in the ISR as long as it has fetched the leader's latest data within `replica.lag.time.max.ms` (default 30s). The **high watermark** is the highest offset that has been replicated to *every* member of the ISR — and it is the highest offset a consumer is allowed to read. This is the mechanism that prevents a consumer from ever reading a record that could later be lost in a leader failover.

Durability is a three-way interaction:

| Setting | Meaning | Failure behavior |
|---|---|---|
| `acks=0` | producer doesn't wait | fastest, silent loss on broker failure |
| `acks=1` | leader has written | loses data if leader dies before followers replicate |
| `acks=all` | all ISR members have the record | no loss as long as one ISR replica survives |
| `min.insync.replicas=2` | writes rejected unless ≥2 replicas in ISR | trades availability for durability |

The classic trap: `acks=all` with `min.insync.replicas=1` gives you **no durability guarantee** — if the ISR shrinks to just the leader, "all" means "the leader," and its death loses acknowledged data. Real durability is `acks=all` **and** `min.insync.replicas=2` on a replication-factor-3 topic.

> **Deep dive:** Kafka does not fsync every write to disk before acknowledging. Its durability story is *replication*, not synchronous flush — an acknowledged record lives in the page cache of multiple brokers, and the bet is that N machines don't lose power simultaneously. This is why Kafka can be fast and durable at once, and why a correlated power failure across a rack is the scenario `acks=all` cannot save you from. Rack awareness (below) mitigates it.

### On-disk layout: segments, indexes, page cache, zero-copy

Each partition on disk is a directory of **segment** files. The active segment is appended to until it hits `segment.bytes` (default 1 GiB) or `segment.ms`, then it is rolled and a new one opened. Old segments are deleted or compacted as whole units — Kafka never rewrites individual records.

Each segment carries two sparse index files:

- **`.index`** — maps *relative offset → byte position* in the `.log` file, so a fetch for offset N is a binary search over the sparse index plus a short scan, not a full scan.
- **`.timeindex`** — maps *timestamp → offset*, powering `offsetsForTimes` and time-based retention.

Two hardware-level tricks make this cheap:

1. **Sequential I/O + page cache.** Appends are sequential writes; the OS page cache absorbs both writes and hot reads. Kafka deliberately keeps almost nothing in the JVM heap and lets the kernel manage the cache. This is directly the [write-ahead log](/courses/system-design-patterns/storage-engines/write-ahead-log/) idea generalized into the primary storage engine, not just a recovery journal.
2. **Zero-copy `sendfile`.** When a consumer fetches, Kafka uses the `sendfile(2)` syscall to copy bytes straight from the page cache to the network socket, skipping the user-space buffer entirely. Data never enters the JVM heap on the read path — no serialization, no GC pressure, just DMA from disk cache to NIC.

Kafka supports two cleanup policies: **retention** (delete segments older than `retention.ms` or beyond `retention.bytes`) and **log compaction** (keep only the latest record per key, giving you a changelog/snapshot — this is what `__consumer_offsets` and CDC topics use).

### KRaft: the controller after ZooKeeper

One broker is elected **controller**; it owns cluster metadata — which broker leads which partition, ISR membership, topic configs — and drives leader elections when brokers fail. Historically this metadata lived in **ZooKeeper**, an external quorum. That was operationally heavy (a second system to run) and a scalability bottleneck: metadata changes were writes to ZooKeeper, capping the cluster at low hundreds of thousands of partitions.

**KRaft** (KIP-500) removes ZooKeeper by storing metadata in an *internal Kafka log* managed by a Raft quorum of **controller** nodes. Metadata is now just another replicated log that brokers tail. The wins:

- One system to operate, not two.
- Failover is faster — the new controller replays the metadata log instead of loading full state from ZooKeeper.
- Partition counts scale to millions, because metadata propagation is incremental log replication, not synchronous ZooKeeper writes.

Kafka 3.3 marked KRaft production-ready; **Kafka 4.0 removed ZooKeeper entirely**. The migration path (ZooKeeper → KRaft) was a staged dual-write process, but on any new cluster today you start in KRaft mode.

## Variations & Alternatives

| System | Storage model | Distinctive trait |
|---|---|---|
| **Apache Kafka** | Local log segments per broker | JVM, page-cache + zero-copy, huge ecosystem |
| **Redpanda** | Log segments, thread-per-core (Seastar) | C++, no JVM/GC, no page-cache reliance, Kafka-wire-compatible |
| **Apache Pulsar** | Segmented via Apache BookKeeper | Storage/compute separation, native multi-tenancy & geo-replication |
| **AWS MSK / Confluent Cloud** | Managed Kafka | Same Kafka, ops offloaded |
| **RabbitMQ / SQS** | Broker-tracked delivery state | Smart broker, per-message ack, not a replayable log |

**Tiered storage** (KIP-405) is the big architectural evolution: recent segments stay on local disk, older segments offload to object storage (S3/GCS), giving effectively infinite retention while keeping broker disks small and rebalances cheap (less local data to move).

## Where It Shows Up in Interviews

- **"How does Kafka scale?"** → partitions as the parallelism unit, key-based ordering, consumer-group ceiling, and the fact that you scale writes by adding partitions/brokers.
- **"Why Kafka here?"** → justifying it over a queue: replay, multiple consumers, high throughput, durable buffer between services (WAL-style decoupling).
- **"What breaks first?"** → hot partitions from skewed keys, controller pressure from too many partitions, ISR shrink under GC pauses.
- **Durability probes** → the `acks` / `min.insync.replicas` / replication-factor interaction, verbatim.

## Trade-offs & Failure Modes

- **Ordering is per-partition only.** Any design needing global ordering either uses one partition (throughput ceiling of a single log) or relaxes the requirement to per-key ordering.
- **Hot partitions.** A skewed key (e.g. one whale tenant) concentrates load on one broker; the fix is a better key, a composite key, or explicit partitioning, none of which are free to change later.
- **Repartitioning pain.** Increasing partition count changes `hash(key) % N`, so existing keys land on different partitions — historical per-key ordering breaks. You cannot decrease partition count at all.
- **Unclean leader election.** If all ISR replicas are down, enabling `unclean.leader.election` lets an out-of-sync follower become leader to restore availability — at the cost of silently dropping the records it never received. Off by default for good reason.
- **Too many partitions.** Each partition is open file handles, memory, and controller metadata; leader failover of a broker hosting thousands of partitions is a thundering herd of elections. The rough guidance is to size partitions to throughput needs, not "more is better."

> **Pitfall:** Candidates say "Kafka guarantees ordering." It guarantees ordering *within a partition*. Say the qualifier every time — interviewers are listening for it.

## Interview Follow-up Questions

**Q: A leader broker dies mid-produce. Walk through the failover.**
The controller detects the broker is gone (session/heartbeat loss), picks a new leader from the surviving ISR members for each affected partition, and propagates the new metadata. Producers get `NOT_LEADER_FOR_PARTITION`, refresh metadata, and retry against the new leader. Records only acknowledged up to the high watermark are safe; anything the old leader accepted but hadn't replicated is lost (which is why `acks=all` matters).

**Q: Why did Kafka move off ZooKeeper, and what does KRaft change?**
ZooKeeper was a second system to operate and a metadata-scaling bottleneck — every metadata change was a synchronous ZooKeeper write, capping partition counts. KRaft stores metadata in an internal Raft-managed Kafka log that brokers tail incrementally, enabling faster controller failover and millions of partitions.

**Q: How can Kafka claim durability without fsync on every write?**
Durability comes from replication, not synchronous flush. `acks=all` waits for the record to reach every ISR replica's page cache across multiple brokers; the assumption is that N independent machines won't lose power at once. Rack/AZ awareness spreads replicas to make correlated failure unlikely.

**Q: What does `acks=all` actually guarantee if `min.insync.replicas=1`?**
Almost nothing beyond `acks=1`. "All" means "all in-sync replicas," and if the ISR has shrunk to just the leader, a single broker failure loses acknowledged data. You need `min.insync.replicas=2` (with RF=3) for a real guarantee.

**Q: What is the high watermark and why can't consumers read past it?**
It's the highest offset replicated to every ISR member. Consumers are capped there so they never read a record that a subsequent leader election could erase — it makes consumer-visible data equal to durably-committed data.

**Q: When would you use log compaction instead of time retention?**
When you want the *latest value per key* rather than a time window — changelogs, CDC snapshots, config topics, and `__consumer_offsets`. Compaction keeps the newest record per key and garbage-collects older versions.

**Q: Why is zero-copy such a big deal for Kafka's throughput?**
`sendfile` moves bytes from page cache directly to the NIC without copying through the JVM heap or user space, eliminating serialization and GC on the read path. Combined with sequential I/O it lets a single broker saturate the network card.

## Resources

- [Kafka Documentation — Design section](https://kafka.apache.org/documentation/#design) — the canonical explanation of the log, page cache, and zero-copy, straight from the source.
- [Jay Kreps, "The Log: What every software engineer should know"](https://engineering.linkedin.com/distributed-systems/log-what-every-software-engineer-should-know-about-real-time-datas-unifying-abstraction) — the essay that frames the whole log-as-abstraction worldview Kafka is built on.
- [KIP-500: Replace ZooKeeper with a self-managed metadata quorum](https://cwiki.apache.org/confluence/display/KAFKA/KIP-500%3A+Replace+ZooKeeper+with+a+Self-Managed+Metadata+Quorum) — the design doc behind KRaft; read it to speak precisely about the migration.
- [Jack Vanlightly's blog on Kafka replication](https://jack-vanlightly.com/) — rigorous, model-checked analyses of ISR, high watermark, and data-loss windows.
- [Confluent: Kafka Internals free course](https://developer.confluent.io/courses/architecture/get-started/) — visual, broker-level walkthrough of segments, replication, and the controller.
- [KIP-405: Tiered Storage](https://cwiki.apache.org/confluence/display/KAFKA/KIP-405%3A+Kafka+Tiered+Storage) — how infinite retention and cheap rebalances actually work.
