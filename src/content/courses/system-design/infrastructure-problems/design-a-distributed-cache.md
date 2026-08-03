---
title: "Design a Distributed Cache (Redis/Memcached)"
description: "Cache cluster internals: approximated LRU, consistent-hash sharding, hot keys, stampede protection, and the cache-aside contract."
order: 2
status: complete
chapterType: problem
difficulty: intermediate
tags: [caching, consistent-hashing, eviction, hot-keys, stampede]
companies: [Meta, Amazon, Twitter, Flipkart, Atlassian]
---

## Problem Statement

Design a shared, in-memory key-value cache tier — Redis-Cluster-lite — that sits in front of slow storage and absorbs millions of GETs per second at sub-millisecond latency. Data fits in RAM across a fleet of nodes; losing a node is survivable; losing the whole tier means the database melts.

Two problems are intertwined here and interviewers probe both: the **cluster itself** (sharding, eviction, replication, resharding) and the **contract with clients** (cache-aside semantics, invalidation races, stampedes). Strong candidates are distinguished less by naming Redis and more by explaining *why* caches make different choices than databases — approximated LRU, async replication, no persistence — because a cache is allowed to be wrong briefly but never allowed to be slow.

## Functional Requirements

- `get(key)` / `set(key, value, ttl)` / `delete(key)`; values up to ~1 MB (opaque bytes).
- `mget(keys...)` batch reads — dominant in page-rendering workloads.
- Atomic primitives: `incr`, `compare-and-swap` — enough to build rate limiters and locks on top.
- TTL per key; expired keys never returned.
- Cluster can grow/shrink **without a full cache wipe** — a cold restart of the tier is an outage, not an inconvenience.

Out of scope: rich data structures (sorted sets, streams), multi-key transactions, durability guarantees. Scope this explicitly — every one of those fights the latency goal.

## Non-Functional Requirements

- **Latency**: p50 < 200 µs, p99 < 1 ms in-region. This budget forbids disk on the read path and forbids consensus on the write path.
- **Hit ratio is the real SLO** (target ≥ 99% for the primary workload). Availability of the cache matters mainly because misses become database load.
- **Graceful degradation at the memory ceiling**: when full, evict predictably (LRU-ish); never stall or swap.
- **Weak consistency is acceptable**: stale reads for a bounded window are fine; the database remains the source of truth.
- Single-node loss loses ≤ 1/N of cached data (no modulo-hash cliff).

> **Interview tip:** Say early: "the cache is allowed to lose data, so I'll spend my complexity budget on latency and hit ratio, not durability." That one sentence justifies async replication, no fsync, and approximate eviction — and shows you design to requirements rather than cargo-culting database machinery.

## Capacity Estimation

Workload: 2 M reads/sec peak, 200 K writes/sec, 99% target hit ratio.

**Working set sizing**

- Hot objects: 500 M keys × (avg 2 KB value + ~100 B key/metadata overhead) ≈ **1.05 TB** logical.
- Hash-table + allocator overhead ~1.3× → **~1.4 TB** RAM for data. With one async replica per shard: **2.8 TB** fleet RAM.
- At 64 GB usable cache RAM per node (of 96 GB, leaving headroom for fragmentation and connection buffers): `1.4 TB ÷ 64 GB ≈ 22 primaries` + 22 replicas → **~45 nodes**.

**Throughput per node**

- A single-threaded event-loop node sustains ~100–200 K simple ops/sec (the bottleneck is syscalls and packets-per-second, not memory bandwidth); with pipelining/mget batching, effectively more.
- `2M reads/s ÷ 22 primaries ≈ 90 K ops/s per node` — inside budget, with replicas available to serve reads for hot shards.

**The fragility math interviewers love**

- At 99% hit ratio, DB load = 1% × 2 M = **20 K QPS**.
- Hit ratio drops to 98% → misses double to **40 K QPS**. A 1-point hit-ratio drop *doubled* database load. This is why hit ratio is monitored per-key-class, why cache warmup exists, and why "just restart the cache tier" is never casual.

**Bandwidth sanity check**: 2 M reads/s × 2 KB = 4 GB/s egress fleet-wide, ~180 MB/s per node — fine on 10 GbE; large values (>100 KB) would change this conclusion, which is why value-size caps exist.

## API Design

```
get(key) -> value | MISS
mget(k1, k2, ...) -> [value | MISS, ...]
set(key, value, ttl_seconds)          # unconditional write
add(key, value, ttl)                  # only-if-absent (useful for locks)
cas(key, value, version_token)        # compare-and-swap
delete(key)
incr(key, delta) -> new_value
```

**Where routing lives** is a real design decision:

