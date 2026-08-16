---
title: "Rebalancing & Hot Partitions"
description: "Detecting skew, surviving celebrity keys, and moving data between nodes without downtime: salting, splitting, adaptive capacity, and dual-write migrations."
order: 7
status: complete
chapterType: pattern
difficulty: advanced
tags: [rebalancing, hot-partitions, hotspots, resharding, celebrity-problem, data-migration]
companies: [Amazon, Discord, Instagram, Shopify, Stripe]
---

## What & Why

Sharding chapters usually end at "hash the key, distribute the data." In production, two realities immediately break that picture:

1. **Clusters change size.** Adding, removing, and replacing nodes forces data movement — *rebalancing* — and doing it badly either remaps everything (mod-N hashing) or takes the system down.
2. **Load is never uniform.** A perfect hash distributes *keys* evenly but cannot distribute *traffic* evenly, because traffic concentrates on a few keys: one celebrity's profile, one flash-sale SKU, one viral tweet. That's a *hot partition*, and adding more shards does nothing for it — the hot key still lands on exactly one of them.

These are distinct problems sharing a failure signature (one node pinned at 100% while the rest idle) and a toolkit. Staff-level interviews probe both relentlessly: the celebrity problem in every feed design, the flash-sale item in every e-commerce design, and "you just added five nodes — walk me through the data movement" as a standard operational-depth probe. This chapter is the depth behind the [distributed key-value store problem](/courses/system-design/foundational-problems/design-a-distributed-key-value-store/) and builds directly on [consistent hashing](/courses/system-design-patterns/partitioning-and-replication/consistent-hashing/) and [sharding strategies](/courses/system-design-patterns/partitioning-and-replication/sharding-strategies/).

## How It Works

### Detecting skew: key distribution ≠ traffic distribution

The first senior-signal distinction: **key skew** and **traffic skew** are different metrics, and dashboards that show only the first will lie to you.

- **Key (storage) distribution** — how many keys/bytes each partition holds. A good hash makes this nearly uniform; detected with per-partition row counts and disk usage.
- **Traffic distribution** — how many reads/writes each partition serves. This follows a power law in almost every consumer workload: a partition holding 1/100th of the keys can serve 50% of the requests.

A cluster can be perfectly balanced by bytes and catastrophically imbalanced by QPS. Detection therefore needs:

- **Per-partition request metrics** — p99 latency, QPS, and error rate *per partition*, not just per node. A hot partition on an otherwise healthy node hides inside node-level averages.
- **Heavy-hitter (top-k) key sampling** — streaming algorithms like Count-Min Sketch or Space-Saving that answer "which individual keys are hottest right now?" in O(1) memory. DynamoDB exposes exactly this as CloudWatch Contributor Insights ("most accessed keys").
- **Request heatmaps** — partition × time visualizations that make temporal hotspots (everyone writing to `date=2026-08-17`) visually obvious.

> **Pitfall:** Averaging hides hotspots twice: node-level metrics average over the partitions on the node, and time-window averages smooth over spikes. A partition can be throttling at 100% for 30 seconds inside a 5-minute window that looks fine. Alert on per-partition maxima, not means.

### Why partitions get hot

| Cause | Example | Skew type |
| --- | --- | --- |
| **Celebrity keys** | One user with 100M followers; one viral post | Read (fan-out) and write (engagement counters) on a single key |
| **Sequential / monotonic IDs** | Auto-increment PKs, timestamp-prefixed keys, KSUIDs on a range-partitioned store | *All* new writes land on the last partition — 100% write skew by construction |
| **Temporal patterns** | `logs#2026-08-17` partition key; daily leaderboard key | Today's partition is hot, yesterday's is cold; the hotspot moves but never spreads |
| **Semantic clustering** | Tenant ID as shard key with one whale tenant | One customer = one partition's entire capacity |

Sequential IDs on range-partitioned stores (HBase, Bigtable, DynamoDB with a timestamp partition key) are the classic self-inflicted wound: the hash is fine, the *key design* concentrates writes.

### The mitigation ladder

Present mitigations as an escalation ladder — cheapest and most general first, most invasive last. Naming the ladder, then picking a rung with justification, is exactly what a staff-level answer looks like.

**Rung 1 — Fix the shard key.** Before any clever machinery: is the key design causing this? Replace monotonic keys with hashed or reversed keys; add a high-cardinality dimension (`user_id`, not `date`); never shard by a low-cardinality attribute. This eliminates *structural* skew (sequential IDs, temporal keys) entirely, but does nothing for organic celebrity keys.

