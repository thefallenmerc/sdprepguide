---
title: "Design: LRU & LFU Cache"
description: "Composing a hash map with a doubly linked list for O(1) LRU, then the frequency-bucket step up to LFU — the most-asked design-coding question."
order: 4
status: complete
chapterType: concept
difficulty: advanced
tags: [design, lru-cache, lfu-cache, linked-list, hash-map]
companies: [Amazon, Google, Meta, Microsoft, Bloomberg]
---

## What & Why

"Design an LRU cache" is the highest-frequency data-structure design question in coding interviews, and the bar is explicit: **O(1) `get` and O(1) `put`.** It's asked constantly because no single built-in structure gets you there — you have to *compose* two, and the interviewer is watching whether you reach for the right combination and keep their invariants in sync.

The recognition is in the name. **LRU (Least Recently Used)** evicts the entry untouched for the longest time; **LFU (Least Frequently Used)** evicts the entry accessed the fewest times, breaking ties by recency. Both need two operations to be O(1): look up a key, and reorder/evict by a priority (recency or frequency). A hash map nails the lookup; an ordered linked structure nails the reordering.

| Structure | O(1) lookup by key | O(1) reorder / evict-by-priority | Verdict |
|-----------|:------------------:|:--------------------------------:|---------|
| Array / dynamic array | no (or O(n) shift) | no | fails |
| Balanced BST / heap | no | O(log n) | misses the O(1) bar |
| Hash map alone | yes | no ordering | half the answer |
| **Hash map + doubly linked list** | yes | yes (splice a node) | **LRU** |
| **Hash map + frequency buckets of DLLs** | yes | yes | **LFU** |

> **Interview tip:** Open by naming the composition explicitly: *"I'll pair a hash map from key to list-node with a doubly linked list ordered by recency — map for O(1) find, list for O(1) reorder."* That one sentence is most of the signal the interviewer wants.

## How It Works

### LRU: hash map + doubly linked list

Keep a doubly linked list where **head = most recently used** and **tail = least recently used**. The hash map sends a key straight to its list node, so you can unlink and re-insert in O(1) — a singly linked list can't, because unlinking a node needs its predecessor, which you'd have to search for.

Use **sentinel head and tail** nodes (dummy nodes that always exist). They eliminate every null-pointer special case: the list is never truly empty, and insert/remove never has to check "is this the first/last node?"

```text
class Node: key, value, prev, next

init(capacity):
    map = {}                       # key -> Node
    head, tail = Node(), Node()    # sentinels
    head.next = tail; tail.prev = head

remove(node):                      # unlink from wherever it is
    node.prev.next = node.next
    node.next.prev = node.prev

insertFront(node):                 # splice just after head (MRU)
    node.next = head.next; node.prev = head
    head.next.prev = node; head.next = node

get(key):
    if key not in map: return -1
    node = map[key]
    remove(node); insertFront(node)    # touch -> becomes MRU
    return node.value

put(key, value):
    if key in map:                     # UPDATE existing
        node = map[key]; node.value = value
        remove(node); insertFront(node)
        return
    if len(map) == capacity:           # EVICT LRU = tail.prev
        lru = tail.prev
        remove(lru); del map[lru.key]
    node = Node(key, value)
    map[key] = node; insertFront(node)
```

Every operation is a constant number of pointer swaps plus O(1) map work → **O(1) time, O(capacity) space.**

```mermaid
flowchart LR
  subgraph Map["hash map: key → node"]
    K1["A"]; K2["B"]; K3["C"]
  end
  H["head<br/>(sentinel)"] --> NA["A · MRU"] --> NB["B"] --> NC["C · LRU"] --> T["tail<br/>(sentinel)"]
  T -.-> NC -.-> NB -.-> NA -.-> H
  K1 --> NA; K2 --> NB; K3 --> NC
```

The class layout, made explicit:

```mermaid
classDiagram
  class LRUCache {
    +int capacity
    +Map map
    -Node head
    -Node tail
    +get(key) int
    +put(key, value) void
    -remove(node) void
    -insertFront(node) void
  }
  class Node {
    +int key
    +int value
    +Node prev
    +Node next
  }
  LRUCache "1" --> "*" Node : owns
  LRUCache --> Node : head / tail sentinels
```

