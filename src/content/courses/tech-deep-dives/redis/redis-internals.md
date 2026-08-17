---
title: "Redis Internals"
description: "The single-threaded event loop, threaded I/O, core data-structure encodings, and the memory model that make Redis fast — and where those choices break down."
order: 1
status: complete
chapterType: concept
difficulty: intermediate
tags: [redis, event-loop, data-structures, memory, encodings]
companies: [Amazon, Google, Meta, Uber, Twitter, Stripe]
---

## What & Why

"Redis is just a hash map in RAM" is the answer that ends a phone screen and stalls an on-site. It is technically true and misses everything an interviewer is probing for. Redis is fast because four decisions compound: it keeps the entire dataset in memory, it executes commands on a **single thread** so every command is atomic and lock-free, it ships **purpose-built data structures** (sorted sets, hyperloglogs, streams) that turn O(N) application code into O(log N) server-side primitives, and it speaks a trivially cheap wire protocol (RESP) that a client can pipeline.

The reason this matters in an interview is that each of those decisions is also a *ceiling*. In-memory means your working set must fit in RAM and eviction becomes a design problem. Single-threaded means one hot key or one `KEYS *` stalls every other client on that instance — you cannot buy your way out with a bigger box past a point; you shard. Purpose-built structures mean choosing the wrong encoding silently triples your memory. A senior answer names the mechanism *and* the failure mode in the same breath.

> **Interview tip:** When asked "why is Redis fast?", answer in layers — RAM, event loop, data structures, protocol — then immediately volunteer the matching limit for each. That structure signals you have operated Redis, not just read about it.

## How It Works

### The single-threaded event loop

Redis's core is a classic reactor loop built on `ae`, its own event-library wrapper over the OS multiplexer — `kqueue` on macOS/BSD, `epoll` on Linux, `evport` on Solaris. The loop does roughly this:

```mermaid
flowchart TD
  A[Event loop tick] --> B{kqueue/epoll wait}
  B -->|readable fd| C[Read command bytes into client buffer]
  C --> D[Parse RESP + dispatch command]
  D --> E[Execute command to completion<br/>atomic, no preemption]
  E --> F[Queue reply in output buffer]
  F --> G[beforeSleep: fsync AOF, flush replies]
  G --> A
  B -->|timer| H[serverCron: active expiry,<br/>eviction, stats, resize]
  H --> A
```

The load-bearing property is that **command execution is not preempted**. Once `HSET` or `ZADD` starts running on the main thread, it runs to completion before any other command touches the keyspace. That is why `INCR` is atomic without a lock, why `MULTI/EXEC` and Lua scripts can guarantee isolation trivially, and why Redis has no reader-writer lock overhead. It is also why a single `SMEMBERS` on a 10-million-element set — an O(N) command — blocks *every* other client for the entire scan. There is no fairness, no time-slicing. One slow command is a latency incident for the whole instance.

> **Pitfall:** `KEYS *`, `SMEMBERS`, `HGETALL` on a huge hash, `FLUSHALL` on a large DB, and `DEL` of a multi-GB key are all O(N) main-thread stalls. Use `SCAN`/`SSCAN`/`HSCAN` cursors and `UNLINK` (lazy, background free) instead.

### What actually moved off-thread

Redis is often called single-threaded, but that describes *command execution*, not the process. Several things have always run on background threads or child processes:

| Version | What became threaded/async | Why |
| --- | --- | --- |
| Always | RDB/AOF-rewrite via `fork()` child | Snapshot without blocking the loop |
| 4.0 | `UNLINK`, lazy `FLUSH*`, async eviction (bio threads) | Freeing huge keys off the main thread |
| 6.0 | **Threaded I/O** (`io-threads`) | Parallelize socket read/parse and reply write |
| 7.x | Improvements to threaded I/O, functions | Throughput on multi-core boxes |

Threaded I/O (6.0+) is the subtle one. It parallelizes reading bytes off sockets and writing replies back, using a pool of I/O threads, but the **command still executes on the single main thread**. So threaded I/O helps a network-bound instance (lots of small commands, big fan-out replies) but does nothing for a CPU-bound hot command. Naming this distinction is a strong signal.

### Core data structures and their encodings

Every Redis value has a logical *type* (string, list, hash, set, zset, stream) and a physical *encoding* that Redis picks based on size and content. The encoding is where the memory and latency story lives.

