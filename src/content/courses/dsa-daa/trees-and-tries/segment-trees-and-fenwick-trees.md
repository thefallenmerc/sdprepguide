---
title: "Segment Trees & Fenwick Trees"
description: "Range queries with point updates in O(log n): Fenwick (BIT) mechanics, segment tree build/query/update, and when interviews actually require them."
order: 6
status: complete
chapterType: concept
difficulty: advanced
tags: [segment-tree, fenwick-tree, range-queries]
companies: [Google, Meta, Amazon, Bloomberg, Two Sigma]
---

## What & Why

A [prefix-sum array](/courses/dsa-daa/arrays-and-strings/prefix-sums-and-difference-arrays/) answers a range-sum query in O(1) — right up until the first element changes. A single point update forces you to rebuild every prefix from that index onward: O(n) per update. Segment trees and Fenwick trees (Binary Indexed Trees, BITs) break that trade-off, giving **O(log n) for both the query and the update**. The whole reason they exist is the word *mutable*.

The recognition trigger in an interview is a two-part signal: "I need range aggregates" **and** "the underlying array is being modified between queries." If either half is missing, reach for something simpler — a static prefix sum, a heap, or a sorted structure. If both are present and the naive `O(n)` update would blow the time budget, that is when "range query + updates → indexed tree" earns its keep. Recognizing this out loud is a senior signal even when the interviewer does not require the full implementation.

| Structure | Point update + range query | Range update | Code length | Handles min/max/gcd? |
|-----------|---------------------------|--------------|-------------|----------------------|
| Prefix sum | O(n) update | O(n) | ~3 lines | no (min needs rebuild) |
| Fenwick (BIT) | O(log n) | O(log n) w/ two BITs | ~15 lines | only invertible ops (sum, xor) |
| Segment tree | O(log n) | O(log n) w/ lazy | ~40 lines | yes — any associative merge |
| Sqrt decomposition | O(√n) | O(√n) | ~25 lines | yes |

> **Interview tip:** Fenwick is the fastest thing to *type* and the hardest thing to *read*. Segment tree is longer but generalizes to min/max/gcd and range updates. If the operation is a plain sum, reach for Fenwick; the moment you hear "range minimum" or "range assign," switch to a segment tree.

## How It Works

### Fenwick tree: the lowbit trick

A BIT stores partial sums in a 1-indexed array where index `i` is responsible for a range of length `lowbit(i) = i & (-i)` — the value of the lowest set bit. Index 6 (`110`) covers 2 elements; index 8 (`1000`) covers 8. Every prefix decomposes into O(log n) of these ranges, one per set bit.

```text
# 1-indexed tree[], size n; all ops in O(log n)

update(i, delta):          # add delta to element i
    while i <= n:
        tree[i] += delta
        i += i & (-i)      # jump to next range that includes i

prefix(i):                 # sum of a[1..i]
    s = 0
    while i > 0:
        s += tree[i]
        i -= i & (-i)      # strip lowest set bit, jump to previous block
    return s

rangeSum(l, r) = prefix(r) - prefix(l - 1)
```

`update` walks *up* by adding the lowbit; `prefix` walks *down* by subtracting it. Both loops run once per set bit as the index changes, so at most ⌈log₂ n⌉ iterations. Building from an array is O(n) if you propagate each value to its parent (`tree[i]` into `tree[i + lowbit(i)]`), or O(n log n) with n individual updates.

```mermaid
flowchart TD
  Q["prefix(7)  binary 111"] --> A["tree[7] covers a[7]"]
  A --> B["7 - 1 = 6  binary 110"]
  B --> C["tree[6] covers a[5..6]"]
  C --> D["6 - 2 = 4  binary 100"]
  D --> E["tree[4] covers a[1..4]"]
  E --> F["4 - 4 = 0  stop"]
```

### Segment tree: array-backed build

