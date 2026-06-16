---
title: "Redis Patterns"
description: "Caching strategies, distributed locks, rate limiting, streams, and leaderboards — the Redis recipes interviews expect on demand."
order: 3
status: stub
chapterType: pattern
difficulty: intermediate
tags: [redis, caching, rate-limiting, distributed-locks, leaderboards]
---

## What & Why

- One store, five interview staples: cache, lock, rate limiter, queue/stream, leaderboard — each with a canonical Redis shape.
- Knowing the *failure modes* of each pattern is what separates senior from mid-level answers.

## How It Works

- Caching: cache-aside vs write-through/write-behind, TTL + jitter, stampede protection (locks, probabilistic early refresh), negative caching.
- Locks: SET NX PX + token-checked release (Lua), lock extension, the Redlock algorithm and Kleppmann's critique (fencing tokens).
- Rate limiting: fixed window, sliding window log, sliding window counter, token bucket — each as a concrete Redis structure + Lua script.
- Streams & leaderboards: XADD/XREADGROUP consumer groups with PEL/claiming; ZINCRBY/ZREVRANGE leaderboards and rank queries.

## Variations & Alternatives

- Pub/Sub vs Streams vs Lists for queueing — delivery guarantees compared.
- Client-side caching (RESP3 invalidation) and near-cache layers.

## Where It Shows Up in Interviews

- Directly asked: "design a rate limiter," "how do you handle cache invalidation," "distributed lock for a cron job."
- As a component in nearly every HLD: session store, hot-key cache, counter service.

## Trade-offs & Failure Modes

- Cache inconsistency windows in cache-aside; thundering herd on hot-key expiry.
- Lock safety vs liveness: GC pauses outliving lock TTLs, why fencing tokens are needed for correctness.
- Rate-limiter accuracy vs memory (log vs counter approaches); clock skew across nodes.

## Interview Follow-up Questions

- Your cache and DB disagree after a failed write — walk through how each caching strategy handles it.
- Why is DEL-if-value-matches necessary for lock release, and why must it be a Lua script?
- Token bucket vs sliding window: which for a public API and why?

## Resources

- Curated links: Redis docs pattern pages, Kleppmann "How to do distributed locking," Stripe/Cloudflare rate-limiter posts, caching-strategy comparisons.
