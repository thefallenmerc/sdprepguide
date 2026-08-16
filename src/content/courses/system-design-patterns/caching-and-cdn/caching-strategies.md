---
title: "Caching Strategies: Aside, Through, Behind, Ahead"
description: "Cache-aside, read-through, write-through, write-behind, and refresh-ahead: exact mechanics, failure modes, and a decision table for picking per workload."
order: 1
status: complete
chapterType: pattern
difficulty: intermediate
tags: [cache-aside, read-through, write-through, write-behind, refresh-ahead, redis, layered-caching]
companies: [Meta, Netflix, Amazon, Flipkart, Stripe]
---

## What & Why

A cache buys you two things: latency (a Redis GET is ~0.2–0.5 ms over the network, an in-process map lookup ~100 ns, versus 5–30 ms for a relational query touching disk) and offload (every hit is a query your database never sees). At a 95% hit ratio, a 100k QPS read workload sends only 5k QPS to the database — the difference between a single Postgres primary coping and a sharding project. The arithmetic behind those numbers lives in the [latency numbers chapter](/courses/system-design-patterns/distributed-fundamentals/latency-numbers/).

But "add a cache" is not a design. The design decisions are *who populates the cache* (the application, or the cache tier itself) and *when writes reach the source of truth* (synchronously, or later). Those two axes generate the five canonical strategies:

| Strategy | Who populates on miss | Write path | Source-of-truth lag |
|---|---|---|---|
| Cache-aside | Application | App writes DB, then invalidates cache | Bounded by inconsistency window |
| Read-through | Cache tier | (pairs with a write strategy) | Same as paired write strategy |
| Write-through | Cache tier | Cache writes DB synchronously, then acks | ~Zero |
| Write-behind (write-back) | Cache tier | Cache acks first, flushes DB async | Seconds to minutes — durability risk |
| Refresh-ahead | Cache tier, proactively | (read-side optimization) | Never serves a cold miss for hot keys |

Interviewers at the senior level expect you to name the strategy, draw its exact request flow, and volunteer its failure mode before being asked. This chapter gives you all three for each; the whole toolkit gets exercised end-to-end in [Design a Distributed Cache](/courses/system-design/infrastructure-problems/design-a-distributed-cache/).

## How It Works

### Cache-aside (lazy loading)

The application owns all cache logic. The cache is a dumb key-value store that never talks to the database.

```mermaid
sequenceDiagram
    participant App
    participant Cache as Redis
    participant DB as Postgres
    Note over App,DB: Read path
    App->>Cache: GET user:42
    Cache-->>App: miss
    App->>DB: SELECT ... WHERE id=42
    DB-->>App: row
    App->>Cache: SET user:42 (TTL 300s)
    Note over App,DB: Write path
    App->>DB: UPDATE users SET ...
    App->>Cache: DEL user:42
```

Mechanics that matter:

- **Read miss** → load from DB → `SET` with a TTL. Only requested keys are cached, so memory holds the actual working set.
- **Write** → update DB → **delete** (not update) the cache key. Deleting is idempotent and race-tolerant; writing the new value from the app re-introduces ordering races between concurrent writers.
- **The inconsistency window**: between the DB commit and the `DEL`, readers see stale data. Worse, a specific interleaving creates *stale-forever* entries — reader misses, reads old DB value, gets descheduled; writer updates DB and deletes the (absent) key; reader wakes and `SET`s the old value, which now lives until TTL. The full race and its fixes (leases, CAS) are dissected in [Cache Invalidation & Consistency](/courses/system-design-patterns/caching-and-cdn/cache-invalidation-and-consistency/).

Cache-aside is the default in ~90% of real systems — it works with any dumb cache, survives cache wipes (misses just repopulate), and keeps the database as the unambiguous source of truth. Meta's memcache fleet is cache-aside at planetary scale.

### Read-through

Same read flow as cache-aside, but the *cache tier* performs the DB load: the app calls only the cache; on miss, the cache invokes a configured loader and stores the result. Application code shrinks to `cache.get(key)`.

The real win is not ergonomics — it's that a smart cache tier can **coalesce concurrent misses**: 1,000 simultaneous requests for a cold hot key become one DB query, with 999 callers blocking on the same in-flight load. Caffeine and Guava do this per-process; a cache-aside app must implement it manually (see [Thundering Herd & Cache Stampede](/courses/system-design-patterns/caching-and-cdn/thundering-herd-and-cache-stampede/)). The cost: the cache must understand your data source, which typically means a library (Caffeine, Guava) or a data-grid product (Hazelcast, Ignite, DAX) rather than plain Redis.