A segment tree stores an aggregate for every node covering a contiguous range; leaves are single elements, internal nodes merge their two children. Backed by a flat array `seg[]` of size ~`4n` (safe upper bound for the recursion's rounding), children of node `v` sit at `2v` and `2v+1`.

```text
build(v, lo, hi):
    if lo == hi: seg[v] = a[lo]; return
    mid = (lo + hi) / 2
    build(2v,   lo,    mid)
    build(2v+1, mid+1, hi)
    seg[v] = merge(seg[2v], seg[2v+1])   # merge = sum | min | max | gcd

query(v, lo, hi, ql, qr):                # aggregate over [ql, qr]
    if qr < lo or hi < ql: return IDENTITY    # disjoint
    if ql <= lo and hi <= qr: return seg[v]   # fully covered
    mid = (lo + hi) / 2
    return merge(query(2v,   lo,    mid, ql, qr),
                 query(2v+1, mid+1, hi, ql, qr))

update(v, lo, hi, i, val):               # point assign a[i] = val
    if lo == hi: seg[v] = val; return
    mid = (lo + hi) / 2
    if i <= mid: update(2v,   lo,    mid, i, val)
    else:        update(2v+1, mid+1, hi, i, val)
    seg[v] = merge(seg[2v], seg[2v+1])
```

`merge` just needs to be **associative** with an identity element (0 for sum, +∞ for min, 0 for xor). That is why the segment tree handles min/max/gcd while a plain BIT cannot. Build is O(n), query and update are O(log n) because a query touches at most two nodes per level.

### Lazy propagation: range updates in O(log n)

To add a value to *every* element in a range, updating each leaf is O(n). Lazy propagation defers it: a node stores a pending `lazy` amount applied to its whole range, pushed down to children only when you next descend into them. Add-on-range plus sum-query is the canonical pairing.

```text
push_down(v, lo, hi):
    if lazy[v] != 0:
        apply(2v,   lo,   mid, lazy[v])   # update child aggregate + its lazy
        apply(2v+1, mid+1, hi, lazy[v])
        lazy[v] = 0

rangeAdd(v, lo, hi, ql, qr, delta):
    if disjoint: return
    if fully covered: apply(v, lo, hi, delta); return
    push_down(v, lo, hi)
    recurse into both children
    seg[v] = merge(seg[2v], seg[2v+1])
```

In interviews you almost never *implement* lazy propagation under time pressure — you *name it* as the mechanism for range updates and move on.

## Variations & Alternatives

**BIT as a counting structure.** The classic non-sum use is counting inversions. To solve **Count of Smaller Numbers After Self**, sweep right-to-left, and at each element query "how many values strictly smaller have I already seen?" — a prefix sum over a frequency BIT indexed by *value*. When values are large or sparse, first **coordinate-compress** them to ranks `1..k`.

**Sqrt decomposition** splits the array into √n blocks with a per-block aggregate. Updates touch one block, queries touch O(√n) blocks. It is slower asymptotically but far easier to derive from scratch, and for min/max where a BIT struggles it is a legitimate whiteboard answer.

**Merge sort / offline sorting** sidesteps the structure entirely for inversion-style problems: **Reverse Pairs** and inversion counts both fall out of a modified merge sort in O(n log n) with no tree at all. If the queries can be answered offline (all known up front, sortable by a coordinate), sorting frequently beats building a live index. Ordered maps / balanced BSTs (order-statistics trees) are another substitute when the language ships them.

> **Deep dive:** A Fenwick tree only supports operations with an inverse, because `rangeSum(l, r) = prefix(r) − prefix(l−1)` literally subtracts. Sum and xor qualify; min and max do not — there is no "un-min." That single algebraic fact is the cleanest way to explain why min queries want a segment tree.

## Where It Shows Up in Interviews

- **Range Sum Query — Mutable** (LC 307): the canonical direct ask; BIT or segment tree, O(log n) update and query.
- **Count of Smaller Numbers After Self** (LC 315): BIT over compressed values as a right-to-left counter; the "aha" is indexing by value, not position.
- **Reverse Pairs** (LC 493): count pairs with `a[i] > 2·a[j]`; BIT with compression, or merge sort.
- **Range Sum Query 2D — Mutable** (LC 308): a 2D BIT — the lowbit walk in both dimensions, O(log²n).
- **The Skyline Problem** (LC 218): a sweep needing a max-structure; the hard-end appearance where a segment tree / multiset tracks the running maximum height.
- **Count of Range Sum** (LC 327): prefix sums + a BIT/merge-sort over sum values.
- **Falling Squares** (LC 699): coordinate-compressed segment tree with range-assign and range-max — a natural lazy-propagation problem.

The value-indexed BIT trick is a close cousin of counting techniques in [prefix sums and difference arrays](/courses/dsa-daa/arrays-and-strings/prefix-sums-and-difference-arrays/); the divide-and-conquer alternative connects to [recurrences and the master theorem](/courses/dsa-daa/analysis-and-design/recurrences-and-the-master-theorem/).

## Trade-offs & Failure Modes

- **Reaching for it when a prefix sum suffices.** If there are no updates, a static prefix-sum array is O(1) per query and strictly simpler. Building a segment tree for an immutable array is over-engineering.
- **Fenwick 1-indexing off-by-ones.** BITs must be 1-indexed; index 0 is a sink that would loop forever (`0 & -0 == 0`). Convert a 0-indexed problem to `i+1` on the way in.
- **Forgetting coordinate compression.** A BIT sized to the raw value range (say 10⁹) is impossible to allocate. Compress to distinct-rank indices first.
- **Using a BIT for min/max.** It quietly gives wrong answers because there is no inverse to subtract. Match the structure to the operation.
- **The `4n` sizing rule.** Under-allocating the segment array causes out-of-bounds writes on skewed recursion; `4n` is the safe rule of thumb.
- **Overflow.** Range sums over large arrays overflow 32-bit ints; use 64-bit accumulators.

## Interview Follow-up Questions

**"Why can't a Fenwick tree answer range-min queries the way it answers range sums?"**
Range sum works because `prefix(r) − prefix(l−1)` subtracts out the unwanted prefix — sum has an inverse. Minimum has no inverse operation, so you cannot "remove" the `[1, l−1]` contribution from a prefix-min. Min queries need a segment tree, which merges only the covering nodes.

**"When would you accept sqrt decomposition over a segment tree in an interview?"**
When I need min/max with updates but am short on time and confidence — O(√n) per operation is usually within budget for n up to ~10⁵, and the block structure is far easier to code correctly than a recursive tree under pressure.

**"How do you extend Range Sum Query to two dimensions with updates?"**
A 2D BIT: nest the lowbit walk, looping `i` over rows and `j` over columns inside it. Update and query become O(log m · log n). A 2D segment tree also works but is heavier to implement.

**"You need both range updates and range queries — what changes?"**
A plain BIT does point-update/range-query. For range-update/range-query, use two BITs (the standard difference-array-plus-BIT trick) or a segment tree with lazy propagation, both O(log n).

**"Why size the segment tree array to 4n?"**
The recursion splits ranges by rounding, so the implicit binary tree can have up to ~2·2^⌈log₂ n⌉ nodes; 4n is the safe over-allocation that covers every skew without computing the exact height.

**"How do you handle values up to 10⁹ in a counting BIT?"**
Coordinate-compress: collect the distinct values, sort them, map each to its rank, and index the BIT by rank. That bounds the BIT size by the number of distinct values, not the value magnitude.

## Resources

- [CP-Algorithms — Fenwick Tree](https://cp-algorithms.com/data_structures/fenwick.html) — the definitive derivation of the lowbit walks and range-update variants.
- [CP-Algorithms — Segment Tree](https://cp-algorithms.com/data_structures/segment_tree.html) — build/query/update plus a full lazy-propagation treatment.
- [LeetCode 307 editorial — Range Sum Query Mutable](https://leetcode.com/problems/range-sum-query-mutable/editorial/) — side-by-side BIT and segment-tree solutions for the canonical problem.
- [USACO Guide — Point Update Range Sum (BIT)](https://usaco.guide/gold/PURS) — competition-grade templates with the 1-indexing pitfalls called out.
- [Visualgo — Fenwick Tree](https://visualgo.net/en/fenwicktree) — animates the update/query walks over the binary index structure.
- [Errichto — Fenwick / BIT tutorial (YouTube)](https://www.youtube.com/watch?v=CWDQJGaN1gY) — a clear spoken walkthrough of why the lowbit decomposition works.