| Type | Small encoding | Large encoding | Threshold config |
| --- | --- | --- | --- |
| String | `int` (shared integers) / `embstr` (≤44B) | `raw` (SDS) | 44 bytes for embstr |
| List | `listpack` | `quicklist` (linked list of listpacks) | `list-max-listpack-size` |
| Hash | `listpack` | `hashtable` | `hash-max-listpack-entries/value` |
| Set | `intset` (all ints) / `listpack` | `hashtable` | `set-max-intset-entries`, `set-max-listpack-entries` |
| Sorted set | `listpack` | `skiplist` + `hashtable` | `zset-max-listpack-entries/value` |

A few mechanics worth knowing precisely:

- **SDS (Simple Dynamic String)** backs every string and key. It stores length and free capacity in a header, so `STRLEN` is O(1), appends amortize, and the buffer is binary-safe (embedded nulls are fine). `embstr` allocates the `robj` header and the SDS contiguously so a short string is one allocation and cache-friendly; `raw` splits them.
- **listpack** (which replaced the older `ziplist` in 7.0) is a single flat, contiguous blob with no per-element pointers. It is cache-friendly and memory-dense for small collections but O(N) to scan and update. When a hash/list/set/zset outgrows its thresholds, Redis converts it — permanently — to a pointer-based structure.
- **Sorted sets** are the crown jewel: a `skiplist` for range/rank queries (O(log N) `ZRANGEBYSCORE`, `ZRANK`) plus a parallel `hashtable` mapping member → score for O(1) `ZSCORE`. That dual structure is why a leaderboard is a one-liner in Redis and a project in Postgres. The skip list itself is worth understanding in depth — see [Skip Lists](/courses/system-design-patterns/probabilistic-structures/skip-lists/).
- **intset** stores an all-integer set as a sorted array of the smallest int width that fits, giving extremely dense storage until you add a non-integer or exceed the entry limit.

> **Deep dive:** Encoding conversions are one-way and triggered by *either* crossing the entry count *or* any single element exceeding the value-size limit. A hash of 500 tiny fields stays a `listpack`; add one 100-byte field value and, if it beats `hash-max-listpack-value` (default 64), the whole hash converts to a `hashtable` — often a 3-5× memory jump. This is why "store the big blob as its own key, not as a hash field" is real advice.

### Memory model and expiration

Redis tracks memory against `maxmemory`. When you cross it, the configured `maxmemory-policy` decides what happens: reject writes (`noeviction`), or evict keys by approximate LRU, approximate LFU, random, or TTL-based order. Both LRU and LFU are **approximate** — exact LRU would require a global doubly linked list updated on every access, which is memory and cache expensive. Instead each object carries a 24-bit LRU/LFU field, and on eviction Redis samples a handful of keys (`maxmemory-samples`, default 5) and evicts the best candidate from the sample. LFU (added in 4.0) uses a logarithmic counter with time-based decay, which handles the "scanned once, never again" pollution that plain LRU suffers. The policy trade-offs are covered in [Eviction Policies](/courses/system-design-patterns/caching-and-cdn/eviction-policies/).

Key expiration uses two mechanisms in tandem:

1. **Lazy expiration** — when a client touches a key, Redis checks its TTL and deletes it if expired. Cheap, but a key nobody reads sits in memory forever.
2. **Active expiration** — `serverCron` runs ~10×/sec, samples 20 random keys from the expires table, deletes the expired ones, and if more than 25% were expired it immediately repeats. This probabilistically bounds the fraction of stale keys without scanning the whole keyspace.

> **Pitfall:** Setting millions of keys to expire at the same instant (e.g. all sessions at midnight) creates an **expiry storm** — active expiration loops hard and lazy deletes pile onto reads, spiking latency. Add jitter to TTLs, the same fix you use against cache stampedes.

## Variations & Alternatives

- **Valkey** — the Linux Foundation fork created after Redis relicensed away from BSD in 2024. API- and RDB-compatible; the default many clouds (AWS, GCP) now ship. For interview purposes, "Redis internals" and "Valkey internals" are the same story.
- **KeyDB** — a multithreaded fork that runs commands on multiple threads with a lock per keyspace shard. Higher single-node throughput, at the cost of the clean atomicity model.
- **Dragonfly** — a from-scratch, shared-nothing multithreaded rewrite that partitions the keyspace across cores (VLL-style) and claims large vertical-scaling wins on a single box, trading exact Redis semantics on some commands.
- **Memcached** — the honest baseline: multithreaded, slab-allocated, plain key→blob cache with no persistence, no rich structures, no replication. It scales across cores natively and is simpler, which is exactly why "we only need a dumb LRU cache" sometimes points to Memcached over Redis.

## Where It Shows Up in Interviews

