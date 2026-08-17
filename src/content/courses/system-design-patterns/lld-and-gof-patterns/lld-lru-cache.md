---
title: "LLD: LRU Cache"
description: "The classic coding-meets-design problem: O(1) get/put with a hashmap plus a doubly linked list, then thread safety, pluggable eviction, and the jump to LFU."
order: 21
status: complete
chapterType: problem
difficulty: intermediate
tags: [lld, lru, caching, data-structures, concurrency, strategy-pattern]
companies: [Google, Amazon, Microsoft, Zepto, Atlassian]
---

## Problem Statement

Design an in-memory **LRU (Least Recently Used) cache** with fixed capacity. Both `get` and `put` must run in **O(1) worst case** (amortized is not good enough for a strong answer). When the cache is full, inserting a new key evicts the entry that was accessed least recently. Then extend the design toward the shape interviewers actually probe: a **pluggable eviction policy** (LRU/LFU/FIFO), TTL, eviction listeners, and a **thread-safe** variant that does better than one global lock.

This problem sits on the boundary between a DSA question and an object-design question. The interviewer is testing two things at once: can you invent the map + doubly-linked-list structure that makes O(1) possible, and can you wrap it in an object model that survives new requirements without a rewrite.

> **Interview tip:** State the invariant early: "the doubly linked list is ordered by recency — head is most-recently-used, tail is the eviction victim — and the hashmap gives O(1) access to any node so I can splice it out and move it to the head in constant time." Saying this up front signals you already know the trick.

## Functional Requirements

- `get(key)` returns the value if present and **marks it most-recently-used**; returns "absent" otherwise.
- `put(key, value)` inserts a new entry or updates an existing one, marking it most-recently-used; if inserting would exceed capacity, **evict the least-recently-used entry first**.
- `remove(key)` deletes an entry; `size()` reports current occupancy.
- **Extensions** interviewers layer on: per-entry TTL with expiry, eviction callbacks/listeners (observer), and a swappable eviction policy so the same container can behave as LRU, LFU, or FIFO.

## Non-Functional Requirements

- **Strict O(1)** for `get`, `put`, and `remove` — no list scan, no sort, no shifting.
- **Generic** over key and value types (`Cache<K,V>`).
- **Thread-safe variant** with higher throughput than a single global lock, because in an LRU even a *read* mutates the recency list — this is the subtle bit that defeats a naive read-write lock.
- Bounded, predictable memory: capacity is a hard ceiling on entry count.

## Capacity Estimation

For LLD this heading is **Scale & Constraints** — the real constraints are the O(1) requirement, concurrency, and per-entry memory overhead, not QPS.

Work through the memory cost of one entry so you can defend "why not just cache everything":

```
Per entry (64-bit JVM, approximate):
  Node object header ..............  16 bytes
  key ref + value ref .............  16 bytes
  prev + next refs ................  16 bytes
  HashMap.Node (hash,key,val,next).  ~48 bytes (incl. bucket array amortized)
  ------------------------------------------------
  Structural overhead .............  ~96 bytes  BEFORE the payload
```

So a cache of 1M small entries costs roughly `1M × (96 + payload)` bytes. If the payload is ~32 bytes, structural overhead is **~3× the raw data**. That number is the argument for (a) bounding capacity, (b) sizing by *bytes* not *count* when values vary, and (c) why production caches obsess over per-entry footprint.

- **Concurrency target:** the contended path is recency mutation on every `get`. Assume a read-heavy 90/10 workload where "reads" still write to the list.
- **Object counts:** exactly `capacity` nodes + `capacity` map entries + 2 sentinel nodes, steady-state. No unbounded growth is the whole point.

## API Design

A small interface keeps the eviction policy swappable:

```java
interface Cache<K, V> {
    Optional<V> get(K key);
    void put(K key, V value);
    boolean remove(K key);
    int size();
}

// Construction wires in a policy and an optional listener:
Cache<String,byte[]> c = new PolicyCache<>(
        /*capacity*/ 10_000,
        EvictionPolicy.lru(),
        (key, val, cause) -> metrics.evicted(cause));   // eviction listener
```

