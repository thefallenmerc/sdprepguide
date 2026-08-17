---
title: "Redis Patterns"
description: "Cache-aside, distributed locks and the Redlock debate, Lua rate limiters, streams with consumer groups, and ZSET leaderboards — with the failure mode that makes each answer senior."
order: 3
status: complete
chapterType: pattern
difficulty: intermediate
tags: [redis, caching, rate-limiting, distributed-locks, leaderboards, streams]
companies: [Amazon, Meta, Uber, Airbnb, Stripe, Cloudflare, Discord]
---

## What & Why

Redis shows up in nearly every system-design answer, but it does so as a handful of recurring *shapes*: a cache, a lock, a rate limiter, a queue/stream, and a leaderboard. Each has a canonical Redis form that fits in a few commands — and each has a failure mode that separates the candidate who has read a blog post from the one who has run it in production. The junior answer names the pattern. The senior answer names the pattern **and** what goes wrong: the stale window in cache-aside, the GC pause that outlives a lock TTL, the burst at a fixed-window boundary, the redelivery in a consumer group.

This chapter is the recipe book. It leans on the internals ([Redis Internals](/courses/tech-deep-dives/redis/redis-internals/)) and durability ([Persistence, Replication & Cluster](/courses/tech-deep-dives/redis/persistence-replication-and-cluster/)) chapters for *why* these work, and hands off to hands-on labs for building two of them.

## How It Works

### 1. Caching

The default is **cache-aside** (lazy loading): the app checks Redis; on a miss it reads the database, writes the value back to Redis with a TTL, and returns it. Writes update the DB and either delete or update the cache key.

```mermaid
flowchart LR
  A[App] -->|1 GET key| R[(Redis)]
  R -->|miss| A
  A -->|2 read| DB[(Database)]
  A -->|3 SET key val EX ttl| R
  A -->|4 return| A
```

The variations you should be able to compare on demand — cache-aside vs read-through vs write-through vs write-behind — plus TTL jitter, negative caching, and stampede protection, are covered in depth in [Caching Strategies](/courses/system-design-patterns/caching-and-cdn/caching-strategies/). Two Redis-specific notes:

- **Stampede / thundering herd:** when a hot key expires, thousands of concurrent misses hit the DB at once. Fixes: a short-lived per-key lock so one request refills while others wait or serve stale, **probabilistic early refresh** (XFetch — recompute before expiry with a probability that rises as the key ages), and TTL jitter so keys don't expire in lockstep.
- **Negative caching:** cache "not found" for a short TTL so a hammered missing key doesn't fall through to the DB every time — the classic defense against a cache-penetration attack (pair it with a Bloom filter for the extreme case).

### 2. Distributed locks

The single-node lock is one command: `SET lock:resource <random-token> NX PX 30000` — set only if absent (`NX`), with a 30 s expiry (`PX`). The random token is the crucial part: **release must be conditional**, deleting the key only if it still holds *your* token, so you never release a lock a slower predecessor already lost and someone else re-acquired. That check-and-delete must be atomic, which means Lua:

```lua
-- release.lua: KEYS[1]=lock key, ARGV[1]=my token
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
else
  return 0
end
```

**Redlock** extends this across N independent Redis primaries: acquire the lock on a majority (≥ N/2+1) within a time budget, and you "hold" it. Martin Kleppmann's well-known critique argues Redlock is unsafe for correctness because a **GC pause or network delay** can make a client believe it still holds a lock that has actually expired and been granted to another — timing assumptions no async system can guarantee. The durable answer is **fencing tokens**: the lock service hands out a monotonically increasing number, and the protected resource rejects any write carrying a token lower than the highest it has seen. This makes a stale lock-holder's late write harmless. Redis alone can't issue perfectly monotonic fencing tokens under failover, which is why for *correctness*-critical mutual exclusion people reach for ZooKeeper/etcd. The full argument lives in [Distributed Locks & Fencing Tokens](/courses/system-design-patterns/consensus-and-coordination/distributed-locks-and-fencing-tokens/).

> **Interview tip:** State the distinction explicitly: Redis locks are excellent for **efficiency** (avoid two workers doing the same expensive job — a duplicate is wasteful, not catastrophic) and unsafe as the sole guarantee for **correctness** (two workers must *never* both proceed). If pressed on correctness, reach for fencing tokens.

### 3. Rate limiting

Four algorithms, each a concrete Redis shape:

