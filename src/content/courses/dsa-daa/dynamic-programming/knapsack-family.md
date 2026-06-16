---
title: "Knapsack Family (0/1, Unbounded, Partition)"
description: "The capacity-DP archetype: 0/1 vs unbounded loop direction, Partition Equal Subset Sum, Target Sum, and Coin Change II's ordering subtlety."
order: 3
status: stub
chapterType: concept
difficulty: advanced
tags: [dynamic-programming, knapsack, subset-sum]
---

## What & Why

- Items with weights/values and a capacity: the family behind subset-sum, partition, and coin problems — most disguised DP asks are knapsack in costume
- One detail carries the whole family: the direction you iterate capacity decides 0/1 vs unbounded

## How It Works

- 0/1 knapsack: 2D table, then 1D with capacity iterated downward (each item used once)
- Unbounded knapsack: same 1D array, capacity iterated upward (reuse allowed) — Coin Change and Coin Change II
- Partition Equal Subset Sum: feasibility knapsack to sum/2 with booleans

## Variations & Alternatives

- Target Sum: +/- assignment reduces algebraically to counting subsets of (total+target)/2
- Combinations vs permutations of coins: Coin Change II (items outer) vs Combination Sum IV (capacity outer) — why loop order changes what you count
- Last Stone Weight II as minimized partition difference; bounded knapsack via item splitting (mention)

## Where It Shows Up in Interviews

- Partition Equal Subset Sum and Target Sum as the common disguises
- Ones and Zeroes — knapsack with a 2D capacity

## Trade-offs & Failure Modes

- Iterating capacity the wrong direction silently converts 0/1 into unbounded — the classic invisible bug
- Pseudo-polynomial O(nW): fine at interview constraints, and the honest NP-hardness caveat when W is huge

## Interview Follow-up Questions

- "Why does iterating capacity downward enforce use-once?"
- "Explain why swapping the loops in Coin Change II counts permutations instead"

## Resources

- Knapsack family trees mapping LeetCode problems to variants
- Editorials on the Target Sum reduction and loop-order semantics
