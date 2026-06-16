---
title: "K-Way Merge"
description: "A heap of per-list heads merging k sorted sources: Merge k Sorted Lists, Kth Smallest in a Sorted Matrix, and Smallest Range."
order: 2
status: stub
chapterType: concept
difficulty: intermediate
tags: [heap, k-way-merge, sorted-lists]
---

## What & Why

- Merging k sorted sources with a heap of current heads: each element passes through a log k heap → O(n log k) total
- The external-sort connection: this is how databases and MapReduce merge runs bigger than memory

## How It Works

- The template: push each list's head with its source index, pop the min, push that source's next
- Merge k Sorted Lists as the canonical form; tie-breaking and empty-list handling
- Kth Smallest Element in a Sorted Matrix: rows as the k sorted sources, stop after k pops

## Variations & Alternatives

- Find K Pairs with Smallest Sums: lazily expanding a virtual sorted matrix instead of materializing it
- Smallest Range Covering Elements from K Lists: k-way merge while tracking the current max
- Binary-search-on-value alternative for the sorted matrix — counting entries ≤ mid

## Where It Shows Up in Interviews

- Merge k Sorted Lists as a top-frequency hard-leaning medium
- Design-flavored rephrasings: merging k sorted log streams by timestamp

## Trade-offs & Failure Modes

- Pushing whole lists into the heap instead of heads — O(n log n) space and time for nothing
- Comparator details on tuples (stable tie-breaks) in your interview language

## Interview Follow-up Questions

- "Why O(n log k) and not O(n log n)? Where exactly does the k come from?"
- "The k streams live on different machines — what does the merge look like?"

## Resources

- K-way merge pattern guides with the heap-of-heads template
- External merge sort explainers connecting the pattern to real systems
