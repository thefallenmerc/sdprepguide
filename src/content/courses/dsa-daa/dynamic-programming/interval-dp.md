---
title: "Interval DP (Burst Balloons, MCM)"
description: "DP over ranges with a last-move pivot: Burst Balloons' reframe, matrix chain multiplication, and the length-then-start iteration order."
order: 6
status: complete
chapterType: concept
difficulty: advanced
tags: [dynamic-programming, interval-dp, burst-balloons]
companies: [Google, Amazon, Meta, Microsoft, Bloomberg]
---

## What & Why

Interval DP solves problems whose state is a **contiguous range `[i, j]`** and whose answer comes from choosing a **split point or pivot `k`** inside that range. You compute answers for short intervals first and glue them into longer ones, so a subproblem `dp[i][j]` is always built from strictly smaller subintervals it already knows.

The recognition trigger: **the problem is about a sequence, and combining adjacent pieces has a cost that depends on the pieces being combined — with an order of operations that matters.** Matrix multiplication order, bursting balloons, cutting a stick, triangulating a polygon, printing a string — all are "pick where the last (or first) operation happens and recurse on the two sides."

The signature mental move — and the one that separates a clean solution from a stuck candidate — is to **reason about the *last* operation in the interval, not the first.** Fixing the last move often makes the two remaining subproblems independent, whereas fixing the first move leaves them coupled by whatever the first move changed.

| Problem | `dp[i][j]` means | Pivot `k` is | Cost of split |
|---------|-----------------|--------------|---------------|
| Matrix Chain Mult. | min cost to multiply matrices `i..j` | where the *last* product splits | `p[i-1]·p[k]·p[j]` |
| Burst Balloons | max coins bursting all in `(i,j)` | the *last* balloon burst | `nums[i]·nums[k]·nums[j]` |
| Min Cost to Cut Stick | min cost to cut segment `(i,j)` | the *first* cut made | length `= end − start` |
| Longest Palindromic Subseq. | LPS within `s[i..j]` | endpoints match or not | 0 / +2 |

This is a distinct shape from the linear scans in [dp-foundations](/courses/dsa-daa/dynamic-programming/dp-foundations/); its closest linear cousin is [lcs-family](/courses/dsa-daa/dynamic-programming/lcs-family/), which is also a 2D range table but transitions on endpoints rather than an interior pivot.

## How It Works

### Burst Balloons: the reframe that unlocks it

**Burst Balloons (LC 312):** each balloon `i` bursts for `nums[i-1]·nums[i]·nums[i+1]` coins, where neighbors are the *current* neighbors after earlier bursts. Bursting first is hopeless to model — the moment you pop a balloon, everyone's neighbors shift, so the two sides stay entangled.

The reframe: pad the array with `1` on both ends and let `dp[i][j]` = **max coins from bursting every balloon strictly between `i` and `j`** (exclusive endpoints, which are never burst). Ask: which balloon `k` in `(i, j)` is the **last** one bursted in this range? If `k` is last, then everything in `(i, k)` and `(k, j)` was already gone, so `k`'s neighbors at burst time are exactly `i` and `j` — the interval boundaries, which are fixed. The order dependence dissolves.

```text
pad nums -> [1] + nums + [1], indices 0 .. n+1
dp[i][j] = 0 for all i, j with j <= i+1        # empty interval
for length in 2 .. n+1:                         # gap between i and j
    for i in 0 .. (n+1 - length):
        j = i + length
        for k in i+1 .. j-1:                    # k is the LAST balloon burst
            gain = nums[i]*nums[k]*nums[j]       # neighbors are the fixed ends
            dp[i][j] = max(dp[i][j],
                           dp[i][k] + gain + dp[k][j])
answer = dp[0][n+1]
```

**State:** `dp[i][j]` = best coins from the open interval `(i, j)`. **Transition:** the `max` over pivots `k` above. **Base case:** intervals with nothing inside (`j ≤ i+1`) score 0. **Order of evaluation:** by increasing interval *length* — every `dp[i][k]` and `dp[k][j]` is a shorter interval and thus already filled. **Complexity:** `O(n^2)` states × `O(n)` pivots = **`O(n^3)` time, `O(n^2)` space.**

