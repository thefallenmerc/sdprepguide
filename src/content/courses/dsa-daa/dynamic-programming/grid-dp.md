---
title: "Grid DP"
description: "Path counting and path optimization on 2D grids: Unique Paths, Minimum Path Sum, obstacles, Maximal Square, and Dungeon Game's backward-DP twist."
order: 5
status: complete
chapterType: concept
difficulty: intermediate
tags: [dynamic-programming, grid-dp, matrix, path-counting, space-optimization]
companies: [Amazon, Google, Microsoft, Meta, Bloomberg]
---

## What & Why

Grid DP is the family where the subproblem structure is *visible on the page*. When movement is restricted to right and down, every cell `(r, c)` depends only on cells above and to the left — cells you have already computed if you sweep the grid top-to-bottom, left-to-right. That single property is why grids are the gentlest on-ramp to 2D DP: you don't have to *discover* the dependency order, you can *see* it.

The state is almost always "the answer for the sub-grid ending at cell `(r, c)`" — the number of paths to reach it, the cheapest path to reach it, the largest square whose bottom-right corner is it. Once you fix that reading of the state, the recurrence writes itself from "which neighbors could I have come from?"

Two skills make grid DP interview gold. First, **space compression**: because transitions only reach up and left, a single rolling row (or even the input grid itself) replaces the full 2D table. Second, **choosing traversal direction as a design decision** — most grids sweep forward, but Dungeon Game only yields to a backward sweep, and recognizing *why* separates a memorized solution from real understanding.

> **Interview tip:** State your reading of the cell aloud before writing code: *"`dp[r][c]` is the minimum cost to reach cell `(r, c)` from the start."* Half of grid-DP bugs are really an ambiguous state definition — is the cell the *end* of the path or the *start* of the remaining path? Dungeon Game punishes you for getting that wrong.

If you have not yet internalized the memo → tabulation → space-optimization progression, read [DP Foundations](/courses/dsa-daa/dynamic-programming/dp-foundations/) first; this chapter assumes it.

## How It Works

### Unique Paths — counting

**Unique Paths** (LC 62): an `m × n` grid, move only right or down, count paths from top-left to bottom-right. Every path into `(r, c)` arrives from directly above or directly left, and those two path sets are disjoint, so counts simply add:

```text
dp[r][c] = dp[r-1][c] + dp[r][c-1]
base: dp[0][c] = 1 for all c   (only one way along the top row)
      dp[r][0] = 1 for all r   (only one way down the left column)
answer: dp[m-1][n-1]
```

A worked `3 × 4` table (rows top-to-bottom):

```text
      c=0  c=1  c=2  c=3
r=0    1    1    1    1
r=1    1    2    3    4
r=2    1    3    6   10   <- answer = 10
```

Each interior cell is the sum of its top and left neighbor: `dp[2][3] = dp[1][3] + dp[2][2] = 4 + 6 = 10`.

Because a path is just a sequence of `m-1` downs and `n-1` rights in some order, there is a **closed form**: choose which of the `m+n-2` moves are downs, `C(m+n-2, m-1)`. That's O(m+n) with no table at all, and mentioning it signals mathematical maturity — but the DP generalizes to obstacles and weights where the formula does not.

```mermaid
flowchart LR
  Top["dp[r-1][c]"] --> Cell["dp[r][c]"]
  Left["dp[r][c-1]"] --> Cell
  Cell --> Right["dp[r][c+1]"]
  Cell --> Down["dp[r+1][c]"]
```

**Space compression.** Since `dp[r][c]` reads only the current row (left neighbor) and the previous row (top neighbor), one 1D array of length `n` suffices. Overwrite it left-to-right; when you reach index `c`, the array already holds the *new* value at `c-1` (left) and still holds the *old* value at `c` (top):

```text
dp = [1] * n
for r in 1..m-1:
    for c in 1..n-1:
        dp[c] = dp[c] + dp[c-1]   # dp[c] is "top", dp[c-1] is "left"
return dp[n-1]
```

That aliasing — old value = top, freshly written value = left — is the whole trick, and it recurs across the family.

### Unique Paths II — obstacles

**Unique Paths II** (LC 63): some cells are blocked. The recurrence is identical except a blocked cell contributes zero paths:

```text
dp[r][c] = 0                              if grid[r][c] is an obstacle
dp[r][c] = dp[r-1][c] + dp[r][c-1]        otherwise
```

The subtlety is the boundary. On the top row and left column, once you hit an obstacle every cell *after* it becomes unreachable — the single lane is severed. So initialize the first row/column by propagating `1` only up to the first block, then `0` thereafter, rather than blindly setting them all to `1`.

> **Pitfall:** Setting the entire first row and column to `1` before handling obstacles is the classic Unique Paths II bug. If an obstacle sits in the top row, every cell to its right must be `0`, not `1`. Fold the obstacle check into the boundary initialization.

### Minimum Path Sum — optimization in place

**Minimum Path Sum** (LC 64): each cell has a non-negative cost; minimize the total along a right/down path. Swap `+` (count) for `min` (best predecessor) and add the current cell's cost:

```text
dp[r][c] = grid[r][c] + min(dp[r-1][c], dp[r][c-1])
```

Here in-place computation shines: you can mutate `grid` itself as the DP table because once you've used a cell's original value you never need it again. That drops extra space to O(1):

```text
for r in 0..m-1:
    for c in 0..n-1:
        if r == 0 and c == 0: continue
        up   = grid[r-1][c] if r > 0 else INF
        left = grid[r][c-1] if c > 0 else INF
        grid[r][c] += min(up, left)
return grid[m-1][n-1]
```

> **Note:** In-place mutation is a legitimate optimization, but *say the trade-off out loud*: you're destroying the caller's input. If the grid is needed afterward, or the interviewer signals it's shared, use the rolling row instead. Naming the trade-off is worth more than the byte savings.

## Variations & Alternatives

**Triangle** (LC 120) is grid DP on a ragged array where row `r` has `r+1` entries. Sweeping **bottom-up** is cleaner than top-down because each interior cell has exactly two children below it and no awkward edge cases:

```text
for r from n-2 down to 0:
    for c in 0..r:
        tri[r][c] += min(tri[r+1][c], tri[r+1][c+1])
return tri[0][0]
```

That's O(n) space if you keep a single running row of the bottom, and it sidesteps the left-edge/right-edge special cases a top-down pass would need.

**Maximal Square** (LC 221): given a binary matrix, find the largest all-`1`s square. The state redefines the cell as *"the side length of the largest all-ones square whose bottom-right corner is `(r, c)`"*:

```text
dp[r][c] = 0                                         if grid[r][c] == '0'
dp[r][c] = 1 + min(dp[r-1][c], dp[r][c-1], dp[r-1][c-1])   if grid[r][c] == '1'
answer = (max dp)^2
```

The geometric intuition: a square of side `k+1` ending at `(r, c)` requires three overlapping squares of side `k` ending at the top, left, and diagonal neighbors. The *smallest* of those three is the bottleneck — you can only extend as far as the weakest neighbor allows, hence `min`, not `max`.

**Maximal Rectangle** (LC 85) is the harder cousin: build a histogram of consecutive `1`s per column, then run "largest rectangle in a histogram" row by row — grid DP feeding a monotonic-stack subroutine.

**Dungeon Game** (LC 174) is the family's signature twist. A knight walks top-left to bottom-right (right/down); each cell adds or subtracts health, and health must stay `≥ 1` at *every* step. Find the minimum starting health. **Forward DP fails**, and understanding why is the entire lesson: at a given cell you'd want to track two competing quantities — the *maximum health accumulated so far* and the *minimum starting health needed so far* — and they can't be optimized independently. A path that banks more health early might dip below `1` later; a path that survives might arrive with less. There's no single scalar per cell that a forward sweep can greedily combine.

Reverse the sweep and the constraint becomes local. Define `dp[r][c]` = the minimum health needed **upon entering** `(r, c)` to survive to the end. Compute from bottom-right backward:

```text
need = min(dp[r+1][c], dp[r][c+1]) - dungeon[r][c]
dp[r][c] = max(1, need)          # never let required health drop below 1
```

The outer `max(1, …)` encodes "you must arrive alive," and because we now reason about *health still required going forward*, each cell depends only on the two cells you can move *to*. The state definition, not a clever formula, is what makes it tractable.

> **Deep dive:** The forward-vs-backward choice is really about where the binding constraint lives. Minimum Path Sum's objective is a simple additive sum with no path-feasibility constraint, so forward accumulation composes. Dungeon Game's `health ≥ 1` constraint couples the whole prefix, so you flip the DP to make the *suffix* the subproblem, where the constraint decouples. When a problem's constraint binds mid-path, ask whether reversing the DP turns a global constraint into a local one.

**Cherry Pickup** (LC 741) is the hard-end name-drop: two paths traversed simultaneously (equivalently, one path down and back), with state over `(r1, c1, r2)` since `c2 = r1 + c1 - r2`. It shows grid DP scaling to a third dimension when two agents move in lockstep. **Minimum Falling Path Sum** (LC 931) generalizes the transition to three predecessors (up-left, up, up-right).

| Problem | Combining op | State reading | Direction |
|---------|-------------|---------------|-----------|
| Unique Paths | sum | # paths *to* cell | forward |
| Minimum Path Sum | min + cost | cheapest path *to* cell | forward |
| Maximal Square | min + 1 | max square *ending at* cell | forward |
| Dungeon Game | max(1, min − cost) | health needed *entering* cell | backward |

## Where It Shows Up in Interviews

- **Unique Paths** (LC 62) and **Minimum Path Sum** (LC 64) are the standard warm-ups; expect an immediate escalation to obstacles or a space-compression follow-up.
- **Unique Paths II** (LC 63): obstacles; the boundary-propagation edge case is the point.
- **Maximal Square** (LC 221): the `min`-of-three recurrence is a favorite "can you derive a non-obvious transition?" test.
- **Dungeon Game** (LC 174): the direction-of-traversal insight is exactly the staff-level differentiator interviewers probe.
- **Triangle** (LC 120): clean bottom-up with O(n) space.
- **Minimum Falling Path Sum** (LC 931) and **Cherry Pickup** (LC 741) as the escalations.

