---
title: "Bitmask DP"
description: "Sets as integers: subset-state DP for assignment and ordering problems — Partition to K Equal Sum Subsets, TSP-style tours, and n ≤ 20 recognition."
order: 8
status: complete
chapterType: concept
difficulty: advanced
tags: [dynamic-programming, bitmask, tsp]
companies: [Google, Meta, Amazon, Microsoft, Uber]
---

## What & Why

Bitmask DP is what you reach for when the *state* of your subproblem is "which subset of a small collection have I already used." A subset of `n` items is exactly an `n`-bit integer, so a table indexed by "subset" is just an array of length `2^n`. Membership, insertion, and iteration over all subsets all become single machine instructions, and the whole exponential search over assignments or orderings collapses into a table you fill once.

The recognition trigger is almost comically reliable: **a small `n` (usually `n ≤ 20`, often `n ≤ 15`) plus a problem that is really about assigning, matching, or ordering a set.** When brute force is "try every permutation" (`n!`) or "try every assignment of items to buckets" (`k^n`), and `n` is tiny, bitmask DP is the intended answer. It turns `n!` into `2^n · poly(n)` — for `n = 12` that is 479M permutations versus roughly 200K states.

There are two dominant shapes, and naming yours out loud is half the interview:

| Shape | State | Meaning | Canonical problem | Complexity |
|-------|-------|---------|-------------------|------------|
| **Assignment** | `dp[mask]` | best cost to have used exactly the items in `mask` | Work Sessions, Fair Distribution of Cookies | `O(2^n · n)` to `O(3^n)` |
| **Ordering (TSP)** | `dp[mask][last]` | best tour visiting `mask`, currently at `last` | Shortest Superstring, TSP | `O(2^n · n^2)` |
| **Profile / broken-profile** | `dp[row][mask]` | column-occupancy mask carried row to row | Maximum Students Taking Exam | `O(rows · 2^cols · 2^cols)` |

This is a specialization of the ideas in [dp-foundations](/courses/dsa-daa/dynamic-programming/dp-foundations/): a state, a transition, an evaluation order. The only novelty is that the state is a set encoded in bits.

> **Interview tip:** If the constraints say `1 ≤ n ≤ 20`, say "that `n ≤ 20` is a bitmask tell" before you even finish reading the problem. It signals pattern recognition and buys you thinking time.

## How It Works

### Mask mechanics

Everything rests on four operations:

```text
test bit i:      (mask >> i) & 1          # is item i in the set?
add item i:      mask | (1 << i)
remove item i:   mask & ~(1 << i)
popcount:        number of set bits (built-in / Kernighan loop)
iterate sets:    for mask in 0 .. (1<<n)-1
```

Iterating masks in increasing numeric order has a crucial property: `mask` with bit `i` removed is a *smaller* integer than `mask`. So if every transition removes a bit (adds an item to a growing set), a simple `for mask = 0 .. 2^n-1` visits subproblems in dependency order automatically — no explicit topological sort needed.

### Ordering shape: TSP walkthrough

The Traveling Salesman skeleton is the one to memorize. `dp[mask][last]` = minimum cost of a path that has visited exactly the cities in `mask` and currently sits at city `last` (which must be in `mask`).

```text
dp[1<<start][start] = 0        # base: only the start visited
for mask in 0 .. 2^n - 1:
    for last in bits(mask):
        if dp[mask][last] == INF: continue
        for next in 0 .. n-1:
            if mask & (1 << next): continue      # already visited
            nm = mask | (1 << next)
            dp[nm][next] = min(dp[nm][next],
                               dp[mask][last] + cost[last][next])
answer = min over last of dp[FULL][last] (+ cost[last][start] if a cycle)
```

Base case: `dp[{start}][start] = 0`, everything else `+∞`. Order of evaluation: increasing `mask` (each transition sets a bit, moving to a strictly larger mask). Complexity: `2^n` masks × `n` choices of `last` × `n` choices of `next` = **`O(2^n · n^2)` time, `O(2^n · n)` space.**

