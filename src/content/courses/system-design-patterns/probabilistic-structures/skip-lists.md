---
title: "Skip Lists"
description: "The probabilistic ordered structure behind Redis sorted sets: coin-flip towers, O(log n) rank queries, and why antirez skipped balanced trees."
order: 4
status: complete
chapterType: pattern
difficulty: intermediate
tags: [skip-list, sorted-sets, redis, leaderboards, concurrency]
companies: [Redis, SingleStore, LevelDB, Meta, MongoDB]
---

## What & Why

A **skip list** is an ordered data structure that gives you `O(log n)` expected
search, insert, and delete — the same asymptotics as a balanced binary search
tree — but with none of the rotation, recoloring, or parent-pointer bookkeeping
that makes red-black and AVL trees painful to get right. It achieves balance
*probabilistically*, by flipping a coin, rather than *structurally*, by
rebalancing.

The idea is a plain sorted linked list with **express lanes** stacked on top. A
subway analogy is exact: the bottom line stops at every station; above it a line
skips to every second station, above that every fourth, and so on. To reach a
far station you ride the fast line until you would overshoot, drop down a level,
and repeat. Each level roughly halves the remaining distance, so you traverse
`O(log n)` nodes instead of walking all `n`.

Skip lists matter for interviews because they are the concrete answer to two
very common questions: **"how would you implement a leaderboard with rank
queries?"** and **"what's inside a Redis sorted set?"** Redis ZSETs, the
canonical leaderboard primitive (see the
[gaming-leaderboard design](/courses/system-design/infrastructure-problems/design-a-gaming-leaderboard/)),
use a skip list as their ordered index. The structure also shows up in
LevelDB/RocksDB memtables and in Java's `ConcurrentSkipListMap`.

> **Interview tip:** Lead with the one-sentence pitch — "same big-O as a
> balanced tree, but no rebalancing, and range/rank queries fall out for free."
> That framing signals you know *why* a system would pick it, not just what it
> is.

## How It Works

### Layered structure

Every element lives at level 1 (the full sorted list). With probability `p`
(commonly `1/2`, Redis uses `1/4`) it is also promoted to level 2, and
independently again to level 3, and so on. A node's **height** is the number of
levels it participates in, decided at insert time by repeated coin flips.

```mermaid
flowchart LR
  subgraph L3["Level 3"]
    H3[HEAD] --> N3_17[17] --> T3[NIL]
  end
  subgraph L2["Level 2"]
    H2[HEAD] --> N2_9[9] --> N2_17[17] --> N2_37[37] --> T2[NIL]
  end
  subgraph L1["Level 1 — full list"]
    H1[HEAD] --> N1_6[6] --> N1_9[9] --> N1_17[17] --> N1_25[25] --> N1_37[37] --> N1_50[50] --> T1[NIL]
  end
  N3_17 -. down .-> N2_17
  N2_9 -. down .-> N1_9
  N2_17 -. down .-> N1_17
  N2_37 -. down .-> N1_37
```

### Why coin flips give O(log n)

Because each element is promoted with probability `p` per level, the number of
nodes at level `k` is about `n · p^(k-1)`. The tower height is therefore
`O(log_{1/p} n)` with high probability — the top level has roughly one node. The
key insight for the *search* cost: at each level you move right until the next
node would overshoot the target, then drop down. The expected number of
horizontal steps at any level before dropping is `1/p` (a geometric random
variable), and there are `O(log n)` levels, so total expected work is
`(1/p) · log_{1/p} n = O(log n)`. There is no adversarial input — the randomness
is internal to the structure, so no sequence of keys can force worst-case
behavior on average (unlike a naive BST fed sorted input).

### Search, insert, delete

**Search(key):** start at the head at the top level. Move right while
`next.key < key`; when the next node would overshoot, drop down one level.
Repeat until you fall off the bottom level. The last node you stood on is the
predecessor; check if its bottom-level successor equals `key`.

**Insert(key):** run the same descent, but record the rightmost node visited on
*each* level in an `update[]` array — these are the predecessors whose pointers
must be rewired. Flip coins to decide the new node's height, splice it into every
level up to that height by pointer surgery on `update[]`. No rotations.

**Delete(key):** find the node via the same `update[]` search, then unlink it
from every level it appears in. Optionally shrink the list's top level if it
emptied out.

