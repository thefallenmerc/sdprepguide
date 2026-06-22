---
title: "Design a Distributed Key-Value Store"
description: "Dynamo-style design: consistent hashing, N/W/R quorums, vector clocks, hinted handoff, and the LSM-tree write path."
order: 3
status: complete
chapterType: problem
difficulty: advanced
tags: [consistent-hashing, replication, quorum, lsm-tree]
companies: [Amazon, Google, Microsoft]
---

## Problem Statement

Design a horizontally scalable key-value store in the style of Amazon Dynamo / Apache Cassandra: `get(key)` and `put(key, value)` over an opaque value, running on hundreds of commodity nodes, surviving node and datacenter failures, and remaining **available for writes** even during network partitions.

This is the canonical "internals" problem. Interviewers use it to test whether you can go below the API layer: partitioning, replication, consistency protocols, and storage engines. If you can only draw boxes labeled "shard 1, shard 2," you will not pass a staff loop with this question.

## Functional Requirements

- `put(key, value)` — write a value (say up to 1 MB) under a binary key.
- `get(key)` — read the value; may return multiple conflicting versions for the client to reconcile.
- `delete(key)` — logically remove a key (we will see this is surprisingly hard).
- Configurable durability/consistency per operation (tunable quorums).
- Cluster membership changes (add/remove nodes) without downtime or manual resharding.

Explicitly out of scope: transactions across keys, secondary indexes, SQL. Say this out loud — scoping is graded.

## Non-Functional Requirements

- **Highly available for writes**: an "add to cart" must never be rejected because two replicas can't talk. This is the defining Dynamo choice.
- **CAP positioning**: under partition, we choose **AP** — accept writes on both sides, reconcile later with versioning. Contrast with a CP design (Spanner, HBase/Bigtable) that rejects writes on the minority side.
- Latency SLO: p99 read/write < 10 ms intra-DC at the storage layer.
- Incremental scalability: adding one node moves ~1/N of the data, not half of it.
- No single point of failure; symmetric nodes (no masters), decentralized control.

> **Interview tip:** State the CAP choice in the first five minutes and let it drive every later decision (quorums, vector clocks, hinted handoff all follow from choosing availability). Interviewers reward a design with one coherent spine over a grab bag of features.

## Capacity Estimation

Assume a shopping-cart-style workload:

- 100 M daily active users, 10 reads + 2 writes each per day.
- Reads: `100M × 10 / 86,400 s ≈ 11,600 read QPS` average; ×5 peak ≈ **58 K read QPS**.
- Writes: `100M × 2 / 86,400 s ≈ 2,300 write QPS`; ×5 peak ≈ **12 K write QPS**.
- Object size: average 10 KB. Working set: 500 M keys × 10 KB = **5 TB** of primary data.
- Replication factor N = 3 → raw storage = 15 TB; with SSTable space amplification (~1.3×) and 40% headroom for compaction scratch space → plan **~28 TB**.
- Per-node target: 2 TB SSD each → **~14 nodes minimum**; provision 20 for failure headroom.
- Write bandwidth: 12 K QPS × 10 KB × 3 replicas ≈ **360 MB/s cluster-wide**, ~18 MB/s per node — trivial for SSDs, which is exactly why LSM sequential writes work so well here.

Each node at 20 nodes serves ~3.5 K peak reads/s. A memtable + block-cache hit ratio of ~80% keeps SSD reads around 700/s per node — comfortable.

## API Design

Keep the client API minimal; the interesting parameters are consistency knobs.

```
put(key, value, context, consistency=QUORUM) -> version
get(key, consistency=QUORUM) -> [(value, context)]   # may return siblings
delete(key, context, consistency=QUORUM) -> ack
```

- `context` is an opaque token carrying the version (vector clock) the client last read. Clients must read-before-write so causality is captured.
- `consistency` ∈ {ONE, QUORUM, ALL} maps to the R/W values below.
- `get` can return **multiple siblings** when concurrent writes conflicted; the client (or a server-side merge function) reconciles and writes back.

Coordinator selection: any node can accept a request and act as **coordinator** for that key, forwarding to replicas. Smart clients can also route directly to a replica using a cached ring map, saving one hop.

## Data Model

