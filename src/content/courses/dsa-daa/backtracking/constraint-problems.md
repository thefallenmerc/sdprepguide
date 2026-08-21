---
title: "Constraint Problems (N-Queens, Sudoku)"
description: "Backtracking as constraint search: pruning with O(1) conflict checks, N-Queens diagonal sets, and Sudoku Solver's cell ordering."
order: 2
status: complete
chapterType: concept
difficulty: advanced
tags: [backtracking, n-queens, sudoku, constraint-satisfaction]
companies: [Google, Meta, Amazon, Apple, Bloomberg]
---

## What & Why

The recognition trigger is *"fill a board / assignment so that a set of rules is never violated."* N-Queens, Sudoku, graph coloring, and Latin squares are all **constraint satisfaction problems (CSPs)**, and they flip the emphasis of ordinary enumeration. In [subsets and permutations](/courses/dsa-daa/backtracking/subsets-permutations-combinations-framework/) almost every branch reaches a valid leaf; in a CSP the opposite is true — the overwhelming majority of branches are dead ends, and they die *early*. So the design center is no longer "generate answers cheaply" but "**detect a violation as soon as it happens**, before you waste an entire subtree on it."

That reframes what "fast" means. A naive N-Queens that places all N queens and only then checks validity explores O(Nᴺ) placements; pruning the instant two queens conflict cuts that to a tiny fraction of the tree even though the worst case is unchanged on paper. The whole game is making the conflict check O(1) and firing it before every recursive descent.

| Element | Naive check | Constraint-set check |
|---------|-------------|----------------------|
| N-Queens column | scan column, O(N) | `cols` hash set, O(1) |
| N-Queens diagonals | scan two diagonals, O(N) | `diag`=`r+c`, `anti`=`r−c` sets, O(1) |
| Sudoku cell | scan row+col+box, O(N) | `row[9]`, `col[9]`, `box[9]` bitmasks, O(1) |

> **Interview tip:** State the invariant before you code: "before placing at `(r,c)`, none of `cols`, `diag`, `anti` may contain its keys." Interviewers grade constraint problems on whether your *check* and *undo* stay perfectly in sync, not on whether you can recite the recursion.

## How It Works

### N-Queens: one queen per row, three sets

Place exactly one queen per row, so recursion depth is the row index. A cell `(r,c)` conflicts if its column, its `↘` diagonal, or its `↙` anti-diagonal is already occupied. The key insight: **every cell on the same `↘` diagonal shares the value `r − c`, and every cell on the same `↙` anti-diagonal shares `r + c`.** That turns each diagonal into a single hash-set key.

```text
cols, diag, anti = empty sets
function place(r):
    if r == N: record_board(); return
    for c in range(N):
        if c in cols or (r-c) in diag or (r+c) in anti:
            continue                      # PRUNE — conflict
        cols.add(c); diag.add(r-c); anti.add(r+c)   # CHOOSE
        place(r + 1)                                 # EXPLORE
        cols.remove(c); diag.remove(r-c); anti.remove(r+c)  # UNCHOOSE
```

Why `r − c` and `r + c`? On a `↘` diagonal, moving one cell down-right increases both `r` and `c` by 1, so `r − c` is constant; on a `↙` anti-diagonal, going down-left increases `r` and decreases `c`, so `r + c` is constant. Two distinct diagonals never share a key, so a set membership test is a perfect O(1) conflict oracle. **N-Queens II** (LC 52) is the same search returning a count instead of boards.

```mermaid
flowchart TD
  R["row 0: try columns"] --> A["Q at (0,0)"]
  R --> B["Q at (0,1)"]
  A --> A1{"row 1: (1,0)?"}
  A1 -->|"col 0 taken"| X1["prune"]
  A1 -->|"(1,1) diag r-c clash"| X2["prune"]
  A1 -->|"(1,2) ok"| A2["descend to row 2"]
  B --> B1["row 1 ... "]
```

The tree is wide but most edges terminate at a prune node after an O(1) test — that is the entire performance story.

### Sudoku Solver: occupancy sets + the box formula

**Sudoku Solver** (LC 37) fills empty cells with 1–9 so each row, column, and 3×3 box holds each digit once. Maintain nine row-sets, nine column-sets, and nine box-sets. The box containing `(r,c)` has index `(r // 3) * 3 + (c // 3)` — integer division snaps the cell to its 3×3 block.

```text
function solve(cells, k):            # cells = list of empty positions
    if k == len(cells): return true
    (r, c) = cells[k]
    b = (r//3)*3 + (c//3)
    for d in 1..9:
        if d in row[r] or d in col[c] or d in box[b]: continue
        row[r].add(d); col[c].add(d); box[b].add(d); grid[r][c] = d   # CHOOSE
        if solve(cells, k + 1): return true                           # EXPLORE
        row[r].remove(d); col[c].remove(d); box[b].remove(d); grid[r][c]='.'  # UNCHOOSE
    return false                     # no digit worked → backtrack
```

Sudoku returns as soon as it finds *one* solution, so the recursion is boolean: propagate `true` up the stack and stop. Precomputing the list of empty cells once (rather than rescanning the board) keeps each level O(1) to advance.

The general recipe both problems share: **represent every constraint so that check and update are each O(1), and undo in the exact reverse order of the update.**

## Variations & Alternatives

**Ordering heuristics (MRV).** Instead of filling empty cells in scan order, always pick the empty cell with the **fewest legal digits remaining** — the *most-constrained-variable* / minimum-remaining-values heuristic. A cell with one candidate is forced, so exploring it first either commits with no branching or fails immediately, collapsing the tree. On hard Sudoku boards MRV is the difference between milliseconds and seconds.

