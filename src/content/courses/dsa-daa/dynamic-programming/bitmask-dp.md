---
title: "Bitmask DP"
description: "Sets as integers: subset-state DP for assignment and ordering problems — Partition to K Equal Sum Subsets, TSP-style tours, and n ≤ 20 recognition."
order: 8
status: stub
chapterType: concept
difficulty: advanced
tags: [dynamic-programming, bitmask, tsp]
---

## What & Why

- When state is "which subset of items is used," encode it as an integer bitmask: 2^n states, O(1) membership tests
- The constraint tell: n ≤ 20 in the problem statement is a flashing bitmask sign

## How It Works

- Mask mechanics: check bit (mask >> i) & 1, add bit mask | (1 << i), iterate all masks 0..2^n - 1
- Assignment shape: dp[mask] = best way to assign the people/tasks in mask (Minimum Number of Work Sessions, Fair Distribution of Cookies)
- Ordering shape: TSP-style dp[mask][last] — shortest tour covering mask ending at last (Find the Shortest Superstring)

## Variations & Alternatives

- Partition to K Equal Sum Subsets: bitmask DP as the robust alternative to fragile backtracking
- Iterating submasks of a mask in O(3^n) total: (sub - 1) & mask — the trick and where it applies
- Meet-in-the-middle when n ≈ 40 splits the mask in half

## Where It Shows Up in Interviews

- Maximum Students Taking Exam, Number of Ways to Wear Different Hats — hard-round bitmask staples
- The verbal check: "n is 15 here — does that change your approach?"

## Trade-offs & Failure Modes

- 2^n memory walls: n = 25 is already 33M states — know the ceiling before committing
- Confusing mask-as-processed vs mask-as-remaining conventions mid-solution

## Interview Follow-up Questions

- "Why does n ≤ 20 suggest this technique, and where's the practical limit?"
- "Explain the submask enumeration trick and its total complexity"

## Resources

- Bitmask DP primers with the assignment and tour templates
- Submask enumeration proofs of the O(3^n) bound
