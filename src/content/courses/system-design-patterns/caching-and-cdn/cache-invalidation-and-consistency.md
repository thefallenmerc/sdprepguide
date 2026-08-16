---
title: "Cache Invalidation & Consistency"
description: "TTL vs explicit vs CDC-driven invalidation, the update-DB-then-delete-cache race walked step by step, Facebook's leases, versioned keys, and cross-region purge."
order: 3
status: complete
chapterType: pattern
difficulty: advanced
tags: [cache-invalidation, consistency, ttl, leases, cdc, versioned-keys, memcache, cross-region]
companies: [Meta, Cloudflare, Fastly, Shopify, DoorDash]
---

## What & Why

"There are only two hard things in Computer Science: cache invalidation and naming things." The joke survives because the problem is structural, not incidental: a cache entry is a **denormalized copy with no transactional link to its source**. The database has WAL, locks, and MVCC to keep itself consistent; the copy in Redis has whatever discipline *you* built — and the moment a write commits, every cached copy is wrong until something notices. See [Transaction Isolation & MVCC](/courses/system-design-patterns/storage-engines/transaction-isolation-and-mvcc/) for what you're giving up when data leaves the database.

Every invalidation scheme is a point on a staleness-vs-complexity spectrum:

| Regime | Staleness bound | Complexity | Failure behavior |
|---|---|---|---|
| TTL-only | Hard bound = TTL | Trivial | Degrades gracefully — worst case is bounded staleness |
| Explicit invalidation (delete-on-write) | Seconds typical, **unbounded** on missed/raced deletes | Moderate — races everywhere | Silent stale-forever entries without a TTL backstop |
| Event-driven (CDC-fed) | Sub-second typical, replication-lag bound | High — a pipeline to operate | Lag or pipeline outage widens staleness; recoverable via replay |
| Versioned keys | ~Zero for new readers | Low mechanics, needs a pointer authority | Old versions linger as garbage, never as wrong answers |

The business framing decides where you land, per data class — never per system: a product *description* can be 60 s stale (nobody can name the harm); a product *price* stale at checkout is a refund and a support ticket; *inventory* stale at checkout is an oversell, so that read bypasses the cache entirely. The staff-level move is segmenting your data model along this axis before choosing machinery.

## How It Works

### TTL: the backstop everything else stands on

TTL converts "is this correct?" into "how stale can I afford?" — a bounded-staleness contract (see [Consistency Models](/courses/system-design-patterns/distributed-fundamentals/consistency-models/)). Design details that separate seniors from juniors:

- **Jitter**: `TTL = base × (1 ± 0.15)`. Keys warmed together expire together; without jitter every deploy schedules a synchronized miss storm one TTL later.
- **Soft-TTL / stale-while-revalidate**: store a soft expiry inside the value alongside the hard TTL. After the soft deadline, serve the stale value immediately and refresh asynchronously (one refresher, via a lock or coalescing); only a hard-TTL miss makes users wait. RFC 5861 standardizes this for HTTP caches; the same pattern applies app-side.
- **TTL as insurance, not mechanism**: even with perfect event-driven invalidation, keep a generous max TTL (hours). Every other mechanism in this chapter can lose a message; TTL is the only one that cannot fail to eventually fire.

### Explicit invalidation and the write-ordering problem

With cache-aside, the writer touches two systems that don't share a transaction, so you must pick an order — and both orders have a race.

**Delete cache, then write DB** — a concurrent reader misses, reads the *old* DB value, and re-fills the cache before your write commits: stale entry, and you did the delete for nothing. Strictly worse; eliminate it in interviews with one sentence.

**Write DB, then delete cache** (the standard) has a narrower but real race:

```mermaid
sequenceDiagram
    participant R as Reader
    participant W as Writer
    participant C as Cache
    participant DB as Database
    R->>C: GET price:42
    C-->>R: miss
    R->>DB: read → $100 (old value)
    Note over R: reader stalls (GC pause, slow network)
    W->>DB: UPDATE price = $120 (commit)
    W->>C: DEL price:42 (deletes nothing — key absent)
    R->>C: SET price:42 = $100
    Note over C: cache says $100, DB says $120 — stale until TTL
```