```mermaid
sequenceDiagram
  participant S as Search for 25
  participant L3 as Level 3
  participant L2 as Level 2
  participant L1 as Level 1
  S->>L3: at HEAD, next=17 < 25 → move to 17
  L3->>L3: next=NIL → drop down
  S->>L2: at 17, next=37 > 25 → drop down
  S->>L1: at 17, next=25 == 25 → found
```

### Rank and range queries — the killer feature

Here is what balanced BSTs give you only with extra augmentation but skip lists
give almost for free. Store a **span** on each forward pointer: the number of
bottom-level nodes it skips over. During a search, sum the spans of the pointers
you traverse and you get the **rank** (0- or 1-based position) of any element in
`O(log n)` — this is exactly how Redis answers `ZRANK` and `ZRANGEBYSCORE`.
Range queries are a search to the low endpoint followed by a straight walk along
level 1 until the high endpoint. This is why a leaderboard's "give me ranks
90,000–90,050" is cheap.

> **Deep dive:** Redis's `t_zset.c` stores both a skip list (ordered by
> score, for range/rank) *and* a hash table (member → score, for `O(1)`
> `ZSCORE`). The two indexes over one dataset is a classic pattern: pick the
> access path per query type instead of forcing one structure to serve all.

## Variations & Alternatives

- **Deterministic skip lists** replace coin flips with a structural invariant
  (e.g. at most `k` consecutive nodes of the same height), buying worst-case
  bounds at the cost of the simplicity that made skip lists attractive.
- **Concurrent / lock-free skip lists** are the standout variation. Because a
  node is spliced in by a handful of independent CAS pointer updates and there
  are *no rotations*, a concurrent skip list is far simpler to make correct than
  a concurrent balanced tree, where a single rotation touches many nodes at once.
  Java's `ConcurrentSkipListMap` is the reference lock-free implementation.
- **Balanced BSTs (red-black, AVL):** guaranteed `O(log n)` worst case and no
  probabilistic tail, but rotations make concurrency and code correctness hard.
- **B-trees / B+-trees:** the right answer when data is **disk-resident**. Wide,
  cache-line- and page-friendly nodes amortize slow I/O; skip lists' pointer
  chasing is cache-hostile off-CPU.

| Property | Skip list | Red-black / AVL tree | B+-tree |
|---|---|---|---|
| Search / insert / delete | `O(log n)` expected | `O(log n)` worst case | `O(log n)` worst case |
| Balancing mechanism | Coin flips (probabilistic) | Rotations + recolor | Node split / merge |
| Rank / range queries | Native (spans + level-1 walk) | Needs order-statistic augmentation | Native (leaf linked list) |
| Concurrency | Easy (localized CAS, no rotations) | Hard (rotations touch many nodes) | Moderate (latch coupling) |
| Cache / disk locality | Poor (pointer chasing) | Poor | Excellent (fits pages) |
| Memory overhead | ~`1/(1-p)` pointers/node (≈2 at p=½) | 2 child ptrs + color bit | High fanout, less per key |
| Implementation effort | Low | High | High |

## Where It Shows Up in Interviews

- **Leaderboards.** "Rank of player X among 100M players, plus the top-50 board"
  is *the* canonical skip-list answer — Redis ZSET, `O(log n)` `ZADD`/`ZRANK`,
  `O(log n + k)` range. See the
  [gaming-leaderboard problem](/courses/system-design/infrastructure-problems/design-a-gaming-leaderboard/).
- **LLD rounds.** "Implement a sorted map / ordered set with concurrent access."
  Skip lists let you talk credibly about lock-free inserts without hand-waving
  over tree rotations.
- **LSM-tree memtables.** RocksDB/LevelDB use a skip list as the in-memory
  memtable because it stays sorted for the eventual flush to an SSTable and
  supports concurrent writers. Comes up in "design a write-heavy store" and in
  the [distributed KV store design](/courses/system-design/foundational-problems/design-a-distributed-key-value-store/).
- **"Why did Redis pick a skip list over a red-black tree?"** A near-guaranteed
  follow-up — answer below.

## Trade-offs & Failure Modes

- **Probabilistic tail.** A pathological run of coin flips can make a single
  operation `O(n)`. In practice the probability is astronomically small (the
  height distribution is exponentially concentrated), but if an interviewer
  wants a hard worst-case guarantee, a red-black tree or a deterministic skip
  list is the honest answer.
- **Memory overhead.** Each node carries on average `1/(1-p)` forward pointers
  (2 at `p=½`, ~1.33 at `p=¼` — one reason Redis chose `1/4`). More pointers than
  a BST's two children.
