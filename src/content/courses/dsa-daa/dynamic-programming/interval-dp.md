---
title: "Interval DP (Burst Balloons, MCM)"
description: "DP over ranges with a last-move pivot: Burst Balloons' reframe, matrix chain multiplication, and the length-then-start iteration order."
order: 6
status: stub
chapterType: concept
difficulty: advanced
tags: [dynamic-programming, interval-dp, burst-balloons]
---

## What & Why

- Interval DP solves problems over ranges [i, j] by picking a split or pivot point — the pattern for order-dependent elimination games
- The signature insight: think about the last operation in the interval, not the first

## How It Works

- Burst Balloons: dp[i][j] with k as the last balloon burst — its neighbors are the interval boundaries, dissolving the order dependence
- Matrix Chain Multiplication as the classical template: split point minimizing combined cost
- Iteration order: interval length outer loop, start index inner — every smaller subinterval must exist first

## Variations & Alternatives

- Minimum Cost to Cut a Stick and Minimum Score Triangulation — the same last-move pivot in new costumes
- Palindromic interval DPs: Longest Palindromic Subsequence, Strange Printer
- Stone Game / Predict the Winner: interval DP with adversarial (minimax) transitions

## Where It Shows Up in Interviews

- Burst Balloons as a famous hard whose entire difficulty is the state reframe
- Longest Palindromic Subsequence as the accessible entry point interviewers escalate from

## Trade-offs & Failure Modes

- O(n³) time is inherent to most of the family — recognize and state it rather than hunting an imaginary O(n²)
- Wrong iteration order (start-index-first) reads uninitialized subintervals and fails silently

## Interview Follow-up Questions

- "Why 'last balloon burst' instead of 'first'? What breaks with first?"
- "Walk me through why the loops go length-then-start"

## Resources

- Burst Balloons editorials focused on the reframing step
- MCM lecture notes as the canonical interval DP derivation
