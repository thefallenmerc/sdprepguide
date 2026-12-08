---
title: "Knapsack Family (0/1, Unbounded, Partition)"
description: "The capacity-DP archetype: 0/1 vs unbounded loop direction, the 2D→1D reverse-iteration trick, Partition Equal Subset Sum, Target Sum, and Coin Change II's ordering subtlety."
order: 3
status: complete
chapterType: concept
difficulty: advanced
tags: [dynamic-programming, knapsack, subset-sum, coin-change, partition]
companies: [Amazon, Google, Meta, Microsoft, Goldman Sachs]
---

## What & Why

Knapsack is the DP family where you have a set of **items** (each with a weight/cost and sometimes a value) and a **budget** (the capacity), and you choose a subset — or a multiset — to optimize some objective under the budget. That description is deceptively broad: subset-sum, partition, coin change, target sum, and a long tail of "can these numbers add up to X?" problems are all knapsack wearing a costume. Recognizing the disguise is the first skill; the second is knowing that almost every real bug in this family comes down to **two loops** — which order they nest, and which direction the inner one runs.

The classic setup is the **0/1 knapsack**: `n` items, item `i` has weight `wt[i]` and value `val[i]`, a bag of capacity `W`, and each item may be taken *at most once*. Maximize total value without exceeding `W`. Change "at most once" to "any number of times" and you get the **unbounded knapsack** (coin change lives here). Drop the values and ask only "is some subset's weight exactly `W`?" and you get **subset-sum feasibility**. The machinery is identical; only the combining operator (`max`, `min`, sum-of-ways, boolean OR) and the loop discipline change.

> **Interview tip:** The recognition trigger is *"I'm choosing from a fixed set of numbers to hit or optimize against a numeric budget, and each choice is take-it-or-leave-it."* The moment you hear "can we partition / reach a target sum / make change," say the word "knapsack" out loud and state whether items repeat — that single sentence tells the interviewer you've mapped the disguise to the archetype.

## How It Works

### 0/1 knapsack: the 2D table

Define the state precisely before writing any code — this is the whole game (see [dp-foundations](/courses/dsa-daa/dynamic-programming/dp-foundations/) for the state-finding methodology):

> `dp[i][w]` = the maximum value achievable using **only the first `i` items** with a capacity of exactly-at-most `w`.

The recurrence at each cell asks one question — *do I include item `i` or not?*

```text
dp[i][w] = max(
    dp[i-1][w],                          # skip item i
    dp[i-1][w - wt[i]] + val[i]          # take item i (only if wt[i] <= w)
)
```

Base case: `dp[0][w] = 0` for all `w` (no items, no value). The answer is `dp[n][W]`. Complexity is O(nW) time and O(nW) space.

Here is a fully worked table for `wt = [1, 3, 4, 5]`, `val = [1, 4, 5, 7]`, `W = 7`. Rows are "first `i` items considered," columns are capacity `0..7`:

```text
          w:  0   1   2   3   4   5   6   7
i=0 (none)    0   0   0   0   0   0   0   0
i=1 (1,v1)    0   1   1   1   1   1   1   1
i=2 (3,v4)    0   1   1   4   5   5   5   5
i=3 (4,v5)    0   1   1   4   5   6   6   9
i=4 (5,v7)    0   1   1   4   5   7   8   9
```

Read the last cell: `dp[4][7] = 9`, achieved by items 2 and 3 (weights 3+4=7, values 4+5=9). Trace any cell by asking whether it equals the cell directly above (item skipped) or the diagonal-ish `dp[i-1][w-wt[i]] + val[i]` (item taken).

### The 2D→1D compression and the reverse-iteration trick

Notice each row only reads from the row directly above it. That means one 1D array of length `W+1`, reused across items, suffices. But there is a razor-sharp subtlety in the inner loop **direction**:

```text
# 0/1 knapsack, 1D — capacity iterated DOWNWARD
dp = [0] * (W + 1)
for i in range(n):                       # items OUTER
    for w in range(W, wt[i] - 1, -1):    # capacity INNER, high -> low
        dp[w] = max(dp[w], dp[w - wt[i]] + val[i])
```

Why downward? When we compute `dp[w]`, we read `dp[w - wt[i]]`. Because `w - wt[i] < w` and we are moving from high `w` to low `w`, `dp[w - wt[i]]` has **not yet been touched this round** — it still holds the value from the *previous* item's pass (`dp[i-1][...]`). That is exactly `dp[i-1][w - wt[i]]`, so item `i` cannot be reused within the same round. Iterating **upward** instead would let `dp[w - wt[i]]` already include item `i`, allowing it to be picked again — which is precisely the unbounded semantics.

> **Pitfall:** Flipping the inner loop direction silently converts a 0/1 knapsack into an unbounded one (and vice versa) with no error, no crash — just a wrong answer on specific inputs. This is the single most common invisible bug in the family. Memorize: **0/1 → downward, unbounded → upward.**

### Unbounded knapsack: iterate upward

Same array, same outer-items/inner-capacity discipline, but the inner loop runs low → high so an item can be re-consumed:

