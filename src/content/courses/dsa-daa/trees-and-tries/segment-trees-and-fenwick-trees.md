---
title: "Segment Trees & Fenwick Trees"
description: "Range queries with point updates in O(log n): Fenwick (BIT) mechanics, segment tree build/query/update, and when interviews actually require them."
order: 6
status: stub
chapterType: concept
difficulty: advanced
tags: [segment-tree, fenwick-tree, range-queries]
---

## What & Why

- Prefix sums die the moment updates arrive; these structures give O(log n) for both query and update (Range Sum Query - Mutable)
- Interview reality check: rarely mandatory, but recognizing "range query + updates → indexed tree" is a senior signal

## How It Works

- Fenwick tree (BIT): the lowbit trick, update and prefix-query walks, 1-indexed storage — ~15 lines total
- Segment tree: array-backed build, half-splitting queries, point update; supporting min/max/gcd, not just sum
- Complexity: O(n) build, O(log n) operations, and the O(4n) array-size rule of thumb

## Variations & Alternatives

- Count of Smaller Numbers After Self: BIT over compressed values as a counting structure
- Lazy propagation for range updates — the concept and when to name-drop rather than implement
- Alternatives: sqrt decomposition (simpler), ordered maps, offline sorting tricks that avoid the structure entirely

## Where It Shows Up in Interviews

- Range Sum Query - Mutable as the canonical direct ask
- Count of Smaller Numbers After Self, Reverse Pairs — counting inversions territory
- The Skyline Problem's sweep + max-structure as the hard-end appearance

## Trade-offs & Failure Modes

- BIT is shorter but only handles invertible operations naturally (sum, not min)
- Off-by-one in 1-indexed BITs; forgetting coordinate compression when values are large

## Interview Follow-up Questions

- "Why can't a Fenwick tree answer range-min queries the way it answers range sums?"
- "When would you accept sqrt decomposition over a segment tree in an interview?"

## Resources

- Visual BIT explainers built on the lowbit binary decomposition
- Minimal segment tree templates with min/max/sum variants