```mermaid
flowchart LR
  A["dp[mask][last]<br/>visited=mask, at=last"] --> B{"pick unvisited<br/>city 'next'"}
  B --> C["nm = mask | (1<<next)"]
  C --> D["relax dp[nm][next]<br/>= dp[mask][last] + cost[last][next]"]
  D --> E{"mask == FULL?"}
  E -->|yes| F["candidate answer<br/>(+ return edge if cycle)"]
  E -->|no| B
```

### Assignment shape

For "partition people into groups" style problems (Fair Distribution of Cookies, Minimum Number of Work Sessions), `dp[mask]` is the best cost to have *placed* the subset `mask`. The transition picks the next unplaced item, or — more powerfully — assigns an entire **submask** to the next agent/session in one step (see submask enumeration below). Time is `O(2^n · n)` for the per-item version.

## Variations & Alternatives

**Partition to K Equal Sum Subsets (LC 698).** Naive backtracking here is notoriously fragile — the pruning order makes or breaks it. The robust alternative: `dp[mask]` stores `(feasible?, running sum within the current bucket)`. Add items one at a time; when the current bucket hits `target`, it wraps to zero and a new bucket starts. This is `O(2^n · n)` and never TLEs, unlike the backtracking whose worst case is exponential in an unbounded way.

**Submask enumeration.** To assign a whole subset to one agent, iterate every submask of `mask`:

```text
sub = mask
while sub > 0:
    ... use submask 'sub' ...
    sub = (sub - 1) & mask     # next smaller submask
# sub == 0 handled separately if the empty set is valid
```

Summed over all masks, the total work is `∑ 2^popcount(mask) = 3^n` (each bit is independently absent, in-submask, or in-mask-only). So a "split the set among agents" DP is **`O(3^n)`**, not `O(4^n)` — a result worth being able to prove.

**Meet-in-the-middle** rescues you when `n ≈ 40`. Split the set into two halves of 20, enumerate `2^20` states per half, and combine — trading a `2^40` search for `~2^21`. This is the standard escape hatch when `n` is just past the bitmask ceiling; it pairs naturally with the ideas in [subsets-permutations-combinations](/courses/dsa-daa/backtracking/subsets-permutations-combinations-framework/).

When the "set" is actually a range or a split point rather than an arbitrary subset, you want [interval-dp](/courses/dsa-daa/dynamic-programming/interval-dp/) instead — bitmask DP is specifically for *unordered subset* state.

> **Deep dive:** Bit tricks lean on [bit-manipulation-patterns](/courses/dsa-daa/advanced-topics/bit-manipulation-patterns/): `mask & (mask-1)` clears the lowest set bit, `mask & -mask` isolates it, and `__builtin_popcount` / `Integer.bitCount` give popcount in one instruction.

## Where It Shows Up in Interviews

- **Partition to K Equal Sum Subsets** (LC 698): `dp[mask]` with a running bucket sum; the reliable fix for flaky backtracking.
- **Find the Shortest Superstring** (LC 943): TSP over strings where `cost[i][j]` is overlap; `dp[mask][last]` plus parent-pointer reconstruction.
- **Maximum Students Taking Exam** (LC 1349): broken-profile DP; per-row seating mask that must avoid adjacency and diagonal conflicts with the previous row.
- **Number of Ways to Wear Different Hats to Each Other** (LC 1434): invert the assignment — DP over *hats* (40 of them) assigning to people (`n ≤ 10`), masking the people, `O(40 · 2^n)`.
- **Minimum Number of Work Sessions to Finish the Tasks** (LC 1986): `dp[mask]` = min sessions; submask or per-task transition, `n ≤ 14`.
- **Fair Distribution of Cookies** (LC 2305): assign submasks of cookies to `k` children minimizing the max — submask enumeration, `O(k · 3^n)`.
- **Minimum Cost to Connect Two Groups of Points** (LC 1595): assignment DP with a mask over the smaller group.