| Algorithm | Redis structure | Trade-off |
| --- | --- | --- |
| Fixed window | `INCR` + `EXPIRE` | O(1), tiny memory; allows 2× burst at window edges |
| Sliding window log | `ZSET` of timestamps + `ZREMRANGEBYSCORE` | Exact; memory grows with request rate |
| Sliding window counter | two fixed-window counters, interpolated | O(1), smooths the edge; slight approximation |
| Token bucket | hash `{tokens, last_refill}` + Lua refill | Allows controlled bursts; steady average rate |

Every one of these must be **atomic** — a naive `GET` then `INCR` check-then-act races under concurrency and over-admits. Wrapping the read-decide-write in a single Lua script (or a `MULTI/EXEC`) makes it one indivisible main-thread operation. The full algorithm comparison is in [Rate-Limiting Algorithms](/courses/system-design-patterns/load-balancing-and-traffic/rate-limiting-algorithms/), the design question is [Design a Rate Limiter](/courses/system-design/foundational-problems/design-a-rate-limiter/), and you build a token-bucket limiter end-to-end in [Build a Rate Limiter with Redis](/courses/tech-deep-dives/redis/build-a-rate-limiter-with-redis/).

### 4. Streams and consumer groups

Redis Streams (`XADD`) are an append-only log with consumer groups (`XREADGROUP`), like a lightweight Kafka. A group tracks a **Pending Entries List (PEL)** — messages delivered but not yet `XACK`'d. If a consumer crashes mid-processing, its in-flight entries stay in the PEL, and another consumer can `XCLAIM`/`XAUTOCLAIM` them after an idle timeout. That gives **at-least-once** delivery with explicit acknowledgment — redelivery is possible, so consumers must be idempotent.

```mermaid
sequenceDiagram
  participant P as Producer
  participant S as Stream
  participant C1 as Consumer 1
  participant C2 as Consumer 2
  P->>S: XADD events * ...
  C1->>S: XREADGROUP (gets msg, enters PEL)
  Note over C1: crashes before XACK
  C2->>S: XAUTOCLAIM (idle > 30s)
  S-->>C2: reclaimed msg
  C2->>S: XACK
```

### 5. Leaderboards, pub/sub, and geo

- **Leaderboards** are the sorted-set showcase: `ZADD`/`ZINCRBY` to score, `ZREVRANGE 0 9 WITHSCORES` for the top 10, `ZREVRANK` for a player's rank — all O(log N) thanks to the skip-list + hash pairing. See [Design a Gaming Leaderboard](/courses/system-design/infrastructure-problems/design-a-gaming-leaderboard/).
- **Pub/Sub** is fire-and-forget fan-out with **no persistence** — a subscriber that's offline misses the message. Fine for live presence/notifications; use Streams when you need durability and replay.
- **Geo** commands (`GEOADD`/`GEOSEARCH`) are sorted sets under the hood, storing a geohash as the score for radius queries ("drivers within 2 km").

## Variations & Alternatives

| Need | Pub/Sub | List (`LPUSH`/`BRPOP`) | Streams |
| --- | --- | --- | --- |
| Delivery | at-most-once, no persistence | at-least-once (with reliable-queue pattern) | at-least-once, acked |
| Replay / history | none | none (consumed = gone) | full, `XRANGE` |
| Multiple consumers | broadcast to all | competing (one gets each) | groups: both modes |
| Backpressure visibility | none | `LLEN` | `XLEN`, PEL, lag |

- **Client-side caching (RESP3 tracking):** the server tracks which keys a client cached and pushes an invalidation when they change, giving a coherent near-cache without polling.
- **When Redis is the *wrong* tool:** dataset far larger than RAM economics allow → a disk-native store; strong multi-key transactional consistency across shards → a relational DB or a system with distributed transactions; a durable event backbone with long retention, partitioned replay, and high fan-out → Kafka; primary system of record needing ACID → Postgres. Redis is a superb accelerator and coordination layer, not a general-purpose database of record.

## Where It Shows Up in Interviews

- **Directly asked:** "design a rate limiter," "how do you invalidate a cache," "distributed lock for a cron so it runs once," "build a leaderboard."
- **As a component** in nearly every HLD: session store, hot-key cache, counter service, presence system, dedup/idempotency key store.

## Trade-offs & Failure Modes