| Approach | How | Pros | Cons |
|---|---|---|---|
| Smart client | Client library holds shard map, hashes locally | No extra hop; lowest latency | Map distribution problem; N languages × M clients to upgrade |
| Proxy tier (twemproxy/mcrouter) | Stateless proxies own routing | Thin clients; central place for pooling, shadowing, failover | +1 network hop (~100 µs); another fleet to run |
| Gossip cluster (Redis Cluster) | Nodes share slot map; client follows `MOVED`/`ASK` redirects | No proxy fleet; map self-heals | Cluster-aware clients required; redirects during resharding |

Pick smart clients or Redis-Cluster-style for latency-critical paths; a proxy tier when you have heterogeneous polyglot callers (Meta runs mcrouter for exactly this reason).

**Cache-aside contract with clients** (the tier's most important "API" is a convention): on miss → read DB → `set` with TTL; on DB write → write DB **then `delete`** (not `set`) the key. Delete-on-write avoids writing stale data during concurrent updates and lets the next reader load fresh state.

## Data Model

Per node: a **hash table of key → entry**, where entry = `{value bytes, ttl_deadline, lru_clock, flags/version}`.

- **Memory management**: memcached uses **slab allocation** — memory carved into size classes, so frees go back to a class free-list and external fragmentation is bounded; the cost is internal fragmentation (a 1.1 KB value occupies a 1.5 KB chunk). Redis uses jemalloc with rich object encodings; more flexible, but fragmentation ratio (`RSS / logical bytes`) must be watched and can force active defragmentation.
- **Eviction metadata**: not a doubly-linked exact-LRU list. Each entry stores a 24-bit last-access clock; eviction samples K random entries (e.g. 5) and evicts the oldest, optionally keeping a small pool of eviction candidates between rounds.
- **TTL handling**: lazy expiry on read + an active background sampler that repeatedly checks random keys from the TTL-bearing set and deletes expired ones — so memory is reclaimed even for never-read keys.

**Key → node mapping**: consistent hashing with virtual nodes, or its fixed-size cousin, **hash slots** (Redis Cluster: `slot = CRC16(key) mod 16384`, slots assigned to nodes). Slots are easier to reason about and migrate one at a time; classic hashing-with-vnodes is covered in depth in the [distributed KV store chapter](/courses/system-design/foundational-problems/design-a-distributed-key-value-store/). Either way, node loss or addition moves only ~1/N of keys — never the `mod N` full reshuffle.

> **Deep dive:** Why *approximate* LRU? Exact LRU needs a global doubly-linked list: 16 bytes of pointers per entry (real money at 500 M keys) and a list write on **every read**, which serializes the hottest path and wrecks cache-line locality. Random-sampling LRU costs zero pointer writes on hit, and with 5-sample eviction the evicted entry is in the oldest ~20% with high probability — measured hit ratios come within ~1–2% of exact LRU. A cache trades a sliver of eviction precision for read-path speed every time. (Same spirit as LFU approximations: Redis's LFU uses a probabilistic 8-bit counter, and TinyLFU uses count-min sketches.)

## High-Level Design

```mermaid
flowchart TB
  subgraph Clients [App servers - smart clients]
    A1[App + client lib<br/>slot map cached]
    A2[App + client lib]
  end
  subgraph Cluster [Cache cluster - 16384 hash slots]
    subgraph S1 [Shard 1: slots 0-5460]
      P1[Primary] -.->|async replicate| R1[Replica]
    end
    subgraph S2 [Shard 2: slots 5461-10922]
      P2[Primary] -.-> R2[Replica]
    end
    subgraph S3 [Shard 3: slots 10923-16383]
      P3[Primary] -.-> R3[Replica]
    end
  end
  A1 -->|"get: CRC16(key) mod 16384 → shard"| P1
  A2 --> P2
  P1 & P2 & P3 -.gossip: health + slot map.- P2
  A1 -->|on miss: read| DB[(Database<br/>source of truth)]
  A1 -->|on DB write: delete key| P1
```

**Read/write path**: client hashes the key to a slot, sends to that slot's primary. Misses fall through to the database via cache-aside. Each primary asynchronously replicates to one replica; on primary failure, gossip-based failure detection promotes the replica (losing any un-replicated recent writes — acceptable, it's a cache; the worst case is a few extra misses).

**Why async replication is the right call here**: synchronous replication would put a network round-trip inside every `set`, doubling write latency to protect data whose authoritative copy already lives in the database. The replica exists to *preserve hit ratio through failover*, not to guarantee durability. This is the clearest example of cache design diverging from database design — in the KV store chapter, the equivalent choice (quorum writes) is correct because that system *is* the source of truth.

**Resharding / cluster resize** (slot migration, serving traffic throughout):

```mermaid
sequenceDiagram
  participant C as Client
  participant Src as Source node (slot 7000)
  participant Dst as New node
  Note over Src,Dst: Admin: slot 7000 → MIGRATING on Src, IMPORTING on Dst
  loop keys in slot 7000
    Src->>Dst: MIGRATE key (copy, then delete locally)
  end
  C->>Src: GET k (k already moved)
  Src-->>C: ASK redirect → Dst
  C->>Dst: GET k (with ASKING)
  Dst-->>C: value
  Note over Src,Dst: All keys moved: slot ownership flips, gossip announces
  C->>Src: GET k2 (stale map)
  Src-->>C: MOVED 7000 → Dst
  C->>C: refresh slot map, retry
```

Keys move one small batch at a time; `ASK` handles the in-flight window, `MOVED` permanently updates client maps. Adding a node is therefore a background trickle, not a stop-the-world rehash.

## Deep Dives & Bottlenecks

**Thundering herd / cache stampede.** A hot key expires; 10 K in-flight readers miss simultaneously; all 10 K hit the database with the same query; the DB stalls, misses pile up, and the outage feeds itself. Layered defenses:

1. **Request coalescing (single-flight)**: within each app process, the first miss for a key acquires an in-process lock/promise and does the DB read; concurrent requesters await the same promise. Cross-process: a short-TTL `add`-based mutex in the cache ("lock-and-recompute"); losers either wait-and-retry or serve slightly-stale data.
2. **Probabilistic early refresh**: each reader independently recomputes *before* expiry with probability that rises as the deadline nears (XFetch: refresh when `now − β·Δ·ln(rand()) ≥ expiry`, Δ = recompute cost). Expiry stops being a synchronized cliff.
3. **Stale-while-revalidate**: keep serving the expired value for a grace window while one refresher updates it.
4. **TTL jitter**: `ttl × uniform(0.9, 1.1)` prevents mass-expiry of keys set together (deploy-time warmup cohorts all expiring in the same second).

**Hot keys.** A celebrity post's key can exceed a single node's packet-per-second ceiling regardless of shard count — hashing can't spread *one* key. Detect via per-node top-K sampling (heavy-hitter sketches). Mitigate with (a) a tiny in-process **L1 cache** in app servers with a 1–5 s TTL — milliseconds of extra staleness for orders-of-magnitude fan-in reduction; (b) **key replication**: write `k#0…k#9` copies and have readers pick one at random, trading 10× memory for that key and 10 invalidations per write; (c) serve hot-shard reads from replicas.

**The cache-aside race that survives delete-on-write.** Reader misses, reads value v1 from DB; a writer updates DB to v2 and deletes the key; the *slow* reader then sets v1 — the cache now holds stale v1 until TTL. Fixes: **CAS with a version/lease token** — Meta's memcache issues a **lease token** on miss; the later `set` is only accepted if the lease is still valid, and an intervening delete invalidates it. Cheaper fix: keep TTLs short enough to bound the damage, and tolerate it. Never claim cache-aside is race-free; naming this window is a strong-signal moment.

**Memory fragmentation.** Long-lived caches with varied value sizes see RSS grow well above logical bytes (jemalloc bins holding freed-but-unreturned memory). Watch `fragmentation_ratio`; mitigations: slab-class allocation (accept internal waste for external stability), value-size caps, active defrag cycles, or rolling node restarts with pre-warming (replica promotion makes this safe).

**Persistence — why usually none.** Snapshotting (fork + copy-on-write) causes latency spikes and can double memory under write load; append-only-file fsync puts disk in the write path. Since the DB is the source of truth, the standard posture is *no persistence*, replicas for warm failover, and deliberate **warmup** (replay of a key-access log, or shadow traffic) before putting a cold node into rotation. Persistence is only justified when recompute cost is extreme (e.g. ML feature stores) — and then you should say you're really building a KV store, and reach for [that design](/courses/system-design/foundational-problems/design-a-distributed-key-value-store/) instead.

> **Pitfall:** Sizing the cluster by dataset bytes alone. A node can hold a shard's data comfortably and still fall over on ops/sec or packets/sec for that shard's traffic. Always compute both RAM *and* per-node QPS (as in Capacity Estimation), and shard by whichever binds first.

## Trade-offs

| Decision | Chose | Rejected | Why |
|---|---|---|---|
| Eviction | Sampled LRU (approx.) | Exact LRU list | No pointer writes on the read hot path; hit ratio within ~1–2% of exact |
| Replication | Async, 1 replica | Sync/quorum | Cache isn't source of truth; replica protects hit ratio, not durability; sync would double write latency |
| Client coherence | Cache-aside + delete-on-write + TTL | Write-through / write-behind | Simplest contract; write-through wastes cache on never-read writes; write-behind risks losing the only copy of data |
| Persistence | None (warmup on restart) | Snapshot/AOF | Fork spikes and fsync latency violate the p99 budget; DB already durable |
| Sharding | Hash slots / consistent hashing | `hash mod N` | Resize moves ~1/N of keys, not ~all; migration is incremental |
| Hot keys | L1 cache + key replication | "More shards" | Sharding cannot split a single key; only replication or client-local caching can |

## Interview Follow-up Questions

**"A node dies — what fraction of keys miss, with and without consistent hashing?"**
With consistent hashing/slots: ~1/N of keys (its share), and with a promoted replica, nearly zero beyond un-replicated writes. With `hash mod N` and naive renumbering: nearly *all* keys remap → fleet-wide cold cache → the 1%-miss-doubles-DB-load math turns into a database incident.

**"Walk through the read-then-stale-write race in cache-aside and one concrete fix."**
Reader misses and fetches v1; writer commits v2 and deletes the key; slow reader sets v1 → stale until TTL. Fix: lease tokens (Meta) — miss returns a token, an intervening delete invalidates it, so the stale `set` is rejected; TTL bounds any remaining windows.

**"Your hit rate dropped 2 points and the DB is on fire — how do you diagnose?"**
Misses tripled, so: (1) key-space change — a deploy changed key format/TTL (check miss rate by key prefix); (2) eviction pressure — RSS at maxmemory, eviction rate spiked (working set grew or fragmentation ate headroom); (3) topology — node loss or reshard moved slots to cold nodes; (4) a stampede loop on a few hot keys. Per-key-class metrics distinguish these in minutes; fleet-wide averages hide all of them.

**"Why not just make the cache strongly consistent with the database?"**
Strong cache-DB coherence needs 2PC or invalidation-on-commit ordering guarantees across two systems — putting coordination on the microsecond read path to defend data the DB already guards. The pragmatic contract is bounded staleness: delete-on-write + TTL + (optionally) leases. If reads truly need strong consistency, read the DB (possibly its replicas) for that path.

**"When is a local in-process cache better than this distributed tier?"**
When staleness tolerance is seconds and the working set (or its hot head) fits per-process: zero network hops, no hot-key fan-in. Cost: N app processes × copies, and no single point to invalidate — which is why the usual answer is *both*: small L1 in-process over the shared L2 tier.

**"How do you take the cluster from 20 to 30 nodes without hurting hit ratio?"**
Slot migration in small batches during off-peak: new nodes import slots key-batch by key-batch (data moves with the slot, so no cold misses), `ASK`/`MOVED` redirects keep correctness mid-flight, and migration rate is throttled by source-node CPU. Never wipe-and-rehash.

**"Would you cache negative results (key doesn't exist in DB)?"**
Yes, with a short TTL and a distinct sentinel — otherwise every lookup for absent data is a guaranteed DB hit, and an attacker (or a bug) iterating nonexistent ids bypasses the cache entirely. Bloom-filter front-guards are the heavier-duty version.

## Resources

- [Scaling Memcache at Facebook (NSDI '13)](https://www.usenix.org/system/files/conference/nsdi13/nsdi13-final170_update.pdf) — the canonical paper: leases, gutter pools, regional invalidation; source of half the "strong answers" in this chapter.
- [Redis key eviction documentation](https://redis.io/docs/latest/develop/reference/eviction/) — primary source on sampled-LRU/LFU, with the famous plots comparing approximate vs exact LRU precision.
- [Redis Cluster specification](https://redis.io/docs/latest/operate/oss_and_stack/reference/cluster-spec/) — hash slots, MOVED/ASK redirects, and failover; the reference for the resharding sequence above.
- [Optimal Probabilistic Cache Stampede Prevention (Vattani et al., VLDB '15)](https://cseweb.ucsd.edu/~avattani/papers/cache_stampede.pdf) — the XFetch paper: one formula that makes early refresh both simple and provably near-optimal.
- [Thundering Herds & Promises — Instagram Engineering](https://instagram-engineering.com/thundering-herds-promises-82191c8af57d) — a production account of request coalescing with promises; great concrete war story for interviews.
- [Introducing mcrouter — Meta Engineering](https://engineering.fb.com/2014/09/15/web/introducing-mcrouter-a-memcached-protocol-router-for-scaling-memcached-deployments/) — what a proxy routing tier buys you (pools, shadowing, failover) and what it costs.
- [Caching at Netflix: EVCache](https://netflixtechblog.com/announcing-evcache-distributed-in-memory-datastore-for-cloud-c26a698c27f7) — cross-zone replicated caching design; a good contrast on when a cache *does* invest in replication.
