---
title: "Subsets, Permutations & Combinations Framework"
description: "One choose-explore-unchoose template generating Subsets, Permutations, Combination Sum, and their duplicate-handling variants."
order: 1
status: stub
chapterType: concept
difficulty: intermediate
tags: [backtracking, subsets, permutations, combinations]
---

## What & Why

- All enumeration problems share one skeleton: choose, recurse, unchoose — differing only in what "choices" remain at each level
- Mastering the three base shapes (subsets, permutations, combinations) means variants become parameter tweaks, not new problems

## How It Works

- Subsets: include/exclude branching vs the start-index loop — two equivalent framings
- Permutations: used[] array or in-place swapping; why order matters changes the choice set
- Combination Sum: reuse allowed → recurse with same index; Combination Sum II → sort + skip duplicates at the same level

## Variations & Alternatives

- Duplicate handling: Subsets II and Permutations II — the "skip equal siblings" rule and why it needs sorting
- Palindrome Partitioning and Letter Combinations of a Phone Number as the same template over different choice sets
- Iterative and bitmask-based subset generation as alternatives

## Where It Shows Up in Interviews

- Subsets, Permutations, Combination Sum are perennial mediums; duplicates variants test real understanding
- Complexity discussion: O(2^n) / O(n!) output-bound analysis — the answer is the output size

## Trade-offs & Failure Modes

- Mutating shared path state without copying at the leaf — the aliasing bug that corrupts all results
- Wrong duplicate rule (skipping across levels instead of within a level) silently drops valid answers

## Interview Follow-up Questions

- "Why does the duplicate skip require sorting first?"
- "What's the time complexity, and why is 'it's the output size' the honest answer?"

## Resources

- The unified backtracking template essays covering all three shapes
- Decision-tree diagrams for Subsets II's same-level skip rule
