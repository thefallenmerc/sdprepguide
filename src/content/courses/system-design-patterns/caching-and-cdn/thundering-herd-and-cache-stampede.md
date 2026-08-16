---
title: "Thundering Herd & Cache Stampede"
description: "Anatomy of the hot-key stampede and defenses in depth: single-flight, probabilistic early expiry, soft TTLs, stale serving, and jitter."
order: 4
status: complete
chapterType: pattern
difficulty: advanced
tags: [cache-stampede, thundering-herd, request-coalescing, single-flight, hot-keys, ttl-jitter]
companies: [Meta, DoorDash, Cloudflare, Discord, Netflix]
---

## What & Why

A cache stampede is the failure mode where the cache — the thing you added to protect the database — becomes the trigger that kills it. The anatomy is always the same:

1. A **hot key** (the homepage feed, a celebrity profile, a flash-sale product page) is served from cache at, say, 10,000 requests/second while the origin sees ~1 QPS of refresh traffic.
2. The key **expires** (TTL lapse, explicit invalidation, or the cache node dies).
3. Every request now misses. Instead of one recompute, **N concurrent requests all recompute simultaneously** — 10,000 identical queries slam a database that was sized for 1.
4. The database slows, recomputes take longer, more requests pile up behind them, connection pools exhaust, latencies explode upstream — a self-inflicted DDoS that often cascades into a full outage.

The terminology overlaps in practice: **cache stampede** (or *dog-piling*) is the concurrent-recompute-on-miss problem; **thundering herd** is the broader shape — many waiters released at once against a resource that can only serve a few. The same shape appears with no cache involved: every client reconnecting simultaneously after a service restart, every consumer rebalancing after a Kafka broker bounce, or the classic OS-level version where thousands of processes blocked on `accept()` all wake for one connection.

Interviewers love this topic because it cleanly separates candidates who have **operated** caches from those who have only **drawn** them. Saying "I'll add Redis in front of Postgres" is table stakes; explaining what happens when the homepage key expires at peak — unprompted — is a staff signal.

> **Interview tip:** Whenever you add a cache to a design, volunteer the stampede scenario yourself: "and to prevent a stampede when this hot key expires, I'd use request coalescing plus a soft TTL." You've just answered the follow-up before it was asked.

## How It Works

The failure sequence, concretely:

```mermaid
sequenceDiagram
    participant C1 as Client 1..N (10k concurrent)
    participant Cache as Cache (Redis)
    participant DB as Database

    Note over Cache: hot key "home:feed" expires at t=0
    C1->>Cache: GET home:feed
    Cache-->>C1: MISS (x10,000)
    par 10,000 simultaneous recomputes
        C1->>DB: SELECT ... (expensive aggregation)
        DB-->>C1: slow... slower... timeouts
    end
    Note over DB: connection pool exhausted,<br/>query queue grows, p99 explodes
    C1->>Cache: SET home:feed (eventually, 10,000 times)
    Note over C1,DB: upstream timeouts + retries<br/>amplify the herd further
```

Note the amplifier at the end: clients time out and **retry**, so the effective herd is larger than the original concurrency. Defenses aim to collapse N concurrent recomputes into 1, or to prevent the miss from ever happening. Deployed systems layer several.

### Defense 1 — Request coalescing / single-flight

Deduplicate identical in-flight work: the first miss triggers the recompute; concurrent misses for the same key **wait for that result** instead of recomputing.

- **In-process:** Go's `golang.org/x/sync/singleflight` is the canonical implementation — a map of key → in-flight call; duplicate callers block on the first call's result. A few dozen lines to hand-roll in any language with promises/futures (cache the *promise*, not just the value).
- **Cross-process:** an in-process single-flight still lets M servers each send one recompute (M ≪ N — usually already enough). For true global collapse you need a distributed lock (below) or a dedicated layer.
- **At the CDN/proxy tier:** the same idea is called **request collapsing** (Varnish, Fastly) or concurrent-fetch coalescing (Cloudflare, NGINX `proxy_cache_lock`): concurrent misses for one cache key produce one origin fetch.