Externally: `key -> value` (opaque bytes). Internally, each stored entry is:

```
{
  key:        bytes
  value:      bytes
  version:    vector clock [(node_id, counter), ...]
  timestamp:  hybrid logical clock (for LWW fallback / TTL)
  tombstone:  bool
}
```

- **Vector clocks** capture causality: `[(A,2),(B,1)]` descends from `[(A,1),(B,1)]` (overwrite), but is concurrent with `[(A,1),(B,2)]` (keep both as siblings).
- Clock size is bounded by pruning entries older than a threshold once the clock exceeds ~10 entries — a deliberate correctness-for-space trade Dynamo made.
- **Tombstones**: deletes write a marker rather than removing data, so a delete replicates and wins over stale live values. Tombstones are garbage-collected only after `gc_grace_seconds` (Cassandra defaults to 10 days), long enough for anti-entropy to have propagated them everywhere.

## High-Level Design

Nodes form a **consistent-hashing ring**. Each physical node owns many **virtual nodes** (vnodes, e.g. 128 tokens each), which smooths load: without vnodes, hash-space ownership varies wildly and a node's departure dumps its entire range on one successor; with vnodes it spreads across the whole cluster.

A key hashes to a ring position; the next N distinct physical nodes clockwise form its **preference list** (replica set), skipping vnodes of the same machine and, in multi-rack setups, spreading across racks.

```mermaid
flowchart TB
  C[Client] --> LB[Any node = coordinator]
  subgraph Ring [Consistent-hash ring, N=3]
    LB --> N1[Node A owns token range]
    LB --> N2[Node B replica 2]
    LB --> N3[Node C replica 3]
  end
  N1 --- G[Gossip: membership + failure detection]
  N2 --- G
  N3 --- G
  N1 --> S1[(LSM storage engine)]
  N2 --> S2[(LSM storage engine)]
  N3 --> S3[(LSM storage engine)]
```

**Quorum protocol (N/W/R).** With N replicas, a write succeeds after W acks and a read queries R replicas. If **W + R > N**, read and write sets overlap, so a read sees at least one copy of the latest acknowledged write:

| Config (N=3) | W | R | Behavior |
|---|---|---|---|
| Fast writes | 1 | 3 | Write acks after 1 replica; reads must check all 3 |
| Balanced | 2 | 2 | Overlap guaranteed (2+2>3); tolerates 1 node down for both ops |
| Fast reads | 3 | 1 | Read one replica; writes wait for all — poor write availability |
| Sloppy/AP | 1 | 1 | W+R ≤ N: no overlap, stale reads possible; maximum availability |

Worked example with W=2, R=2: a write to key K reaches A and B (acked) but not C. A later read contacts any 2 of {A,B,C} — every 2-subset includes A or B, so the new version is seen; the coordinator picks the causally latest and triggers **read repair** on the stale replica.

**Write path inside one node (LSM tree).** Writes append to a **write-ahead log** (durability), then update an in-memory sorted **memtable**. When the memtable hits a threshold (~64–256 MB) it is flushed to an immutable, sorted **SSTable** on disk. Background **compaction** merges SSTables, discarding overwritten values and expired tombstones. Reads check memtable → row cache → SSTables newest-first, using a **bloom filter** per SSTable (~10 bits/key ⇒ ~1% false positives) to skip files that can't contain the key.

```mermaid
sequenceDiagram
  participant Cl as Client
  participant Co as Coordinator
  participant A as Replica A
  participant B as Replica B
  participant C as Replica C (down)
  participant D as Node D (hinted)
  Cl->>Co: put(k, v, ctx), W=2
  Co->>A: write(k, v, vclock)
  Co->>B: write(k, v, vclock)
  Co->>D: write(k, v) + hint for C
  A->>A: WAL append, memtable insert
  A-->>Co: ack
  B-->>Co: ack
  Co-->>Cl: success (W=2 met)
  Note over D,C: Later: C recovers, D replays hint to C, deletes it
```

**Hinted handoff.** If replica C is unreachable, the coordinator writes to the next healthy node D with a *hint* ("this belongs to C"). D stores it separately and replays it when C returns. This is a **sloppy quorum**: W acks from *reachable* nodes, keeping writes available during partitions — at the cost of momentarily weaker read guarantees.