### Write-through

Writes go *to the cache*, which synchronously writes the database and acks only after both succeed. Cache and DB never diverge (for cached keys), and reads-after-writes always hit fresh data.

The cost is write latency — every write pays cache + DB serially — and cold-write waste: you cache every written key whether or not it's ever read. Write-through pairs naturally with read-through and shines when read-after-write consistency is non-negotiable (user settings, feature flags, session state).

### Write-behind (write-back)

Writes go to the cache, which acks **immediately** and flushes to the database asynchronously — batched, coalesced, possibly minutes later.

```mermaid
flowchart LR
    App -->|"write, ack in ~1ms"| Cache[Cache tier]
    Cache -->|enqueue| Q[Flush queue]
    Q -->|"batched, coalesced writes"| DB[(Database)]
    Cache -.->|"node dies → queued writes lost"| X[Data loss]
```

This is the highest-throughput write strategy: 10,000 increments to the same counter coalesce into one DB write, and batching turns random I/O into sequential. It's also the only strategy that can **lose acknowledged writes**: if the cache node dies with a non-empty flush queue, those writes are gone unless the queue itself is replicated or persisted (Redis AOF + replicas, or a durable log in front). CPU write-back caches and database buffer pools with a WAL are write-behind done safely — the [write-ahead log chapter](/courses/system-design-patterns/storage-engines/write-ahead-log/) shows the durability trick: make the *log* durable, let the data pages lag.

> **Pitfall:** Never say "write-behind" in an interview without immediately saying "and here's how I bound the data-loss window." Acknowledged-then-lost writes are a correctness bug, not a tuning knob. Bound it with a replicated flush queue, a max flush delay, or by restricting write-behind to data you can afford to lose (view counters, analytics events).

### Refresh-ahead

A read-side optimization layered on read-through: when a key is accessed and its remaining TTL is below a threshold (say, accessed in the last 25% of its lifetime), the cache serves the current value *and* asynchronously reloads it. Hot keys never expire in practice; cold keys expire normally. This converts periodic latency spikes (every TTL expiry, someone pays the full DB round trip) into a flat latency profile — but only for keys with predictable, sustained access. For skewed-but-shifting traffic it wastes DB load refreshing keys nobody will read again.

### Choosing by workload

| Workload | Pick | Why |
|---|---|---|
| Read-heavy, staleness-tolerant (product pages, profiles) | Cache-aside + TTL | Simplest; DB stays source of truth; misses self-heal |
| Read-heavy with brutal hot keys (celebrity profiles) | Read-through with coalescing (+ refresh-ahead) | Collapses miss storms; hides expiry latency |
| Read-after-write must be fresh (settings, sessions) | Write-through + read-through | Cache never stale for cached keys |
| Write-heavy, loss-tolerant (counters, metrics, likes) | Write-behind | Coalescing + batching; loss window acceptable |
| Predictable hot set (homepage config, exchange rates) | Refresh-ahead over any of the above | Flat p99; no expiry spikes |

### Layered caching

Real systems stack caches; each layer absorbs different traffic:

```mermaid
flowchart LR
    B[Browser cache] --> CDN[CDN edge] --> GW[API gateway cache] --> L1[In-process L1] --> L2[(Redis L2)] --> BP[DB buffer pool] --> Disk[(Disk)]
```

- **Browser / CDN** absorb static and semi-static content — see [HTTP & Browser Caching](/courses/system-design-patterns/caching-and-cdn/http-and-browser-caching/) and [CDN Internals](/courses/system-design-patterns/caching-and-cdn/cdn-internals/).
- **In-process L1** (Caffeine, a bounded map) gives ~100 ns hits and absorbs per-instance hot keys, at the price of per-node inconsistency — pair with short TTLs (1–10 s) or pub/sub invalidation.
- **Distributed L2** (Redis/memcached) is the shared workhorse — one coherent copy per region.
- **DB buffer pool** is the cache you get for free; a "cacheless" system with a hot buffer pool is often faster than people expect, which is why you measure before adding tiers.

> **Interview tip:** When you draw a cache, say which layer it is and what each layer's hit absorbs. "CDN takes 80% of reads, Redis takes 95% of the rest, so Postgres sees 1% of traffic" is a staff-level sentence; "we add Redis" is not.

### Cache warming and negative caching