## Trade-offs & Failure Modes

- **The `2^n` memory wall.** `n = 20` is ~1M masks (fine); `n = 25` is 33M (borderline); `n = 30` is a billion (dead). Compute `2^n` in your head *before* committing and say the ceiling out loud.
- **Processed-mask vs remaining-mask confusion.** Decide once whether a set bit means "used" or "still available" and never mix conventions mid-solution — this is the single most common bitmask bug.
- **Operator precedence.** `mask & 1 << i` is `mask & (1 << i)` in C-family languages only because `<<` binds tighter than `&`, but `1 << i == j` parses surprisingly — parenthesize aggressively.
- **`int` overflow at the boundary.** `1 << 31` overflows a 32-bit signed int; use `1L << i` when `n` approaches or exceeds 31.
- **Iterating in the wrong mask order.** If a transition *removes* bits, ascending order is right; if it *adds* bits you may need descending, or restructure so dependencies point to smaller masks.
- **Wrong tool entirely.** If `n` is large but items are independent, or the structure is a range/tree/graph, bitmask DP is the wrong hammer — the small-`n` constraint is the whole license to use it.

## Interview Follow-up Questions

**"Why does `n ≤ 20` suggest this technique, and where's the practical limit?"**
Because `2^n` is the number of subsets, and only for tiny `n` is that array small enough to fill. `2^20 ≈ 1M` fits comfortably; `2^25 ≈ 33M` is the edge of a typical memory limit; beyond `~25` you switch to meet-in-the-middle or a different formulation.

**"Explain the submask enumeration trick and its total complexity."**
`sub = (sub - 1) & mask` walks every subset of `mask` in decreasing order. Summed over all masks the cost is `∑_mask 2^popcount(mask) = 3^n`, because each element is independently out, in the submask, or in the parent-only part — three states per bit.

**"How do you reconstruct the actual assignment or tour, not just the cost?"**
Store a parent pointer alongside each `dp` entry — the `(prev_mask, choice)` that achieved the optimum — then walk backward from the final full-mask state. It costs one extra array and no extra asymptotic time.

**"TSP is `O(2^n · n^2)` — where does each factor come from?"**
`2^n` masks, times `n` possible current cities (`last`), times `n` candidate next cities in the transition. The Held–Karp DP is exponential but far better than the `n!` brute force.

**"The array has 40 hats but only 10 people — how do you keep the mask small?"**
Mask over the *smaller* dimension. Iterate hats one by one as the "time" axis and keep a `2^10` mask over which people are assigned; that is `O(40 · 2^10 · 10)` instead of `2^40`.

**"When would you abandon bitmask DP for meet-in-the-middle?"**
When `n` is roughly 30–45 — too big for `2^n` but small enough that `2^{n/2}` halves are enumerable. Split the set, solve each half, and merge the partial results.

## Resources

- [CP-Algorithms — Submask enumeration](https://cp-algorithms.com/algebra/all-submasks.html) — the `(sub-1) & mask` trick with the `3^n` proof.
- [CP-Algorithms — TSP / Held–Karp](https://cp-algorithms.com/graph/hamiltonian-path.html) — the canonical `dp[mask][last]` derivation and reconstruction.
- [LeetCode — Partition to K Equal Sum Subsets editorial](https://leetcode.com/problems/partition-to-k-equal-sum-subsets/editorial/) — bitmask DP as the robust alternative to backtracking.
- [USACO Guide — Bitmask DP](https://usaco.guide/gold/dp-bitmasks) — assignment and profile templates with worked contest problems.
- [Errichto — Bitmask DP (YouTube)](https://www.youtube.com/watch?v=kwUf7cX0Cq0) — clear lecture on assignment DP and complexity from a competitive-programming coach.
- [Wikipedia — Held–Karp algorithm](https://en.wikipedia.org/wiki/Held%E2%80%93Karp_algorithm) — the formal statement of exact TSP via subset DP.
