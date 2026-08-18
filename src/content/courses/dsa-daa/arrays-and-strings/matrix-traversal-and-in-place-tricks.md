---
title: "Matrix Traversal & In-Place Tricks"
description: "Spiral and diagonal orders, transpose-and-reverse rotation, and O(1)-space state encoding: Rotate Image, Set Matrix Zeroes, Game of Life."
order: 7
status: complete
chapterType: concept
difficulty: intermediate
tags: [matrix, arrays, in-place, simulation]
companies: [Amazon, Microsoft, Apple, Bloomberg, Adobe]
---

## What & Why

2D-array questions test **careful index management** more than algorithmic depth. There's rarely a clever insight — the interviewer is watching whether you can maintain boundary invariants without double-visiting a cell or walking off an edge. The recognition trigger is "the input is a grid and the operation is a traversal or a transformation." The senior twist is the *in-place* constraint: rotate, zero, or step-forward a matrix using O(1) extra space by **encoding new state inside existing cells**.

| Problem | Core technique | Extra space |
|---------|---------------|-------------|
| **Spiral Matrix** | four shrinking boundaries | O(1) |
| **Rotate Image** | transpose then reverse rows | O(1) |
| **Set Matrix Zeroes** | first row/col as markers | O(1) |
| **Game of Life** | 2-bit cell encoding | O(1) |

The value here is disproportionate: these appear as warm-ups and screens precisely because a candidate who gets the boundaries wrong reveals a lack of discipline, while a clean solution signals reliability. Slow down and state your invariants.

> **Interview tip:** Before coding a grid traversal, write the invariant for what each boundary variable *means* (e.g., "`top` is the first unvisited row"). Boundary bugs come from fuzzy definitions, not from bad logic.

## How It Works

### Spiral Matrix

Maintain four boundaries — `top`, `bottom`, `left`, `right` — and peel one edge at a time, shrinking the boundary you just consumed. The critical part is the guard before the two "return" passes: after doing the top row and right column, you must re-check `top <= bottom` and `left <= right` or a single remaining row/column gets printed twice.

```text
top, bottom, left, right = 0, m-1, 0, n-1
result = []
while top <= bottom and left <= right:
    for c in left..right:  result.append(M[top][c])      # → top row
    top += 1
    for r in top..bottom:  result.append(M[r][right])    # ↓ right col
    right -= 1
    if top <= bottom:                                     # guard!
        for c in right..left (reverse): result.append(M[bottom][c])   # ← bottom
        bottom -= 1
    if left <= right:                                     # guard!
        for r in bottom..top (reverse): result.append(M[r][left])     # ↑ left
        left += 1
return result
```

Those two `if` guards are exactly where single-row and single-column inputs break. Complexity: O(m·n) time, O(1) extra (excluding output).

```mermaid
flowchart LR
  A["top row →"] --> B["right col ↓"]
  B --> C{"top ≤ bottom?"}
  C -->|yes| D["bottom row ←"]
  C -->|no| G["done"]
  D --> E{"left ≤ right?"}
  E -->|yes| F["left col ↑<br/>shrink, loop"]
  E -->|no| G
  F --> A
```

### Rotate Image (90° clockwise, in place)

The elegant solution is **transpose then reverse each row**. Transposing swaps `M[i][j]` with `M[j][i]` (only the upper triangle, or you undo yourself); reversing each row then completes the clockwise rotation.

```text
# transpose: mirror across main diagonal
for i in 0..n-1:
    for j in i+1..n-1:
        swap(M[i][j], M[j][i])
# reverse each row
for i in 0..n-1:
    reverse(M[i])
```

For **counterclockwise**, either transpose then reverse each *column*, or reverse each row *first* then transpose. The layer-by-layer four-way swap (rotating four cells at a time around each concentric ring) also works in O(1) space and is what you'd reach for if the matrix weren't square-friendly for transpose — but transpose-and-reverse is easier to get right under pressure.

### Set Matrix Zeroes

The naive fix uses O(m + n) sets to remember which rows/cols to zero. The O(1) trick: use the **first row and first column themselves as the marker storage**. Scan the interior; if `M[i][j] == 0`, set `M[i][0] = 0` and `M[0][j] = 0`. Then zero the interior based on those markers. The catch: the first row and first column overlap at `M[0][0]`, so you need two extra booleans (or one plus separate handling) to remember whether row 0 and column 0 themselves should be zeroed, and you must apply those *last* so the markers aren't destroyed prematurely.

### Game of Life

Each cell updates based on neighbors' *current* states, but you're overwriting in place — so a naive update corrupts neighbors before they're read. Encode both old and new state in 2 bits: keep the old value in bit 0, write the new value into bit 1. Because "alive" is `1`, you read a neighbor's old state with `cell & 1` during the neighbor count, and after one full pass shift every cell right by one (`cell >>= 1`) to reveal the new generation. O(1) extra space, one clean pass plus one shift pass.

## Variations & Alternatives

**Diagonal Traverse** (LC 498) walks anti-diagonals, flipping direction each time: diagonals with even index go up-right, odd go down-left. The bug surface is the corner turns — when you hit a boundary, the next start cell depends on *which* edge you hit. Careful boundary math, no cleverness.