**Bitmask constraint sets.** Replace each hash set with a 9-bit (or N-bit) integer: `row[r]`, `col[c]`, `box[b]` become bitmasks, "is `d` used" is `mask & (1<<d)`, and the set of *available* digits is a single `~(row|col|box)` with the low bits iterated. Same asymptotics, far better constant factor and cache behavior — the standard interview "can you make it faster" upgrade. This is the same representation used in [bitmask-dp](/courses/dsa-daa/dynamic-programming/bitmask-dp/).

**Constraint propagation and DLX.** *AC-3* / constraint propagation goes further than checking: after each assignment it removes now-illegal values from other cells' domains, sometimes solving Sudoku with no search at all. *Dancing Links (DLX)* models Sudoku as exact cover and backtracks over a doubly-linked matrix with O(1) remove/restore — Knuth's Algorithm X. Both are strong name-drops for "how would you scale this"; neither is expected as live code.

## Where It Shows Up in Interviews

- **N-Queens** (LC 51): the canonical hard; watch for the `r±c` diagonal encoding and clean undo.
- **N-Queens II** (LC 52): identical search returning the *count* — tests that you don't materialize boards you don't need.
- **Sudoku Solver** (LC 37): the state-management stress test; row/col/box sets and the box-index formula.
- **Valid Sudoku** (LC 36): the check *without* the search — a warm-up that isolates the constraint representation.
- **Partition to K Equal Sum Subsets** (LC 698): constraint backtracking with a target per bucket, sort-descending + skip-empty-bucket pruning; a memo/pruning hybrid.
- **Word Squares** (LC 425): fill a grid where rows and columns must both form words — trie-backed constraint search.
- **Graph coloring / M-Coloring**: assign ≤ M colors with no equal-colored neighbors; the same "check adjacency set, prune, recurse."

For the enumeration cousins where branches rarely die, see [subsets-permutations-combinations-framework](/courses/dsa-daa/backtracking/subsets-permutations-combinations-framework/); for grid backtracking with in-place marking, see [word-search-and-pruning](/courses/dsa-daa/backtracking/word-search-and-pruning/).

## Trade-offs & Failure Modes

- **Desynced undo.** You updated three constraint structures on the way down but restore only two on the way up. The board looks fine on the branch that found a solution and corrupts *other* branches — a bug that passes small tests and fails intermittently on larger ones. Undo every update, in reverse order, unconditionally.
- **O(N) validity check.** Rescanning the row, column, and box on every placement is correct but throws away the whole point; interviewers read it as "hasn't internalized the constraint-set idea." Precompute the sets.
- **Wrong box formula.** `(r//3)*3 + c//3` is right; `(r//3) + (c//3)*3` or `r//3 + c//3` collide distinct boxes and silently accept illegal digits.
- **Not returning early in Sudoku.** Sudoku wants one solution — if `solve` keeps searching after `true`, you waste the rest of the tree and may overwrite the found grid on unwind.
- **Recomputing the empty-cell list each call.** Rescanning for the next blank is O(81) per level; build the list once up front.

## Interview Follow-up Questions

**"Why do `r + c` and `r − c` identify the two diagonals?"**
Cells on a `↘` diagonal all move down-right together, so `r` and `c` rise in lockstep and `r − c` is invariant; cells on a `↙` diagonal move down-left, so `r + c` is invariant. Distinct diagonals produce distinct keys, making a set lookup an exact O(1) conflict test.

**"What ordering of empty cells makes Sudoku fastest, and why?"**
Minimum-remaining-values: always fill the empty cell with the fewest legal digits. Cells with a single candidate are forced (no branching), and cells that are already unsatisfiable fail immediately, so you prune high in the tree instead of discovering the contradiction after many wasted placements.

**"Your N-Queens is too slow at N = 14 — one change?"**
Swap the three hash sets for three bitmasks and iterate only the free columns via bit tricks (`free = ~(cols|diag|anti)`, pick the lowest set bit). Same algorithm, big constant-factor and cache win, and it removes hashing overhead from the innermost loop.

**"How would you count solutions without building each board?"**
Return an integer up the recursion: at a full board return 1, otherwise sum the results of the legal children. You never allocate a board, so N-Queens II is strictly cheaper than N-Queens.

**"Where does pure backtracking stop scaling, and what replaces it?"**
When the branching factor stays high after simple checks. Add constraint propagation (AC-3) to shrink domains between assignments, or model the problem as exact cover and use Dancing Links (Algorithm X) for O(1) column removal/restoration.

**"How is Partition to K Equal Sum Subsets a constraint problem?"**
Each of the k buckets has the target sum as its constraint; you place numbers into buckets, pruning when a bucket overshoots. Sorting descending and skipping empty buckets that a number already failed to start are the pruning steps that make it tractable.

## Resources

- [N-Queens editorial](https://leetcode.com/problems/n-queens/editorial/) — the diagonal-set encoding and clean choose/unchoose structure.
- [Sudoku Solver editorial](https://leetcode.com/problems/sudoku-solver/editorial/) — row/col/box sets and the box-index derivation.
- [Peter Norvig — Solving Every Sudoku Puzzle](https://norvig.com/sudoku.html) — the definitive essay on constraint propagation + search; worth reading in full.
- [Knuth — Dancing Links (DLX) paper](https://arxiv.org/abs/cs/0011047) — exact cover and Algorithm X, the scaling answer for constraint search.
- [Wikipedia — Constraint satisfaction problem](https://en.wikipedia.org/wiki/Constraint_satisfaction_problem) — MRV, forward checking, and AC-3 in one place.