**Rung 2 — Salting / key splitting.** Split one hot key into N sub-keys: `tweet123` becomes `tweet123#0 … tweet123#15`, spreading writes across 16 partitions. The cost is unavoidable: every read now **scatter-gathers across all N salts** and merges, and per-key ordering is gone. So salt *only* measured-hot keys (tracked in a small config/cache), with N sized per key. This is how you shard a hot counter: 16 sub-counters, increment one at random, sum on read.

**Rung 3 — Request-level absorption.** Don't spread the key — absorb the traffic before it hits the partition: cache the hot key at the app tier or edge (a viral tweet is immutable; cache it everywhere), add read replicas for the hot range, coalesce concurrent identical reads, and use bounded-load consistent hashing to cap any node at (1+ε)× average load. Right rung for *read-hot* keys; wrong for *write-hot* keys — caches don't absorb writes.

**Rung 4 — Dedicated isolation.** Give the whale its own hardware: move the hot tenant/key to a dedicated shard or cluster with its own capacity and throttles, as Shopify effectively does with pod isolation for flash-sale-prone shops. Expensive and manual, but it converts "one customer takes down the platform" into "one customer's pod has a bad day."

> **Interview tip:** When the interviewer says "one tweet gets 10M readers," walk the ladder out loud: "Key design can't fix organic virality; the tweet is immutable so I'd cache it aggressively at the app tier (rung 3); its *like counter* is write-hot, so that gets salted into sub-counters (rung 2); and if a single account is persistently hot — a national election account — it may deserve isolation (rung 4)." Ladder + placement beats naming one trick.

### Rebalancing mechanics

Three schemes dominate real systems:

| Scheme | How it moves data | Used by | Strengths | Weaknesses |
| --- | --- | --- | --- | --- |
| **Fixed partition count** | Create many more partitions than nodes up front (e.g., 1,024 for 10 nodes); rebalancing moves *whole partitions* between nodes; key→partition mapping never changes | Kafka, Elasticsearch, Riak, Couchbase | Simple, predictable; movement is whole-partition file copies; no key remapping | Partition count fixed at creation — too few caps future scale, too many adds per-partition overhead; Kafka repartitioning is famously painful |
| **Dynamic splitting** | Partitions split when they exceed a size/load threshold and merge when small; splits assigned to other nodes | HBase, Bigtable, CockroachDB (ranges), MongoDB chunks, TiKV | Adapts to data and load automatically; CockroachDB also does *load-based* splitting for hot ranges | Split thresholds lag traffic spikes; a brand-new table starts as one partition (pre-splitting needed); risk of split/merge oscillation |
| **Consistent-hash movement** | Adding a node claims token ranges from neighbors; only ~1/N of keys move | Cassandra/ScyllaDB (vnodes), Dynamo, Riak Core | Minimal movement on topology change; vnodes spread the load of a joining node across many peers | Range scans awkward; balance quality depends on vnode count; token management complexity |

The universal principle: **more partitions than nodes**. Rebalancing then never re-hashes keys — it only reassigns partition→node ownership, which is a metadata update plus a bulk copy.

> **Deep dive:** Rebalancing competes with production traffic for the *same* disk I/O and network bandwidth. Every real system throttles it (Cassandra `stream_throughput_outbound`, Elasticsearch recovery throttles), which creates a dial between "rebalance finishes in hours" and "p99 doubles for days." Under-throttled rebalancing has caused real outages; over-throttled rebalancing leaves you unbalanced through the next traffic spike. Saying this trade-off unprompted is a strong operational-maturity signal.

### Live migration without downtime

Resharding a live database — the "we grew 10× and must go from 4 shards to 16" scenario — follows a phased choreography. This is the same shape as Stripe's documented online migrations and every "double-write" playbook:

```mermaid
sequenceDiagram
    participant App
    participant Old as Old shard
    participant New as New shard
    Note over App,New: Phase 1 — Bulk copy
    Old->>New: Snapshot copy (throttled), writes continue to Old
    Note over App,New: Phase 2 — Dual write + catch-up
    App->>Old: write (source of truth)
    App->>New: write (async mirror)
    Old-->>New: CDC/log tail replays the copy-window delta
    Note over App,New: Phase 3 — Verify + shadow read
    App->>Old: read (served)
    App->>New: shadow read (compared, diffs logged)
    Note over App,New: Phase 4 — Cutover
    App->>New: reads then writes flip (feature flag), Old kept as rollback
```

1. **Bulk copy** a snapshot while writes continue against the old shard.
2. **Dual-write**: application writes go to both; a change-data-capture (CDC) or log-tail process replays everything written during the copy window until the new shard has caught up.
3. **Verify**: checksums/row-count comparisons, then **shadow reads** — serve from old, read new in parallel, log any mismatch. Cut over only at zero diffs.
4. **Cutover** behind a feature flag — reads first, then writes — keeping the old shard live for instant rollback. Decommission days later.

