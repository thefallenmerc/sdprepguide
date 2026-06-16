---
title: "Word Search & Pruning"
description: "Grid backtracking with in-place visited marking, and the pruning ladder that turns exponential search practical — through Word Search II."
order: 3
status: stub
chapterType: concept
difficulty: intermediate
tags: [backtracking, word-search, pruning, grid]
---

## What & Why

- Word Search is backtracking on a grid: DFS with visited marking that must be undone — the cleanest test of the choose/unchoose discipline
- Pruning is the difference between "correct" and "finishes": interviews increasingly probe what you'd prune and why

## How It Works

- Word Search: match char, mark cell (in-place sentinel), recurse 4 directions, restore — and why restore placement matters
- Early termination: mismatch check before recursion, not after
- The pruning ladder: character frequency precheck, searching from the rarer end of the word, degree-based start ordering

## Variations & Alternatives

- Word Search II: trie over all words + single grid DFS — covered from the trie side in module 6, tied together here
- Ratio in Matrix-style path problems where memoization applies vs pure backtracking where paths conflict (visited state prevents memo)
- Iterative deepening as a name-drop for unbounded search spaces

## Where It Shows Up in Interviews

- Word Search as a top-frequency medium; interviewers watch the unmark step and the boundary checks
- Restore IP Addresses, Generate Parentheses — pruning by remaining-length feasibility

## Trade-offs & Failure Modes

- Forgetting to restore the cell → wrong answers on later paths; restoring too early → false negatives
- Copying the visited set per call: correct but O(mn) per step — the complexity smell interviewers flag

## Interview Follow-up Questions

- "Why can't you memoize Word Search the way you memoize grid DP?"
- "The board is huge and words are many — what's your first structural change?" (trie + single pass)

## Resources

- Word Search trace animations highlighting mark/unmark timing
- Editorial pruning comparisons with measured speedups on Word Search II