### Defense 2 — Locks with stale-serve fallback

Before recomputing, acquire a per-key lock (`SET lock:home:feed <token> NX PX 3000` in Redis). The winner recomputes and refreshes the cache; losers either poll-wait briefly or — much better — **serve the stale value** if one is retained past its logical expiry. This turns "10,000 waiters" into "1 recompute + 9,999 slightly-stale responses," which is almost always the right trade.

Facebook's memcache **leases** (from the *Scaling Memcache at Facebook* paper) are the industrial version: on a miss, memcached hands the client a lease token granting it the right to fill the key; other clients get "retry shortly" (or a stale value) instead of a fill right. Leases solved both stampeding sets and a stale-set race in one mechanism.

### Defense 3 — Probabilistic early expiration (XFetch)

The elegant, lock-free defense from Vattani, Chierichetti & Lowenstein's *Optimal Probabilistic Cache Stampede Prevention* (VLDB 2015). Each read may voluntarily recompute **before** expiry, with probability rising as expiry approaches:

```
recompute if:  now − (delta × beta × ln(rand()))  ≥  expiry
```

where `delta` is the last observed recompute duration and `beta ≈ 1` tunes aggressiveness. Because `ln(rand())` is negative, the subtraction pushes "effective now" forward — expensive keys (large `delta`) start refreshing earlier, and only a handful of unlucky readers refresh early rather than all of them at the wall. No locks, no coordination — just store `(value, delta, expiry)` and a couple of lines of math. The paper proves this beats both locking and fixed early-recompute windows for load spikes.

### Defense 4 — Soft TTL + background refresh

Split freshness from eviction: a **soft TTL** (logical staleness, e.g. 60s) inside a much longer **hard TTL** (physical eviction, e.g. 1h). Reads past the soft TTL return the stale value immediately and trigger **one** asynchronous background refresh (guarded by single-flight). User-facing latency never includes recompute time, and the origin sees at most one refresh per key per soft-TTL window. This is `stale-while-revalidate` semantics applied inside your own cache tier. The furthest extension: an external **refresher pipeline** owns hot keys entirely and rewrites them on a schedule or on change events — request paths never recompute at all.

### Defense 5 — Jittered TTLs (mass-expiry avoidance)

A different trigger, same herd: thousands of keys written at the same moment (deploy, cache warm, midnight cron) all expire at the same moment. Fix it by randomizing TTLs — `ttl = base + rand(0, 0.1 × base)` — so expiries de-correlate. Trivial, and it should be your default everywhere.

> **Pitfall:** Jitter defends against *mass expiry of many keys*; it does nothing for *one hot key*. Candidates who answer "add jitter" to the celebrity-profile question have solved the wrong herd. You typically need jitter **and** coalescing.

## Variations & Alternatives

Comparison of the defenses:

| Defense | Collapses to | Added latency on miss | Staleness | Complexity | Failure risk |
|---|---|---|---|---|---|
| Single-flight (in-process) | 1 per process | Waiters block for recompute | None | Low (library) | Leader failure fails all waiters |
| Distributed lock + wait | 1 globally | Lock RTT + wait/poll | None | Medium | Lock-holder death; lock TTL tuning |
| Lock + stale-serve | 1 globally | ~0 (stale served) | Bounded by recompute time | Medium | Needs stale copies retained |
| XFetch (probabilistic) | ~1 (statistically) | ~0 (refresh off-peak of expiry) | None | Low (math only) | Mis-tuned `beta` refreshes too early/late |
| Soft TTL + background refresh | 1 per soft window | ~0 | Up to soft TTL | Medium | Refresh worker dies silently → very stale data |
| External refresher pipeline | 0 (requests never compute) | ~0 | Pipeline lag | High | Pipeline is now critical infrastructure |
| TTL jitter | n/a (prevents sync expiry) | 0 | None | Trivial | None — but wrong tool for single hot keys |

**Related herds** worth naming in an interview, because the mitigation vocabulary transfers:

- **Connection storm on restart:** a service or database restarts and every client reconnects at once, dying under handshake load. Mitigations: exponential backoff **with jitter** on reconnect, connection-attempt rate limiting, slow-start admission.
- **Cache-node failover herd:** a Redis/memcached node dies and its entire keyspace shard becomes a cold miss storm. Mitigations: replicas that promote with data intact, consistent hashing so only 1/N of keys move, request coalescing as the backstop, and — critically — **capacity planning that assumes a cold cache**, because coalescing hides true origin demand until the day the cache tier fails.
- **Retry storms:** timeouts during the stampede cause retries that multiply load. Mitigations: retry budgets, jittered exponential backoff, circuit breakers.

Related chapters: [Caching Strategies](/courses/system-design-patterns/caching-and-cdn/caching-strategies/) for read-through vs cache-aside context, and [Cache Invalidation & Consistency](/courses/system-design-patterns/caching-and-cdn/cache-invalidation-and-consistency/) for why explicit invalidation can *create* stampedes.

## Where It Shows Up in Interviews

- **The follow-up after any cache:** "Your homepage cache key expires at peak traffic — walk me through the next 500 ms." This is the single most common caching push at senior+ loops.
- **Flash-sale / ticket-drop designs** (Ticketmaster, sneaker drops, hotstar-style live events): herd protection isn't a footnote, it *is* the design — expect to discuss pre-warming, coalescing at every tier, and serving stale.
- **Celebrity/hot-partition problems** (design Twitter/Instagram): a celebrity posting invalidates a key read by millions; stampede defense and fan-out strategy intertwine.
- **Incident-review framing:** "The DB CPU graph shows a cliff at 12:00:00 exactly, cache hit ratio dropped to zero at the same second" — you're expected to recognize the mass-expiry signature (synchronized TTLs from a midnight warm job) and prescribe jitter + coalescing.
- **Deep-dive on real systems:** Facebook's memcache leases, Cloudflare's origin-shield request collapsing, and Netflix's EVCache warming are all fair game as "how do real systems do this."

> **Deep dive:** In *Scaling Memcache at Facebook* (NSDI 2013), leases reduced peak DB query rate for a stampede-prone workload dramatically by making fill-rights explicit. The subtle part: leases also fix the **stale-set race** (a slow writer overwriting a newer invalidation), showing how stampede control and consistency control can share one mechanism.

## Trade-offs & Failure Modes