### LFU: frequency buckets

**LFU** (LC 460) adds a second ordering axis. Maintain, per frequency, a doubly linked list of the keys at that frequency, ordered by recency within the bucket. Track `minFreq`, the smallest frequency currently present.

- `keyToNode`: key → node (holds value and its current `freq`).
- `freqToList`: frequency → doubly linked list of nodes at that frequency (MRU at head).
- `minFreq`: integer.

On **access** (`get` or a `put` that updates), bump the node's frequency: remove it from `freqToList[f]`, add it to `freqToList[f+1]`. If `freqToList[minFreq]` just became empty and `f == minFreq`, increment `minFreq`.

On **insert at capacity**, evict from `freqToList[minFreq]`'s tail (the least-recently-used among the least-frequently-used), then insert the new key at frequency 1 and set `minFreq = 1`.

```text
get(key):
    if key not in keyToNode: return -1
    node = keyToNode[key]
    bump(node)                     # freq++, move between buckets, fix minFreq
    return node.value

put(key, value):
    if capacity == 0: return
    if key in keyToNode:
        node = keyToNode[key]; node.value = value; bump(node); return
    if len(keyToNode) == capacity:
        victim = freqToList[minFreq].tail_prev   # LRU within lowest freq
        remove victim from its list; del keyToNode[victim.key]
    node = Node(key, value, freq=1)
    keyToNode[key] = node; freqToList[1].insertFront(node); minFreq = 1
```

