---
title: "Grid DP"
description: "Path counting and path optimization on 2D grids: Unique Paths, Minimum Path Sum, obstacle handling, and single-row space compression."
order: 5
status: stub
chapterType: concept
difficulty: intermediate
tags: [dynamic-programming, grid-dp, matrix]
---

## What & Why

- Movement-restricted grids (right/down) make subproblem structure visible: each cell depends only on neighbors already computed
- The gentlest on-ramp to 2D DP — and the family where space compression is most natural to demonstrate

## How It Works

- Unique Paths: dp[r][c] = dp[r-1][c] + dp[r][c-1], boundary initialization, and the combinatorial C(m+n-2, m-1) shortcut
- Minimum Path Sum: same shape with min + cost; in-place computation over the input grid
- Rolling 1D array compression: why one row suffices when transitions only look up and left

## Variations & Alternatives

- Unique Paths II: obstacle cells zero out — boundary rows stop propagating after the first block
- Triangle: bottom-up on a ragged grid with O(n) space
- Maximal Square: side-length DP with the min-of-three-neighbors recurrence; Dungeon Game's reverse traversal (bottom-right to top-left)

## Where It Shows Up in Interviews

- Unique Paths and Minimum Path Sum as warm-ups that escalate into obstacles or squares
- Cherry Pickup-style two-agent grid DP as the hard-end name-drop

## Trade-offs & Failure Modes

- Dungeon Game's trap: forward DP fails because the constraint (health > 0) binds mid-path — direction of traversal is a design decision
- In-place mutation of the input: fine, but state the trade-off aloud

## Interview Follow-up Questions

- "Why does Dungeon Game require computing from the bottom-right?"
- "Reduce your 2D table to one row — what property of the transitions allows it?"

## Resources

- Grid DP visualizations showing dependency arrows per cell
- Editorials on Maximal Square's geometric recurrence
