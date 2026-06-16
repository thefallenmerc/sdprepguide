---
title: "Merging & Reordering"
description: "Merge Two Sorted Lists to Merge k Sorted Lists, Sort List's O(1)-space merge sort, and composite surgeries like Reorder List."
order: 3
status: stub
chapterType: concept
difficulty: intermediate
tags: [linked-list, merge, sorting]
---

## What & Why

- Merging is the linked list's home-turf advantage: splicing nodes is O(1) where arrays would shift
- Composite problems (Reorder List, Sort List) chain find-middle, reverse, and merge — testing decomposition into known steps

## How It Works

- Merge Two Sorted Lists with a dummy head; iterative vs recursive
- Merge k Sorted Lists three ways: sequential (O(nk)), min-heap of heads (O(n log k)), pairwise divide & conquer (O(n log k))
- Reorder List: middle → reverse second half → alternate-merge, each step verified independently

## Variations & Alternatives

- Sort List: merge sort on a list for O(n log n) time — and the true O(1)-space bottom-up variant follow-up
- Partition List and Odd Even Linked List: stable splitting into sublists then concatenating

## Where It Shows Up in Interviews

- Merge k Sorted Lists as the classic heap-vs-divide-and-conquer discussion
- Add Two Numbers and its carry handling as a merge-shaped traversal

## Trade-offs & Failure Modes

- Heap vs pairwise merge: same asymptotics, different constants and code risk
- Failing to terminate the merged tail (next not nulled) → phantom nodes or cycles

## Interview Follow-up Questions

- "Why is k-way merge with a heap O(n log k) and not O(nk log k)?"
- "Which of the three k-way strategies would you code in 15 minutes, and why?"

## Resources

- Complexity comparisons of the three Merge k Sorted Lists strategies
- Bottom-up merge sort on lists for the O(1)-space follow-up