### Matrix Chain Multiplication: the classical template

MCM is the same skeleton, and the derivation many textbooks use to *introduce* interval DP. `dp[i][j]` = minimum scalar multiplications to compute the product `A_i · … · A_j`. The last multiplication combines `A_i..A_k` with `A_{k+1}..A_j`:

```text
dp[i][i] = 0
dp[i][j] = min over k in [i, j-1] of
           dp[i][k] + dp[k+1][j] + p[i-1]*p[k]*p[j]
```

Here `k` is the *split*, not the last burst, but the structural idea is identical: enumerate the interior decision, recurse on two independent halves. Same `O(n^3)` / `O(n^2)`.

```mermaid
flowchart TD
  A["dp[i][j] over range (i..j)"] --> B{"try every pivot k<br/>inside (i, j)"}
  B --> C["left = dp[i][k]<br/>(shorter interval)"]
  B --> D["right = dp[k][j]<br/>(shorter interval)"]
  C --> E["combine: left + splitCost(i,k,j) + right"]
  D --> E
  E --> F["take min / max over all k"]
```

The mermaid makes the dependency visible: `dp[i][j]` needs only *shorter* intervals, which is exactly why the length-outer loop order works.

## Variations & Alternatives

**Minimum Cost to Cut a Stick (LC 1547)** and **Minimum Score Triangulation of Polygon (LC 1039)** are the same last-move pivot dressed differently: sort the cut positions (add the two ends as sentinels), and `dp[i][j]` is the cost to fully cut the segment between cut `i` and cut `j`, pivoting on which cut happens first — cost `= position[j] − position[i]` plus the two sub-segments.

**Palindromic interval DPs.** Longest Palindromic Subsequence (LC 516) transitions on endpoints: if `s[i]==s[j]` then `dp[i][j] = dp[i+1][j-1] + 2`, else `max(dp[i+1][j], dp[i][j-1])` — `O(n^2)`, no interior pivot needed. **Strange Printer (LC 664)** genuinely needs the pivot and is `O(n^3)`.

**Adversarial interval DP.** Stone Game / Predict the Winner (LC 486) run interval DP with a minimax transition: `dp[i][j]` = the best score *difference* the current player can force on `s[i..j]`, choosing an end and subtracting the opponent's optimal on the rest. Interval DP with a sign flip.

**When a different tool wins:** if the split is over a *subset* rather than a contiguous range, you want [bitmask-dp](/courses/dsa-daa/dynamic-programming/bitmask-dp/); if you're partitioning a line with a convexity/monotonicity property, the Knuth–Yao optimization can cut the `O(n^3)` to `O(n^2)`, but that is a niche you should *name* rather than derive under time pressure.

> **Deep dive:** Some interval DPs admit **Knuth's optimization**: when the optimal split point is monotonic (`opt[i][j-1] ≤ opt[i][j] ≤ opt[i+1][j]`), you restrict the `k` loop to that shrinking window and the total collapses to `O(n^2)`. Mention it exists; don't attempt it unless asked.

## Where It Shows Up in Interviews

- **Burst Balloons** (LC 312): the famous hard whose entire difficulty is reframing to "last balloon burst"; `O(n^3)`.
- **Longest Palindromic Subsequence** (LC 516): the accessible entry point interviewers escalate from; endpoint transition, `O(n^2)`.
- **Matrix Chain Multiplication** (classic / LC 1000 "Merge Stones" variant): the template derivation; split-point min.
- **Minimum Cost to Cut a Stick** (LC 1547): sentinels + first-cut pivot; watch the sort.
- **Minimum Score Triangulation of Polygon** (LC 1039): pivot on the third vertex of the last triangle.
- **Strange Printer** (LC 664): pivot DP where matching characters let you drop a print; `O(n^3)`.
- **Predict the Winner / Stone Game** (LC 486 / 877): minimax interval DP on score difference.
- **Remove Boxes** (LC 546): the brutal variant needing a *third* dimension (count of trailing equal boxes) — good "how would you extend this" material.

