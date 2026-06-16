---
title: "Top-K Patterns"
description: "Size-k heaps, heapify bounds, quickselect, and bucket sort — the four routes through Kth Largest and Top K Frequent Elements."
order: 1
status: stub
chapterType: concept
difficulty: intermediate
tags: [heap, top-k, quickselect, priority-queue]
---

## What & Why

- "Find the k largest/smallest/most frequent" has four standard solutions with different complexity profiles — the interview is choosing and defending one
- The counterintuitive core: use a min-heap of size k to track the k largest

## How It Works

- Size-k heap: O(n log k) time, O(k) space, works on streams (Kth Largest Element in a Stream)
- Quickselect for one-shot arrays: expected O(n) (Kth Largest Element in an Array)
- Top K Frequent Elements: frequency map + heap, or bucket sort by count for O(n)

## Variations & Alternatives

- K Closest Points to Origin — same pattern with a distance comparator
- Full sort as the honest baseline: O(n log n), simplest code, sometimes the right call
- Heapify all n then pop k: O(n + k log n), the often-forgotten fourth option

## Where It Shows Up in Interviews

- Top K Frequent Elements and K Closest Points as high-frequency screens
- Follow-up ladder: array → stream → "n doesn't fit in memory" (heap survives, quickselect doesn't)

## Trade-offs & Failure Modes

- Min-heap vs max-heap confusion for "largest" problems — the classic sign flip
- Quickselect's O(n²) worst case; when a guaranteed O(n log k) is the safer offer

## Interview Follow-up Questions

- "Why a min-heap for the k largest elements?"
- "The input is a stream of billions of items — which approach survives and why?"

## Resources

- Complexity comparison tables across all four approaches
- Streaming top-k write-ups (heavy hitters, Count-Min Sketch as a name-drop)
