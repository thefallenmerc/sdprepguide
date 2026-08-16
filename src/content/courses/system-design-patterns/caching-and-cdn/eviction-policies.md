---
title: "Eviction Policies: LRU, LFU, ARC"
description: "What to drop when memory runs out: exact LRU, Redis's sampled approximation, LFU with aging, W-TinyLFU admission, ARC/2Q, CLOCK, and scan resistance."
order: 2
status: complete
chapterType: pattern
difficulty: intermediate
tags: [lru, lfu, w-tinylfu, arc, clock, eviction, scan-resistance, redis, caffeine]
companies: [Redis, Netflix, Meta, Google, Memcached]
---

## What & Why

A cache is a fixed amount of memory pointed at an effectively infinite key space. The eviction policy — which entry dies when a new one needs room — *is* the cache's intelligence: at fixed memory, policy choice alone can move the hit ratio by 10+ points, and every point of hit ratio is real database load. On the Zipfian access distributions most systems see, the difference between naive FIFO and W-TinyLFU is the difference between a cache that works and one that thrashes.

Every policy is a bet on one of two signals:

- **Recency** (LRU family): "what was used recently will be used again" — true for session-like, temporally clustered access.
- **Frequency** (LFU family): "what is used *often* will be used again" — true for skewed popularity (hot products, celebrity profiles) where a popular key shouldn't die just because it wasn't touched in the last minute.

The modern synthesis (ARC, W-TinyLFU) blends both. Interviews double-dip on this topic: "implement an LRU cache" is a classic coding round (LeetCode 146), and "which `maxmemory-policy` and why" / "why did the nightly batch job destroy your hit ratio" are the HLD/staff versions.

## How It Works

### Exact LRU: hash map + doubly-linked list

The coding-round answer, and the mental baseline for everything else. A hash map gives O(1) lookup; a doubly-linked list keeps entries in recency order so both "move to front" and "evict from back" are O(1) pointer surgery.

```mermaid
flowchart LR
    subgraph HashMap
        K1[key A] --> N1
        K2[key B] --> N2
        K3[key C] --> N3
    end
    subgraph "Doubly-linked list (MRU → LRU)"
        H[head] --> N1[A] --> N2[B] --> N3[C] --> T[tail]
    end
    GET[get B] -.->|"unlink B, relink at head"| N2
    PUT[put D, full] -.->|"evict tail = C"| N3
```

- `get(k)`: hash lookup → if present, unlink the node and splice it behind the head → return value.
- `put(k, v)`: if present, update and move to front; if absent and full, remove the tail node *and its hash-map entry*, then insert at head.
- Both operations are O(1); the map stores pointers to list nodes, so no traversal ever happens.

The full working implementation — sentinel nodes, the classic bugs (forgetting to delete the map entry on evict, mishandling capacity 1), thread-safety and TTL follow-ups — is in the [LRU Cache LLD chapter](/courses/system-design-patterns/lld-and-gof-patterns/lld-lru-cache/).

> **Interview tip:** In the coding round, say "hash map for O(1) lookup, doubly-linked list for O(1) reorder, map values point at list nodes" *before* writing code. Naming the invariant up front is worth more than typing speed.

### Why production caches don't run exact LRU

Exact LRU costs two pointers (16 bytes) per entry plus a list update on **every read**. At millions of ops/sec that's per-hit memory writes, cache-line contention, and under concurrency a contended lock or clever lock-free list — all to maintain a *perfect* ordering the hit ratio barely needs. Production systems approximate:

**Redis sampled-LRU.** Redis stores a 24-bit access-timestamp clock in each object header. On eviction it samples `maxmemory-samples` random keys (default 5), evicts the one with the oldest access time, and — since Redis 3.0 — keeps a small pool (16 entries) of good eviction candidates across rounds so samples accumulate rather than reset. No linked list, no per-read reordering, no global lock. At 5 samples the behavior is close to true LRU; at 10 it's nearly indistinguishable, for slightly more CPU per eviction. This "sample K, evict worst, remember candidates" trick is the standard cheap approximation and worth describing precisely in interviews.