The reader's `SET` lands *after* the writer's `DEL`, installing the pre-write value with a full TTL of lifetime. The window is small — it needs a read-miss in flight across a write — but at millions of requests per day, small-probability races are a daily occurrence. This is the **cache-aside inconsistency window**, and narrating this exact interleaving unprompted is one of the highest-signal moves in a caching interview.

Also in this bucket: the delete itself can fail (cache timeout after DB commit). Fire-and-forget deletes mean unbounded staleness; the fixes are retry queues, or moving invalidation off the write path entirely (next section), with TTL as the last-resort bound.

### Facebook's leases: fixing stale-set and thundering herd in one mechanism

The memcache paper's lease mechanism solves the race above *and* miss storms with one primitive:

1. On a miss, memcache returns a **lease token** (a 64-bit nonce bound to the key) to that client; the client reads the DB and does a **lease-set** — the set succeeds only if the token is still valid.
2. A **delete on that key invalidates outstanding lease tokens**. In the diagram above, the writer's `DEL` voids the reader's token, so the reader's stale `SET` is *refused* by the server. Stale-set race: closed.
3. Memcache issues a lease for a missing key at most once per ~10 s; other clients that miss meanwhile are told to **wait briefly and retry** (or are served a marked-stale value if the app opts in). One DB read per hot-key miss instead of thousands — the thundering-herd fix, covered in depth in [Thundering Herd & Cache Stampede](/courses/system-design-patterns/caching-and-cdn/thundering-herd-and-cache-stampede/).

The generalizable idea is **compare-and-set with invalidation fencing**: make the cache refuse writes based on a token acquired before the world changed. You can approximate it on Redis with `WATCH`/Lua-checked version fields.

> **Interview tip:** "Update DB, then delete cache, with leases to close the stale-set race, and a TTL backstop for anything that slips through" is a complete, paper-backed answer to "how do you keep the cache correct?" Deliver it as one sentence, then offer to walk the race diagram.

### Delete vs update on write