- **Warming**: after a deploy, region failover, or cache-cluster restart, a cold cache sends 100% of traffic to the DB — often enough to take it down (the cold-start herd). Mitigations: replay a sample of recent production keys from access logs before taking traffic, ramp traffic gradually (weighted routing), snapshot/restore the cache (Redis RDB), or let refresh-ahead pre-populate from a shadow-read phase.
- **Negative caching**: cache the *absence* of a key ("user 999 does not exist") with a short TTL (5–60 s). Without it, requests for nonexistent keys are guaranteed misses that hammer the DB — the classic cache-penetration attack vector. A [Bloom filter](/courses/system-design-patterns/probabilistic-structures/bloom-filters/) in front of the cache is the memory-efficient alternative at large key spaces.

## Variations & Alternatives

- **Meta's memcache architecture** ("Scaling Memcache at Facebook") is cache-aside hardened for scale: *leases* fix the stale-set race and collapse miss storms, regional pools separate hot replicated data from cold partitioned data, and an invalidation pipeline (McSqueal) tails the MySQL binlog to delete keys across regions. It's the single most quotable system in cache interviews — details in the [invalidation chapter](/courses/system-design-patterns/caching-and-cdn/cache-invalidation-and-consistency/).
- **Two-level (L1+L2)**: in-process Caffeine in front of Redis. L1 kills the network hop for the hottest 1% of keys and shields Redis itself from hot-key overload; invalidate L1 via Redis pub/sub or accept second-scale staleness.
- **DAX (DynamoDB Accelerator)** is a managed read-through/write-through tier — a good name-drop for "how would a cloud provider package this."
- **Request coalescing without a smart cache**: a per-key mutex or `singleflight` (Go) in the app gives cache-aside the miss-collapsing benefit of read-through.
- **Materialized views and denormalization** are the "cache inside the database" alternative — precomputed at write time, transactionally consistent, covered in [Denormalization & Materialized Views](/courses/system-design-patterns/storage-engines/denormalization-and-materialized-views/).

## Where It Shows Up in Interviews

- **Every read-heavy HLD** (URL shortener, news feed, product catalog): the expected precision is "cache-aside on Redis, key `user:{id}` with 5-minute jittered TTL, delete-on-write" — strategy, key schema, TTL, write path.
- **The follow-up chain is predictable**: strategy → "how do you keep it consistent?" (invalidation) → "what happens when a hot key expires?" (stampede) → "what if Redis dies?" (cold start, fail-open). Prepping this chapter plus the next two covers the whole chain.
- **[Design a Distributed Cache](/courses/system-design/infrastructure-problems/design-a-distributed-cache/)** flips the perspective: you build the cache tier itself — consistent hashing, replication, and these strategies as the client-facing API.
- **Sizing questions**: "how much memory for a 95% hit ratio?" is working-set math — estimate the hot-key distribution (usually Zipfian: a small fraction of keys serve most traffic), multiply by average object size, add ~50–100 bytes/entry metadata overhead.

## Trade-offs & Failure Modes

- **Cache-aside's stale-set race** (narrated above) produces entries that are wrong until TTL expiry. Fixes: leases/CAS tokens, or accept it and keep TTLs short. This is *the* follow-up trap — walk the interleaving before the interviewer does.
- **Write-behind loses acknowledged writes** on cache-node failure. If you can't tolerate that, you need a replicated/durable flush queue — at which point you've built a message queue and should compare honestly against write-through.
- **Write-through couples write availability to the cache**: if the cache tier is down, do writes fail (fail-closed) or bypass to the DB (fail-open, now inconsistent)? Decide explicitly.
- **Cold-start herd**: a cache flush, cluster restart, or mass expiry (deploy sets every TTL to the same value — always add jitter) sends full traffic to the DB at once. See [Thundering Herd & Cache Stampede](/courses/system-design-patterns/caching-and-cdn/thundering-herd-and-cache-stampede/).
- **The cache becomes a hard dependency**: at a 99% hit ratio, the DB is provisioned for 1% of traffic; a cache outage is a 100× traffic surge the DB cannot absorb. Mitigations: load-shed at the gateway, serve degraded responses, provision DB headroom for at least a partial-cache scenario, and never let "the cache is just an optimization" appear in your design doc.
- **Two-level tiers trade coherence for latency**: every L1 you add is another copy that can be stale; count the copies when someone asks "where could a reader see old data?"