**Anti-entropy with Merkle trees.** Hints can be lost (D dies too). As a backstop, replicas periodically compare **Merkle trees** — hash trees over their key ranges. Comparing roots costs O(1); on mismatch they descend only into differing branches, so synchronization traffic is proportional to the *divergence*, not the dataset. Cassandra exposes this as `nodetool repair`.

**Gossip + failure detection.** Every second, each node exchanges its membership view (node → heartbeat generation, status, tokens) with a few random peers; state spreads epidemically in O(log n) rounds. Failure detection uses a **phi-accrual detector**: instead of a binary timeout, it computes a suspicion level from the historical distribution of heartbeat inter-arrival times, adapting to network jitter. Membership changes (bootstrap, decommission) propagate the same way — no central coordinator, though real systems often add a tiny seed/config service.

## Deep Dives & Bottlenecks

> **Deep dive:** **Hot partitions.** Consistent hashing balances *key ownership*, not *traffic*. One celebrity key can melt its N replicas while the ring is "balanced." Mitigations: (1) request coalescing and a front-side cache for hot reads; (2) **key salting** — append a random suffix from a small set (`key#0..key#7`) to spread writes across 8 ranges, fanning in on reads; (3) detect skew via per-range request metrics and split hot vnode ranges. Say explicitly that vnodes fix *static* imbalance, not *dynamic* skew.

> **Deep dive:** **Read repair vs. anti-entropy.** Read repair fixes only keys that get read — a cold, stale key stays stale forever. Merkle repair fixes everything but is expensive (it hashes data ranges and competes with compaction for I/O), so it runs on a schedule (e.g. weekly, and always within `gc_grace_seconds`). You need both: read repair for hot data freshness, scheduled repair as the correctness floor. Miss the repair deadline and tombstones can be GC'd on some replicas but not others — deleted data **resurrects**.

> **Pitfall:** **Tombstone accumulation.** Workloads that delete heavily (queues on Cassandra are the classic anti-pattern) build SSTables full of tombstones; a read may scan thousands of tombstones to return zero rows, and latency collapses. Cassandra emits `tombstone_warn_threshold` warnings at 1000 per query. Fix the data model (time-bucketed partitions dropped whole via TTL) rather than tuning GC.

> **Deep dive:** **Cross-DC replication.** Extend the preference list to place replicas per datacenter (e.g. N=3 per DC, `NetworkTopologyStrategy`). Use `LOCAL_QUORUM` so quorum is computed within the local DC — otherwise every write waits on a 100+ ms WAN round trip. Cross-DC convergence is async; a regional failover can therefore lose the last few seconds of un-replicated writes. State that RPO explicitly — pretending cross-DC is synchronous is a classic staff-interview trap.

Other bottlenecks worth naming: **compaction backpressure** (flushes outpacing compaction → too many SSTables → read amplification; throttle writes or add I/O), **large partitions** (multi-GB rows blow up compaction heap), and **coordinator hotspotting** when clients don't distribute requests.

## Trade-offs

| Dimension | Dynamo-style (this design) | Bigtable/HBase-style |
|---|---|---|
| CAP stance | AP: always writable, reconcile later | CP: single owner per range; unavailable during failover |
| Topology | Symmetric peers, gossip, no master | Master + range servers + external consensus (Chubby/ZooKeeper) |
| Consistency | Tunable quorums, eventual by default | Strong per-row (single writer per tablet) |
| Conflict handling | Vector clocks / siblings / LWW | None needed — no concurrent owners |
| Rebalancing | Hash ring, automatic, uniform | Range splits — great for scans, prone to hot ranges |
| Ops burden | Repair scheduling, tombstone hygiene | Master failover, range-server rebalancing |
| Best for | Carts, sessions, user profiles — write-available | Strongly consistent reads, range scans, time series |

Within our own design: **W/R tuning** trades latency and availability against staleness; **vector clocks vs. last-write-wins** trades client complexity against silent lost updates under clock skew (Cassandra chose LWW — simpler, but concurrent writes silently drop one side); **sloppy vs. strict quorum** trades write availability against the strength of the W+R>N overlap guarantee.