**Search a 2D Matrix II** (LC 240), where each row and column is sorted, uses a **staircase walk** from the top-right (or bottom-left) corner: if the current value is too big, move left; too small, move down. Each step eliminates a full row or column, giving O(m + n) — a two-pointer idea in 2D, related to [two-pointers](/courses/dsa-daa/arrays-and-strings/two-pointers/). Contrast with **Search a 2D Matrix** (LC 74), where the matrix is *fully* sorted row-major and a single binary search over `m·n` cells works ([boundaries-on-indexes](/courses/dsa-daa/binary-search/boundaries-on-indexes/)).

The marker-encoding idea generalizes: any time you need extra per-cell state but the value domain has unused encodings (unused bits, out-of-range sentinels), you can smuggle state in-place. It's the array cousin of bit tricks in [bit-manipulation-patterns](/courses/dsa-daa/advanced-topics/bit-manipulation-patterns/).

> **Pitfall:** When choosing a sentinel value for in-place marking, make sure it can't collide with a real input value. `Integer.MIN_VALUE` or a dedicated bit is safe; `0` or `-1` are dangerous if the input can contain them. Game of Life's bit-encoding avoids the problem entirely because it never reuses a legal value ambiguously.

## Where It Shows Up in Interviews

- **Spiral Matrix** (LC 54): the boundary-discipline screen; interviewers watch for the double-print guards.
- **Spiral Matrix II** (LC 59): fill an `n×n` grid with `1..n²` in spiral order — same boundaries, writing instead of reading.
- **Rotate Image** (LC 48): transpose-and-reverse with the "no extra memory" constraint stated up front.
- **Set Matrix Zeroes** (LC 73): first row/col as markers for O(1) space.
- **Game of Life** (LC 289): simultaneous update via 2-bit encoding.
- **Diagonal Traverse** (LC 498): direction-flipping anti-diagonal walk.
- **Search a 2D Matrix II** (LC 240): staircase O(m + n) walk from a corner.
- **Transpose Matrix** (LC 867): the non-square transpose, a building block.

## Trade-offs & Failure Modes

- **Single-row / single-column / non-square inputs.** Spiral without the `top <= bottom` and `left <= right` guards double-prints the last line. Test a `1×n` and an `n×1` explicitly.
- **Transposing the whole matrix, not the triangle.** Swapping every `(i, j)` including `j < i` undoes itself and leaves the matrix unchanged. Iterate `j` from `i+1`.
- **Set-Zeroes marker destruction.** If you zero the first row/column before reading all markers, you lose information. Handle row 0 and column 0 with separate booleans, applied last.
- **Game of Life read-after-write.** Updating cells directly corrupts neighbor reads; you must encode old+new and reveal the new generation in a second pass.
- **Rotation direction.** Transpose-then-reverse-rows is clockwise; getting counterclockwise means reversing columns (or reversing rows before transposing). Easy to mix up — verify on a 2×2.
- **Wrong tool.** If cells influence each other transitively (flood fill, connected regions), this is a graph traversal, not a simple sweep — see [bfs-dfs-templates-and-grid-islands](/courses/dsa-daa/graphs/bfs-dfs-templates-and-grid-islands/).

## Interview Follow-up Questions

**"Rotate counterclockwise instead — what changes in your transpose approach?"**
Transpose as before, then reverse each *column* instead of each row (equivalently, reverse the order of the rows). Or reverse each row first, then transpose. The transpose step is identical; only the mirror axis changes.

**"Why does using the first row and column as flags need two extra booleans?"**
`M[0][0]` is shared between the row-0 marker and the column-0 marker, so one cell can't independently record both. Two booleans capture whether row 0 and column 0 must themselves be zeroed, and you apply them last so the in-grid markers survive until read.

**"Game of Life on an infinite board — how do you avoid iterating the whole plane?"**
Store only live cells in a hash set of coordinates, tally neighbor counts in a map by iterating live cells and their neighbors, and produce the next generation from that map. Work is proportional to live cells, not board area.

**"Spiral Matrix without four boundary variables — any cleaner formulation?"**
Track a direction vector and a visited marker (or a bounds check), turning right whenever the next step would leave the grid or revisit a cell. It trades four counters for a turn rule; both are O(m·n).

**"Prove the staircase walk on a sorted 2D matrix is correct."**
From the top-right corner, everything below the current cell in its column is larger and everything left in its row is smaller. Comparing to the target lets you eliminate exactly one full row or one full column per step, so the target is found or ruled out in at most `m + n` steps.

**"Can you rotate a non-square matrix in place?"**
No — a 90° rotation changes the dimensions (`m×n` → `n×m`), so the result can't occupy the same memory shape. You need an O(m·n) output buffer; only square matrices rotate truly in place.

## Resources

- [Spiral Matrix editorial](https://leetcode.com/problems/spiral-matrix/editorial/) — the four-boundary template with the double-print guards spelled out.
- [Rotate Image editorial](https://leetcode.com/problems/rotate-image/editorial/) — transpose-and-reverse versus the layer-by-layer four-way swap.
- [Set Matrix Zeroes editorial](https://leetcode.com/problems/set-matrix-zeroes/editorial/) — the first-row/column marker trick and the shared-corner pitfall.
- [Game of Life editorial](https://leetcode.com/problems/game-of-life/editorial/) — the 2-bit state-encoding approach for simultaneous update.
- [NeetCode — Rotate Image](https://www.youtube.com/watch?v=fMSJSS7eO1w) — animates why transpose-then-reverse produces a clockwise rotation.
- [Conway's Game of Life (Wikipedia)](https://en.wikipedia.org/wiki/Conway%27s_Game_of_Life) — the rules and the infinite-board considerations.
