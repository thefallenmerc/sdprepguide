---
title: "1D DP (House Robber Family)"
description: "Linear-scan DP with take/skip decisions: House Robber and its circular variant, Delete and Earn, and decode/word-break style position DPs."
order: 2
status: stub
chapterType: concept
difficulty: intermediate
tags: [dynamic-programming, 1d-dp, house-robber]
---

## What & Why

- The most common interview DP shape: one index, a constant-size decision at each step, O(n) time
- House Robber's take-or-skip recurrence is the template a dozen problems reskin

## How It Works

- House Robber: dp[i] = max(dp[i-1], dp[i-2] + nums[i]), compressed to two variables
- House Robber II (circular): solve twice on nums[0..n-2] and nums[1..n-1] — reduction over new machinery
- Delete and Earn: bucket by value, then it is House Robber on the value axis

## Variations & Alternatives

- Position DPs with variable transitions: Decode Ways' one/two-digit branching, Word Break's dictionary scan
- Jump Game as 1D DP vs the greedy that beats it — knowing when DP is overkill
- Counting variants: Fibonacci-shaped counts (Climbing Stairs) vs max/min objectives

## Where It Shows Up in Interviews

- House Robber and Word Break are top-frequency screens; Decode Ways is a favorite edge-case test
- Follow-up: "return which houses you robbed" — path reconstruction from the table

## Trade-offs & Failure Modes

- Decode Ways' zeros: '0' alone is invalid, "10"/"20" are valid pairs — the edge cases that fail submissions
- Off-by-one between "first i items" and "index i" state conventions — pick one and hold it

## Interview Follow-up Questions

- "Why does splitting the circle into two linear runs cover all cases?"
- "Word Break is O(n²·lookup) — where does each factor come from?"

## Resources

- House Robber family ladders (I, II, Delete and Earn, III as tree DP)
- Decode Ways edge-case catalogs
