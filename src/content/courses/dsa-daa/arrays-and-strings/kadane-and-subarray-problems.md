---
title: "Kadane & Subarray Problems"
description: "Maximum Subarray as a one-line DP, the extend-or-restart insight, and its product, circular, and deletion variants."
order: 4
status: complete
chapterType: concept
difficulty: intermediate
tags: [kadane, dynamic-programming, arrays, subarray]
companies: [Google, Amazon, Microsoft, Bloomberg, Adobe]
---

## What & Why

Kadane's algorithm finds the maximum-sum contiguous subarray in O(n) time and O(1) space. It is the smallest *complete* dynamic program most candidates ever write — one line of recurrence, no table — which makes it the perfect vehicle for interviewers to check whether you can *see* a DP rather than memorize one.

The recognition trigger is *"contiguous subarray"* plus an optimization (max/min sum, max product). The naive approach tries all O(n²) subarrays (or O(n³) if you re-sum each). Kadane collapses this by noticing that the best subarray *ending at index i* depends only on the best subarray ending at `i-1`: either you extend it, or you start fresh at `i`.

The core decision at each index is exactly two options:

| Option | Meaning | When it wins |
|--------|---------|-------------|
| **Extend** | `best_ending_here + x` | the running sum is still a net asset |
| **Restart** | `x` alone | the previous run dragged you below `x` |

That single `max(x, best_ending_here + x)` *is* the DP transition. Everything else — product, circular, one-deletion — is a variation on which state you carry.

> **Interview tip:** Say the words "this is a 1D DP where the state is the best subarray *ending here*." Naming the state out loud is what separates "I memorized Kadane" from "I can derive it," and it sets you up to extend to the harder variants. See [one-dimensional-dp](/courses/dsa-daa/dynamic-programming/one-dimensional-dp/) for the general shape.

## How It Works

### Maximum Subarray

Carry one running value `cur` (best sum ending at the current index) and a separate `best` (best seen anywhere). Keeping them separate is essential — `cur` can dip while `best` holds the historical max.

```text
cur = a[0]
best = a[0]
for i in 1..n-1:
    cur = max(a[i], cur + a[i])   # extend or restart
    best = max(best, cur)
return best
```

Why start at `a[0]`, not `0`? If the array is all negative, initializing `best = 0` would return `0` — an *empty* subarray — which is wrong when the problem requires at least one element. Seeding with `a[0]` guarantees a real element is chosen. Complexity: O(n) time, O(1) space.

**Recovering the actual subarray.** Track the start index: whenever you *restart* (`a[i] > cur + a[i]`), a new candidate begins at `i`; whenever `cur` produces a new `best`, snapshot `[start, i]`.

```text
cur = a[0]; best = a[0]; start = 0; bestL = 0; bestR = 0
for i in 1..n-1:
    if a[i] > cur + a[i]:
        cur = a[i]; start = i          # restart: window begins at i
    else:
        cur = cur + a[i]                # extend
    if cur > best:
        best = cur; bestL = start; bestR = i
return (bestL, bestR)
```

```mermaid
flowchart LR
  A["x = a[i]"] --> B{"cur + x < x ?"}
  B -->|yes| C["restart: cur = x<br/>start = i"]
  B -->|no| D["extend: cur += x"]
  C --> E["best = max(best, cur)"]
  D --> E
  E --> F["next i"]
```

### Maximum Product Subarray

Products break the simple recurrence because a negative number *flips* the ranking: the smallest (most negative) product can become the largest after multiplying by another negative. So carry **both** a running max and a running min ending here.

```text
cur_max = a[0]; cur_min = a[0]; best = a[0]
for i in 1..n-1:
    x = a[i]
    if x < 0: swap(cur_max, cur_min)     # negative flips roles
    cur_max = max(x, cur_max * x)
    cur_min = min(x, cur_min * x)
    best = max(best, cur_max)
return best
```

The swap-on-negative is the whole insight; a single-state Kadane silently fails on `[-2, 3, -4]` (answer 24). Still O(n)/O(1).

## Variations & Alternatives

**Maximum Sum Circular Subarray** (LC 918). The best circular subarray is either an ordinary (non-wrapping) Kadane result, *or* it wraps — and a wrapping max is `total_sum - (minimum subarray sum)`, because removing the smallest middle chunk leaves the largest wrap. Run Kadane for the max and a mirrored Kadane for the min in one pass, then take `max(maxKadane, total - minKadane)`. **Edge case:** if all elements are negative, `total - minKadane` equals 0 (the empty complement), which is invalid — detect "all negative" (`maxKadane < 0`) and return `maxKadane` directly.

**Maximum Subarray Sum with One Deletion** (LC 1186) is a two-state DP: `noDel[i]` = best ending at `i` deleting nothing (ordinary Kadane), `oneDel[i]` = best ending at `i` having deleted exactly one element = `max(noDel[i-1]` (delete `a[i]`)`, oneDel[i-1] + a[i]` (extend a run that already used its deletion)`)`. Answer is the max over both states.

**Best Time to Buy and Sell Stock** (LC 121) is Kadane in disguise: run Kadane on the *difference array* `prices[i] - prices[i-1]`, and the max subarray sum of differences equals the max single buy-sell profit. Recognizing this reframing is a common interview "aha."