The subtle hazards live in phase 2: dual-writes are not atomic (one side can fail — you need idempotent, retryable writes and reconciliation), and concurrent write + backfill on the same key can race (resolve with per-key versioning or "backfill never overwrites newer data"). Vitess and Citus productize this whole flow as managed resharding.

### War stories worth citing

- **DynamoDB adaptive capacity.** Originally a table's throughput was divided evenly across partitions, so a hot key throttled at 1/Nth of provisioned capacity while the table sat idle. Adaptive capacity (now instant) lets a hot partition borrow unused throughput from cold ones, and DynamoDB will even *split* a partition by key range to isolate a hot key. It raises the ceiling — but per-partition hard caps (~3,000 RCU / 1,000 WCU) remain, so a truly hot single key still needs the ladder above.
- **Kinesis / Kafka.** A Kinesis shard has hard limits (1 MB/s in, 2 MB/s out); a skewed partition key throttles one shard while its siblings idle. The fix is a higher-cardinality or salted partition key plus shard splitting on the hot range.
- **Discord's hot-partition Cassandra pain.** Huge Discord servers created hot partitions where one hot partition dragged down every request on that node and read pressure caused cascading GC pauses. Their fix combined a request-coalescing data service in front of the store with a migration to ScyllaDB — a real-world composite of rungs 3 and 4.

## Variations & Alternatives

- **Bounded-load consistent hashing** (Google/Vimeo): classic consistent hashing plus a hard cap — no node accepts more than (1+ε)× the average load; overflow spills to the next node on the ring. Turns "hope the hash is fair" into a guarantee, for stateless or cache tiers where a key can legally live in two places briefly.
- **Load-based (not just size-based) splitting**: CockroachDB splits ranges on sustained QPS, not only on byte size — directly targeting traffic skew rather than key skew.
- **Write-sharded counters + async aggregation**: instead of salting reads across sub-keys forever, periodically roll sub-counter values into a materialized total so reads stay O(1).
- **Hot-key caches with lease/coalescing semantics**: Facebook's memcache "leases" prevent the thundering herd that otherwise follows a hot key's cache eviction — the failure mode that turns a hot partition into an outage.
- **Do nothing (accept skew)**: for small clusters or workloads with mild skew, the operational cost of any mitigation can exceed the cost of overprovisioning one node. Saying "I'd measure first; mitigation has a complexity budget" is a legitimate senior answer.

## Where It Shows Up in Interviews

- **The celebrity problem** — feed design ("Justin Bieber posts"), chat design (a 500k-member channel), live video (one stream, 10M viewers). The interviewer wants the ladder, not a single trick.
- **Flash sale / hot SKU** — one item's inventory row takes every write. Combines hot-partition thinking with inventory correctness (you *can't* just salt a decrementing stock counter without oversell logic).
- **"You add 5 nodes — what happens?"** — an operational probe. The expected answer covers which scheme (fixed partitions vs vnodes), how much data moves (~1/N), throttling vs time-to-balance, and consistency during movement.
- **Choosing partition counts up front** — Kafka topic partition counts, Cassandra vnode counts: over-provision partitions because splitting later is expensive, but each partition carries overhead.
- **The key-value store deep dive** — in [Design a Distributed Key-Value Store](/courses/system-design/foundational-problems/design-a-distributed-key-value-store/), hot partitions and rebalancing *are* the "Deep Dives & Bottlenecks" section.

## Trade-offs & Failure Modes

- **Rebalance throttling vs exposure window.** Slow rebalancing protects latency but leaves the cluster unbalanced (and under-replicated after a node loss) for longer. There's no free setting; state the dial.
- **Salting trades write throughput for read cost and ordering.** N salts = N× read fan-out and no single ordered stream per key. Salting *everything* pre-emptively is a classic over-engineering trap — salt measured-hot keys only.
- **Caching absorbs reads, not writes** — and introduces the thundering-herd failure on eviction/expiry of a hot key. Pair hot-key caches with request coalescing or leases.
- **Split thresholds lag spikes.** Dynamic splitting reacts in minutes; a flash sale peaks in seconds. Pre-split known-hot events; don't rely on auto-splitting for planned spikes.
- **Split/merge oscillation.** Bursty load near a threshold causes churn — real systems add hysteresis (split high, merge much lower) and merge delays.
- **Dual-write drift.** During live migration, non-atomic dual writes silently diverge without verification. Shadow-read comparison before cutover is what makes the migration safe, not the dual-write itself.
- **Adaptive capacity is a ceiling-raiser, not a cure.** DynamoDB can isolate a hot key onto its own partition, but per-partition hard limits remain; a key hotter than one partition's max still requires application-level salting or caching.

