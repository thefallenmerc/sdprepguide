---
title: "Kadane & Subarray Problems"
description: "Maximum Subarray as a one-line DP, the extend-or-restart insight, and its product, circular, and deletion variants."
order: 4
status: stub
chapterType: concept
difficulty: intermediate
tags: [kadane, dynamic-programming, arrays, subarray]
---

## What & Why

- Kadane's algorithm: maximum sum subarray in O(n)/O(1) — the smallest complete DP most candidates ever write
- The core decision at each index: extend the best subarray ending here, or restart

## How It Works

- best_ending_here = max(x, best_ending_here + x) — and why that's a DP recurrence, not a trick
- Tracking the answer separately from the running state; recovering the actual subarray indices
- Maximum Product Subarray: carrying both max and min because negatives flip signs

## Variations & Alternatives

- Maximum Sum Circular Subarray: total minus minimum subarray, and the all-negative edge case
- Maximum Subarray Sum with One Deletion — two-state DP extension
- Divide & conquer alternative and why interviewers sometimes ask for it anyway

## Where It Shows Up in Interviews

- Best Time to Buy and Sell Stock as Kadane on the difference array
- Warm-up escalation: Kadane first, then the product or circular twist

## Trade-offs & Failure Modes

- All-negative arrays: max(0, ...) formulations silently return the wrong answer
- Empty-subarray-allowed vs not — clarify before coding

## Interview Follow-up Questions

- "Return the subarray itself, not just the sum — what state do you add?"
- "Why does the product variant need to track the minimum too?"

## Resources

- Editorials framing Kadane explicitly as 1D DP with state compression
- Variant ladders: circular, product, one-deletion, k-concatenation