- **Locks create a serialization point.** If the lock holder dies mid-recompute, all waiters stall until lock TTL expiry — set lock TTL ≈ p99 recompute time, not "30 seconds to be safe," and always have a stale-serve or timeout fallback. Fencing tokens matter if the recompute has side effects.
- **Waiting is a queue.** Blocking 10,000 requests behind one recompute holds 10,000 sockets, threads, or goroutines. If recompute takes 2s, you've built a memory/connection-pressure incident out of a latency one. Prefer stale-serve to wait wherever the product tolerates it.
- **Stale serving needs a product decision.** "Serve up to 60s stale during refresh" is an availability–freshness trade that engineering shouldn't make unilaterally — pricing, inventory counts, and account balances have different answers than a news feed.
- **Coalescing hides true origin load.** With defenses working, your DB sees 1 QPS for a key that fronts 10k QPS of demand. Capacity planning, load tests, and failover drills must model a **cold cache**, or the first full cache flush becomes your worst outage. (Ask your interviewer's follow-up before they do: "what's our origin's cold-start survival plan?")
- **Background refresh fails silently.** Soft-TTL systems degrade to serving arbitrarily stale data if the refresher breaks — you must alert on *data age*, not just error rates.
- **XFetch tuning:** `beta` too high wastes recomputes (early refreshes); too low degenerates toward the wall-of-expiry behavior. It also assumes recompute duration `delta` is reasonably stable per key.

> **Pitfall:** Retries without jitter re-synchronize the herd you just dispersed. Every timeout-and-retry path in the stampede story needs exponential backoff **with jitter**, or your defenses fight your clients.

## Interview Follow-up Questions

**Q: Design herd protection for a celebrity profile page read by 5M users when the celebrity edits their bio.**
A: Don't delete-on-write (that manufactures a stampede); write-through the new value, or mark the key soft-stale so reads serve the old bio while one coalesced refresh runs. Layer single-flight in each app process plus CDN request collapsing, so worst case is one origin fetch per PoP/shield rather than per user.

**Q: Your single-flight leader's recompute fails or times out. What do the 9,999 waiters get?**
A: Propagating the error to all waiters converts one DB blip into 10k user-facing errors — instead serve retained stale data, and let one new leader retry with backoff. Also cap waiter hold time so a wedged leader can't pin connections indefinitely (negative caching for genuinely-erroring keys stops repeat herds).

**Q: How do you safely bring a cold cache back after a deploy or Redis flush?**
A: Pre-warm the hottest keys from a keylist or replay of recent traffic before admitting production load, then ramp traffic gradually (canary or weighted routing) so the origin fills the long tail at survivable rate. Request coalescing must already be in place — warming covers the head of the distribution, coalescing covers the tail.

**Q: Explain the XFetch formula and why it beats "refresh at TTL − 30s."**
A: `now − delta·beta·ln(rand()) ≥ expiry` makes each read refresh early with probability increasing near expiry and scaled by recompute cost `delta`. A fixed early window just moves the wall 30s earlier — all readers in that window still pile on; randomization means statistically ~one reader wins the early refresh.

**Q: Where would you put coalescing in a CDN → API gateway → service → Redis → DB stack?**
A: At every miss boundary, because each tier fans out: CDN request collapsing per PoP, single-flight in the service in front of Redis, and singleflight (or leases) in front of the DB recompute. Defense at only one tier leaves the tiers below it exposed to that tier's node count.

**Q: How is a thundering herd different from a hot key, and can you have one without the other?**
A: A hot key is sustained concentrated demand on one key (a load-distribution problem — solved by replication/local caching); a herd is a transient synchronized burst (a coordination problem — solved by coalescing/jitter). A restart-time reconnect storm is a herd with no hot key; a celebrity key served at 99.99% hit ratio is a hot key with no herd — until it expires, when you get both.

**Q: Your DB died at exactly 00:00:00 with cache hit ratio cratering at the same instant. Diagnose it.**
A: Synchronized mass expiry — a warm job or deploy wrote thousands of keys with identical TTLs that expired together (exact-second alignment is the tell). Fix: add 5–10% TTL jitter at write time, add coalescing as a backstop, and stagger the warm job itself.

## Resources

- [Optimal Probabilistic Cache Stampede Prevention (Vattani et al., VLDB 2015)](https://cseweb.ucsd.edu/~avattani/papers/cache_stampede.pdf) — the XFetch paper; short, readable, and the source of the one formula worth memorizing for this topic.
- [Scaling Memcache at Facebook (NSDI 2013)](https://www.usenix.org/system/files/conference/nsdi13/nsdi13-final170_update.pdf) — the leases section is the definitive industrial treatment of stampedes and stale-sets at extreme scale; the whole paper is a caching masterclass.
- [Go singleflight package docs](https://pkg.go.dev/golang.org/x/sync/singleflight) — the cleanest reference implementation of request coalescing; read the ~100 lines of source to be able to whiteboard it.
- [Cache stampede — Wikipedia](https://en.wikipedia.org/wiki/Cache_stampede) — compact survey of locking, external recomputation, and probabilistic early expiration; good for terminology alignment before an interview.
- [Cloudflare: Origin Shield / tiered cache concepts](https://developers.cloudflare.com/cache/how-to/tiered-cache/) — shows request collapsing and shielding as the CDN-tier instance of the same pattern.
- [DoorDash Engineering: Avoiding cache stampede](https://careersatdoordash.com/blog/) — search "cache" on their engineering blog; their posts on caching layers and hot-key handling ground the pattern in a real high-QPS marketplace.
- [Marc Brooker: Exponential Backoff and Jitter (AWS Architecture Blog)](https://aws.amazon.com/blogs/architecture/exponential-backoff-and-jitter/) — the classic analysis of why jitter (not just backoff) disperses synchronized retries; directly applicable to reconnect storms.