**CLOCK / second-chance (FIFO-Reinsertion).** Entries sit in a ring with one reference bit each. A hand sweeps: reference bit set → clear it and skip (second chance); bit clear → evict. Reads just set a bit — no locks, no pointer writes — which is why OS page replacement and many buffer pools use it. FIFO-Reinsertion is the same idea on a queue: pop the front, and if it was accessed since insertion, reinsert at the back instead of evicting. One bit of recency buys most of LRU's benefit at a fraction of the cost.

### LFU and the aging problem

Pure LFU keeps a counter per key and evicts the least-frequently-used. Its fatal flaw is **stale frequency**: yesterday's viral post accumulated a huge count and now squats in the cache forever, while today's hot key can't build enough count to displace it. Every practical LFU adds **aging/decay**.

Redis's `allkeys-lfu` packs both into the same 24 bits: an 8-bit *logarithmic* counter (increments become probabilistically rarer as the count grows, so 255 can represent millions of hits) and a 16-bit last-decrement clock; counters decay over time via `lfu-decay-time`, so an unaccessed key's frequency drains and it becomes evictable. Same random-sampling eviction machinery as sampled-LRU, just ranking by decayed frequency instead of idle time.

### W-TinyLFU (Caffeine): admission is the insight

Everything above decides *who to evict*. W-TinyLFU's breakthrough — used by Caffeine, the JVM's default high-performance cache — is deciding **who to admit**: on a miss, the new key must *prove it's more valuable than the victim* or it's rejected outright, never entering the main cache.

```mermaid
flowchart LR
    New[incoming key] --> W["window LRU (~1%)"]
    W -->|candidate on window eviction| G{"admission filter:
freq(candidate) > freq(victim)?"}
    S["frequency sketch
(count-min, 4-bit counters, periodic halving)"] -.-> G
    G -->|yes| Main["main SLRU (~99%)
probation → protected"]
    G -->|no| Drop[rejected]
    Main -->|victim| G
```

- **Frequency sketch**: a [count-min sketch](/courses/system-design-patterns/probabilistic-structures/count-min-sketch/) with 4-bit counters records approximate access frequency for *all* keys ever seen — a few bits per entry instead of per-key metadata. Periodically all counters are halved ("reset"), which is the aging mechanism.
- **Admission**: when the small window LRU (~1% of capacity, which catches bursts of brand-new hot keys) evicts a candidate, its sketch frequency is compared against the main region's eviction victim; the loser is dropped.
- **Main region** is a segmented LRU (probation → protected) for recency behavior within the admitted set.

The payoff: one-hit wonders — the majority of keys in most real traces — never pollute the main cache at all. W-TinyLFU tops published hit-ratio benchmarks across database, search, and web traces, often beating ARC and plain LRU by wide margins at small cache sizes.

> **Deep dive:** The senior framing is "eviction picks the least valuable resident, but admission prevents low-value keys from becoming residents." An eviction-only cache must let every scanned key in and then spend capacity aging it out; an admission filter rejects it at the door for the cost of a sketch lookup. That inversion is why W-TinyLFU wins benchmarks — say it in one sentence and you've separated yourself from candidates who only know LRU.

### ARC and 2Q (overview)

**ARC** (Adaptive Replacement Cache, IBM 2003) keeps two live lists — T1 (seen once, recency) and T2 (seen twice+, frequency) — plus two *ghost lists* (B1, B2) holding only the keys of recent evictions from each. A hit in ghost B1 means "recency is being under-served, grow T1"; a hit in B2 grows T2. The cache continuously self-tunes the recency/frequency split with no tuning knob, and is scan-resistant (a scan fills only T1). ZFS uses a variant; IBM holds the patent, which limited adoption. **2Q** is the simpler ancestor: a probationary FIFO for first-time keys, promotion to the main LRU only on re-access — one re-reference required for tenure, which alone defeats most scan pollution.

### The scan-resistance problem

