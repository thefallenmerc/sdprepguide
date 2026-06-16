---
title: "Monotonic Deque & Sliding Window Maximum"
description: "A deque that evicts from both ends: O(n) sliding window max/min and window-constrained optimization beyond what heaps do cleanly."
order: 3
status: stub
chapterType: concept
difficulty: advanced
tags: [monotonic-deque, sliding-window, queue]
---

## What & Why

- Sliding Window Maximum in O(n): a deque holding indices in decreasing value order, front is always the answer
- Two evictions, two reasons: back-pop for dominated values, front-pop for expired indices

## How It Works

- The invariant: values in the deque are decreasing; anything smaller than the newcomer can never be a future max
- Step-by-step trace on Sliding Window Maximum; why each index enters and leaves at most once → O(n)
- Min-variant symmetry and running both at once (Longest Continuous Subarray With Absolute Diff ≤ Limit)

## Variations & Alternatives

- Heap-based alternative: O(n log n) with lazy deletion — simpler to write, worth offering first
- Shortest Subarray with Sum at Least K: monotonic deque over prefix sums, handling negatives where plain windows fail
- Constrained-window DP: Jump Game VI as sliding-window-max over dp values

## Where It Shows Up in Interviews

- Sliding Window Maximum as a hard-screen classic; the deque is the expected optimal
- Follow-up after a heap solution: "can you do it in O(n)?"

## Trade-offs & Failure Modes

- Storing values instead of indices breaks expiry detection
- Eviction-order bugs: expired-front check must use the window boundary, not the value

## Interview Follow-up Questions

- "Why can a smaller element behind a larger one never matter again?"
- "When would you accept the O(n log n) heap version in production code?"

## Resources

- Deque invariant animations for Sliding Window Maximum
- Editorials on Shortest Subarray with Sum at Least K explaining why simpler windows fail