## Trade-offs & Failure Modes

- **`O(n^3)` is usually inherent — don't hunt an imaginary `O(n^2)`.** For Burst Balloons and MCM the cubic is the intended bound; state it confidently. Only endpoint-transition members (LPS) are `O(n^2)`.
- **Wrong iteration order fails *silently*.** Looping `i` (start) in the outer loop reads `dp[i][k]` / `dp[k][j]` before they're computed — you get a wrong answer, not a crash. The order must be by interval length (or a memoized top-down recursion, which sidesteps ordering entirely).
- **Off-by-one on open vs. closed intervals.** Burst Balloons uses *exclusive* endpoints (`i` and `j` are never burst); MCM uses inclusive. Pick one convention and keep the base cases consistent with it.
- **Forgetting the sentinels.** Burst Balloons needs padding `1`s; stick-cutting needs the two ends added to the cut list. Omitting them corrupts the boundary costs.
- **Reframing to "first move."** Trying "first balloon burst" leaves the two sides coupled and there is no clean recurrence — the whole lesson is *last* move.
- **Wrong tool.** If pieces aren't contiguous, or the cost of combining doesn't depend on interval boundaries, interval DP doesn't apply.

## Interview Follow-up Questions

**"Why 'last balloon burst' instead of 'first'? What breaks with first?"**
If `k` bursts first, its neighbors are its *current* neighbors and popping it reshuffles everyone, so the left and right remainders stay coupled — no independent subproblems. If `k` bursts *last* in the interval, both sides are already empty, so `k`'s neighbors are the fixed interval ends and the two sides are independent.

**"Walk me through why the loops go length-then-start."**
`dp[i][j]` depends only on strictly shorter intervals (`dp[i][k]`, `dp[k][j]`). Iterating by increasing length guarantees every dependency is already filled before you need it. Start-index-outer would read uninitialized shorter intervals.

**"What's the space complexity, and can you reduce it?"**
`O(n^2)` for the table; unlike 1D DP you generally *cannot* drop a dimension, because `dp[i][j]` depends on both a smaller `i`-side and `j`-side simultaneously. The honest answer is usually "no easy rolling-array trick here."

**"How would you recover the actual split sequence, not just the cost?"**
Store `opt[i][j]` = the pivot `k` that achieved the optimum, then recurse: split `[i,j]` at `opt[i][j]` and descend into both halves. It's an extra `O(n^2)` table and no extra asymptotic time.

**"Predict the Winner — how does the transition change for a two-player game?"**
`dp[i][j]` becomes the best *score difference* the mover can force: `max(a[i] − dp[i+1][j], a[j] − dp[i][j-1])`. Subtracting the sub-result models the opponent playing optimally on the remainder — minimax folded into one signed value.

**"Can Burst Balloons ever be faster than `O(n^3)`?"**
Not in general with this formulation. Some interval DPs satisfy Knuth's monotonic-split condition and drop to `O(n^2)`, but Burst Balloons' cost doesn't give that structure, so `O(n^3)` stands.

## Resources

- [LeetCode — Burst Balloons editorial](https://leetcode.com/problems/burst-balloons/editorial/) — walks the "last balloon" reframe that the whole problem hinges on.
- [MIT 6.006 — DP III (matrix chain)](https://ocw.mit.edu/courses/6-006-introduction-to-algorithms-spring-2020/) — the canonical MCM derivation of interval DP.
- [CP-Algorithms — Divide and Conquer / Knuth optimization](https://cp-algorithms.com/dynamic_programming/knuth-optimization.html) — when the cubic collapses to `O(n^2)`.
- [USACO Guide — Range DP](https://usaco.guide/gold/dp-ranges) — the length-then-start template with several contest problems.
- [NeetCode — Longest Palindromic Subsequence](https://www.youtube.com/watch?v=bUr6Bn7iBQ0) — the gentle `O(n^2)` endpoint-transition entry point.
- [Wikipedia — Matrix chain multiplication](https://en.wikipedia.org/wiki/Matrix_chain_multiplication) — formal statement plus the parenthesization reconstruction.
