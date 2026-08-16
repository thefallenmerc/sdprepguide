---
title: "Sharding Strategies: Range, Hash, Directory"
description: "Range vs hash vs directory-based sharding, choosing the shard key, secondary indexes and cross-shard queries on partitioned stores, and how to reshard live."
order: 1
status: complete
chapterType: pattern
difficulty: intermediate
tags: [sharding, partitioning, shard-key, secondary-indexes, resharding, scalability]
companies: [Meta, MongoDB, Shopify, Notion, Figma, Google]
---

## What & Why

A single node runs out of three things, usually in this order: **working set** (hot data no longer fits in RAM, cache hit rate collapses), **write throughput** (one primary absorbs only so many writes/sec — replicas don't help writes), and **storage** (a 10 TB table makes every migration and backup an incident). When you hit these walls, you split the data itself across nodes: **sharding** (horizontal partitioning).

Every sharding scheme answers one question: *given a key, which shard owns it?* There are exactly three families of answers:

1. **Range sharding** — sort the key space, assign contiguous ranges to shards.
2. **Hash sharding** — hash the key, assign hash-space regions to shards.
3. **Directory-based sharding** — a lookup service stores an explicit key → shard mapping.

Everything in production (Vitess, MongoDB, HBase, Cassandra, Spanner, DynamoDB) is one of these three or a hybrid. The scheme matters, but the **shard key** matters more: it permanently fixes which queries are cheap (single-shard) and which are expensive (scatter-gather), and whether load spreads evenly or piles onto one hot shard.

> **Interview tip:** When asked "how would you shard this?", answer in three parts, in order: (1) the shard key and why it matches the dominant query pattern, (2) the distribution argument — why this key won't produce hotspots, (3) the resharding story — what happens when you need more shards. Most candidates only give part 1.

## How It Works

### Range sharding

Keys are kept in sorted order and the key space is cut into contiguous ranges: `[a, "frog")` on shard 1, `["frog", "penguin")` on shard 2, and so on. A small metadata layer (HBase's META table, CockroachDB's range descriptors, MongoDB's config servers for ranged sharding) maps range boundaries to shards.

```mermaid
flowchart LR
  C[Client] --> R{Router\nrange map}
  R -->|"user_id in [A, G)"| S1[(Shard 1\nA–F)]
  R -->|"user_id in [G, N)"| S2[(Shard 2\nG–M)]
  R -->|"user_id in [N, Z]"| S3[(Shard 3\nN–Z)]
```

- **Strength:** range scans are efficient — `WHERE ts BETWEEN x AND y` hits one or two shards. This is why HBase, Bigtable, and CockroachDB choose ranges: scans and ordered iteration are first-class.
- **Rebalancing:** ranges split when they grow hot or large, and merge when cold — fine-grained and incremental. CockroachDB splits ranges at ~512 MB automatically.
- **Weakness:** monotonic keys (timestamps, auto-increment IDs) send **every insert to the last range** — the classic hot-tail problem. Bigtable's docs warn against timestamp-prefixed row keys for exactly this reason.

### Hash sharding

Apply a hash function to the key and use the hash to pick a shard — either `hash(key) mod N` (naive, painful to grow — see the [consistent hashing chapter](/courses/system-design-patterns/partitioning-and-replication/consistent-hashing/)) or by assigning hash ranges/tokens to nodes (Cassandra, DynamoDB).

```mermaid
flowchart LR
  C[Client] --> H["hash(user_id)"]
  H -->|"0x00–0x55"| S1[(Shard 1)]
  H -->|"0x56–0xAA"| S2[(Shard 2)]
  H -->|"0xAB–0xFF"| S3[(Shard 3)]
```

- **Strength:** uniform key distribution for free — even monotonic keys spread evenly, because the hash destroys ordering.
- **Weakness:** destroying ordering is the point *and* the price. Range queries become scatter-gather across all shards. Cassandra's partitioner hashes the partition key but keeps **clustering columns sorted within a partition** — the standard hybrid: hash across shards, range within a shard.
- **Note:** uniform *keys* are not uniform *load*. If one key (a celebrity user) takes 100x traffic, hashing puts all of it on one shard regardless.

### Directory-based sharding

A lookup service owns an explicit mapping — per key, per tenant, or per bucket — and routers consult it. Vitess's topology service, YouTube-era sharded MySQL, and Slack's metadata service (mapping teams to shards) work this way. Notion's Postgres sharding is a hybrid: `hash(workspace_id)` picks one of 480 logical schemas, and a directory maps schemas onto physical machines, so moving one is a config change.

- **Strength:** total flexibility. You can move one hot tenant to a dedicated shard, place EU tenants on EU hardware, or migrate keys one at a time — none of which pure range or hash allows.
- **Weakness:** the directory is an extra network hop on every request and a single point of failure. In practice it's aggressively cached in the router tier and backed by a consensus store (etcd/ZooKeeper) — see [ZooKeeper and etcd](/courses/system-design-patterns/consensus-and-coordination/zookeeper-and-etcd/).

### Comparison

| Dimension | Range | Hash | Directory |
|---|---|---|---|
| Point lookup | 1 shard (via range map) | 1 shard (compute hash) | 1 shard (+ lookup hop, cached) |
| Range scan | Excellent — few shards | Scatter-gather all shards | Depends on mapping design |
| Hotspots | Hot tails on monotonic keys | Uniform keys, but hot single keys remain | Avoidable — move hot entries manually |
| Rebalancing | Split/merge ranges incrementally | mod-N: terrible; token-based: good | Trivial — update mapping, move data |
| Metadata | Range boundaries (small) | Almost none (hash fn + N or token map) | Full mapping (largest, must be HA) |
| Used by | HBase, Bigtable, CockroachDB, Spanner | Cassandra, DynamoDB, Redis Cluster | Vitess, Slack, Notion (hybrid), Citus w/ tenant isolation |

### Choosing the shard key — the decision that outlives you

The shard key should satisfy three properties, in priority order:

1. **High cardinality and even load distribution** — many distinct values, none dominating.
2. **Aligned with the dominant access pattern** — the queries you run 99% of the time should touch one shard.
3. **Present in every hot query** — if a query lacks the shard key, it's scatter-gather.

Worked examples:

| Workload | Bad key | Why it fails | Good key | Why it works |
|---|---|---|---|---|
| Twitter-like feed | `tweet_id` (snowflake, time-ordered) with range sharding | All inserts hit the newest range; a user's timeline scatters across all shards | `user_id` (hashed) | A user's tweets colocate; timeline read is single-shard. Celebrity hotspots handled separately (cache, split accounts) |
| Multi-tenant SaaS (Slack, Notion) | `message_id` / `block_id` | A tenant's data smears across every shard; per-tenant queries scatter-gather; can't isolate or move a tenant | `tenant_id` / `workspace_id` | All tenant queries are single-shard; a whale tenant can be moved to its own shard (directory) |
| IoT metrics | `timestamp` with range sharding | Every write lands on the tail shard — one node takes 100% of insert load | `(device_id, timestamp)` compound | Hash on `device_id` spreads writes; range on `timestamp` within a device keeps time scans cheap |
| Chat app | `user_id` | A conversation's messages live on two different shards (sender's and recipient's) — every conversation read is two-shard | `conversation_id` | The unit of reading is the conversation; all its messages colocate |
| Ride-hailing trips | `city_id` | ~10 mega-cities dominate — Mumbai's shard melts while smaller cities' shards idle | `trip_id` (hashed), geo-index separately | Uniform write spread; geospatial queries served by a separate index (see [geohashing](/courses/system-design-patterns/probabilistic-structures/geohashing-and-quadtrees/)) |

> **Pitfall:** Low-cardinality keys are unfixable. If you shard by `country` and 60% of users are in India, no rebalancing algorithm can help — the *unit of placement* is too coarse. Cardinality must be several orders of magnitude larger than your shard count.

> **Deep dive:** Instagram's ID scheme bakes the shard into the identifier: 41 bits of timestamp, **13 bits of logical shard ID** (derived from `user_id`), 10 bits of per-shard sequence. Given any photo ID, the router extracts the shard with bit arithmetic — no directory lookup — while keeping IDs roughly time-sortable. This is the pattern behind the [unique ID generator problem](/courses/system-design/foundational-problems/design-a-unique-id-generator/).

### Secondary indexes on sharded stores

Sharding gives you fast lookup by the shard key — and breaks every other index. Two designs exist:

- **Local (document-partitioned) indexes:** each shard indexes only its own data. Writes stay single-shard (index and row update together), but a query by the indexed field fans out to **every shard**. MongoDB non-shard-key queries and Cassandra's secondary indexes work this way. Fine for rare queries; disastrous as a hot path at high shard counts (tail latency is the max over N shards — see [latency numbers](/courses/system-design-patterns/distributed-fundamentals/latency-numbers/)).
- **Global (term-partitioned) indexes:** the index is itself sharded — by the indexed value — so a query hits exactly one index shard. But a single row write now updates the data shard *and* a different index shard: pay for a distributed transaction, or accept **asynchronous, eventually-consistent indexes**. DynamoDB's GSIs choose async — reads can lag the base table, and GSIs throttle independently.

| | Local index | Global index |
|---|---|---|
| Write path | Single shard, atomic with row | Two shards; async or distributed txn |
| Read by indexed field | Scatter-gather all shards | Single index shard |
| Consistency | Index always consistent with local data | Typically eventually consistent |
| Example | MongoDB, Cassandra 2i | DynamoDB GSI, Yahoo PNUTS |

### Cross-shard queries and transactions

- **Scatter-gather queries:** router fans out, merges, re-sorts, applies LIMIT. Latency is the slowest shard; cost is N× the single-shard query. Aggregations can push partial results down and combine — Citus and Vitess both do this.
- **Cross-shard joins:** generally avoided. Standard tricks: **denormalize** so the join is precomputed, **broadcast/reference tables** (replicate small dimension tables to every shard), or move the join into an OLAP system fed by [CDC](/courses/system-design-patterns/messaging-and-eda/change-data-capture/).
- **Cross-shard transactions:** either two-phase commit at the storage layer (Spanner, CockroachDB — with the coordinator-failure and latency costs covered in [2PC/3PC](/courses/system-design-patterns/consensus-and-coordination/two-phase-and-three-phase-commit/)), or application-level [sagas](/courses/system-design-patterns/consensus-and-coordination/saga-pattern/) with compensation. The interview-safe answer: **choose a shard key so the transactions you actually need are single-shard** (entity groups — an order lives with its line items), and treat cross-shard atomicity as a rare, explicitly-handled case.

### Resharding

You will outgrow your initial shard count; plan the mechanism on day one.

- **Logical over-provisioning:** create far more logical shards than physical nodes (Notion: 480 schemas on ~32 hosts; Redis Cluster's 16,384 hash slots). Resharding becomes "move whole logical shards," never "re-hash keys."
- **Split-based:** halve a shard's range or hash space (MongoDB chunk splits, Vitess VReplication, HBase region splits). Doubling-only schemes (2 → 4 → 8) keep splits clean.
- **Live migration choreography:** the part interviewers probe — (1) bulk-copy the moving range while writes continue, (2) tail the source's replication log to apply deltas, (3) when lag ≈ 0, briefly block writes to that range, drain, flip the routing map, unblock. Downtime is per-range and sub-second. Vitess and Notion both follow this shape.

Full treatment — including hot-partition rescue tactics — in [rebalancing and hot partitions](/courses/system-design-patterns/partitioning-and-replication/rebalancing-and-hot-partitions/).

## Variations & Alternatives

- **Compound / hierarchical keys:** `(tenant_id, entity_id)` — shard by the prefix for locality, use the full key for uniqueness. DynamoDB's partition key + sort key is this pattern productized.
- **Entity groups:** co-locate rows that transact together (Google Megastore's entity groups, Spanner's interleaved tables) so transactions stay single-shard by construction.
- **Geo/zone sharding:** shard boundary = legal or latency boundary. EU user data on EU shards (GDPR residency); MongoDB zone sharding pins ranges to region-tagged shards.
- **Vertical partitioning first:** move `users` and `orders` to *separate databases* before splitting either horizontally — operationally simpler and often buys years.
- **Don't shard at all:** a single modern Postgres with NVMe and read replicas handles multiple TB and ~50k+ writes/sec. Saying "at this scale I wouldn't shard yet — cross-shard costs are permanent" is a strong senior signal.

## Where It Shows Up in Interviews

- **Every HLD at scale.** The moment you say "one Postgres won't hold 500 TB," the next question is "how do you split it?" Use the three-part answer: key, distribution, resharding.
- **[Design a distributed key-value store](/courses/system-design/foundational-problems/design-a-distributed-key-value-store/)** — partitioning is the first pillar; this chapter plus [consistent hashing](/courses/system-design-patterns/partitioning-and-replication/consistent-hashing/) is the expected content.
- **Hot-tenant / celebrity problems:** the interviewer makes one key 100x hot and watches for a rescue plan (dedicated shard via directory, key salting, cache-front).
- **The cross-shard trap:** you shard a marketplace by `buyer_id`; the interviewer asks for "all orders for a seller." If you don't reach for a global index or CDC-fed view, you've missed it.
- **ID design questions** — the Instagram/Snowflake shard-aware ID layout is a recurring sub-question.

## Trade-offs & Failure Modes

- **Range + monotonic key = hot tail.** Timestamps or sequential IDs as the leading range key send 100% of inserts to one shard. Fixes: hash the leading component, salt with a bucket prefix, or switch to hash sharding.
- **Hash + hot key = unfixable by hashing.** Hashing balances *keys*, not *load* — a viral key still lands on one shard. Fixes: cache in front, split the key (`key#1..key#N` write sharding with read-time merge, the DynamoDB pattern), or isolate via directory.
- **Scatter-gather tail latency:** at 100-shard fan-out, a per-shard 1% slow rate means ~63% of queries hit at least one slow shard. Keep hot queries single-shard.
- **Shard-key immutability:** changing a row's shard-key value is a delete + reinsert on another shard. A mutable field (e.g., `country` of a user who moves) as the shard key is a long-term trap.
- **Directory outage = total outage:** if routers can't resolve keys, everything fails. Mitigate with router-side caching, TTLs that fail open to the last-known map, and a consensus-backed store.
- **Operational blast radius:** every migration, backup, and upgrade is now × N shards; schema changes need fleet-wide orchestration (gh-ost/Vitess).

> **Pitfall:** "We'll just add a shard and rebalance" is not a plan if you used `mod N` — adding one node remaps ~(N−1)/N of all keys. The failure math is worked in the [consistent hashing chapter](/courses/system-design-patterns/partitioning-and-replication/consistent-hashing/); the fix is tokens/vnodes or logical-shard over-provisioning.

## Interview Follow-up Questions

**1. Pick a shard key for a chat application and defend it.**
`conversation_id`, hashed — the read unit is "load this conversation's recent messages," which becomes single-shard, and writes spread across conversations. Sharding by `user_id` would split every conversation across two shards; a per-user inbox (conversation list) is maintained as a separate small table or fan-out on write.

**2. One tenant becomes 100x larger than the rest — what do you do?**
Short term: dedicated cache and rate limits to protect co-tenants. Structurally: directory-based placement lets me move that tenant to its own shard with a live migration — copy, tail the replication log, flip the mapping. This is why multi-tenant systems favor tenant-id sharding with a directory (Slack's model) over pure hashing.

**3. How do you reshard from 4 to 8 shards with no downtime?**
Split each shard's key range in half. Per range: bulk-copy to the new shard while serving traffic, stream deltas via the replication log until lag is near zero, then take a sub-second write pause on that range, drain, atomically update the routing map, and resume. Vitess's VReplication workflow is the canonical implementation.

**4. You sharded orders by `buyer_id`; product asks for a seller dashboard. Options?**
(a) Scatter-gather across all shards — fine for a rare admin query, unacceptable as a hot path; (b) a global secondary index sharded by `seller_id`, updated async — the DynamoDB GSI approach, accepting eventual consistency; (c) CDC into a separate read model (CQRS) for the dashboard. For an analytics-flavored dashboard, (c) is usually right.

**5. Why not just use `hash(key) mod N`?**
Because changing N remaps almost every key: moving from N to N+1 nodes relocates N/(N+1) of the data — a cluster-wide reshuffle and, for a cache tier, a hit-rate collapse. Consistent hashing or fixed logical shards (hash into 16k slots, map slots to nodes) bounds movement to ~1/N.

**6. When are local secondary indexes acceptable despite scatter-gather?**
When the query is low-QPS relative to writes, when shard count is modest (fan-out to 8 shards ≠ 800), or when the query naturally includes the shard key anyway. Write-heavy workloads prefer local indexes because the index update stays atomic and single-shard.

**7. How does Spanner get transactions across shards when everyone else avoids them?**
Spanner runs 2PC on top of Paxos-replicated shard groups, so participants and the coordinator survive individual node failures, and uses TrueTime for consistent commit timestamps. The cost is commit latency (cross-region round trips) — which is why even Spanner schemas use interleaved tables to keep most transactions inside one shard group.

**8. Would you shard a 2 TB Postgres doing 5k writes/sec?**
No — that's within one well-provisioned primary's capacity. I'd use read replicas, connection pooling, and table partitioning first, then vertical/functional splits. I'd design the shard key *now* but defer executing until write throughput or working set demands it.

## Resources

- **[Designing Data-Intensive Applications, ch. 6 (Partitioning)](https://dataintensive.net/)** — Kleppmann's treatment of partitioning, secondary indexes (document vs term), and rebalancing; the mental model this chapter is built on.
- **[Notion: Sharding Postgres at Notion](https://www.notion.so/blog/sharding-postgres-at-notion)** — the best real-world write-up of the logical-shards-on-physical-hosts pattern (480 schemas), key choice (`workspace_id`), and live cutover.
- **[Vitess: Resharding documentation](https://vitess.io/docs/user-guides/configuration-advanced/resharding/)** — how the system that sharded YouTube's MySQL does live range splits with VReplication; read for the migration choreography.
- **[Instagram: Sharding & IDs at Instagram](https://instagram-engineering.com/sharding-ids-at-instagram-1cf5a71e5a5c)** — the shard-aware 64-bit ID layout that interviewers expect you to reproduce.
- **[MongoDB: Choose a Shard Key](https://www.mongodb.com/docs/manual/core/sharding-choose-a-shard-key/)** — concise official checklist for cardinality, frequency, and monotonicity; good vocabulary for interviews.
- **[Slack: Scaling Datastores at Slack with Vitess](https://slack.engineering/scaling-datastores-at-slack-with-vitess/)** — migrating from workspace-sharded MySQL to Vitess; honest about the pain of tenant-based sharding at whale-tenant scale.
- **[Figma: How Figma's databases team lived to tell the scale](https://www.figma.com/blog/how-figmas-databases-team-lived-to-tell-the-scale/)** — horizontal sharding of Postgres with "colos" (colocated tables) to preserve single-shard transactions; a modern case study of everything in this chapter.
