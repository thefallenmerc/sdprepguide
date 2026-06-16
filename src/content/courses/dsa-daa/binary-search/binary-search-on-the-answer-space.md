---
title: "Binary Search on the Answer Space"
description: "Search the answer, not the array: monotonic feasibility checks in Koko Eating Bananas, ship capacity, and Split Array Largest Sum."
order: 2
status: stub
chapterType: concept
difficulty: intermediate
tags: [binary-search, answer-space, optimization]
---

## What & Why

- When "minimize the maximum" or "maximize the minimum" appears, binary search over candidate answers with a feasibility check
- The requirement: feasibility must be monotonic — if capacity c works, every capacity above c works

## How It Works

- The template: pick answer range [lo, hi], write canDo(mid) as a greedy O(n) check, binary search the boundary
- Koko Eating Bananas: speed range 1..max(piles), hours check with ceiling division
- Capacity To Ship Packages Within D Days: bounds are max(weights)..sum(weights) — deriving tight ranges

## Variations & Alternatives

- Split Array Largest Sum — same check as ship capacity, showing the family resemblance
- Maximize-the-minimum flips the direction: Magnetic Force Between Two Balls (Aggressive Cows)
- Binary search on real numbers: epsilon loops vs fixed iteration counts

## Where It Shows Up in Interviews

- Minimum Number of Days to Make m Bouquets, Minimized Maximum of Products Distributed
- The tell in constraints: answers up to 10^9 but n only 10^5 → log(answer) × O(n)

## Trade-offs & Failure Modes

- Non-monotonic feasibility silently breaks the search — verify the monotonicity argument out loud
- Feasibility check bugs (ceiling division, overflow in sums) dominate failures, not the search itself

## Interview Follow-up Questions

- "Why is feasibility monotonic here? Convince me before you code the search"
- "What are the tightest lo and hi, and does a loose hi change correctness or just constants?"

## Resources

- "Binary search on answer" pattern guides with the canDo template
- Problem ladders: Koko → ship capacity → split array → aggressive cows