Key signature choices worth defending:
- `get` returns `Optional<V>` (or a nullable ref) — never a sentinel value, so `null` payloads and "absent" don't collide.
- The **eviction listener** is a callback fired *inside* the write path but after the structure is consistent, so a listener that re-enters the cache doesn't corrupt it.
- Capacity and policy are constructor args, not mutable globals — a cache is configured once.

## Data Model

```mermaid
classDiagram
    class Cache~K,V~ {
        <<interface>>
        +get(K) Optional~V~
        +put(K, V) void
        +remove(K) boolean
        +size() int
    }
    class LRUCache~K,V~ {
        -int capacity
        -Map~K, Node~ index
        -DoublyLinkedList list
        +get(K) Optional~V~
        +put(K, V) void
    }
    class DoublyLinkedList {
        -Node head
        -Node tail
        +addFront(Node) void
        +moveToFront(Node) void
        +removeTail() Node
        +remove(Node) void
    }
    class Node~K,V~ {
        +K key
        +V value
        +long expireAt
        +Node prev
        +Node next
    }
    class EvictionPolicy~K~ {
        <<interface>>
        +onAccess(K) void
        +onInsert(K) void
        +evictionCandidate() K
    }
    class CacheListener~K,V~ {
        <<interface>>
        +onEvict(K, V, Cause) void
    }
    Cache <|.. LRUCache
    LRUCache *-- DoublyLinkedList : owns
    LRUCache o-- Node : indexes
    DoublyLinkedList *-- Node : links
    LRUCache ..> EvictionPolicy : delegates order
    LRUCache ..> CacheListener : notifies
```

> **Pitfall:** The `Node` stores the **key**, not just the value. When you evict the tail, you must delete its entry from the hashmap — and to do that you need the key. Forgetting this is the single most common LRU bug: the list shrinks but the map leaks, so `size()` and memory drift apart.

## High-Level Design

The engine is a **hashmap for O(1) location** plus a **doubly linked list for O(1) reordering**, held together by one invariant: *list order equals recency order*.

**Why a doubly linked list specifically.** To move a touched node to the front in O(1) you must unlink it from its current position without walking the list. That requires the node to know both neighbours (`prev` and `next`) so you can splice it out with `prev.next = next; next.prev = prev`. A singly linked list would force an O(n) search for the predecessor — killing the O(1) guarantee.

**Why sentinel head/tail nodes.** Two dummy nodes at the ends mean insert-at-front and remove-at-tail never hit a `null` check. Every real node always has a non-null `prev` and `next`, so the splice code has no special cases — fewer branches, fewer bugs.

The mechanics of a `get(key)` hit:

```mermaid
sequenceDiagram
    participant C as Caller
    participant M as HashMap
    participant L as DoublyLinkedList
    C->>M: index.get(key)
    M-->>C: Node n  (O(1))
    C->>L: moveToFront(n)
    Note over L: n.prev.next = n.next<br/>n.next.prev = n.prev<br/>splice n after head
    L-->>C: done  (O(1))
    C-->>C: return n.value
```

A `put` that overflows: create node, `addFront`, `index.put(key, node)`; if `size > capacity`, `victim = list.removeTail()`, `index.remove(victim.key)`, fire the listener. Every step is O(1).

**GoF patterns in play:**

| Pattern | Where | Why |
| --- | --- | --- |
| **Strategy** | `EvictionPolicy` (LRU/LFU/FIFO) | Keeps the container policy-agnostic — swap ordering without touching map/list plumbing. See [Behavioral Patterns I](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-i/). |
| **Observer** | `CacheListener` on eviction | Decouple side effects (metrics, write-back, cascade invalidation) from the core. |
| **Iterator** | ordered traversal MRU→LRU | Expose recency order without leaking the node structure. |
| **Template Method / Decorator** | TTL, stats, sync wrappers | Layer cross-cutting behavior (`SynchronizedCache`, `StatsCache`) around a base cache — same move as Java's `Collections.synchronizedMap`. |