> **Deep dive:** The delete-vs-update decision on the write path looks minor and isn't. Updating the cache from the app after a DB write races with *other writers*: writer A commits value 1, writer B commits value 2, but their cache `SET`s land B-then-A, caching value 1 forever. Delete is idempotent — any interleaving of deletes converges to a miss, and the next read repopulates from the DB, which serialized the writers correctly. You trade one extra miss for immunity to write reordering.

## Interview Follow-up Questions

**Q: Why delete the cache key on write instead of updating it with the new value?**
A: Concurrent writers' cache `SET`s can land in a different order than their DB commits, caching a stale value indefinitely; deletes are idempotent and converge to a miss regardless of interleaving. The cost is one extra DB read on the next access — cheap insurance against unbounded staleness.

**Q: How would you cache a paginated feed?**
A: Don't cache rendered pages — cache the ID list (e.g., a Redis sorted set of post IDs per user, capped at ~1,000) plus per-object caches for the posts, and compose at read time. Invalidation then targets a single object or a single list surgically, instead of blowing away every page that contains a changed post.

**Q: What breaks when your Redis cluster dies, and how do you survive it?**
A: The DB instantly receives the traffic the cache was absorbing — at 95% hit ratio, a 20× surge — and typically collapses, turning a cache outage into a total outage. Survive it with gateway-level load shedding, degraded/stale responses from any remaining layer, DB headroom provisioned for a partial-cache scenario, and gradual traffic ramp during cache rewarm.

**Q: How do you size a cache for a 95% hit ratio?**
A: Estimate the working set, not the total data: with Zipfian access, a small fraction of keys serves 95% of traffic — measure the actual distribution from access logs if you can. Multiply hot-key count by mean object size, add per-entry metadata (~50–100 bytes), and validate empirically by plotting hit ratio versus memory limit, because the curve has strongly diminishing returns.

**Q: When is write-behind actually acceptable?**
A: When losing a bounded window of writes is a product-acceptable outcome — view counters, like counts, metrics — or when the flush queue itself is made durable (replicated, or persisted via AOF/WAL). It's never acceptable for money movement or anything a user was explicitly promised was saved.

**Q: Where does read-through beat cache-aside enough to justify a smarter cache tier?**
A: When miss coalescing matters — severe hot keys where a single expiry triggers thousands of concurrent identical DB loads. A read-through tier serializes those into one load natively; with cache-aside you must bolt on per-key locking or singleflight yourself.

**Q: Your product team wants strongly consistent reads. Do you still cache?**
A: Usually yes, but scoped: write-through keeps cached keys coherent for read-after-write, per-request caching is trivially safe, and truly linearizable paths (inventory decrement at checkout) bypass the cache and hit the DB. The senior move is splitting the data model by consistency need rather than answering "cache: yes or no" — see [Consistency Models](/courses/system-design-patterns/distributed-fundamentals/consistency-models/).

**Q: Why add jitter to TTLs?**
A: Keys written together expire together — a deploy that warms 100k keys with `TTL=3600` schedules a synchronized miss storm exactly one hour later. Randomizing TTL ±10–20% de-correlates expiries and flattens the DB load spike.

## Resources

- [Scaling Memcache at Facebook (NSDI '13)](https://www.usenix.org/system/files/conference/nsdi13/nsdi13-final170_update.pdf) — the canonical cache-aside-at-scale paper: leases, regional pools, cross-region invalidation. The single highest-ROI read for cache interviews.
- [AWS Database Caching whitepaper](https://docs.aws.amazon.com/whitepapers/latest/database-caching-strategies-using-redis/welcome.html) — clean, vendor-blessed definitions of cache-aside vs write-through with Redis specifics; good for aligning terminology with interviewers.
- [Caching Best Practices — Ehcache docs on cache-aside vs read/write-through](https://www.ehcache.org/documentation/3.10/caching-patterns.html) — the clearest short taxonomy of the strategy names, from the library that popularized several of them.
- [Caffeine wiki: Population strategies and refresh](https://github.com/ben-manes/caffeine/wiki/Population) — how a production-grade cache implements read-through loading, coalescing, and refresh-ahead; concrete API shapes to cite.
- [Redis docs: Client-side caching](https://redis.io/docs/latest/develop/reference/client-side-caching/) — the two-level (L1+L2) pattern with server-assisted invalidation, straight from the source.
- [Marc Brooker — "Caches, Modes, and Unstable Systems"](https://brooker.co.za/blog/2021/08/27/caches.html) — why a high hit ratio turns your cache into a hard dependency and makes the system bistable; the sharpest treatment of the "what if the cache dies" failure mode.
