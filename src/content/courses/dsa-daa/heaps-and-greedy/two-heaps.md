---
title: "Two Heaps (Running Median)"
description: "A max-heap and min-heap splitting the stream in half: Find Median from Data Stream, rebalancing invariants, and sliding-window medians."
order: 3
status: stub
chapterType: concept
difficulty: advanced
tags: [heap, two-heaps, median, streaming]
---

## What & Why

- Median needs the middle of a growing set; two heaps keep the lower half's max and upper half's min both O(1) away
- The general shape: any "boundary between two halves" statistic maintained under inserts

## How It Works

- Find Median from Data Stream: max-heap (lower half) + min-heap (upper half), size invariant |L| - |U| ∈ {0, 1}
- The insert-then-rebalance dance and why pushing through one heap first keeps ordering correct
- addNum O(log n), findMedian O(1) — and stating the invariants before coding

## Variations & Alternatives

- Sliding Window Median: two heaps plus lazy deletion, or an order-statistics multiset
- IPO: two heaps used oppositely — affordable projects flow from a min-heap into a max-heap by profit
- Alternatives for special inputs: counting buckets for bounded integers; reservoir-style approximations at scale

## Where It Shows Up in Interviews

- Find Median from Data Stream as the canonical streaming design-coding hard
- Follow-ups on skewed data: "99% of values are below 100 — can you exploit that?"

## Trade-offs & Failure Modes

- Rebalance bugs: pushing directly into the target heap without routing through the other
- Language gotcha: max-heap via negation and the sign errors it invites
- Lazy deletion bookkeeping in the windowed variant — heap tops must be validated before use

## Interview Follow-up Questions

- "Walk me through the invariants — why is the median always at a heap top?"
- "How would you support deleting an arbitrary value?"

## Resources

- Two-heap invariant diagrams for the data-stream median
- Editorials on Sliding Window Median's lazy-deletion technique
