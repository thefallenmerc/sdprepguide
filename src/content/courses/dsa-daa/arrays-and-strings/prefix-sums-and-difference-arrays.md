---
title: "Prefix Sums & Difference Arrays"
description: "O(1) range queries after O(n) preprocessing, the prefix-sum + hash-map counting reflex behind Subarray Sum Equals K, 2D prefix sums, and difference arrays for batched range updates."
order: 3
status: complete
chapterType: concept
difficulty: intermediate
tags: [prefix-sum, difference-array, arrays, hash-map, range-query]
companies: [Amazon, Google, Meta, Bloomberg, Adobe]
---

## What & Why

Prefix sums and difference arrays are duals of the same idea: **precompute cumulative information once so that queries or updates become O(1) each.** They dominate two problem families that look unrelated until you see the symmetry:

- **Prefix sums** answer *range-sum queries* in O(1) after O(n) preprocessing. Any "sum/count of a contiguous range" becomes a subtraction.
- **Difference arrays** apply *m range updates* in O(n + m) total instead of O(n·m), by recording only the deltas at range boundaries and materializing once at the end.

The two recognition triggers are sharp. Prefix sums: *"many range-sum queries on a static array,"* or *"count subarrays with property X"* — the latter almost always pairs a prefix sum with a hash map. Difference arrays: *"apply a batch of `add v to range [l,r]` operations, then read the final array"* (bookings, car pooling, corporate flights).

> **Interview tip:** The moment you hear "count subarrays" (not find one — *count*), your reflex should be "prefix sum + hash map of prefix frequencies." It converts an O(n²) enumeration into a single O(n) pass and is asked constantly.

## How It Works

### 1D prefix sums and the off-by-one

Define `P[0] = 0` and `P[i] = a[0] + … + a[i-1]`. Then the sum of `a[l..r]` (inclusive) is `P[r+1] − P[l]`. Using a length-`n+1` array with `P[0]=0` is not cosmetic — it removes the special case for ranges starting at index 0, where an in-place length-`n` prefix would need an `if l == 0` branch.

```text
P[0] = 0
for i in range(n): P[i+1] = P[i] + a[i]
rangeSum(l, r) = P[r+1] - P[l]      # O(1)
```

**Range Sum Query — Immutable** (LC 303) is this verbatim.

### Prefix sum + hash map: counting subarrays

**Subarray Sum Equals K** (LC 560): count subarrays summing to `k`. A subarray `(l, r]` sums to `k` iff `P[r] − P[l] = k`, i.e. `P[l] = P[r] − k`. Sweep once, and for each running prefix `sum`, ask "how many earlier prefixes equal `sum − k`?"

```text
count = 0; freq = {0: 1}          # empty prefix seen once
sum = 0
for x in a:
    sum += x
    count += freq.get(sum - k, 0)  # earlier prefixes that complete a k-subarray
    freq[sum] += 1
```

The `{0: 1}` seed is the single most-forgotten line: it accounts for subarrays that start at index 0 (whose completing prefix is the empty prefix). Same skeleton solves **Contiguous Array** (LC 525, map 0→−1 and count longest balanced) and **Subarray Sums Divisible by K** (LC 974, key on `sum mod k`, normalizing negatives with `((sum % k) + k) % k`).

### Difference arrays: batched range updates

To add `v` to every index in `[l, r]`, record `diff[l] += v` and `diff[r+1] -= v`. After all updates, a prefix sum of `diff` reconstructs the final array. Each update is O(1); one final O(n) pass materializes everything.

```text
diff = [0]*(n+1)
for (l, r, v) in updates:
    diff[l] += v
    diff[r+1] -= v            # r+1 guarded by the extra slot
a = running_prefix_sum(diff)  # a[i] = sum(diff[0..i])
```

**Corporate Flight Bookings** (LC 1109) and **Car Pooling** (LC 1094) are exactly this. This "add at l, subtract past r" idea is the discrete Imos method / a 1D line sweep — see [line-sweep](/courses/dsa-daa/advanced-topics/line-sweep/) for the 2D and event-driven generalizations.

```mermaid
flowchart LR
  U["Updates: +v on [l,r]"] --> D["diff[l]+=v<br/>diff[r+1]-=v"]
  D --> S["Prefix-sum diff once"]
  S --> A["Materialized array"]
```

### 2D prefix sums

For a matrix, `P[i+1][j+1] = a[i][j] + P[i][j+1] + P[i+1][j] − P[i][j]` (inclusion–exclusion to avoid double-counting the overlap). A submatrix sum with corners `(r1,c1)`–`(r2,c2)` is `P[r2+1][c2+1] − P[r1][c2+1] − P[r2+1][c1] + P[r1][c1]`. **Range Sum Query 2D — Immutable** (LC 304) is the direct application; O(1) per query after O(mn) build.

## Variations & Alternatives

**Prefix products (Product of Array Except Self, LC 238):** compute prefix products and suffix products; the answer at `i` is `prefix[i] * suffix[i]`, with no division needed. Zeros are handled naturally because a zero simply zeroes every position except its own. If division were allowed, a single zero forces a special case — which is exactly why the prefix/suffix formulation is preferred.

**Prefix XOR:** `pXor[r] ^ pXor[l]` gives the XOR of a range, enabling XOR-range queries and count-of-subarrays-with-XOR problems with the same hash-map counting trick as sum.