> **Deep dive:** Java's `LinkedHashMap(capacity, 0.75f, /*accessOrder*/ true)` **is** an LRU if you override `removeEldestEntry`. Mention it — it shows you know the stdlib — but then say why you'd hand-roll in an interview: you want to demonstrate the map+DLL mechanism, and `LinkedHashMap` gives you no hook for a pluggable policy or byte-based sizing.

## Deep Dives & Bottlenecks

### The O(1) argument, precisely

- **Location** is O(1): the hashmap resolves `key → Node` in expected constant time.
- **Reordering** is O(1): because we hold the exact node reference (not an index), unlink + relink is a fixed number of pointer writes, independent of size.
- **Eviction** is O(1): the LRU victim is always `tail.prev`; `removeTail` is pointer surgery, and we already have its key to purge the map.

No operation scans, sorts, or shifts. The only non-constant caveat is hashmap resize (amortized O(1)); pre-size the map to capacity to avoid it entirely.

### Thread-safety ladder

Walk this ladder out loud — it's the staff-level differentiator:

1. **Global `synchronized` / one `ReentrantLock`.** Correct and simple. Every `get` and `put` serializes. Fine for low contention; a scalability wall under load.
2. **`ReadWriteLock` — the trap.** Instinct says reads share a read lock. But **an LRU `get` mutates the recency list**, so it needs the *write* lock anyway. A read-write lock buys you almost nothing here. Say this explicitly; it's a favorite gotcha.
3. **Striped / segmented locking.** Shard the keyspace into N independent segments (à la old `ConcurrentHashMap`), each its own map + list + lock. Cuts contention ~N×. Cost: eviction is now *per-segment*, so it's LRU-within-a-shard, not globally exact.
4. **Buffered recency (how Caffeine actually wins).** Decouple the read from the reorder. On `get`, record the access in a lock-free **ring buffer** and return immediately; a maintenance task later replays the buffer to update order. Reads become nearly lock-free; recency becomes eventually-consistent. This is how real caches hit high throughput.

> **Deep dive:** Caffeine uses **Window-TinyLFU**: a tiny admission filter (a count-min sketch of frequency) decides whether a newly arrived item even *deserves* to evict an incumbent. It beats strict LRU on hit rate because LRU is fooled by one-hit-wonder scans that flush the working set. Contrast with Redis, which approximates LRU by **sampling** a handful of keys and evicting the oldest of the sample — O(1) memory, no per-key list at all.

### Edge cases and extension points

- **Update of an existing key** must reorder, not duplicate — check the map first.
- **Capacity 0 / 1** — degenerate but must not NPE on sentinel splices.
- **TTL:** store `expireAt` on the node; **lazy expiry** (check on `get`, treat expired as miss) is cheap but lets dead entries occupy space; **active expiry** (a sweeper or timing wheel) reclaims eagerly at CPU cost. Say you'd combine both.
- **Sizing by bytes:** replace the count ceiling with a running byte total and a `Weigher<K,V>`; evict until under the byte budget.

### Extending to LFU in O(1)

LFU (Least *Frequently* Used) is the classic follow-up. Naive LFU is O(log n) via a heap. The O(1) trick: keep a **doubly linked list of frequency buckets**, and within each bucket a DLL of nodes at that frequency. On access, move the node from its bucket to the `freq+1` bucket (creating it if absent) in O(1). Evict from the lowest-frequency bucket's tail. A `minFreq` pointer makes finding the victim O(1). It's LRU's structure applied a second dimension deeper — mention that framing and the interviewer knows you actually understand it, not memorized it.

> **Pitfall:** Pure LFU never forgets — a key that was hot last year but is now cold clings to a high count and won't evict. Real systems use **aged/decayed** frequency (TinyLFU's sketch halves counts periodically) so the policy tracks the *current* working set.

## Trade-offs

