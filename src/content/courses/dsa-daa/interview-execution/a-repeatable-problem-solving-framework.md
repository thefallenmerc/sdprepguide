---
title: "A Repeatable Problem-Solving Framework"
description: "A five-phase loop — clarify, explore examples, propose and pick an approach, code, verify — that survives pressure and unfamiliar problems."
order: 1
status: stub
chapterType: concept
difficulty: intermediate
tags: [interview-strategy, framework, problem-solving]
---

## What & Why

- Under pressure you fall to your process, not your peak — a rehearsed phase structure prevents the two classic failures: coding too early and freezing
- The framework doubles as pattern recognition: constraints and problem shape map to a shortlist of candidate techniques

## How It Works

- Phase 1 — clarify: input ranges, duplicates, empty cases, output format; restate the problem in your own words
- Phase 2 — examples: one typical, one edge, one adversarial; work them by hand before choosing an approach
- Phases 3-5: brute force stated aloud, complexity-driven pattern shortlist (sorted → binary search/two pointers; "count subarrays" → prefix map; optimize sequence → DP), then code and verify

## Variations & Alternatives

- Constraint-driven inference: n ≤ 20 → backtracking/bitmask, n ≈ 10^5 → O(n log n), values bounded → counting/bucket
- When to abandon an approach: time-boxing exploration and the graceful pivot script
- Adapting the loop for pair-programming-style and debugging-style interviews

## Where It Shows Up in Interviews

- Every round — the framework is the meta-skill graded alongside the solution
- Unseen-problem rounds where interviewers deliberately pick unfamiliar shapes to watch your process

## Trade-offs & Failure Modes

- Over-clarifying trivial points burns minutes; under-clarifying builds the wrong solution — calibrate by problem ambiguity
- Anchoring on the first pattern that matches — generating two candidates before committing

## Interview Follow-up Questions

- "Before you code: what's your brute force and its complexity?"
- "What in the constraints told you it was DP and not greedy?"

## Resources

- Published interview frameworks (UMPIRE and similar) compared
- Mock-interview recordings annotated phase by phase