Every step is O(1): map lookups plus constant pointer surgery. The only subtlety is that `minFreq` only ever needs to *increase* by exactly 1 on a bump (a frequency-`f` bucket emptying by promotion can't leave a gap below `f+1` that was the min), and resets to 1 on any insertion.

> **Pitfall:** The most-missed LRU case is `put` on a **key that already exists** — you must update the value *and* refresh its recency, not fall through to the insert/evict path. Many candidates only handle the new-key branch and silently corrupt the cache on repeated puts.

## Variations & Alternatives

**Language shortcuts.** Java's `LinkedHashMap` (with `accessOrder=true` and an overridden `removeEldestEntry`) and Python's `collections.OrderedDict` (`move_to_end` + `popitem(last=False)`) *are* hash-map-plus-linked-list under the hood and give a 10-line LRU. Interviewers usually forbid them precisely because the question is testing whether you can build that internal structure — offer the shortcut as an aside ("in production I'd use `LinkedHashMap`"), then implement the raw version.

**TTL entries.** Add an `expiresAt` timestamp per node and treat an expired node as a miss on access (lazy expiration), evicting it then. Active expiration would need a background sweeper or a secondary min-heap keyed by expiry — a good scaling follow-up.

**Approximate LRU.** Real caches often skip the exact linked list. **Redis** samples a handful of keys and evicts the oldest of the sample — O(1) memory per key, no list maintenance, "good enough" recency. **Caffeine / W-TinyLFU** combine a frequency sketch (Count-Min) with a small LRU admission window to get near-optimal hit rates cheaply — the production answer to "LFU is memory-heavy."

**Related composition designs** worth pattern-matching to this one: **Insert Delete GetRandom O(1)** (LC 380, map + array), **Min Stack** (LC 155, auxiliary stack of running minima), and **Design Twitter** (LC 355, hash maps + a [k-way merge](/courses/dsa-daa/heaps-and-greedy/k-way-merge/) of followees' feeds). All share the "no single structure suffices, compose two" DNA and lean on [hash-map-patterns](/courses/dsa-daa/stacks-queues-hashing/hash-map-patterns/).

## Where It Shows Up in Interviews

- **LRU Cache** (LC 146): the verbatim ask; map + doubly linked list with sentinels, O(1) both ops.
- **LFU Cache** (LC 460): the hard escalation; frequency buckets + `minFreq`, LRU tie-break within a bucket.
- **Insert Delete GetRandom O(1)** (LC 380): map + array; swap-with-last deletion to keep the array dense.
- **Min Stack** (LC 155): auxiliary state alongside the primary structure for O(1) `getMin`.
- **Design Twitter** (LC 355): composed maps plus a heap-merge of recent tweets.
- **Design HashMap** (LC 706): build the underlying map itself (buckets + chaining) — the layer beneath this whole chapter.
- **All O(1) Data Structure** (LC 432): doubly linked list of frequency buckets, a close cousin of the LFU internals.

## Trade-offs & Failure Modes

- **`put` on an existing key not refreshing recency.** The single most common bug: update the value and move the node to front; do not evict or duplicate.
- **Singly linked list.** Unlinking a node needs its predecessor. Without back-pointers you'd scan to find it — O(n) — defeating the whole design. Doubly linked is mandatory.
- **Skipping sentinels.** Real head/tail null-checks proliferate around empty-list and single-element edge cases; dummy nodes erase them. Hand-rolling without sentinels is where pointer bugs breed.
- **LFU: forgetting the LRU tie-break.** When several keys share `minFreq`, evict the *least recently used* among them — that's why each frequency bucket is itself an ordered list, not a set.
- **LFU: mismanaging `minFreq`.** Reset to 1 on every insert; increment only when the current `minFreq` bucket empties via a promotion. Getting this wrong evicts the wrong entry.
- **Capacity 0.** A cache of capacity 0 must accept `put` as a no-op and always return -1 on `get` — a favorite edge case.

## Interview Follow-up Questions

**"Why a doubly linked list and not a singly linked one?"**
Because eviction and reordering both require removing an arbitrary node in O(1), which needs the node's predecessor. A doubly linked list stores that back-pointer; a singly linked list would force an O(n) search to find it, breaking the O(1) contract.

**"Make it thread-safe — where does a single global lock bottleneck?"**
Wrapping every `get`/`put` in one mutex serializes all access, so throughput collapses under contention — and note that even `get` mutates (it reorders), so it can't be a cheap read lock. Scale it with sharding: partition keys across N independent caches each with its own lock (striped locking), so unrelated keys don't contend. Lock-free variants exist but are hard to get right.

**"How would you add per-entry TTL without a background thread?"**
Store an `expiresAt` on each node and check it lazily on access: if `now > expiresAt`, treat it as a miss, unlink the node, and proceed as if absent. Expired entries are reclaimed opportunistically as they're touched or evicted, with no sweeper — at the cost of expired-but-untouched entries lingering in memory.

**"LFU uses more memory and is more complex — when is it actually worth it over LRU?"**
When the workload has a stable hot set that LRU keeps evicting during bursts of one-off scans (LRU is fooled by sequential floods). LFU protects genuinely popular keys. In practice production systems use hybrids like W-TinyLFU to get LFU's hit rate without its full bookkeeping cost.

**"Why does the naive frequency count give LFU O(log n), and how do buckets fix it?"**
Storing frequencies in a heap or sorted structure makes finding the minimum-frequency victim O(log n). Bucketing by exact frequency with a tracked `minFreq` makes "find the least-frequent list" O(1), and the DLL inside each bucket makes the recency tie-break O(1) too — restoring O(1) overall.

**"How do you evolve this to a distributed cache?"**
Shard keys across nodes by consistent hashing so each node runs its own local LRU/LFU; add TTLs and a write policy (write-through vs write-back) for coherence with the backing store. Eviction stays a per-node local decision — the global structure is many independent caches, not one giant list.

## Resources

- [LRU Cache editorial (LC 146)](https://leetcode.com/problems/lru-cache/editorial/) — the reference map + doubly-linked-list build with sentinel-node splicing spelled out.
- [LFU Cache editorial (LC 460)](https://leetcode.com/problems/lfu-cache/editorial/) — the frequency-bucket design and `minFreq` maintenance, step by step.
- [Java LinkedHashMap docs](https://docs.oracle.com/javase/8/docs/api/java/util/LinkedHashMap.html) — `accessOrder` and `removeEldestEntry`, the built-in LRU and why interviewers disallow it.
- [Redis — key eviction / approximated LRU](https://redis.io/docs/latest/develop/reference/eviction/) — how a real system trades exactness for O(1) memory via sampling.
- [Caffeine — TinyLFU wiki](https://github.com/ben-manes/caffeine/wiki/Efficiency) — W-TinyLFU: frequency sketch plus admission window, the production answer to LFU's cost.
- [NeetCode — LRU Cache](https://www.youtube.com/watch?v=7ABFKPK2hD4) — a clean whiteboard walkthrough of the pointer surgery.