| Decision | Option A | Option B | When to pick |
| --- | --- | --- | --- |
| Recency accuracy | Strict LRU (exact, list mutated on every read) | Approximate LRU (Redis sampling / buffered) | Strict for correctness demos; approximate for throughput at scale |
| Policy | LRU (recency) | LFU / TinyLFU (frequency) | LFU/TinyLFU wins hit-rate under scan-heavy or skewed workloads |
| Implementation | Hand-rolled map + intrusive DLL | `LinkedHashMap(accessOrder=true)` | Hand-roll to show mechanics / add pluggable policy; stdlib for production glue |
| Concurrency | One global lock | Striped locks / buffered reads | Global for simplicity; striped/buffered for high QPS |
| Sizing | By entry count | By bytes (weigher) | Bytes when value sizes vary widely |
| Expiry | Lazy (on access) | Active (sweeper/timing wheel) | Combine: lazy for cheapness, active to bound memory |

Related reading on eviction at the systems layer: [Caching — Eviction Policies](/courses/system-design-patterns/caching-and-cdn/eviction-policies/).

## Interview Follow-up Questions

1. **Why a doubly linked list and not a singly linked one?**
   To unlink a touched node in O(1) you need its predecessor without scanning; only a doubly linked node knows its `prev`. A singly linked list makes removal O(n), breaking the guarantee.

2. **Your `get` uses a read lock and it's slow / racy — why?**
   Because `get` mutates the recency list, it isn't a real read — it needs exclusive access. A `ReadWriteLock` gives no benefit; move to striped locks or buffer the recency update (Caffeine's approach) instead.

3. **Implement LFU in O(1).**
   Bucket nodes by frequency in a DLL-of-DLLs; on access promote the node to the `freq+1` bucket in O(1); keep a `minFreq` pointer to evict the lowest bucket's tail in O(1).

4. **How do you add TTL without killing O(1)?**
   Store `expireAt` per node. Lazy expiry treats an expired hit as a miss on read (O(1)); add an active sweeper or a hierarchical timing wheel to bound memory. Combine both.

5. **How would you shard this across CPU cores?**
   Stripe by `hash(key) % N` into independent segments, each with its own lock, map, and list. Contention drops ~N×; the cost is that eviction becomes per-shard, so global recency is only approximate.

6. **A big sequential scan just evicted your whole hot set. Fix it.**
   That's LRU's scan vulnerability. Switch to TinyLFU-style admission: a frequency sketch refuses to admit one-hit-wonders over a frequently-used incumbent, protecting the working set.

7. **Cache stampede: 10k threads miss the same key at once.**
   Add per-key single-flight (a lock or `CompletableFuture` placeholder in the map) so only one thread computes the value and the rest await it. See the caching-and-CDN thundering-herd material.

8. **Size by memory, not count?**
   Attach a `Weigher<K,V>`, track a running byte total, and evict from the tail until under the byte budget instead of the entry-count ceiling.

## Resources

- **LeetCode 146 (LRU) & 460 (LFU) editorial + discussions** — the canonical map+DLL and DLL-of-DLLs implementations, with the pointer bugs everyone hits called out.
- **Caffeine design wiki — "Window TinyLFU"** — the definitive explanation of buffered reads, frequency sketches, and admission policy; the reference for "how real caches beat strict LRU."
- **Redis documentation — "Using Redis as an LRU cache" (maxmemory-policy)** — why Redis *samples* rather than maintains an exact LRU list, and what `allkeys-lru` vs `allkeys-lfu` actually do.
- **Java `LinkedHashMap` Javadoc (`accessOrder`, `removeEldestEntry`)** — the stdlib LRU in ~5 lines; know it exists and know its limits.
- **"A Look at Guava/Caffeine Cache" engineering posts** — practical trade-offs of weighers, expiry, and refresh in a production JVM cache.
- **Design pattern refresher:** [Behavioral Patterns I — Strategy & Observer](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-i/) for the pluggable-policy and eviction-listener seams.
