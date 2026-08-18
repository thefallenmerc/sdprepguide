---
title: "Binary Search on the Answer Space"
description: "Search the answer, not the array: monotonic feasibility checks in Koko Eating Bananas, ship capacity, Split Array Largest Sum, and Aggressive Cows."
order: 2
status: complete
chapterType: concept
difficulty: intermediate
tags: [binary-search, answer-space, feasibility, monotonic, optimization]
companies: [Google, Amazon, Meta, Uber, Adobe]
---

## What & Why

The move that separates people who "know binary search" from people who *use* it: binary search does not require an array to search. It requires a **monotonic boolean predicate** — a function `feasible(x)` that is `false` for all `x` below some threshold and `true` for all `x` at or above it (or the mirror image). Given that, you can binary-search over the *space of possible answers* even when no sorted array exists anywhere in the problem.

The recognizable trigger is a specific phrasing: **"minimize the maximum"** or **"maximize the minimum."** Koko eats bananas at some speed `k`; minimize the maximum speed that still finishes in `h` hours. Ship packages within `D` days; minimize the maximum daily capacity. Place `k` cows in stalls; maximize the minimum distance between any two. Each asks for the extreme value of a threshold, and each has a feasibility check that flips monotonically as you slide the candidate answer.

Why this works: if speed `k` lets Koko finish in time, then any speed faster than `k` *also* finishes in time — feasibility is monotone in `k`. So the feasible speeds form exactly the `[false, false, ..., false, true, true, ...]` pattern that binary search eats for breakfast. You are just running [`lower_bound` over a predicate](/courses/dsa-daa/binary-search/boundaries-on-indexes/) whose "array" is the range of candidate answers.

> **Interview tip:** The two-word tells are "minimize the maximum" and "maximize the minimum." When you hear either, say out loud: "This is binary search on the answer — let me define the feasibility check and argue it's monotonic." That single sentence reframes a scary optimization problem into a boundary search you already know how to do.

The payoff is enormous in the complexity. The answer might range up to 10⁹, but you never enumerate it: `log₂(10⁹) ≈ 30` feasibility checks, each an O(n) greedy pass. A brute-force "try every capacity" is O(answer × n) ≈ 10⁹ × 10⁵ and dies; binary search on the answer is O(n log(answer)) ≈ 30 × 10⁵ and flies.

## How It Works

### The universal template

Three ingredients: the answer range `[lo, hi]`, a feasibility function `feasible(mid)` that is a greedy O(n) check, and the [boundary search](/courses/dsa-daa/binary-search/boundaries-on-indexes/) to find where feasibility flips.

```text
solve():
    lo, hi = smallest_possible_answer, largest_possible_answer
    while lo < hi:                       # half-open boundary search
        mid = lo + (hi - lo) // 2
        if feasible(mid):
            hi = mid                     # mid works → try to do better (smaller)
        else:
            lo = mid + 1                 # mid fails → must go bigger
    return lo                            # first feasible answer = the minimum
```

That shape solves every **minimize-the-maximum** problem. For **maximize-the-minimum**, flip the two branches (feasible → go bigger, keep `mid`; infeasible → go smaller) and round `mid` up to avoid a stall — details below. The entire art is (1) picking correct `lo`/`hi`, (2) writing `feasible`, and (3) arguing monotonicity.

```mermaid
flowchart TD
  A["Candidate answers, sorted low→high"] --> B["feasible(x): false … false | true … true"]
  B --> C{"feasible(mid)?"}
  C -->|"true"| D["record mid, search LEFT (hi = mid)<br/>can we do it with a smaller max?"]
  C -->|"false"| E["search RIGHT (lo = mid + 1)<br/>need a bigger budget"]
  D --> F["lo converges to the smallest feasible answer"]
  E --> F
```

### Koko Eating Bananas (LC 875)

Koko eats `piles[i]` bananas from one pile per hour at chosen speed `k`; she wants the minimum `k` finishing all piles within `h` hours.

- **Answer range:** `lo = 1` (must eat at least one/hour), `hi = max(piles)` (eating faster than the biggest pile wastes hours — one pile per hour is the constraint).
- **Feasibility:** `hours(k) = sum(ceil(pile / k) for pile in piles)`; feasible if `hours(k) <= h`.
- **Monotonicity:** larger `k` ⇒ fewer hours per pile ⇒ `hours` non-increasing ⇒ once feasible, stays feasible. Perfect `false...true`.

```text
feasible(k):
    hours = 0
    for pile in piles:
        hours += (pile + k - 1) // k     # ceil(pile / k) without floats
    return hours <= h
```

The **ceiling division** is the classic bug spot: `(pile + k - 1) // k`, never `pile // k` (which under-counts the last partial hour). Complexity: O(n log(max(piles))).

### Capacity To Ship Packages Within D Days (LC 1011)