The counting variants share machinery with the capacity DPs in [Knapsack Family](/courses/dsa-daa/dynamic-programming/knapsack-family/) (both are "iterate a table in dependency order and combine predecessors"); grids just make the geometry explicit.

## Trade-offs & Failure Modes

- **Dungeon Game with a forward DP.** The most common failure: candidates default to left-to-right and get stuck because no single per-cell value composes. Recognize the mid-path constraint and reverse.
- **In-place mutation of the input.** Fine for a throwaway grid, destructive if the caller reuses it. State the trade-off; offer the rolling row as the non-destructive alternative.
- **Obstacle boundary propagation.** Blindly seeding the first row/column with `1` (Unique Paths II) ignores that an obstacle severs the single lane past it.
- **Forgetting the first row/column base cases.** Interior cells assume both neighbors exist; edges have only one predecessor. Handle them explicitly or pad the grid with a sentinel border.
- **`min` vs `max` in Maximal Square.** The extendable side is capped by the *weakest* neighbor, so it's `min`. Using `max` overcounts and passes small tests before failing on real ones.
- **Integer overflow in path counting.** Large `m, n` blow up the count (`C(m+n-2, m-1)` grows fast); use 64-bit or the modulus the problem specifies.

## Interview Follow-up Questions

**"Reduce your 2D table to one row — what property allows it?"**
Transitions read only the current row's left neighbor and the previous row's cell directly above. So one rolling array of width `n`, swept left-to-right, holds both: the not-yet-overwritten slot is "top," the just-written slot is "left." Space drops from O(mn) to O(n).

**"Why does Dungeon Game require computing from the bottom-right?"**
The `health ≥ 1` constraint binds the whole prefix, so forward you'd have to track two coupled quantities (health banked vs. minimum needed) with no single composable value. Reversing makes `dp[r][c]` the health required to survive the *suffix*, and that depends only on the two reachable cells, decoupling the constraint.

**"Give the closed form for Unique Paths and when you'd still use the DP."**
`C(m+n-2, m-1)` — choose which of the `m+n-2` moves go down. It's O(m+n). Use it when the grid is uniform and unobstructed; fall back to the DP the moment obstacles, weights, or feasibility constraints appear, since the formula no longer holds.

**"Why is Maximal Square's recurrence a `min` of three neighbors, not a `max`?"**
A square of side `k+1` ending at a cell requires three side-`k` squares (top, left, diagonal) to all exist. You can only extend to the length the *smallest* of them supports, so the bottleneck is `min`, plus one for the current cell.

**"Handle obstacles on the first row for Unique Paths II."**
Propagate `1` along the top row only until the first obstacle, then `0` for every cell after it — the lane is cut. Same for the left column. Don't pre-fill the boundary with `1`s and patch afterward.

**"Two robots collect cherries on one grid — how does the state change?"**
Move both simultaneously step-by-step (Cherry Pickup). State becomes `(r1, c1, r2)` with `c2` derived from equal step counts (`r1+c1 = r2+c2`), and you add both cells' cherries, de-duplicating when the robots share a cell. It's grid DP lifted to a third dimension.

**"Your Minimum Path Sum mutates the input grid — is that acceptable?"**
Only if the caller doesn't need the grid afterward. It buys O(1) extra space, but it's destructive. If the input is shared or reused, use a rolling row for O(n) space and leave the grid intact — and say so explicitly.

## Resources

- [Unique Paths — LeetCode editorial](https://leetcode.com/problems/unique-paths/editorial/) — derives both the DP and the combinatorial `C(m+n-2, m-1)` closed form side by side.
- [Minimum Path Sum — NeetCode walkthrough](https://www.youtube.com/watch?v=pGMsrvt0fpk) — clean in-place / rolling-array demonstration of the min-cost sweep.
- [Maximal Square — LeetCode editorial](https://leetcode.com/problems/maximal-square/editorial/) — the clearest derivation of the min-of-three side-length recurrence with a worked table.
- [Dungeon Game — NeetCode](https://www.youtube.com/watch?v=SPywjLwWm0g) — animates exactly why forward DP fails and the backward sweep works.
- [CP-Algorithms: introduction to dynamic programming](https://cp-algorithms.com/dynamic_programming/intro-to-dp.html) — grounds grid DP in the general tabulation/dependency-order framework.
- [MIT 6.006 — Dynamic Programming (grid/path examples)](https://ocw.mit.edu/courses/6-006-introduction-to-algorithms-spring-2020/) — lecture treatment of shortest-path-style DP on DAGs, which grids are a special case of.
- [Triangle — LeetCode editorial](https://leetcode.com/problems/triangle/editorial/) — the bottom-up O(n)-space pattern on a ragged grid.
