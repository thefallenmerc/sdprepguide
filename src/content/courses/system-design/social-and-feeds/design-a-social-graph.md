---
title: "Design a Social Graph Service"
description: "Storing and querying a trillion edges: forward+reverse adjacency, TAO-style read-through caching, supernodes, mutual friends, and why min-cut partitioning fails."
order: 4
status: complete
chapterType: problem
difficulty: advanced
tags: [graph, partitioning, caching, tao, consistency]
companies: [Meta, LinkedIn, Twitter, Atlassian]
---

## Problem Statement

Design the follow/friend system as a **company-wide service**: one API that answers "does A follow B?", "who follows B?", "how many followers?", and "who do A and B both know?" for every product surface — feed fan-out, profile pages, privacy checks, recommendations. In [Design a News Feed](/courses/system-design/social-and-feeds/design-a-news-feed/) and [Design Twitter](/courses/system-design/social-and-feeds/design-twitter/) the graph is a supporting actor; here it's the whole problem, and the depth expected is different: data layout on disk, the cache hierarchy, the supernode problem, and the uncomfortable truth about partitioning power-law graphs.

The reference architecture is Meta's **TAO** (The Associations and Objects), and interviewers at Meta-adjacent companies often expect you to reinvent its shape: a read-optimized, cache-through store over sharded MySQL that deliberately serves a *restricted* query set at millions of QPS — not a general graph database.

> **Interview tip:** Open by constraining the query model: "I'll support point edge checks, paginated neighbor lists, counts, and limited two-hop — not arbitrary traversals. That restriction is what makes millions of QPS possible." Rejecting generality is the design.

## Functional Requirements

- **Edge CRUD**: create/delete edge `(source, type, target)` — types like `follows`, `friend` (symmetric), `blocks`, `member-of`.
- **Point query**: does edge (A, follows, B) exist? (The single hottest operation — every privacy check is one.)
- **Neighbor list**: paginated, recency-ordered targets of (A, follows, ·) and the reverse (·, follows, B).
- **Degree count**: follower/following counts without scanning the list.
- **Two-hop, bounded**: mutual friends / friends-of-friends as *input to* recommendations — bounded and rate-limited, not free-form traversal.
- Explicitly excluded: arbitrary-depth traversals, shortest paths, offline graph analytics (those run on snapshots in a batch system, not this service).

## Non-Functional Requirements

- **Read-dominated**: ~500:1 read:write; point checks dominate.
- **Latency**: edge check p99 < 10 ms (it sits inline in every feed/profile/privacy path); neighbor page p99 < 50 ms.
- **Throughput**: tens of millions of reads/s company-wide.
- **Consistency**: read-your-writes for the actor (I unfollow → I immediately see "Follow" button); cross-user eventual (seconds) is fine — **except** `blocks`, which must take effect fast and never resurrect.
- **Availability**: survives cache-node and region failure; stale-but-served beats down.

## Capacity Estimation

**Edge count and storage:**

- 2 B users × average out-degree 500 → **1 T logical edges**.
- Materialize **both directions** (forward `following`, reverse `followers`) → 2 T rows.
- Row ≈ 8 B id1 + 2 B type + 8 B id2 + 4 B time + ~28 B index/row overhead ≈ 50 B → 2 T × 50 B = **100 TB raw**, ×3 MySQL replication ≈ **300 TB** — a few hundred DB shards at 1–2 TB of hot data each.

**Read QPS and cache sizing:**

- Assume 20 M edge reads/s peak company-wide: ~70 % point checks, ~25 % neighbor pages, ~5 % counts.
- Serving 20 M QPS from MySQL is a non-starter (~5–10 k QPS/shard sensibly → would need 2,000+ shards for reads alone); target **≥ 99 % cache hit rate** so storage sees ≤ 200 k QPS — now ~300 shards suffice.
- Cache working set: weekly-active 800 M users' forward lists; average list = 500 edges × ~16 B cached (id + time) ≈ 8 KB → 800 M × 8 KB ≈ **6.4 TB** for forward lists; reverse lists are cached only for *non-celebrity* accounts plus paginated head segments of large ones — budget ~2× → **~15–20 TB of cache RAM**, i.e. a few hundred cache nodes across tiers. Counts are tiny (8 B per (user, type)) and always cached.

**Write QPS:** follows/unfollows ~50 k/s peak — trivial next to reads; each write touches 2 rows (both directions) + 2 counts + cache invalidations.

## API Design

The TAO shape — objects and typed associations, with a deliberately closed set of operations:

```
obj_get(id) / obj_add / obj_update / obj_delete          # nodes (users, pages, posts)

assoc_add(id1, atype, id2, time, data)                   # follow: (A, FOLLOWS, B)
assoc_delete(id1, atype, id2)
assoc_get(id1, atype, [id2, ...])                        # point check(s) — batched
assoc_range(id1, atype, pos, limit)                      # neighbor page, newest-first
assoc_time_range(id1, atype, high, low, limit)           # time-cursored pagination
assoc_count(id1, atype)                                  # O(1) maintained counter
```

Product API mapped on top:

```
POST   /v1/follows/{target}      → assoc_add(me, FOLLOWS, t) + assoc_add(t, FOLLOWED_BY, me)
DELETE /v1/follows/{target}
GET    /v1/users/{id}/followers?cursor=&limit=50
GET    /v1/users/{id}/following?cursor=&limit=50
GET    /v1/users/{id}/counts
GET    /v1/users/{a}/mutuals/{b}?limit=20
```

There is deliberately **no `traverse(depth=n)`**: every call touches a bounded number of shards with a bounded result size, which is what makes p99 defensible. Symmetric types (friend) and inverse types (FOLLOWS/FOLLOWED_BY) are written as two association rows by the service, not by clients.

## Data Model

Edges live in **sharded MySQL** (TAO's choice — durable, well-understood, secondary indexes) as association rows:

```
assocs:  (id1, atype, id2)  PK
         time        -- for recency-ordered assoc_range
         data        -- small blob (e.g., close-friend flag)
         index (id1, atype, time DESC, id2)   -- the pagination index

counts:  (id1, atype) PK → count               -- maintained transactionally with writes

objects: id PK → otype, data                   -- node metadata
```

**Adjacency-list layout, sharded by `id1`** (source vertex): all out-edges of a user are contiguous on one shard, so `assoc_range` is a single-shard index scan. The reverse direction is its own row set with `id1 = target` — **2× storage for O(1) reverse lookups**, because "who follows B" cannot be answered efficiently from a forward-only layout without touching every shard.

| Layout | Neighbor list | Point check | Reverse lookup | Verdict |
|---|---|---|---|---|
| Forward adjacency only | 1 shard | 1 shard | all shards (scatter) | Fails followers queries |
| Forward + reverse materialized | 1 shard | 1 shard | 1 shard | **Chosen** — pay 2× storage |
| Edge-partitioned (hash of (id1,id2)) | scatter | 1 shard | scatter | Only good for point checks |

The shard for any row is derivable from `id1` (embed shard ID in user IDs, Instagram-style), so routing needs no lookup service.

## High-Level Design

```mermaid
flowchart LR
  P[Product Services<br/>feed, profile, privacy] --> FC1[Follower Cache Tier<br/>read-only, many replicas]
  FC1 -->|miss / write| LC[Leader Cache Tier<br/>one leader per shard]
  LC -->|miss| DB[(Sharded MySQL<br/>assocs + counts, by id1)]
  LC -->|write-through| DB
  LC -.->|invalidate/refill| FC1
  subgraph RB["Region B (replica)"]
    FC2[Follower Caches] --> LC2[Leader Caches] --> DBR[(MySQL replicas)]
  end
  DB -->|async replication| DBR
  LC2 -->|writes forwarded| LC
```

**Two cache tiers, TAO-style.** *Follower* caches (many, close to clients) absorb the read flood; on miss or write they go to the *leader* cache for that shard. Exactly **one leader per shard** gives every edge a single serialization point: the leader write-throughs to MySQL, updates its own entry, and sends invalidations/refills to follower caches. This kills the thundering-herd and cache-inconsistency problems that plague look-aside caching — concurrent misses coalesce at the leader; racing writes serialize there.

**The cache stores query results, not pages**: adjacency-list *segments* (newest-first blocks), point-existence entries (including **negative entries** — "no edge", critical because most privacy checks are misses), and counts.

**Multi-region:** each shard has a home (master) region; remote regions hold MySQL replicas and full cache tiers. Reads are always local (read-what's-replicated, seconds stale); writes forward from the remote leader to the home-region leader, and the remote cache applies the result optimistically so the *writer* sees their own write immediately — read-your-writes without synchronous cross-region replication.

```mermaid
sequenceDiagram
  participant U as User (region B)
  participant F as Follower Cache (B)
  participant LB as Leader (B)
  participant LA as Leader (A, shard home)
  participant M as MySQL (A)
  U->>F: DELETE follow(A→celeb)
  F->>LB: forward write
  LB->>LA: forward to home leader
  LA->>M: delete both edge rows + decrement counts (txn)
  M-->>LA: ok
  LA-->>LB: ack (+ new version)
  LB->>LB: apply locally, invalidate list segments
  LB-->>U: 200 — user sees "Follow" button (read-your-writes)
  Note over M,LB: async replication catches region B's MySQL up (~seconds)
```

## Deep Dives & Bottlenecks

**Supernodes (the celebrity with 150 M followers).** Degree distribution is power-law; a handful of vertices break every uniform assumption:

- *Counts*: never `COUNT(*)` — the maintained counter row makes `assoc_count` O(1). Accept approximate display ("150 M") reconciled asynchronously; the counter row itself is a write hotspot under follow storms, so buffer increments and flush aggregated deltas.
- *List reads*: cache only head segments (newest N thousand); deeper pages go to the DB index, rate-limited. Nobody paginates 150 M rows — cap it and say so.
- *Cache objects*: a 150 M-entry list can't be one cache value. Segment lists into fixed-size blocks keyed `(id1, atype, block_no)` so refills and invalidations touch kilobytes, not gigabytes.
- *Shard heat*: the supernode's reverse list makes its shard hot. Follower-tier replication absorbs read heat; for writes (follow storms during a live event) the append pattern is sequential and cheap — the counter, not the list, is the contention point.

**Mutual friends / two-hop without fan-out explosion.** `mutuals(A, B)` = intersection of A's and B's friend lists. For normal users (≤ ~5 k friends): fetch both cached lists, intersect sorted ID arrays in memory — microseconds. For a supernode pair, intersecting 5 M × 5 M is off the table online; invert it: intersect the *smaller* list against point checks (`assoc_get(B, FRIEND, [candidates])`, batched) — O(min-degree), or serve from **precomputed** mutual counts (offline job, refreshed daily) when both degrees exceed a threshold. Friends-of-friends for recommendations is always offline/batch (it's a top-K problem over snapshots), never an online traversal — the API's refusal to traverse is what protects p99.

**Why min-cut graph partitioning fails here.** The tempting idea — "partition so communities stay on one shard, minimizing cross-shard edges" — loses in practice: (1) power-law graphs have **no good cuts** — theory and practice agree that edge-cut quality on social graphs is poor because hubs touch every partition; (2) the graph *mutates* constantly, and migrating vertices between shards to chase an optimizer churns caches and routing; (3) hash-by-user gives *deterministic routing* (compute shard from ID) and uniform load, and the cache tier — not data locality — is what actually serves reads. Meta's Social Hash work shows locality optimization is worth doing *offline, coarsely, and slowly* (assigning users to buckets, buckets to clusters) — but the online serving answer is hash + cache, and saying that plainly is a staff-level signal.

**Consistency of follow/unfollow.** Both edge directions plus two counters must converge. The write transaction covers both rows on... two different shards (A's forward edge, B's reverse edge) — so it's *not* one MySQL transaction. TAO's answer: the write is applied to `id1`'s shard synchronously; the inverse edge is written by the service with retry from a journal; brief asymmetry (A sees "following", B's follower list lags by ms–s) is accepted and invisible. Idempotent writes (PK upsert/delete) make retries safe. An unfollow-then-follow race serializes at the shard leader — last write wins in version order, and invalidation carries versions so an older refill can't clobber a newer state ("unfriend must not resurrect").

**Blocks and privacy filtering.** `blocks` is an edge type with stricter rules: written through synchronously to the home region, negative-cached aggressively, and **checked at read time** in every viewer-facing path (`assoc_get(viewer, BLOCKED_BY, author)` batched into feed hydration). Never bake block state into fanned-out feed caches — a new block must apply to content fanned out yesterday, which only read-time filtering guarantees. Same argument as delete propagation in the [news-feed chapter](/courses/system-design/social-and-feeds/design-a-news-feed/).

> **Pitfall:** Reaching for a general graph database (Neo4j-class) because "it's a graph problem". Single-image graph DBs don't shard a trillion edges; distributed ones pay traversal-latency and operational costs you don't need when 99 % of queries are 1-hop. The winning pattern at Meta/LinkedIn/Twitter scale is boring: sharded relational/KV rows + a purpose-built cache + a closed API.

> **Deep dive:** Negative caching is load-bearing, not an optimization. "Does viewer follow author?" is false for almost every (viewer, author) pair, so without cached negatives every feed render storms MySQL with queries that return nothing. Give negatives a version and invalidate them on `assoc_add` like any other entry — a stale negative on a new follow is seconds of "Follow" button flicker; a missing negative cache is a database outage.

## Trade-offs

- **Both directions materialized**: 2× storage (100 TB extra) buys single-shard reverse lookups — the queries (follower lists, fan-out) that would otherwise scatter to every shard.
- **Closed query API vs graph-DB expressiveness**: no traversals means bounded work per request and cacheable results; complex analytics move offline. You trade developer convenience for four nines at 20 M QPS.
- **Leader/follower cache vs look-aside**: extra tier and operational complexity in exchange for write serialization, miss coalescing, and coherent invalidation — the failure modes look-aside caching leaves open.
- **Hash partitioning vs locality-optimized partitioning**: accept ~all 2-hop queries crossing shards to get deterministic routing and no migration churn; recover locality benefits offline (Social Hash-style) where they're cheap.
- **Async inverse-edge write**: milliseconds of directional asymmetry instead of cross-shard distributed transactions on the hottest write path.
- **Eventual cross-region reads with forwarded writes**: local read latency everywhere, seconds of remote staleness, and read-your-writes preserved only for the actor — exactly where humans notice.

## Interview Follow-up Questions

1. **"Mutual friends of two users with 5 M followers each, under 50 ms?"** Don't intersect online — serve the precomputed mutual count/top-mutuals from the offline pipeline; if freshness is required, intersect the *viewer-relevant* subset (mutuals among viewer's own ≤ 5 k friends) via batched point checks, O(viewer degree), not O(5 M).
2. **"An unfollow and a follow race from two devices — what does the cache serve?"** Both writes serialize at the shard's leader cache; the later one wins and its version propagates via invalidation. Followers may serve the intermediate state for milliseconds; versioned refills guarantee convergence to the final write, never resurrection of the older one.
3. **"How do you keep 1-hop queries single-shard?"** Shard by source vertex and materialize both directions — each direction's 1-hop query has its id1 on exactly one shard. Two-hop is inherently multi-shard; that's why it's bounded and batched, not why sharding changes.
4. **"Why MySQL underneath and not Cassandra?"** TAO's actual reasons: per-shard transactions for edge+count atomicity, secondary index for time-ordered pagination, mature replication/backup. A wide-column store works too (Twitter went Manhattan/FlockDB) — the invariant is the cache-through tier in front; the storage engine is swappable.
5. **"A leader cache node dies — what happens?"** Followers route to a promoted replacement (per-shard leadership, coordination via config service); in-flight invalidations may be lost, so the new leader bumps a shard epoch forcing version refills — brief extra miss traffic, no incorrectness.
6. **"How would you detect and repair forward/reverse divergence?"** Continuous checker scans sampling `(A→B)` and asserting the inverse row exists (and counts match list lengths); repairs are idempotent re-writes from the forward edge as source of truth. At 2 T rows, budget it like an anti-entropy service, not a cron job.
7. **"Where does GDPR account deletion fit?"** An offline pipeline enumerates both adjacency directions (single-shard scans per direction), deletes edges with the same journaled, idempotent write path, and tombstones the object — read-time object-existence filtering hides the user instantly while the purge drains.
8. **"What breaks at 10× reads?"** Nothing structural — add follower-cache replicas (reads scale horizontally at the cache tier by design). Watch the two real ceilings: leader-tier invalidation fan-out and hot supernode segments; both shard further by splitting atype/block ranges.

## Resources

- [TAO: Facebook's Distributed Data Store for the Social Graph (USENIX ATC '13 paper)](https://www.usenix.org/system/files/conference/atc13/atc13-bronson.pdf) — the reference architecture: objects/assocs API, leader/follower caches, cross-region writes. Read this one before the interview.
- [TAO: The power of the graph (Meta Engineering blog)](https://engineering.fb.com/2013/06/25/core-infra/tao-the-power-of-the-graph/) — the approachable version of the paper with the motivating memcache-era history.
- [Scaling Memcache at Facebook (NSDI '13 paper)](https://www.usenix.org/system/files/conference/nsdi13/nsdi13-final170_update.pdf) — leases, negative caching, and invalidation patterns that TAO's cache tier inherits; the best writeup of look-aside caching's failure modes.
- [Introducing FlockDB (Twitter Engineering)](https://blog.x.com/engineering/en_us/a/2010/introducing-flockdb) — Twitter's sharded-MySQL adjacency service: same conclusions (closed API, both directions, no traversals) reached independently.
- [Social Hash: an Assignment Framework for Optimizing Distributed Systems Operations on Social Networks (NSDI '16 paper)](https://www.usenix.org/system/files/conference/nsdi16/nsdi16-paper-shalita.pdf) — how Meta actually exploits graph locality: offline, two-level, and slowly — the honest answer to "why not min-cut online?".
- [LIquid: The soul of a new graph database (LinkedIn Engineering)](https://engineering.linkedin.com/blog/2020/liquid--the-soul-of-a-new-graph-database--part-1) — LinkedIn's second-generation graph service; a useful contrast on when richer query power is worth building.
- [Cache made consistent (Meta Engineering)](https://engineering.fb.com/2022/06/08/core-infra/cache-made-consistent/) — how Meta measures and drives cache-invalidation correctness at scale; directly applicable to the versioned-invalidation discussion.