- **Cache-unfriendliness.** Traversal chases pointers across scattered heap
  addresses — fine in RAM, poor for disk-resident data, which is why B-trees own
  the storage-engine layer.
- **Hot-key contention.** In a concurrent skip list, high-level nodes near the
  head are read on nearly every search; under extreme write contention those
  upper pointers can become a coordination hotspot.

> **Pitfall:** Claiming skip lists are "always as good as balanced trees."
> They match on *expected* time and win on simplicity/concurrency/range queries,
> but they lose on worst-case guarantees and on disk locality. Name the axis.

### The antirez rationale (why Redis chose skip lists)

Salvatore Sanfilippo (antirez) documented the decision directly. Paraphrased:
skip lists use **less memory than they appear to** when tuned (Redis uses
`p = 1/4`); they are **simpler to implement and debug** than balanced trees;
range queries (`ZRANGEBYSCORE`) and rank are **first-class** rather than
bolted-on augmentation; and the code is **easier to extend** without the
cognitive load of rotation invariants. Redis is single-threaded on the command
path, so the concurrency advantage was not the driver — *simplicity and range
support* were.

## Interview Follow-up Questions

1. **Why did Redis choose a skip list over a red-black tree for ZSETs?**
   Simplicity of implementation, native range and rank queries via forward-
   pointer spans, tunable memory (`p=1/4`), and easy extensibility. Redis is
   single-threaded on the command path, so worst-case adversarial concurrency
   was not a concern; balanced-tree rotation complexity bought nothing.

2. **How do you answer `ZRANK` (rank of an element) in `O(log n)`?**
   Store a *span* (count of level-1 nodes skipped) on each forward pointer. Sum
   the spans of the pointers you follow during the top-down search; the running
   total is the element's rank.

3. **What is the expected vs worst-case height, and why doesn't sorted input
   break it?** Expected height is `O(log_{1/p} n)`; worst case is unbounded but
   exponentially improbable. The randomness lives inside the structure, not in
   the keys, so no input ordering can force bad behavior on average — unlike a
   naive unbalanced BST.

4. **How would you make a skip list safe for concurrent readers and writers?**
   Splice nodes bottom-up with atomic CAS on each level's forward pointer, mark
   nodes logically deleted before physically unlinking, and read lock-free.
   Because there are no rotations, no operation has to atomically restructure a
   subtree — this is why `ConcurrentSkipListMap` exists but a lock-free
   red-black tree is exotic.

5. **When would you pick a B-tree over a skip list?** When data is
   disk-resident. B-tree nodes are page-sized and cache/IO-friendly; skip-list
   pointer chasing wastes I/O. Skip lists win in memory; B-trees win on disk.

6. **Why `p = 1/4` instead of `1/2` in Redis?** Fewer levels-per-node means
   less pointer memory (~1.33 vs 2 forward pointers per node) at the cost of
   slightly more horizontal steps per level. It trades a little CPU for
   meaningful memory savings across millions of members.

7. **How do you shard a 100M-entry leaderboard that outgrows one Redis skip
   list?** Range- or score-band shard across nodes, keep per-shard local ranks,
   and compute global rank by summing counts of shards holding higher scores —
   or maintain a coarse count-per-score-bucket index for approximate global rank
   in `O(shards)`.

## Resources

- **William Pugh, "Skip Lists: A Probabilistic Alternative to Balanced Trees"
  (1990)** — the original paper; short, readable, and has the definitive height
  analysis. Read it once to internalize the coin-flip argument.
- **antirez, "Redis sorted sets and skip lists" (Redis source & blog notes)** —
  the primary source for *why* Redis chose skip lists; ideal for the "why not a
  tree" follow-up.
- **Redis `t_zset.c` source** — see the dual skip-list + hash-table design and
  the `span` field that powers `ZRANK`. The comments are unusually good.
- **Java `ConcurrentSkipListMap` / `ConcurrentSkipListSet` Javadoc + source** —
  the canonical lock-free skip list; study how it avoids rotations.
- **MIT 6.046 "Randomization: Skip Lists" lecture (video + notes)** — a clean
  formal treatment of the expected-`O(log n)` proof for interview-grade recall.
- **"Skip Lists Done Right" (ticki blog)** — practical implementation gotchas
  (memory layout, concurrency, deletion) beyond the textbook version.