- **"Why is Redis fast?"** — the layered answer above, with a limit per layer.
- **"Pick a data structure for X."** — sorted set for a leaderboard or a rate-limiter sliding-window log, hash for a session/object, list for a simple queue, stream for an event log with consumer groups, HLL for unique-visitor counts. See [Design a Distributed Cache](/courses/system-design/infrastructure-problems/design-a-distributed-cache/) and [Design a Rate Limiter](/courses/system-design/foundational-problems/design-a-rate-limiter/).
- **"What breaks at scale?"** — hot keys, big keys, single-core ceiling, and the sharding answer that follows.

## Trade-offs & Failure Modes

| Strength | The matching failure mode |
| --- | --- |
| Single thread → atomic, lock-free | One O(N) command or hot key stalls all clients; can't use extra cores |
| In-memory → microsecond latency | Working set must fit in RAM; eviction becomes a design problem |
| Rich encodings → dense + fast | Silent encoding upgrades multiply memory; big values block the loop |
| `fork()` for persistence | Copy-on-write memory spike; write-heavy instances need ~2× RAM headroom |

- **Big-key hazard:** a single multi-MB value or an unbounded list/zset makes every operation on it an O(N) main-thread stall and makes deletion (`DEL`) a blocking free. Cap collection sizes and use `UNLINK`.
- **Fragmentation:** the allocator (jemalloc) can leave a large `mem_fragmentation_ratio` after churn; `activedefrag` helps but costs CPU.
- **COW spikes:** during `BGSAVE`/AOF-rewrite the forked child shares pages copy-on-write; a burst of writes to the parent copies many pages, potentially doubling RSS. This ties directly into the persistence chapter.

## Interview Follow-up Questions

**Q: A client runs `SMEMBERS` on a 10-million-member set. What do other clients experience, and what's the fix?**
Every other client is blocked for the full duration of the scan — single-threaded execution means no interleaving, so you see a multi-hundred-millisecond latency spike across the whole instance. The fix is `SSCAN` with a cursor, which returns bounded batches and yields the loop between them; if you frequently need the whole set, reconsider the data model.

**Q: How does Redis approximate LRU, and why not exact LRU?**
Each object stores a 24-bit access clock; on eviction Redis samples `maxmemory-samples` keys and evicts the least-recently-used *of the sample*. Exact LRU needs a global linked list mutated on every access — extra memory per key and cache-unfriendly pointer churn. Sampling gets within a few percent of exact LRU at a fraction of the cost, and LFU sampling handles scan pollution better.

**Q: When does a hash silently change encoding, and why care?**
When it crosses `hash-max-listpack-entries` (default 128) *or* any field value exceeds `hash-max-listpack-value` (default 64 bytes), the hash converts from a compact `listpack` to a pointer-based `hashtable` — often several times more memory. It matters for capacity planning: a million "small" hashes can quietly cost far more than your estimate if one field tips them over.

**Q: Does Redis 6's threaded I/O make hot commands faster?**
No. Threaded I/O parallelizes only socket reads and reply writes; command execution stays on the single main thread. It helps network-bound workloads with large replies or high connection counts, not a CPU-bound `ZUNIONSTORE` on a big set.

**Q: You have one instance at 100% CPU on a 16-core box. What do you do?**
Redis can't use the other cores for command execution, so vertical CPU won't help. Options: pipeline to amortize round-trips, move O(N) commands off the hot path, run multiple instances (one per core) behind a proxy or Redis Cluster to shard the keyspace, and hunt for a hot key that a single instance can't spread.

**Q: What's the difference between `DEL` and `UNLINK`?**
`DEL` frees the value synchronously on the main thread — fine for small keys, a stall for huge ones. `UNLINK` unlinks the key immediately and hands the memory reclamation to a background thread, so removing a multi-GB structure doesn't block other clients.

## Resources

- [Redis Data Types](https://redis.io/docs/latest/develop/data-types/) — the official reference for every type and its operations; skim the "encoding" notes.
- [antirez — "Redis latency spikes and the 99th percentile"](http://antirez.com/news/51) — Salvatore Sanfilippo (Redis's creator) on exactly how single-threaded execution shapes tail latency.
- [Redis LRU/LFU cache eviction docs](https://redis.io/docs/latest/develop/reference/eviction/) — the approximate-LRU sampling and LFU decay explained by the maintainers.
- [Redis `OBJECT ENCODING` reference](https://redis.io/docs/latest/commands/object-encoding/) — the command you'll use in the hands-on lab to watch encodings flip.
- [Dragonfly architecture write-up](https://www.dragonflydb.io/blog/scaling-performance-redis-vs-dragonfly) — a clear contrast of shared-nothing multithreading vs Redis's single-thread model.
- [Redis specifications on GitHub](https://github.com/redis/redis-specifications) — source-level notes on RDB, listpack, and the protocol for going deeper.
