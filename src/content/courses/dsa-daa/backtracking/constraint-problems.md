---
title: "Constraint Problems (N-Queens, Sudoku)"
description: "Backtracking as constraint search: pruning with O(1) conflict checks, N-Queens diagonal sets, and Sudoku Solver's cell ordering."
order: 2
status: stub
chapterType: concept
difficulty: advanced
tags: [backtracking, n-queens, sudoku, constraint-satisfaction]
---

## What & Why

- Constraint problems flip enumeration: most branches die early, so the design center is fast conflict detection, not generation
- N-Queens and Sudoku Solver are the canonical tests of disciplined state management under recursion

## How It Works

- N-Queens: row-by-row placement with column and two diagonal hash sets — O(1) conflict checks via (r+c) and (r-c) keys
- Sudoku Solver: row/column/box occupancy sets, try digits, undo on failure — and the box-index formula (r/3)*3 + c/3
- The general recipe: represent constraints so check-and-update are both O(1), always undo in reverse order

## Variations & Alternatives

- Ordering heuristics: most-constrained-cell-first (MRV) dramatically prunes Sudoku search
- Bitmask constraint sets as the constant-factor upgrade
- Name-drops for depth: constraint propagation (AC-3), dancing links (DLX) — one sentence each

## Where It Shows Up in Interviews

- N-Queens (and N-Queens II counting) as the standard hard; Sudoku Solver as the state-management stress test
- Partition to K Equal Sum Subsets — constraint backtracking with memo/pruning hybrids

## Trade-offs & Failure Modes

- Forgetting to undo one of several constraint updates — the desync bug that fails only sometimes
- Checking the whole board per placement (O(n) instead of O(1)) — correct but a missed-signal slowdown

## Interview Follow-up Questions

- "Why do r+c and r-c identify the two diagonals?"
- "What ordering of empty cells makes Sudoku fastest, and why does it help?"

## Resources

- N-Queens visualizations showing the diagonal encodings
- Write-ups on MRV and pruning heuristics in constraint search
