---
title: "DP Foundations (Memo → Tabulation → Space Optimization)"
description: "The three-stage DP method: define state, recurse with memoization, tabulate, then compress space — drilled on Climbing Stairs and Coin Change."
order: 1
status: stub
chapterType: concept
difficulty: intermediate
tags: [dynamic-programming, memoization, tabulation]
---

## What & Why

- DP = recursion with overlapping subproblems + optimal substructure; the method is mechanical once the state is right
- The senior workflow: brute-force recursion → memoize → tabulate → compress — each stage is a checkpoint you can bank in an interview

## How It Works

- State definition as the real skill: "dp[i] is the answer for the first i items" — precise English before any code
- Climbing Stairs / Fibonacci: top-down memo, bottom-up table, then two variables
- Coin Change: min-coins recurrence, why greedy fails, and the unreachable-state sentinel

## Variations & Alternatives

- Top-down vs bottom-up: when memoization wins (sparse state spaces) and when tabulation wins (space compression, no stack)
- Counting vs optimization vs feasibility DPs — same machinery, different combining operators
- DP vs divide & conquer vs greedy: the overlap test that picks between them

## Where It Shows Up in Interviews

- Min Cost Climbing Stairs, Unique Paths as calibration warm-ups before real DP asks
- The interviewer follow-up sequence: "memoize it", "make it iterative", "reduce the space"

## Trade-offs & Failure Modes

- Wrong or under-specified state — the root cause of nearly every stuck DP attempt
- Iteration-order bugs in tabulation: using dp values that aren't computed yet

## Interview Follow-up Questions

- "Define your state in one sentence before writing the recurrence"
- "Your table is O(n) — can it be O(1), and when is that not worth doing?"

## Resources

- The recursion-to-DP progression tutorials (memo → table → compressed)
- State-design essays: how to find what to index on
