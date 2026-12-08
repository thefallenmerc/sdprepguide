---
title: "Meet in the Middle"
description: "Split exponential subset search into two half enumerations when value-based DP is too large."
order: 6
status: complete
chapterType: pattern
difficulty: intermediate
tags: [meet-in-the-middle, subsets, binary-search, exponential]
updated: 2026-12-08
---

## What & Why

When n is around 40, enumerating 2ⁿ subsets is often prohibitive, while two lists of about 2²⁰ entries may fit. **Meet in the middle** enumerates each half independently and joins compatible partial results. It is particularly useful for subset sum with large or negative values, where a target-indexed DP is impractical.

It is still exponential. Estimate entry count and bytes per entry before choosing it; Python integers and containers cost more than one machine word each.

## How It Works

### Exact subset-sum decision

Contract: integer values, each index used at most once, empty subset allowed. Return whether some subset sums to target.

```python
from bisect import bisect_left


def subset_sums(values):
    sums = [0]
    for value in values:
        sums += [s + value for s in sums]
    return sums


def has_subset_sum(values, target):
    mid = len(values) // 2
    left = subset_sums(values[:mid])
    right = sorted(subset_sums(values[mid:]))
    for total in left:
        wanted = target - total
        i = bisect_left(right, wanted)
        if i < len(right) and right[i] == wanted:
            return True
    return False
```

The list comprehension builds from the old list before extending it; each input index is used at most once. Every full subset has a unique decomposition into a left subset and a right subset. Searching for `target-leftSum` therefore considers every candidate, and any matched pair is a legal solution because the halves are disjoint.

For `[3,-2,5,8]` and target 6, left sums are `[0,3,-2,1]`; sorted right sums are `[0,5,8,13]`. The left sum -2 matches 8. Negative values require no special case. For `[]`, target 0 returns true, while target 1 returns false.

Let L=2^floor(n/2), R=2^ceil(n/2). Enumeration takes O(L+R) additions; sorting and binary searches take O(R log R + L log R). Overall O(n·2^ceil(n/2)) time and O(2^ceil(n/2)) auxiliary space under unit-cost arithmetic. A hash set replaces the sorted right list for expected O(L+R) decision time, with hash-memory and collision trade-offs.

## Variations & Alternatives

- **Closest sum:** inspect both insertion-position neighbors, not just an exact match. Minimize `abs(left+right-target)`.
- **Count subsets:** preserve multiplicities. Count how often each right sum occurs and add that count for every left sum. A set loses solutions from different index choices.
- **Exactly k chosen items:** bucket each half by subset cardinality; only join buckets whose counts sum to k.
- **Return indices:** store `(sum,mask)` records; combine half masks after a match. Equal sums may share one witness for decision, but not for counting.
- **Non-negative values and small target:** [knapsack DP](/courses/dsa-daa/dynamic-programming/knapsack-family/) may use less memory and time.

This differs from divide and conquer: the join searches for compatibility rather than independently solving both halves and concatenating answers. It also differs from bidirectional BFS, which meets two search frontiers in a graph.

## Where It Shows Up in Interviews

Closest Subsequence Sum (LC 1755), Partition Array Into Two Arrays to Minimize Sum Difference (LC 2035), and custom subset-sum tasks with large integer magnitudes. Use the size and value constraints to justify the choice before writing an exponential algorithm.

### Exercises

1. **Decision:** evaluate `[7,-3,2,5]`, target 4, and return a witness.
2. **Counting:** count index subsets of `[1,1,1,1]` summing to 2. Why does replacing both lists with sets fail?
3. **Cardinality:** partition `[3,9,7,3]` into two groups of size 2 minimizing absolute sum difference. Describe the extra state.

### Answer sketches

1. True: indices 0 and 1 yield 7-3=4. A valid implementation should also test empty input, zero target, and unreachable targets.
2. Six, one for each choice of two indices. Equal numeric sums represent distinct subsets; multiplying matching half-sum frequencies preserves that count.
3. Minimum difference is 2: sums 12 and 10. Bucket sums by selected count and match a left count c to right count 2-c; minimize distance of the chosen sum from half the total. Do not combine buckets of arbitrary sizes.

## Trade-offs & Failure Modes

- Dropping duplicate sums is safe for existence, unsafe for counting.
- A target of zero is immediately feasible only when the empty subset is allowed.
- Integer magnitude still affects arithmetic cost; fixed-width sums can overflow.
- Increasing n from 40 to 60 multiplies half-enumeration size by about 1024. “Half the exponent” is not scalable indefinitely.

## Interview Follow-up Questions

**Why not prune when the sum exceeds target?** Negative remaining values can reduce the sum. Pruning must use valid bounds on all remaining choices.

**Can we sort both lists?** Yes, a two-pointer join after sorting handles exact matching; counting requires grouping equal values and multiplying group sizes.

**How do constraints choose DP versus this method?** Compare n·target for suitable non-negative DP with the two half-enumeration sizes; also account for memory and whether cardinality or witnesses are required.

## Resources

- [CSES — Meet in the Middle](https://cses.fi/problemset/task/1628/) — a concrete subset-counting exercise.
- [Jeff Erickson — Algorithms](https://jeffe.cs.illinois.edu/teaching/algorithms/) — backtracking and dynamic programming provide the surrounding exact-search toolkit.
