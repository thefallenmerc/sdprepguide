---
title: "Redis Internals"
description: "The single-threaded event loop, core data structures, and memory encodings that make Redis fast — and its limits."
order: 1
status: stub
chapterType: concept
difficulty: intermediate
tags: [redis, event-loop, data-structures, memory]
---

## What & Why

- Why "it's just a hash map in RAM" undersells Redis: purpose-built data structures with O(1)/O(log N) operations over the network.
- The single-threaded event loop as a feature: no locks, predictable latency — and the story of what recent versions moved off-thread (I/O threads, background ops).

## How It Works

- Event loop mechanics: epoll/kqueue multiplexing, command execution as atomic units, why one slow command (KEYS, SMEMBERS on huge sets) stalls everyone.
- Core structures and their encodings: SDS strings, listpack/quicklist, hashtable vs listpack hashes, skiplist + dict for sorted sets, intset.
- Memory management: encoding upgrades at threshold sizes, maxmemory + eviction policies (LRU/LFU approximations), keyspace expiry (lazy + active).

## Variations & Alternatives

- Valkey fork, KeyDB (multithreaded), Dragonfly (shared-nothing multithreaded) — what they change and what they keep.
- Memcached comparison: multithreaded plain cache vs Redis's structures and persistence.

## Where It Shows Up in Interviews

- "Why is Redis fast?" — the correct layered answer (RAM, event loop, data structures, RESP protocol).
- Choosing data structures for features: sorted set for leaderboard, hash for session object, stream for feed.

## Trade-offs & Failure Modes

- Single-thread ceiling: one hot instance can't use more cores — shard or pipeline.
- Big-key hazards: multi-MB values blocking the loop, unbounded lists, expiry storms.
- Memory fragmentation and copy-on-write spikes during persistence.

## Interview Follow-up Questions

- What happens to other clients while a 10M-member SMEMBERS runs? What's the fix (SSCAN)?
- How does Redis approximate LRU, and why not exact LRU?
- When does a hash silently change encoding, and why does it matter for memory?

## Resources

- Curated links: Redis docs (data types, eviction), antirez blog posts on internals, "Redis Explained" architecture write-ups.