Prefer **delete**. Updating the cache from the writer looks like it saves the next reader a miss, but it races with *other writers*: A commits v1, B commits v2, their cache `SET`s land B-then-A, and the cache holds v1 indefinitely — no TTL-miss ever fixes it because reads keep hitting. Deletes are idempotent and commutative: any interleaving of deletes converges to a miss, and the refill reads the DB, which serialized the writers correctly. Update-on-write is defensible only for single-writer keys or when writes carry a monotonic version the cache checks before accepting (at which point you've rebuilt leases).

### Event-driven invalidation: CDC-fed purge

Decouple invalidation from the write path entirely: tail the database's own change stream and turn committed changes into cache deletes.

```mermaid
flowchart LR
    App[App writers] -->|writes only| DB[(Primary DB)]
    DB -->|binlog / WAL| CDC[CDC tailer\nDebezium / McSqueal]
    CDC --> Bus[Kafka topic keyed by entity]
    Bus --> Inv1[Invalidator → region A cache]
    Bus --> Inv2[Invalidator → region B cache]
    Inv1 --> CA[(Cache A)]
    Inv2 --> CB[(Cache B)]
```

Why this is the mature endgame:

- **Completeness**: every committed write appears in the log — including writes from batch jobs, admin consoles, and that one cron script nobody remembers — whereas app-driven deletes only cover code paths that remembered to delete.
- **Ordering**: the log is in commit order; partition the bus by entity key and per-key ordering survives end to end.
- **Resilience**: invalidation lag becomes a measurable, alertable pipeline metric, and an outage is recoverable by replaying the log from the last offset — fire-and-forget deletes offer neither.

Meta's McSqueal does exactly this (MySQL binlog → invalidation fan-out to memcache clusters); the modern open-source equivalent is Debezium → Kafka → a small invalidator consumer. Mechanics of log tailing and the outbox pattern are in [Change Data Capture](/courses/system-design-patterns/messaging-and-eda/change-data-capture/). The cost is honest: you now operate a pipeline, and staleness is bounded by its end-to-end lag (typically tens of milliseconds, but *monitor it* — a stuck consumer silently widens the bound).

### Versioned keys: don't invalidate — change the key

Sidestep invalidation entirely by making cached values immutable:

- **Content-hashed assets**: `app.3f9a2c.js` — deploy new content under a new name, cache the bytes forever (`Cache-Control: immutable`), and flip the reference in the HTML. CDNs live on this; see [HTTP & Browser Caching](/courses/system-design-patterns/caching-and-cdn/http-and-browser-caching/).
- **Per-entity version counters**: cache under `user:42:v7`; writers bump the version (a tiny cached/DB counter), and readers fetch the pointer then the value. Invalidation reduces to one pointer write; old versions are never *wrong*, just garbage for eviction to sweep.
- **Generation numbers**: one namespace-wide epoch (`catalog:gen=1138:*`) makes "invalidate everything" a single increment — the nuclear option done safely, at the cost of a briefly cold cache.

You haven't eliminated the hard problem — the version *pointer* is now the thing that must be fresh — but you've shrunk unbounded staleness on arbitrary values down to one tiny, cheap-to-refresh key.

## Variations & Alternatives

- **Write-through as invalidation avoidance**: route writes through the cache tier and cached keys never diverge — you've traded invalidation complexity for write latency and cache-availability coupling (see [Caching Strategies](/courses/system-design-patterns/caching-and-cdn/caching-strategies/)).
- **Short-TTL-only regimes**: many high-scale shops (notably parts of Netflix's edge) simply run 1–60 s TTLs and no invalidation at all — brutal simplicity, load smoothed by request coalescing. The right answer whenever the product genuinely tolerates the bound.
- **CDN purge at scale**: tag-based purge (Fastly surrogate keys, Cloudflare cache tags) lets one API call purge every URL tagged `product-42` — solving "one entity appears in 500 rendered pages." Fastly's instant purge propagates globally in ~150 ms via a gossip-style broadcast; the general fan-out problem is covered in [Fan-out Patterns](/courses/system-design-patterns/messaging-and-eda/fan-out-patterns/) and [CDN Internals](/courses/system-design-patterns/caching-and-cdn/cdn-internals/).
- **Meta's Polaris**: cache consistency as *observability* — a service that trails writes, samples cached copies, and measures how often and how long caches disagree with the source, catching invalidation bugs as metric regressions instead of user reports. The reported result: memcache serving at "six nines" of measured consistency.
- **Cross-region invalidation**: with async DB replication underneath ([Replication](/courses/system-design-patterns/partitioning-and-replication/replication/)), a remote region's cache delete can complete *before* the row arrives — the next read re-caches the old value from the lagging replica. Meta's fix is the **remote marker**: the writing region sets a marker on the key in the remote region; readers seeing the marker route that read to the primary region (or wait), and the marker clears when the replicated write lands. Alternative: drive each region's invalidation from *its own replica's* apply stream, so deletes are causally ordered after the data they invalidate.

## Where It Shows Up in Interviews

- **The universal follow-up**: any design where you add a cache earns "how do you keep it correct?" The layered answer — TTL backstop, DB-then-delete ordering, leases for the race, CDC when staleness budgets are tight — plus *naming the staleness budget per data class* is the complete response. Expect it verbatim in [Design a Distributed Cache](/courses/system-design/infrastructure-problems/design-a-distributed-cache/).
- **The debugging scenario**: "users see old prices for hours — walk through causes." Enumerate systematically: missing/huge TTL, fire-and-forget delete that failed, stale-set race installing pre-write values, CDC consumer stuck (check lag), browser/CDN layer caching above your invalidation reach, cross-region lag re-caching stale replicas. Ordered enumeration here is exactly what staff interviews screen for.
- **Multi-region designs**: "you delete the cache in region B but its replica hasn't seen the write yet" — the remote-marker discussion above is the prepared answer.
- **The flash-sale special case**: staleness budget = zero for inventory ([Design a Flash Sale System](/courses/system-design/infrastructure-problems/design-a-flash-sale-system/)) — the correct cache strategy for the decrement path is *don't cache it*.

## Trade-offs & Failure Modes

- **The stale-set race** (diagrammed above): rare per-request, inevitable at volume, and invisible without staleness monitoring. Fixes: leases/CAS, or short TTLs as damage control.
- **Lost invalidations**: a delete that times out after DB commit means staleness until TTL — with no TTL, forever. Every explicit-invalidation design needs the sentence "and a max TTL bounds the blast radius of any lost delete."
- **Invalidation storms**: a bulk update (repricing a whole catalog) emits millions of deletes → mass misses → thundering re-fetch against the DB. Mitigate with rate-limited purge, soft-TTL serving during refill, and coalesced refills — the [stampede chapter](/courses/system-design-patterns/caching-and-cdn/thundering-herd-and-cache-stampede/) is the companion here.
- **CDC pipeline lag or death**: staleness bound silently stretches from milliseconds to however long the consumer is stuck. Treat consumer lag as an SLO with paging alerts, and keep the TTL backstop.
- **Purge reaching only some layers**: you invalidated Redis but the CDN, the in-process L1, or the user's browser still holds the old copy. Every cache layer needs its own invalidation story; audit them as a set.
- **Versioned keys' garbage**: old versions occupy memory until evicted, and the version pointer becomes a hot key — cheap problems, but name them.
- **Monitoring staleness** — the failure mode most designs omit entirely: you cannot alert on what you don't measure. Practical recipe: (1) shadow-compare a small sample of cache reads against the source and emit an inconsistency rate; (2) track CDC/invalidation pipeline lag as a first-class SLO; (3) log age-at-serve (now minus written-at, stored in the value) and alert on the p99; (4) Polaris-style, trail every write with a delayed cache probe and measure time-to-convergence. If asked "how do you *know* your invalidation works?", these four are the answer.

> **Pitfall:** "We invalidate on every write, so we don't need TTLs" is the classic trap answer. Explicit invalidation is best-effort by construction — deletes fail, pipelines lag, races slip through, and a code path someone adds next quarter won't send the delete. TTL is the only mechanism whose failure mode is impossible; keep it on every key, even if it's 24 hours.

> **Deep dive:** Why don't we just make the DB write and the cache delete atomic? Because there's no transaction coordinator spanning Postgres and Redis — a 2PC across them would couple availability of both systems on every write and still leave readers racing between the commit points. The industry's actual answers are: derive invalidation from the DB's own commit log (CDC — the log *is* the ordering), or make the cache refuse out-of-date writes (leases/CAS). Both accept asynchrony and control it, rather than pretending to eliminate it.

## Interview Follow-up Questions

**Q: DB write and cache delete — which order, and what still goes wrong?**
A: Write the DB first, then delete the cache: the reverse order lets any concurrent reader re-fill the old value before the DB commit lands. What still goes wrong is the stale-set race — a reader that missed before the write can `SET` the pre-write value after your delete — closed with leases/CAS tokens and bounded by a TTL backstop.

**Q: Design invalidation for a product catalog: 50M SKUs, price and description changes, product pages cached at app tier and CDN.**
A: Segment by staleness budget — descriptions get TTL 5 min with jitter and nothing else; prices get CDC-driven invalidation (binlog → Kafka keyed by SKU → invalidators deleting app-cache keys and firing tag-based CDN purge on `product-{id}`), with a 1-hour max TTL as backstop. Checkout re-reads price from the DB regardless, because the cart is where staleness costs money.

**Q: How do Facebook's leases work, and what two problems do they solve?**
A: On a miss the cache hands the client a token; the client's later set is accepted only if the token is still valid, and any delete on the key voids outstanding tokens — killing the stale-set race. The cache also issues at most one lease per key per ~10 s, telling other missers to wait — collapsing thundering herds to one DB read.

**Q: Delete or update the cache on write?**
A: Delete. Concurrent writers' cache updates can apply in a different order than their DB commits and pin a stale value forever, while deletes commute — any interleaving converges to a miss and the refill reads the correctly-serialized DB. Update-on-write is safe only with a version/CAS check, which is leases by another name.

**Q: How do you invalidate across regions when DB replication is async?**
A: A naive remote delete races the replication stream — the delete lands, then a reader re-caches the stale value from the lagging replica. Either drive each region's invalidations from its own replica's apply log (delete is causally after the data), or use Meta's remote markers: mark the key in the remote region on write, route marked reads to the primary region until the replicated write arrives.

**Q: TTL-only versus event-driven — when is TTL-only the right call?**
A: When the product's staleness budget comfortably exceeds a short TTL (seconds to a minute) and read volume can absorb the refill load — you get one mechanism, zero pipelines, and a failure mode that's bounded by construction. Event-driven earns its operational cost only when budgets are sub-TTL, refills are expensive, or the same data fans out across many layers/regions.

**Q: How would you *measure* whether your cache is actually consistent?**
A: Shadow-sample: on a fraction of cache hits, asynchronously read the source and emit match/mismatch plus staleness age, giving an inconsistency-rate SLO; separately alert on CDC/purge pipeline lag. Meta's Polaris industrializes this — trail every write with delayed probes of the caches and report time-to-convergence — turning invalidation bugs into dashboard regressions instead of user complaints.

**Q: A bulk repricing job just invalidated 5M keys — what happens next and how do you survive it?**
A: Mass misses turn into a coordinated refill storm against the database — an invalidation-triggered thundering herd. Survive it by rate-limiting the purge stream, serving stale-while-revalidate during refill (soft-TTL), and coalescing refills per key so each SKU costs one DB read, not thousands.

## Resources

- [Scaling Memcache at Facebook (NSDI '13)](https://www.usenix.org/system/files/conference/nsdi13/nsdi13-final170_update.pdf) — §3.2 (leases) and §5 (cross-region, remote markers) are the most-cited pages in cache-consistency interviews; read those two sections closely even if you skim the rest.
- [Meta Engineering: Cache made consistent (Polaris)](https://engineering.fb.com/2022/06/08/core-infra/cache-made-consistent/) — consistency as a measured metric, the tracing approach to hunting invalidation bugs, and the "six nines" framing; the best modern answer to "how do you know it works?"
- [RFC 5861: HTTP stale-while-revalidate and stale-if-error](https://www.rfc-editor.org/rfc/rfc5861) — short, readable spec behind soft-TTL serving; the vocabulary transfers directly to app-tier cache design.
- [Debezium documentation](https://debezium.io/documentation/) — the reference open-source CDC stack for binlog/WAL-driven invalidation pipelines; skim the MySQL connector docs to speak concretely about offsets, snapshots, and ordering.
- [Fastly: Instant Purge and surrogate keys](https://www.fastly.com/blog/leveraging-your-cdn-cache-uncacheable-content) — tag-based purge and ~150 ms global propagation; the CDN-scale answer to "one entity, five hundred cached pages."
- [Cloudflare docs: Purge cache by tag](https://developers.cloudflare.com/cache/how-to/purge-cache/purge-by-tags/) — the practical API shape of tag-based invalidation, useful for grounding a CDN purge answer in a real interface.
- [DoorDash Engineering: Building a unified caching layer](https://careersatdoordash.com/blog/how-doordash-standardized-and-improved-microservices-caching/) — a candid production write-up of layered caches, TTL discipline, and staleness observability at a company that shows up in these interview loops.