LRU's classic failure: any one-pass sequential scan — a nightly analytics job, a backup, a `SELECT *` migration, a crawler walking every product page — touches each key exactly once, and under LRU *every touched key is instantly the most-recently-used*. The scan evicts your entire hot set for keys that will never be read again, and the hit ratio craters for hours while the working set repopulates.

Defenses all share one idea — one touch shouldn't earn tenure:

- **Segmented LRU (SLRU)**: new entries land in a probationary segment; only a second hit promotes to the protected segment. Scans churn probation and never touch protected.
- **Midpoint insertion** (InnoDB buffer pool): new pages enter ~3/8 from the tail of the LRU list, not the head, and only move to the head ("young" region) if re-accessed after `innodb_old_blocks_time` ms — the time gate specifically defeats scans that touch a page several times quickly.
- **Admission (W-TinyLFU)**: scanned keys have sketch frequency ~1 and lose to any resident; they're never admitted.
- **ARC/2Q**: first-timers are confined to T1/probation by construction.

### Comparison table

| Policy | Hit ratio (typical skewed traces) | Per-op overhead | Scan-resistant | Used by |
|---|---|---|---|---|
| FIFO | Poor | Minimal | No | Simple embedded caches |
| Exact LRU | Good | List update per read; lock contention | **No** | Coding interviews; small local caches |
| CLOCK / FIFO-Reinsertion | ≈LRU | 1 bit per read | No (variants: CLOCK-Pro yes) | OS page caches, buffer pools |
| Redis sampled-LRU | ≈LRU (K≥5) | Sampling on evict only | No | Redis `allkeys-lru` |
| LFU + aging | Better on stable popularity | Counter + decay bookkeeping | Mostly | Redis `allkeys-lfu` |
| SLRU / midpoint | ≈LRU | LRU + segment logic | **Yes** | InnoDB buffer pool, memcached |
| ARC | Better than LRU, self-tuning | 4 lists + ghosts, patented | **Yes** | ZFS (variant) |
| **W-TinyLFU** | **Best published** | Sketch lookup + window | **Yes** | Caffeine, Ristretto (Go) |

### TTL interplay with eviction

Expiry and eviction are orthogonal and both run at once: TTL answers "is this entry still *valid*?" (a correctness/staleness bound), eviction answers "is this entry worth its *memory*?" (a value judgment under pressure).