```text
# Unbounded knapsack, 1D — capacity iterated UPWARD
dp = [0] * (W + 1)
for i in range(n):
    for w in range(wt[i], W + 1):        # low -> high
        dp[w] = max(dp[w], dp[w - wt[i]] + val[i])
```

**Coin Change** (LC 322, *minimum* coins to make `amount`) is unbounded knapsack with `min` and an unreachable sentinel:

```text
dp = [INF] * (amount + 1); dp[0] = 0
for coin in coins:
    for a in range(coin, amount + 1):
        dp[a] = min(dp[a], dp[a - coin] + 1)
return dp[amount] if dp[amount] != INF else -1
```

**Coin Change II** (LC 518, *count* the number of ways) swaps `min(...)` for a sum: `dp[a] += dp[a - coin]`.

### Loop order: combinations vs permutations

Here is the subtlety that separates a correct count from a wrong one. In Coin Change II we want **combinations** ({1,2} and {2,1} are the same). Keeping **coins in the outer loop** guarantees each coin type is fully "finished" before the next is considered, so `[1,2]` is only ever built in the order 1-then-2 — combinations.

```text
# Coin Change II — COUNT COMBINATIONS: coins OUTER
dp = [0] * (amount + 1); dp[0] = 1
for coin in coins:                       # outer
    for a in range(coin, amount + 1):    # inner
        dp[a] += dp[a - coin]
```

**Combination Sum IV** (LC 377) wants **permutations** (order matters, `[1,2]` ≠ `[2,1]`). Flip the nesting — **target in the outer loop, numbers in the inner** — so for every partial sum you re-consider every number, counting each ordering separately:

```text
# Combination Sum IV — COUNT PERMUTATIONS: target OUTER
dp = [0] * (target + 1); dp[0] = 1
for a in range(1, target + 1):           # outer
    for num in nums:                     # inner
        if a >= num:
            dp[a] += dp[a - num]
```

> **Deep dive:** The mental model — *outer loop = the dimension you "commit to" and never revisit.* Committing to coins (each used, then locked) enumerates unordered multisets. Committing to target positions and re-scanning all numbers at each position enumerates ordered sequences. Same recurrence body, opposite semantics, purely from nesting order. If an interviewer asks "why does swapping the loops change the answer?", this is the sentence to say.

## Variations & Alternatives

**Subset Sum (feasibility).** Drop values; `dp[w]` is a boolean "can we hit exactly `w`?" Transition `dp[w] = dp[w] or dp[w - num]`, iterated downward (each number once).

**Partition Equal Subset Sum** (LC 416). Can we split into two equal-sum halves? If total is odd, immediately return false. Otherwise it is subset-sum feasibility to `total/2`.

```text
if total % 2: return False
target = total // 2
dp = [False] * (target + 1); dp[0] = True
for num in nums:
    for w in range(target, num - 1, -1):
        dp[w] = dp[w] or dp[w - num]
return dp[target]
```

**Target Sum** (LC 494). Assign `+` or `-` to each number to hit `target`. Let `P` be the subset that gets `+` and `N` the subset that gets `-`. Then:

```text
P - N = target
P + N = total          (every number is in exactly one set)
------------------------
2P = target + total   =>   P = (target + total) / 2
```

So the answer is *the number of subsets summing to `(target + total) / 2`* — a **counting** subset-sum (use `+=`, downward). If `target + total` is odd or negative, the answer is 0.

**Last Stone Weight II** (LC 1049). Smashing stones to minimize the final remnant is equivalent to splitting into two groups with minimal difference. Find the largest subset sum `s ≤ total/2` that is achievable; the answer is `total - 2s`. Pure subset-sum feasibility with a `max` readout.

**Ones and Zeroes** (LC 474). A knapsack with a **2D capacity**: each string costs some zeros and some ones, and you have budgets `m` zeros and `n` ones. State `dp[z][o]` = max strings; iterate both capacities downward for 0/1 semantics.

**Bounded knapsack** (each item available `k[i]` times) is handled by **binary splitting**: represent `k` copies as items of size `1, 2, 4, …` so any count `0..k` is reachable, turning it back into 0/1 knapsack in O(nW log k).