> **Pitfall:** Don't claim "W+R>N gives linearizability." It gives read-your-acknowledged-writes overlap in the happy path, but sloppy quorums, hint replay, and concurrent coordinators all break linearizability. If the interviewer asks for true strong consistency, the honest answer is a consensus-based design (Raft per shard, like TiKV/CockroachDB), not quorum tuning.

## Interview Follow-up Questions

1. **Why virtual nodes instead of one token per node?** They smooth load variance across the ring, spread a failed node's range over many peers (parallel re-replication), and let heterogeneous hardware take proportional token counts. Cost: larger membership state and more Merkle trees per node.
2. **What happens if two clients write concurrently with W=2?** Both may ack on overlapping replicas with concurrent vector clocks; the next read returns two siblings and the client merges (e.g. union of cart items) and writes back a descendant clock. Under LWW, one write is silently discarded by timestamp.
3. **How does a new node join without downtime?** It gossips a *joining* state, claims tokens, and streams data for its new ranges from current owners while they continue serving; once streaming completes it flips to *normal* and coordinators include it. Only ~1/N of data moves.
4. **Why is deletion harder than writing?** Removing data locally would let a stale replica "re-introduce" the key during repair. Tombstones make deletion a replicated write that dominates older values, GC'd only after all replicas have surely seen it (`gc_grace_seconds` + mandatory repair cadence).
5. **Where does the WAL fit if memtables are in memory?** Every write appends to a sequential commit log before memtable insert; on crash, replaying the log rebuilds the memtable. Group commit / periodic fsync trades a few ms of durability window for throughput.
6. **How do bloom filters help, and what do they cost?** They answer "definitely absent" per SSTable so reads skip most files, turning a read across 20 SSTables into ~1–2 actual disk seeks. At 10 bits/key, 500 M keys per node costs ~600 MB RAM with ~1% false positives.
7. **A whole rack loses power — what's the sequence of recovery?** Phi-accrual marks nodes down via gossip; coordinators use sloppy quorums + hinted handoff for writes; reads still meet R from surviving replicas (rack-aware placement guarantees replicas span racks). On return: hint replay first, scheduled Merkle repair as the backstop.
8. **When would you refuse this design?** Anything needing multi-key transactions, strict serializability, or heavy range scans: bank ledgers, inventory counters with invariants. Then pick a consensus/CP store and accept unavailability under partition.

## Resources

- [Dynamo: Amazon's Highly Available Key-value Store (SOSP 2007)](https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf) — the primary source; nearly every mechanism in this chapter comes from its Section 4.
- [Cassandra Architecture Documentation](https://cassandra.apache.org/doc/latest/cassandra/architecture/dynamo.html) — how a production system adapted Dynamo (LWW timestamps, vnodes, LOCAL_QUORUM).
- [Bigtable: A Distributed Storage System for Structured Data (OSDI 2006)](https://research.google/pubs/bigtable-a-distributed-storage-system-for-structured-data/) — read alongside Dynamo to internalize the AP-vs-CP contrast in the trade-offs table.
- [The Log-Structured Merge-Tree paper walkthrough — Designing Data-Intensive Applications, Ch. 3 notes](https://dataintensive.net/) — Kleppmann's storage-engine chapter is the clearest LSM/B-tree comparison in print.
- [Amazon's 2022 USENIX ATC paper on DynamoDB](https://www.usenix.org/conference/atc22/presentation/elhemali) — how the design evolved in production: adaptive capacity for hot partitions is directly relevant to the deep dive above.
- [Discord: How Discord Stores Trillions of Messages](https://discord.com/blog/how-discord-stores-trillions-of-messages) — real-world Cassandra pain (hot partitions, tombstones, compaction) and the migration to ScyllaDB.
- [Riak's vector clocks explained](https://riak.com/why-vector-clocks-are-easy/) — the most approachable worked example of sibling creation and reconciliation.
- [The Phi Accrual Failure Detector (Hayashibara et al.)](https://www.semanticscholar.org/paper/The-%CF%86-Accrual-Failure-Detector-Hayashibara-D%C3%A9fago/11ae0e5f1ba49d05d371ea8b1a5f5d5ffec4bbe6) — short paper behind Cassandra/Akka failure detection; worth skimming for the adaptive-timeout idea.