- **Cache-aside inconsistency:** the window between DB write and cache delete can serve stale data; a failed cache delete after a successful DB write leaves the cache permanently wrong until TTL. Delete-on-write (not update-on-write) plus a bounded TTL limits the blast radius.
- **Lock safety vs liveness:** too-short a TTL and a slow holder loses the lock mid-work; too long and a crashed holder blocks everyone until expiry. There is no TTL that is both safe under GC pauses and quick to recover — hence fencing tokens for correctness.
- **Rate-limiter accuracy vs memory:** the sliding-window *log* is exact but grows with traffic — an attacker can inflate per-client memory; the *counter* variants are O(1) but approximate. Clock skew across gateway nodes shifts window boundaries.
- **Stream PEL growth:** consumers that crash without acking leave entries pinned in the PEL forever unless something claims them — monitor PEL size and run an `XAUTOCLAIM` reaper.

## Interview Follow-up Questions

**Q: Your cache and DB disagree after a failed write. Walk through how each caching strategy handles it.**
Cache-aside: if the DB write succeeds but the cache delete fails, the cache is stale until TTL — bounded, self-healing. Write-through: cache and DB update in one path, so a failure fails both together (more consistent, higher write latency). Write-behind: cache updates first and DB async — fastest, but a crash before flush loses the write entirely. The trade is consistency vs latency vs durability.

**Q: Why must lock release be a Lua script rather than `GET` then `DEL`?**
Between your `GET` (confirming your token) and your `DEL`, the lock could expire and be acquired by another client; a plain `DEL` would then delete *their* lock. Lua runs the compare-and-delete as one atomic, non-preemptible operation on Redis's single thread, so no other command interleaves.

**Q: Token bucket vs sliding window for a public API — which and why?**
Token bucket, usually. It permits a controlled burst (users who've been quiet accumulate tokens) while enforcing a steady average — friendlier to bursty legitimate clients than a hard window, and O(1) memory per client. A sliding-window log is chosen when you need *exact* "N requests per rolling T" accounting, accepting its memory cost.

**Q: When would you pick Streams over Pub/Sub?**
Whenever a missed message is unacceptable. Pub/Sub drops anything sent while a subscriber is disconnected and keeps no history. Streams persist entries, support consumer groups with acks and reclaiming, and allow replay via `XRANGE` — the right choice for work queues and event processing.

**Q: A cron must run on exactly one of 5 app instances. How do you use Redis, and where's the risk?**
Each instance tries `SET cron:job <token> NX PX <run-window>`; the winner runs. The risk is correctness under pauses: if the winner GC-pauses past the TTL, a second instance can acquire the lock and both run. For "wasteful if double-run" that's acceptable; for "must never double-run," add a fencing token that the job's side effects check, or use a real coordinator.

**Q: How does a leaderboard get a single user's rank among 10M players, and at what cost?**
`ZREVRANK leaderboard user` returns the rank in O(log N) because the sorted set maintains a skip list with span counts. No scan, no full sort — this is precisely why a sorted set beats a SQL `COUNT(*) WHERE score > ...`, which is O(N) without heavy indexing.

**Q: When is Redis the wrong tool?**
When the data must be durable system-of-record with cross-shard ACID transactions (use a relational DB), when it far exceeds economical RAM (use a disk-native store), or when you need a partitioned, long-retention, high-fan-out event log (use Kafka). Redis excels as a cache, coordinator, and low-latency structure server — not as the primary database.

## Resources

- [Martin Kleppmann — "How to do distributed locking"](https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html) — the canonical Redlock critique and the fencing-token argument; required reading.
- [antirez — "Is Redlock safe?"](http://antirez.com/news/101) — Redis's creator's direct rebuttal; reading both is how you win the follow-up.
- [Redis distributed locks pattern](https://redis.io/docs/latest/develop/use-cases/patterns/distributed-locks/) — the official `SET NX PX` + Lua-release recipe and Redlock spec.
- [Cloudflare — "How we built rate limiting capable of scaling to millions of domains"](https://blog.cloudflare.com/counting-things-a-lot-of-different-things/) — sliding-window counter design at the edge.
- [Stripe — "Scaling your API with rate limiters"](https://stripe.com/blog/rate-limiters) — the token-bucket/Lua approach and the fail-open vs fail-closed decision, from production.
- [Redis Streams introduction](https://redis.io/docs/latest/develop/data-types/streams/) — consumer groups, PEL, and `XCLAIM`/`XAUTOCLAIM` mechanics.
- [Redis client-side caching](https://redis.io/docs/latest/develop/reference/client-side-caching/) — the RESP3 tracking/invalidation protocol for near-caches.