Ship weights in order within `D` days; minimize the maximum daily capacity.

- **Answer range:** `lo = max(weights)` — capacity must fit the heaviest single package, or it can never ship. `hi = sum(weights)` — everything in one day. These tight bounds *are* the interesting part; a candidate who derives them shows real understanding.
- **Feasibility:** greedily fill each day until the next package would overflow `cap`, then start a new day; feasible if days used `<= D`.

```text
feasible(cap):
    days, load = 1, 0
    for w in weights:
        if load + w > cap:
            days += 1
            load = 0
        load += w
    return days <= D
```

**Split Array Largest Sum (LC 410)** is the *same problem in disguise*: split the array into `k` contiguous subarrays minimizing the largest subarray sum. `feasible(limit)` = "can we partition into `<= k` parts each summing `<= limit`?" — byte-for-byte the ship-capacity greedy with `k` in place of `D`. Recognizing the family resemblance is the whole point: one template, three problem statements.

### Aggressive Cows / Magnetic Force Between Two Balls (LC 1552) — maximize the minimum

Place `m` balls (cows) in `n` sorted stall positions so the minimum pairwise gap is as large as possible.

- **Answer range:** `lo = 1` (or `0`), `hi = max(pos) - min(pos)`.
- **Feasibility:** greedy — place the first ball at the first stall, then place the next ball at the first stall at least `gap` away; feasible if you place all `m`.
- **Direction flips:** bigger `gap` is *harder* (fewer fit), so feasibility is `true...false`. You want the **largest** feasible `gap`.

```text
feasible(gap):
    count, last = 1, positions[0]        # positions sorted
    for p in positions[1:]:
        if p - last >= gap:
            count += 1
            last = p
    return count >= m

# maximize-the-minimum loop:
lo, hi = 1, positions[-1] - positions[0]
while lo < hi:
    mid = lo + (hi - lo + 1) // 2         # round UP to avoid infinite loop
    if feasible(mid):
        lo = mid                          # feasible → push for a bigger gap
    else:
        hi = mid - 1
return lo
```

> **Deep dive:** The `+ 1` in `mid = lo + (hi - lo + 1) // 2` is not decoration. When `lo = mid` is a possible update and `hi - lo == 1`, a floor-rounded `mid` equals `lo`, so `lo = mid` never advances and the loop hangs forever. Rounding up makes `mid` bite toward `hi`, guaranteeing progress. Rule of thumb: **`hi = mid` pairs with round-down; `lo = mid` pairs with round-up.**

## Variations & Alternatives

- **Minimum Number of Days to Make m Bouquets (LC 1482):** binary-search the day `d`; feasibility scans the bloom array counting maximal runs of "bloomed by day `d`" flowers, checking you can form `m` bouquets of `k` adjacent flowers. Classic disguised feasibility.
- **Minimized Maximum of Products Distributed to Any Store (LC 2064):** binary-search the per-store cap `x`; feasibility is `sum(ceil(quantity_i / x)) <= n` stores. Same shape as Koko with a ceiling-division check.
- **Real-valued answer spaces:** when the answer is a float (e.g. minimize maximum average, or geometric distance thresholds), you cannot converge on integers. Two options: (a) loop a **fixed number of iterations** (100 iterations of halving gives ~2⁻¹⁰⁰ precision — bulletproof and terminates), or (b) loop `while hi - lo > eps`. Fixed iteration count is preferred in interviews because it cannot infinite-loop on floating-point rounding.
- **Parametric search / Dinkelbach** for "minimize a ratio" problems is the advanced cousin — binary-search the ratio value and check feasibility of a derived linear problem. Worth a one-line name-drop at staff level.
- **When it does *not* apply:** if feasibility is non-monotonic (feasible, then infeasible, then feasible again), binary search silently returns garbage. Some optimization problems genuinely require DP or greedy proof instead — recognizing the *absence* of monotonicity is as important as spotting its presence.

## Where It Shows Up in Interviews

The constraint signature is a giveaway: **answers up to ~10⁹ but `n` only ~10⁵.** That gap screams `O(n log(answer))` — you cannot enumerate the answer, but you can afford ~30–60 feasibility passes. When you see it, reach for this pattern before anything else.

The canonical interview ladder, in escalating difficulty:

1. **Koko Eating Bananas (LC 875)** — the "hello world," teaches ceiling division and range derivation.
2. **Capacity To Ship Packages Within D Days (LC 1011)** — the greedy-packing feasibility check.
3. **Split Array Largest Sum (LC 410)** — recognize it *is* LC 1011; frequently asked as the "hard" version to test transfer.
4. **Magnetic Force Between Two Balls / Aggressive Cows (LC 1552)** — the maximize-the-minimum flip, testing whether you can invert the direction cleanly.
5. **Minimum Number of Days to Make m Bouquets (LC 1482)** — a less obvious feasibility check, testing whether you can *invent* the predicate.