- Redis expiry is lazy (checked on access) plus active (background sampling of volatile keys ~10×/s, purging expired ones); an expired-but-unvisited key still occupies memory until one of those catches it.
- The `maxmemory-policy` menu is literally this interplay: `noeviction` (writes fail at limit — correct for durable-ish data), `volatile-lru`/`volatile-lfu`/`volatile-ttl`/`volatile-random` (evict only keys that have TTLs — protects non-expiring keys, but if nothing has a TTL you're back to write failures), `allkeys-lru`/`allkeys-lfu`/`allkeys-random` (anything can go — correct for a pure cache).
- Rule of thumb: pure cache → `allkeys-lfu` (or `allkeys-lru` on Redis <4.0); mixed cache + durable structures in one instance → don't do that, but if forced, `volatile-*` with TTLs on the cacheable set; session store where dropping a session logs a user out → `noeviction` with alerting on memory, and capacity-plan instead of evicting.

## Variations & Alternatives

- **Ristretto** (Dgraph, Go) reimplements the TinyLFU admission idea with a "cost" dimension — entries declare a size/cost, and admission compares value-per-byte, not just frequency. Relevant whenever cached objects vary wildly in size.
- **GDSF / size-aware policies**: CDN edges cache objects from 1 KB to 4 GB; evicting one video can be worth a thousand thumbnails, so policies weigh frequency × cost ÷ size. See [CDN Internals](/courses/system-design-patterns/caching-and-cdn/cdn-internals/) for admission at the edge ("cache on second request").
- **CLOCK-Pro and LIRS** bring reuse-distance thinking to page caches (LIRS variants shipped in MySQL and postgres-adjacent systems) — name-drops for "what's beyond LRU" conversations.
- **Random eviction** is not a joke: with a big enough cache and heavy skew, `allkeys-random` is within a few points of LRU with zero metadata — a good example of "know when the dumb thing is fine."
- **No eviction at all**: content-hashed immutable assets never need eviction logic — capacity-plan and let TTL/versioned keys (see [Cache Invalidation & Consistency](/courses/system-design-patterns/caching-and-cdn/cache-invalidation-and-consistency/)) do the lifecycle work.

## Where It Shows Up in Interviews

- **"Implement an LRU cache"** — the perennial coding round, with the standard escalation ladder: make it thread-safe (lock striping or a single mutex — discuss the trade), add TTL (lazy expiry check on `get`), upgrade to LFU (LeetCode 460: frequency buckets, each an LRU list, track `minFreq`). Full treatment in the [LRU LLD chapter](/courses/system-design-patterns/lld-and-gof-patterns/lld-lru-cache/).
- **"Choose `maxmemory-policy` for X"** — session store vs product-catalog cache vs rate-limiter counters; the table above is the answer key. This shows up directly in [Design a Distributed Cache](/courses/system-design/infrastructure-problems/design-a-distributed-cache/), where you must also decide *where* eviction runs (per shard, since each node evicts over its own memory only).
- **The debugging scenario**: "every night at 2 a.m. our cache hit ratio drops from 96% to 40% for an hour — why?" The expected answer is the nightly batch scan polluting an LRU cache, and the fix menu is scan resistance (SLRU/midpoint/admission) or routing the scan around the cache entirely.
- **Staff-level differentiation**: knowing that admission ≠ eviction, that Redis LRU is sampled (and *why* that's fine), and that InnoDB's midpoint insertion exists specifically because of scans.

## Trade-offs & Failure Modes

- **LRU**: one sequential scan evicts the entire hot set — the single most common real-world cache regression. Recency is also blind to popularity: a hot key idle for two minutes dies before a cold key touched one minute ago.
- **LFU**: stale frequency lets yesterday's hot keys squat; new hot keys starve during their ramp. Aging fixes both but adds a tuning knob (decay rate) that's workload-dependent — decay too fast and LFU degenerates to LRU, too slow and squatters persist.
- **Sampled eviction**: evictions are only probabilistically optimal — occasionally a fairly hot key is evicted because the sample missed hotter candidates. Variance shrinks with sample size; it's a knob trading CPU for eviction quality.
- **Metadata overhead at small-object scale**: caching 10 million 100-byte entries with 60 bytes of policy metadata each means ~38% of memory is bookkeeping. This is why Redis packs LRU-clock/LFU-counter into 24 bits of the existing object header and why TinyLFU's sketch (a few bits per key, off-entry) matters.
- **Admission's edge case**: a strict frequency filter can briefly reject a *newly* hot key whose sketch count hasn't caught up — W-TinyLFU's window LRU exists precisely to catch such bursts before the filter sees them. Quote this if asked "when does TinyLFU lose."
- **Eviction under memory pressure is itself work**: at the memory limit, every write pays an eviction; a sudden key-space expansion turns the cache into an eviction treadmill with falling hit ratio. Monitor evictions/sec next to hit ratio — a rising eviction rate at flat traffic means the working set outgrew memory.

> **Pitfall:** Don't conflate "expired" with "evicted" when debugging. A falling hit ratio with low evictions/sec and normal memory points at TTLs (mass synchronized expiry, missing jitter); high evictions/sec at the memory ceiling points at an undersized cache or working-set growth. The two have different fixes and different dashboards.

## Interview Follow-up Questions

**Q: How do you implement LRU with O(1) get and put?**
A: Hash map from key to node, doubly-linked list in recency order; `get` relinks the node to the head, `put` at capacity unlinks the tail and deletes its map entry. Every operation is a hash lookup plus constant pointer surgery — no traversal anywhere.

**Q: How would you make an LRU cache scan-resistant?**
A: Require a second touch for tenure: segment it (probationary + protected à la SLRU), or insert new entries mid-list like InnoDB's midpoint scheme, or put a frequency-based admission filter in front (TinyLFU). All three ensure a one-pass scan churns only the probationary fraction and never displaces the proven hot set.

**Q: Why does Redis use sampled LRU instead of exact LRU?**
A: Exact LRU costs 16 bytes of pointers per key plus a list write on every read, with lock contention at scale — for ordering precision the hit ratio doesn't need. Sampling 5 random keys and evicting the oldest (with a candidate pool retained across rounds) approximates LRU closely at near-zero per-read cost, and raising `maxmemory-samples` to 10 makes it nearly exact.

**Q: Design LFU aging — how do you stop old hot keys from squatting?**
A: Decay counters over time: Redis halts squatting by periodically decrementing its 8-bit logarithmic counters based on elapsed time (`lfu-decay-time`), while TinyLFU halves the entire sketch when total observations hit a threshold. Either way, frequency becomes "recent frequency," so a key must keep earning its slot.

**Q: What is the one-sentence insight of W-TinyLFU?**
A: Keep an approximate frequency sketch of *all* traffic and use it as an admission filter — a new key enters the cache only if it's historically more frequent than the entry it would evict — so one-hit wonders are rejected at the door instead of polluting the cache and aging out slowly.

**Q: Pick a policy: (a) user-session store, (b) product-page cache, (c) analytics service scanned nightly by a batch job.**
A: (a) `noeviction` with TTL-based expiry and capacity alerting — evicting a live session is a logout, i.e., a correctness bug. (b) `allkeys-lfu` — product popularity is heavily skewed and stable enough that frequency beats recency. (c) A scan-resistant design — SLRU/midpoint or a TinyLFU cache — or better, have the batch job bypass the cache entirely.

**Q: How do TTL expiry and eviction interact in Redis?**
A: They're independent mechanisms: expiry enforces validity (lazy on-access checks plus an active background sampler), eviction enforces the memory ceiling via `maxmemory-policy`. The `volatile-*` policies couple them — only TTL-bearing keys are evictable — which protects durable keys but fails writes if nothing carries a TTL.

**Q: When is random eviction good enough?**
A: When the cache is large relative to the working set and access is heavily skewed — hot keys are so frequently re-set that random eviction rarely lands on one that stays gone. It costs zero metadata and zero per-read work, which is why `allkeys-random` exists and why "measure before adding cleverness" is the right instinct.

## Resources

- [TinyLFU: A Highly Efficient Cache Admission Policy (Einziger, Friedman, Manes)](https://arxiv.org/abs/1512.00727) — the W-TinyLFU paper: frequency sketch, admission filter, window design, and the benchmark tables you'll want to cite.
- [Caffeine wiki: Efficiency & Design](https://github.com/ben-manes/caffeine/wiki/Efficiency) — Ben Manes's hit-ratio comparisons of LRU/ARC/LIRS/W-TinyLFU on real traces, plus the engineering write-up of how Caffeine implements it lock-free.
- [Redis docs: Key eviction (`maxmemory-policy`)](https://redis.io/docs/latest/develop/reference/eviction/) — authoritative description of sampled-LRU, the candidate pool, the 24-bit LFU counter, and every policy option; the exact text interviewer questions are drawn from.
- [ARC: A Self-Tuning, Low Overhead Replacement Cache (Megiddo & Modha, FAST '03)](https://www.usenix.org/conference/fast-03/arc-self-tuning-low-overhead-replacement-cache) — skim for the ghost-list adaptation idea; the mechanism is more quotable than the math.
- [MySQL 8.4 Reference: InnoDB Buffer Pool (midpoint insertion)](https://dev.mysql.com/doc/refman/8.4/en/innodb-buffer-pool.html) — the production scan-resistance design hiding inside every MySQL install: 3/8 midpoint, young/old sublists, `innodb_old_blocks_time`.
- [Ristretto: A high-performance Go cache (Dgraph blog)](https://dgraph.io/blog/post/introducing-ristretto-high-perf-go-cache/) — TinyLFU admission plus cost-based eviction in a modern implementation; good for the "how would you build this today" angle.