The recursive/backtracking cousins of these — building subsets element-by-element — live in [backtracking](/courses/dsa-daa/#backtracking) (e.g., Combination Sum); knapsack DP is what you reach for when you only need a count or an optimum, not the actual subsets.

## Where It Shows Up in Interviews

| Problem | LC | One-line approach | Complexity |
|---|---|---|---|
| Coin Change | 322 | Unbounded, `min`, upward inner loop, INF sentinel | O(n·amount) |
| Coin Change II | 518 | Unbounded count, coins outer → combinations | O(n·amount) |
| Combination Sum IV | 377 | Count, target outer → permutations | O(target·n) |
| Partition Equal Subset Sum | 416 | Odd-total early exit, subset-sum to total/2 | O(n·sum) |
| Target Sum | 494 | Algebra → count subsets summing to (target+total)/2 | O(n·sum) |
| Last Stone Weight II | 1049 | Minimize partition difference via subset-sum to total/2 | O(n·sum) |
| Ones and Zeroes | 474 | 0/1 knapsack with 2D capacity (m zeros, n ones) | O(L·m·n) |
| 0/1 Knapsack (classic) | — | 2D table → 1D downward | O(nW) |

Interviewers love to *escalate*: start with plain Coin Change, then "count the ways" (II), then "now order matters" (Combination Sum IV) — the whole point is watching whether you can articulate why the loops move.

## Trade-offs & Failure Modes

- **Wrong capacity direction.** Downward = each item once (0/1); upward = reuse (unbounded). Flip it and you silently solve the *other* problem. No exception.
- **Loop-order confusion for counting.** Items/coins outer → combinations; target outer → permutations. Getting this backwards passes small tests and fails on `[1,2]` vs `[2,1]` cases.
- **Forgetting the odd-total early exit** in Partition Equal Subset Sum — and the analogous parity/negativity guard in Target Sum (`(target+total)` must be even and non-negative).
- **Overflow in counting variants.** Coin Change II and Combination Sum IV can overflow 32-bit ints; Combination Sum IV *guarantees* the answer fits in a signed 32-bit int but intermediate `dp` values can exceed it — use 64-bit where the language doesn't auto-promote.
- **Pseudo-polynomial, not polynomial.** O(nW) is polynomial in the *value* of `W`, not its bit-length. Subset-sum is NP-complete; when `W` (or the target) is astronomically large the table is infeasible and no known polynomial algorithm exists — say this honestly rather than pretending O(nW) is "linear."
- **Sentinel arithmetic in Coin Change.** Using a literal `amount+1` as "infinity" is cleaner than a real INF that overflows on `+1`; guard the `dp[a-coin] != INF` case either way.

## Interview Follow-up Questions

**"Why does iterating capacity downward enforce use-once?"**
When computing `dp[w]` high-to-low, the cell `dp[w - wt]` you read hasn't been updated in this item's pass yet, so it still holds the previous item's value — the item can contribute to `dp[w]` at most once. Going low-to-high would let `dp[w - wt]` already include the current item, permitting reuse.

**"Explain why swapping the loops in Coin Change II counts permutations instead of combinations."**
With coins outer, each coin is fully processed before the next, so a multiset is only built in one canonical coin order — unordered combinations. With the amount outer, every partial sum reconsiders all coins, so `1+2` and `2+1` are counted as distinct paths — ordered permutations.

**"Derive the Target Sum reduction."**
Split numbers into the `+` set `P` and `−` set `N`. `P − N = target` and `P + N = total`, so `P = (target + total)/2`. Count subsets summing to `P`. If `target + total` is odd or `(target+total)/2` is negative, answer is 0.

**"You have O(nW) — is that polynomial? Can it blow up?"**
It's *pseudo*-polynomial: polynomial in the numeric value of `W`, exponential in its number of digits. Subset-sum is NP-complete, so for huge `W` there's no known polynomial algorithm and the DP table becomes infeasible.

**"How do you handle an item available exactly k times (bounded knapsack)?"**
Binary-split the `k` copies into items of size `1, 2, 4, … , k−2^j+1`. Any count `0..k` is a subset of these, so it reduces to 0/1 knapsack in O(nW log k).

**"Coin Change asks for minimum coins; what changes for maximum, or for 'is it possible'?"**
Swap the combining operator: `min → max` for maximum (rare, often unbounded-value), or a boolean OR for feasibility. The loop structure is unchanged; only the initialization sentinel and the operator move.

**"Reconstruct which items were chosen, not just the optimum."**
Keep the 2D table (or a parent/choice array) and walk backward from `dp[n][W]`: if `dp[i][w] != dp[i-1][w]`, item `i` was taken — subtract `wt[i]` and continue. The 1D space optimization discards this trace, so reconstruction needs the full table.

## Resources

- [0/1 Knapsack — CP-Algorithms / classic derivation](https://cp-algorithms.com/dynamic_programming/knapsack.html) — the cleanest formal statement of the 2D recurrence and its space optimization.
- [Coin Change editorial (LeetCode)](https://leetcode.com/problems/coin-change/editorial/) — the reference unbounded-knapsack-with-min template and sentinel handling.
- [Coin Change II editorial (LeetCode)](https://leetcode.com/problems/coin-change-ii/editorial/) — spells out why coins-outer yields combinations.
- [NeetCode — Partition Equal Subset Sum](https://www.youtube.com/watch?v=IsvocB5BJhw) — walks the subset-sum-to-total/2 reduction and the downward 1D loop.
- [Target Sum — NeetCode](https://www.youtube.com/watch?v=g0npyaQtAQM) — derives the `(target+total)/2` subset-count algebra step by step.
- [Errichto — Knapsack loop-order intuition](https://www.youtube.com/watch?v=cJ21moQpofY) — the definitive explanation of combinations vs permutations from loop nesting.
- [Wikipedia — Knapsack problem](https://en.wikipedia.org/wiki/Knapsack_problem) — the NP-completeness / pseudo-polynomial framing to cite when asked about complexity honesty.