Interviewers grade three things: did you spot the pattern from the phrasing, can you *prove* monotonicity out loud, and is your feasibility check bug-free (it usually is not on the first pass).

## Trade-offs & Failure Modes

- **Non-monotonic feasibility silently breaks the search.** This is the killer. If `feasible` is not monotone, the search converges to a meaningless index and you get a plausible-looking wrong answer with no crash. Always state the monotonicity argument before coding; if you cannot, this pattern is the wrong tool.
- **The feasibility check is where bugs live, not the search.** Ceiling division (`(a + b - 1) // b`), integer overflow in `sum(weights)` for large inputs (use 64-bit / Python bignums), and off-by-one in the greedy "start a new day/group" logic cause the vast majority of failures. The 8-line binary search almost never breaks; the greedy check does.
- **Loose bounds affect constants, not correctness — usually.** A too-large `hi` costs a few extra iterations (log of a bigger number). But a *wrong* `lo` — e.g. `lo = 0` for Koko, where speed 0 divides by zero — is a correctness/crash bug. Tight bounds like `lo = max(weights)` also encode a real feasibility fact (nothing smaller can ever work), so derive them deliberately.
- **Direction/rounding mismatch in maximize-the-minimum.** Pairing `lo = mid` with round-down hangs; pairing `hi = mid` with round-up can skip the answer. Keep the two paired templates memorized.

## Interview Follow-up Questions

**"Why is feasibility monotonic here? Convince me before you code."**
Because increasing the budget can only make the task easier: a larger Koko speed eats each pile in fewer or equal hours, so total hours is non-increasing in `k`; once it drops to `<= h` it stays there. That non-increasing-in-the-budget property is exactly what produces the `false...true` boundary binary search needs.

**"What are the tightest `lo` and `hi`, and does a loose `hi` change correctness or just constants?"**
For ship capacity, `lo = max(weights)` (must fit the heaviest item) and `hi = sum(weights)` (one day). A loose `hi` — say 10¹⁸ — only adds ~30 extra iterations (log of a bigger number); correctness is unaffected as long as the true answer lies within `[lo, hi]`. A wrong `lo` below `max(weights)`, however, can make `feasible` never true and break the search.

**"Split Array Largest Sum and ship-capacity look different. Are they?"**
They are the same problem. Both partition an ordered array into groups minimizing the maximum group sum; ship-capacity calls groups "days" and caps at `D`, Split Array calls them "subarrays" and caps at `k`. The feasibility greedy is identical. Naming the equivalence is the strong answer.

**"Your answer is a real number, not an integer. How do you terminate?"**
Loop a fixed number of iterations — 100 halvings drive the interval below 2⁻¹⁰⁰, far past any required precision — instead of comparing floats for equality. This cannot infinite-loop the way `while lo < hi` on floats can, because floating-point rounding may never make them exactly equal.

**"How would brute force compare, and why is this dramatically better?"**
Brute force tries every candidate answer: O(answer × n), which for answer ≈ 10⁹ and n ≈ 10⁵ is 10¹⁴ operations — hopeless. Binary search does O(log(answer)) ≈ 30 feasibility passes of O(n) each: ~3×10⁶ operations. The win is turning a linear scan of the answer space into a logarithmic one.

**"Give me a problem where this pattern does NOT apply."**
Any optimization whose feasibility is non-monotonic — e.g. "find a target value that some non-monotone cost function equals" — cannot be binary-searched on the answer. If making the budget bigger can flip feasible→infeasible→feasible, the boundary assumption fails and you need DP or a direct greedy proof instead.

## Resources

- [LeetCode 875 Editorial — Koko Eating Bananas](https://leetcode.com/problems/koko-eating-bananas/editorial/) — the cleanest first exposure to answer-space search, with the range derivation and ceiling-division check spelled out.
- [CP-Algorithms — Binary search (predicate framing)](https://cp-algorithms.com/num_methods/binary_search.html) — rigorous treatment of "binary search on a monotone predicate," the theory under the whole pattern.
- [USACO Guide — Binary Search](https://usaco.guide/silver/binary-search) — Aggressive Cows and other maximize-the-minimum problems worked end to end, with the direction-flip template.
- [Neetcode — Binary Search on Answer (video + LC 410)](https://neetcode.io/problems/split-array-largest-sum) — walks Split Array Largest Sum and explicitly ties it back to ship-capacity, cementing the family resemblance.
- [Errichto — Binary Search the Answer (YouTube)](https://www.youtube.com/watch?v=GU7DpgHINWQ) — competitive-programming framing of "search the answer, verify with a greedy check."
- [Codeforces EDU — Binary Search section](https://codeforces.com/edu/course/2/lesson/6) — interactive problem set drilling the monotone-predicate boundary until it is automatic.
