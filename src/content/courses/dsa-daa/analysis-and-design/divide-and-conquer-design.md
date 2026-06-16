---
title: "Divide & Conquer Design"
description: "The split-solve-combine design pattern: merge sort, quickselect, closest pair, and recognizing when halving the problem wins."
order: 5
status: stub
chapterType: concept
difficulty: intermediate
tags: [divide-and-conquer, recursion, algorithm-design]
---

## What & Why

- Split the input, solve subproblems recursively, combine — the design move behind sorting, selection, and many O(n log n) results
- Distinguishing divide & conquer from plain recursion: independent subproblems and a non-trivial combine

## How It Works

- The three-step template with merge sort as the canonical walkthrough (Sort an Array)
- Quickselect: divide & conquer with one recursive branch → expected O(n) (Kth Largest Element in an Array)
- Count of Smaller Numbers After Self / counting inversions — combine steps that do real work

## Variations & Alternatives

- Decrease & conquer (binary search) vs true divide & conquer
- When the iterative or heap-based alternative is simpler (partial sort, nth_element)

## Where It Shows Up in Interviews

- Maximum Subarray's divide & conquer follow-up after the Kadane solution
- Merge k Sorted Lists via pairwise merging; Different Ways to Add Parentheses

## Trade-offs & Failure Modes

- Recursion depth and stack overflow on large inputs; converting to iteration
- Quickselect's O(n²) adversarial worst case and the median-of-medians escape hatch (mention, don't implement)

## Interview Follow-up Questions

- "Why is the combine step O(n) here, and what would an O(n log n) combine do to the total?"
- "Sort is banned — how do you find the k-th largest in expected linear time?"

## Resources

- Visualizations of merge sort and quickselect partition traces
- Notes on closest pair of points as the classic geometric divide & conquer
