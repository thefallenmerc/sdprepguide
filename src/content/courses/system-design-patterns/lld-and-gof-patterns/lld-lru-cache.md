---
title: "LLD: LRU Cache"
description: "The classic coding-meets-design problem: O(1) get/put with hashmap + doubly linked list, then thread safety and eviction policies."
order: 21
status: stub
chapterType: problem
difficulty: intermediate
tags: [lld, lru, caching, data-structures, concurrency]
companies: [Google, Amazon, Microsoft, Zepto]
---

## Problem Statement

- Design an in-memory LRU cache with O(1) `get` and `put`, capacity-based eviction — then extend to pluggable eviction policies, TTL, and concurrent access.

## Functional Requirements

- `get(key)` returns value and marks recency; `put(key, value)` inserts/updates and evicts the least-recently-used entry at capacity.
- Extensions interviewers add: TTL per entry, `delete`, eviction callbacks/listeners.

## Non-Functional Requirements

- Strict O(1) for both operations; generic over key/value types.
- Thread-safe variant with better throughput than one global lock.

## Capacity Estimation

- Memory math: entry overhead (node pointers + map entry) vs payload — why 1M entries costs ~3-4× the raw data size.

## API Design

- `Cache<K,V>` interface: `get(K) -> Optional<V>`, `put(K, V)`, `remove(K)`, `size()`; constructor takes capacity + EvictionPolicy.

## Data Model

- Class diagram outline: LRUCache, Node (key, value, prev, next), DoublyLinkedList (head/tail sentinels), HashMap<K, Node>.
- Why the node stores the key: needed to delete the map entry on eviction.

## High-Level Design

- Key classes/interfaces: EvictionPolicy strategy (LRU, LFU, FIFO) so the cache core is policy-agnostic; CacheListener observer for eviction events.
- Mermaid classDiagram: cache composition of map + list, policy interface with implementations.

## Deep Dives & Bottlenecks

- Thread safety ladder: synchronized wrapper → read-write lock (why it barely helps when get mutates recency) → segmented/striped locks → lock-free approximations.
- How production caches cheat: Caffeine's window-TinyLFU and buffered recency updates instead of strict LRU.

## Trade-offs

- Strict LRU (exact, contended) vs sampled/approximate LRU (Redis) vs TinyLFU (better hit rate, complexity); intrusive nodes vs LinkedHashMap reuse.

## Interview Follow-up Questions

- 5-8 pushes: implement LFU in O(1), add TTL with lazy vs active expiry, cache stampede on miss, sizing by bytes not count, sharding the cache across cores.

## Resources

- LeetCode 146/460 discussions, Caffeine design wiki (TinyLFU), Redis approximate-LRU blog post, Java LinkedHashMap accessOrder docs.
