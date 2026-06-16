---
title: "Greedy Correctness & Exchange Arguments"
description: "How to know a greedy is right: greedy-choice property, exchange arguments, and the counterexample habit that saves interviews."
order: 4
status: stub
chapterType: concept
difficulty: advanced
tags: [greedy, proofs, algorithm-design]
---

## What & Why

- Greedy solutions are short to code but easy to get wrong — the skill being tested is arguing correctness, not writing the loop
- The two pillars: greedy-choice property and optimal substructure

## How It Works

- The exchange argument template: assume an optimal solution differs from greedy's, swap one choice, show it's no worse
- Worked sketch: earliest-finish-time for interval scheduling (Non-overlapping Intervals) and why earliest-start fails
- "Greedy stays ahead" as the alternative proof style

## Variations & Alternatives

- When greedy fails and DP takes over: coin change with denominations {1, 3, 4}
- Greedy + sorting vs greedy + heap (Task Scheduler, Jump Game II vs Minimum Cost to Hire Workers)

## Where It Shows Up in Interviews

- Jump Game, Gas Station, Candy — problems where the greedy is unintuitive and interviewers push for justification
- The verbal follow-up: "convince me this always works"

## Trade-offs & Failure Modes

- Plausible-but-wrong greedies pass examples and fail hidden cases — always hunt a counterexample before committing
- Local optimum vs global optimum: the definitional failure mode

## Interview Follow-up Questions

- "Give me an input where a different greedy choice here would fail"
- "Why does sorting by end time work but sorting by duration doesn't?"

## Resources

- Notes on exchange arguments with interval scheduling worked in full
- Problem lists separating provable greedies from DP-in-disguise problems
