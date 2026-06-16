---
title: "Eviction Policies: LRU, LFU, ARC"
description: "What to drop when memory runs out: recency vs frequency, approximated LRU, TinyLFU, and scan resistance."
order: 2
status: stub
chapterType: pattern
difficulty: intermediate
tags: [lru, lfu, arc, tinylfu, eviction, cache]
companies: [Redis, Caffeine, Memcached, Netflix]
---

## What & Why

- Eviction as the cache's real intelligence: the policy determines your hit ratio at fixed memory
- The two signals: recency (LRU family) vs frequency (LFU family) — and workloads where each wins
- Why this is a double-dip interview topic: policy discussion in HLD, and "implement LRU" as a classic coding round

## How It Works

- Exact LRU: hash map + doubly-linked list, O(1) ops — the coding-round implementation sketched
- Approximated LRU in production: Redis's sampled eviction, CLOCK/second-chance — why exact LRU is too expensive at scale
- LFU with aging (Redis LFU counters), and ARC's adaptive split between recency and frequency ghosts

## Variations & Alternatives

- W-TinyLFU (Caffeine): frequency sketch + admission policy — the modern hit-ratio champion and why admission matters as much as eviction
- Segmented LRU (SLRU) and midpoint insertion (InnoDB buffer pool) for scan resistance
- TTL-based expiry as orthogonal to eviction; Redis maxmemory-policy options mapped to use cases

## Where It Shows Up in Interviews

- "Implement an LRU cache" (LeetCode 146) with follow-ups: thread safety, TTL, LFU upgrade
- Choosing maxmemory-policy for a session store vs a content cache
- Explaining why a batch scan wiped your hit ratio — scan resistance as the senior answer

## Trade-offs & Failure Modes

- LRU's weakness: one sequential scan evicts the entire hot set
- LFU's weakness: stale frequency (yesterday's hot key squats) — aging/decay as the fix
- Sampled eviction variance; metadata overhead per entry at small-object scale

## Interview Follow-up Questions

- 6-8 pushes: LRU in O(1), make it scan-resistant, LFU aging design, policy choice for three named workloads
- Each with a 1-3 sentence model answer

## Resources

- The Caffeine/W-TinyLFU design writeup, Redis eviction docs (maxmemory-policy)
- The ARC paper (skim) and a hit-ratio benchmark comparison post