**Divide & conquer** solves Maximum Subarray in O(n log n): the best subarray is entirely in the left half, entirely in the right, or crosses the midpoint (computed with two linear scans out from the center). Kadane strictly dominates it, but interviewers sometimes ask for it to test recurrence design — see [divide-and-conquer-design](/courses/dsa-daa/analysis-and-design/divide-and-conquer-design/) and [recurrences-and-the-master-theorem](/courses/dsa-daa/analysis-and-design/recurrences-and-the-master-theorem/).

> **Pitfall:** For a *2D* maximum submatrix, you fix a pair of rows, compress the columns between them into a 1D array of column sums, and run Kadane on it — O(rows² · cols). Don't try to invent a 2D Kadane recurrence; the reduction to 1D is the intended solution.

## Where It Shows Up in Interviews

- **Maximum Subarray** (LC 53): the base case; expect a follow-up to return the indices, not just the sum.
- **Maximum Product Subarray** (LC 152): the max/min dual-state twist.
- **Maximum Sum Circular Subarray** (LC 918): total-minus-min-subarray with the all-negative trap.
- **Maximum Subarray Sum with One Deletion** (LC 1186): the two-state extension.
- **Best Time to Buy and Sell Stock** (LC 121): Kadane on the difference array.
- **Maximum Absolute Sum of Any Subarray** (LC 1749): run Kadane for both max and min sums; answer is `max(maxSum, -minSum)`.
- **K-Concatenation Maximum Sum** (LC 1191): Kadane on one or two copies plus `(k-2) * max(0, total)` for the repeated middle.

The extend-or-restart state is a sibling of [sliding-window](/courses/dsa-daa/arrays-and-strings/sliding-window/): both maintain a running window, but Kadane's "window" can restart to empty at any index because there is no size or validity constraint — only the sum-so-far matters.

## Trade-offs & Failure Modes

- **All-negative arrays.** Any `max(0, ...)` or `best = 0` initialization returns 0 (the empty subarray) instead of the least-negative element. Seed with `a[0]` when at least one element is required.
- **Empty subarray allowed or not.** Clarify before coding — it changes the initialization and whether all-negative returns 0 or the max element.
- **Product variant, single state.** Tracking only the max misses sign flips; you must carry the min too.
- **Circular all-negative.** `total - minKadane` degenerates to the empty complement (0); guard it.
- **Overflow in products.** Repeated multiplication can overflow 32-bit integers; use 64-bit or a language with big integers, and mention it.
- **Wrong tool.** If the subarray must satisfy a *constraint* (sum exactly k, distinct elements, length bounds) rather than a pure optimum, Kadane doesn't apply — reach for [prefix-sums](/courses/dsa-daa/arrays-and-strings/prefix-sums-and-difference-arrays/) with a hash map or a sliding window instead.

## Interview Follow-up Questions

**"Return the subarray itself, not just the sum — what state do you add?"**
Track a `start` index that resets on every restart, plus `bestL/bestR` snapshotted whenever `cur` sets a new `best`. No extra asymptotic cost — still O(n)/O(1).

**"Why does the product variant need to track the minimum too?"**
Multiplying by a negative turns the largest running product into the smallest and vice versa. The most-negative product is a candidate for the future max, so you must keep it around and swap roles when the current element is negative.

**"How do you handle the circular case without an O(n²) wrap check?"**
The maximum wrapping subarray equals `total_sum - minimum_subarray_sum`, computed by a mirrored Kadane in the same pass. Take the better of the non-wrapping Kadane and that, guarding the all-negative case.

**"Prove Kadane is correct."**
Induction on the invariant that `cur` holds the max sum of any subarray ending exactly at `i`. The best subarray ending at `i` either extends the best ending at `i-1` or is `a[i]` alone; `max` of those two is exactly the transition, and `best` is the max of these local optima over all `i`.

**"Give the divide-and-conquer version and its complexity."**
Split at the midpoint; the answer is the best in the left half, best in the right half, or the best crossing subarray (two linear scans outward from the center). Recurrence `T(n) = 2T(n/2) + O(n)` → O(n log n), worse than Kadane's O(n).

**"Extend to a maximum submatrix in a 2D grid."**
Fix top and bottom rows, collapse the columns between them into a 1D column-sum array, and run Kadane on it. O(rows² · cols) time.

**"What if the subarray must have length at least L?"**
Kadane's free restart no longer applies — a minimum length is a constraint, not a pure optimum. Use prefix sums `P`: for each right end `i ≥ L`, the best is `P[i] - min(P[j])` over `j ≤ i - L`, maintaining that running prefix-minimum in O(n). See [prefix-sums-and-difference-arrays](/courses/dsa-daa/arrays-and-strings/prefix-sums-and-difference-arrays/).

## Resources

- [Maximum Subarray editorial](https://leetcode.com/problems/maximum-subarray/editorial/) — presents Kadane explicitly as a DP with state compression and the divide-and-conquer alternative.
- [Maximum Product Subarray editorial](https://leetcode.com/problems/maximum-product-subarray/editorial/) — the max/min dual-state derivation.
- [Kadane's algorithm (Wikipedia)](https://en.wikipedia.org/wiki/Maximum_subarray_problem) — history, the DP recurrence, and the 2D reduction.
- [NeetCode — Maximum Subarray](https://www.youtube.com/watch?v=5WZl3MMT0Eg) — clean walkthrough of the extend-or-restart intuition.
- [Maximum Sum Circular Subarray editorial](https://leetcode.com/problems/maximum-sum-circular-subarray/editorial/) — the total-minus-min trick with the all-negative edge case.
