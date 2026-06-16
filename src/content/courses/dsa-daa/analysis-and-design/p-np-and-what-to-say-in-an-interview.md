---
title: "P, NP & What to Say in an Interview"
description: "Just enough complexity theory: P, NP, NP-complete, reductions — and the professional way to react when a problem is intractable."
order: 6
status: stub
chapterType: concept
difficulty: advanced
tags: [np-complete, complexity-theory, reductions]
---

## What & Why

- P, NP, NP-hard, NP-complete defined precisely enough to never misuse them ("NP means not polynomial" is the red flag)
- Why senior engineers are expected to recognize intractability instead of grinding on it

## How It Works

- Verification vs solving: NP as "checkable in polynomial time"
- Reductions in one picture: SAT → 3-SAT → the classics (subset sum, TSP, graph coloring, vertex cover)
- The famous boundary pairs: Euler path (P) vs Hamiltonian path (NP-complete), 2-coloring vs 3-coloring, shortest path vs longest simple path

## Variations & Alternatives

- Coping strategies when a problem is NP-hard: small-n exact search (bitmask DP for TSP), approximation, heuristics, pseudo-polynomial DP (knapsack)
- Why 0/1 knapsack's O(nW) DP doesn't contradict NP-completeness

## Where It Shows Up in Interviews

- Disguised NP-hard asks in design-flavored rounds (optimal task assignment, bin packing for shard placement)
- Partition Equal Subset Sum — NP-complete in general, DP-solvable at constraint sizes

## Trade-offs & Failure Modes

- Overclaiming ("this is NP-complete so I can't do it") when constraints make exact search fine
- Exact vs approximate: what you concede when you accept a 2-approximation

## Interview Follow-up Questions

- "You said this is NP-hard — what would you actually ship for it?"
- "What's the difference between NP-hard and NP-complete?"

## Resources

- Approachable explainers on P vs NP and reduction chains
- Lists of NP-complete problems that appear in engineering disguise