**Prefix mod-K counting (Subarray Sums Divisible by K, LC 974):** key the frequency map on `sum mod k`. Two prefixes with equal residues bound a subarray divisible by k. Normalize negative mods.

**When prefix arrays are the *wrong* tool:** prefix sums are static. A single point update invalidates every suffix (O(n) to fix). The instant updates and queries *interleave*, escalate to a **Fenwick tree (BIT)** or **segment tree** for O(log n) per operation. Difference arrays are the mirror limitation — they batch updates but assume you read the array only *after* all updates; interleaved reads break them.

> **Deep dive:** Difference array (cheap range update, one final read) and Fenwick tree (cheap point update *and* prefix query) sit at opposite corners. A range-update + range-query mix needs either two BITs (range-update-range-query BIT) or a lazy segment tree. Knowing which corner a problem lives in is a staff-level discriminator.

## Where It Shows Up in Interviews

- **Range Sum Query — Immutable** (LC 303) / **2D — Immutable** (LC 304): prefix-sum warm-ups; O(1) query.
- **Subarray Sum Equals K** (LC 560): prefix + hash-map counting; O(n). The canonical version.
- **Contiguous Array** (LC 525): map 0→−1, longest subarray with equal 0s/1s via first-seen prefix index; O(n).
- **Subarray Sums Divisible by K** (LC 974): prefix-mod frequency map; O(n).
- **Product of Array Except Self** (LC 238): prefix/suffix products, no division; O(n)/O(1) extra.
- **Corporate Flight Bookings** (LC 1109) / **Car Pooling** (LC 1094): difference array; O(n + m).
- **Range Addition** (LC 370): the pure difference-array primitive.

## Trade-offs & Failure Modes

- **Forgetting `freq[0] = 1`.** The empty-prefix seed. Without it you undercount every subarray anchored at index 0.
- **Off-by-one in the prefix convention.** Mixing "prefix includes index i" with "prefix excludes index i" corrupts every range query. Pick `P[0]=0`, length `n+1`, and stay consistent.
- **Overflow.** Cumulative sums grow; use 64-bit accumulators when values or n are large.
- **Negative mod.** `sum % k` can be negative in most languages; normalize with `((sum % k) + k) % k` before using it as a map key.
- **`r+1` out of bounds in difference arrays.** Size the diff array `n+1` (or guard `r == n−1`) so `diff[r+1]` is always valid.
- **Reaching for prefix sums under updates.** If the array mutates between queries, prefix arrays are O(n)-per-update wrong; that's Fenwick/segment-tree territory.

## Interview Follow-up Questions

**"Why does storing counts of prefix sums find subarrays summing to k in one pass?"**
A subarray `(l, r]` sums to k exactly when `P[r] − P[l] = k`. Fixing r, the number of valid l's is how many earlier prefixes equal `P[r] − k`. A running frequency map answers that in O(1), so one sweep counts them all.

**"Updates and queries are now interleaved — what replaces the prefix array?"**
A Fenwick tree (Binary Indexed Tree) or segment tree: O(log n) point update and O(log n) prefix/range query, versus the prefix array's O(n) update. If updates are *ranges* and queries are *ranges*, use a lazy segment tree or a dual-BIT range-update-range-query structure.

**"Why does Product of Array Except Self avoid division, and how does it handle zeros?"**
Division fails on zeros (and is sometimes banned outright). Prefix-times-suffix products sidestep it: every position gets the product of everything left times everything right. A zero only appears in others' prefix/suffix as a factor, so exactly the zero's own index gets a nonzero product and all others become zero — handled for free.

**"Explain difference arrays as a line sweep."**
Each range update is two events: `+v` entering at `l`, `−v` leaving after `r`. Sweeping left to right and accumulating the running delta reconstructs the value at every index. It's the 1D Imos method; the 2D version adds four corner deltas per rectangle.

**"You need range *update* and range *sum query* together — what structure?"**
Neither a plain prefix array nor a plain difference array suffices. Use a lazy-propagation segment tree, or the two-BIT trick that supports range-update-range-query in O(log n).

**"How do you count subarrays whose sum is divisible by k?"**
Key a frequency map on the prefix-sum residue `sum mod k` (normalized to be non-negative). Any two prefixes sharing a residue bound a divisible subarray, so sum `C(count, 2)` over residues — done in one O(n) pass with the running map.

## Resources

- [LeetCode Explore — Prefix Sum patterns](https://leetcode.com/explore/learn/card/array-and-string/) — foundational range-query framing.
- [Subarray Sum Equals K — NeetCode](https://www.youtube.com/watch?v=fFVZt-6sgyo) — the prefix + hash-map counting reflex explained from scratch.
- [Difference Array technique (GeeksforGeeks)](https://www.geeksforgeeks.org/difference-array-range-update-query-o1/) — clean derivation with the range-update primitive.
- [Imos method / prefix-sum sweeps (cp-algorithms, prefix sums)](https://cp-algorithms.com/data_structures/fenwick.html) — bridges prefix sums to Fenwick trees for when updates appear.
- [Product of Array Except Self editorial](https://leetcode.com/problems/product-of-array-except-self/editorial/) — the prefix/suffix product construction and the zero argument.
- [2D prefix sums explainer (USACO Guide)](https://usaco.guide/silver/more-prefix-sums) — inclusion–exclusion for submatrix sums with worked indices.