> **Pitfall:** "We'll just add more shards" is the canonical wrong answer to a hot key. Resharding changes the denominator; a hot key is a numerator problem — it still hashes to exactly one partition no matter how many exist.

## Interview Follow-up Questions

**1. One tweet is being read by 10M users. Walk me through your response.**
The tweet body is immutable, so cache it at the app tier/CDN with request coalescing — reads never reach the partition. The mutable pieces (like/retweet counters) are write-hot: salt them into N sub-counters, increment one at random, and serve a periodically-aggregated total. Different sub-problems, different rungs of the ladder.

**2. How do you migrate a hot shard to a bigger node with zero downtime?**
Bulk-copy a snapshot while serving from the old node, dual-write (or CDC-tail) to catch up the delta, verify with checksums plus shadow reads, then flip reads and writes behind a flag with the old node retained for rollback. The critical safety mechanism is verification before cutover, because dual writes are not atomic.

**3. Why do systems create far more partitions than nodes?**
So rebalancing never re-hashes keys: adding a node just reassigns whole partitions, a metadata change plus a bulk copy of ~1/N of the data. With partitions == nodes, any topology change would force re-partitioning the keyspace itself.

**4. Your dashboard shows perfectly even data distribution but one node is at 100% CPU. What's happening?**
Storage balance ≠ traffic balance: a partition with an average share of keys can hold a hot key serving a majority of QPS. Diagnose with per-partition request metrics and top-k key sampling (Count-Min Sketch / Contributor Insights), not byte counts.

**5. Why not salt every key defensively from day one?**
Salting multiplies every read into an N-way scatter-gather and destroys per-key ordering — you'd pay that tax on 100% of keys to protect the 0.01% that are hot. Salt reactively, driven by heavy-hitter detection, with per-key salt factors.

**6. A flash sale starts in 60 seconds. Auto-splitting won't react in time — what do you do?**
Pre-warm: pre-split the hot item's range, pre-scale caches, and front the inventory row with a queue or token-bucket admission control so the write rate to the row is bounded. Planned spikes are handled by preparation, not by reactive mechanisms.

**7. During dual-write migration, a write succeeds on the old shard and fails on the new one. Now what?**
Accept that dual writes diverge and design for it: writes are idempotent with per-key versions, a reconciliation job (or the CDC tail) repairs the new shard, and cutover is gated on shadow-read diff counts hitting zero. Never treat the mirror write as transactional with the primary write.

**8. Kafka: 6 partitions on a topic, one partition gets 80% of traffic. Fix it?**
The partition key has low cardinality or one hot value. Re-key with a higher-cardinality composite (or salt the hot key), accepting that per-original-key ordering weakens; adding partitions alone won't help because the hot key still maps to one partition — and Kafka repartitioning also breaks existing key→partition ordering guarantees.

## Resources

- [Designing Data-Intensive Applications, Ch. 6 "Partitioning" — Kleppmann](https://dataintensive.net/) — the canonical treatment of skew, fixed vs dynamic partitioning, and rebalancing strategies; the vocabulary interviewers expect comes from here.
- [How Discord Stores Trillions of Messages](https://discord.com/blog/how-discord-stores-trillions-of-messages) — the definitive hot-partition war story: request coalescing, a data-service layer, and the Cassandra→ScyllaDB migration, with real failure symptoms.
- [AWS: Choosing the Right DynamoDB Partition Key](https://aws.amazon.com/blogs/database/choosing-the-right-dynamodb-partition-key/) — concrete key-design guidance plus write-sharding (salting) patterns straight from the source.
- [DynamoDB adaptive capacity documentation](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/bp-partition-key-design.html) — how a managed system detects and isolates hot partitions automatically, and where the per-partition hard limits still bite.
- [Consistent Hashing with Bounded Loads — Google Research blog](https://research.google/blog/consistent-hashing-with-bounded-loads/) — the algorithm behind load-capped hashing, with Vimeo's production results; a great "advanced variant" to name-drop.
- [Stripe: Online migrations at scale](https://stripe.com/blog/online-migrations) — the dual-write / shadow-read / cutover playbook from a company that bets revenue on it.
- [CockroachDB: Load-based splitting docs](https://www.cockroachlabs.com/docs/stable/load-based-splitting) — dynamic splitting driven by QPS rather than size, the state of the art in automatic hotspot response.
- [Scaling Memcache at Facebook (NSDI '13)](https://www.usenix.org/system/files/conference/nsdi13/nsdi13-final170_update.pdf) — leases and request coalescing: the mechanics of absorbing hot-key reads without thundering herds.
