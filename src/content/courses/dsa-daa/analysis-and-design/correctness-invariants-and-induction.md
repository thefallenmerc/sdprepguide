---
title: "Correctness: Invariants, Induction & Counterexamples"
description: "Prove termination and correctness before optimizing; connect loop invariants, recursive contracts, and DP induction."
order: 8
status: complete
chapterType: pattern
difficulty: intermediate
tags: [correctness, invariants, induction, proofs]
updated: 2026-12-08
---

## What & Why

A pattern suggests an algorithm; a proof explains why it solves **every allowed input**. Before counting operations, write a contract: allowed inputs, returned result, mutation policy, and behavior when no answer exists. A handful of passing examples cannot replace that contract.

This chapter connects the local invariants used throughout the course into a reusable DAA workflow. Read [binary-search boundaries](/courses/dsa-daa/binary-search/boundaries-on-indexes/) for the implementation and [greedy exchange arguments](/courses/dsa-daa/analysis-and-design/greedy-correctness-and-exchange-arguments/) for optimization proofs.

## How It Works

### Four proof obligations

1. **Initialization:** the invariant holds before the first iteration.
2. **Maintenance:** assuming it holds, one iteration preserves it.
3. **Termination:** a non-negative integer measure strictly decreases.
4. **Postcondition:** the invariant and exit condition imply the requested result.

The first, second, and fourth establish partial correctness. The decreasing measure adds termination, giving total correctness.

### Worked proof: first element at least x

Input: a nondecreasing array `a`. Output: the first index with `a[i] >= x`, or `len(a)` if none exists. Duplicates are allowed.

```python
def lower_bound(a, x):
    lo, hi = 0, len(a)
    while lo < hi:
        mid = lo + (hi - lo) // 2
        if a[mid] < x:
            lo = mid + 1
        else:
            hi = mid
    return lo
```

Invariant: every index below `lo` contains a value smaller than x; every index at or above `hi` contains a value at least x; `0 <= lo <= hi <= n`.

Initially both excluded regions are empty. If `a[mid] < x`, sortedness excludes every index through mid. Otherwise every index from mid onward qualifies, so the first qualifying index is no later than mid. Both updates preserve the invariant. The width `hi-lo` strictly decreases. On exit `lo == hi`, and the two excluded regions meet exactly at the first qualifying index. An empty input returns 0 without entering the loop.

For `[1, 2, 2, 4]`, x=2, `(lo,hi)` changes `(0,4) → (0,2) → (0,1) → (1,1)`. Return 1. Time O(log(n+1)), auxiliary space O(1).

### Recursive contracts and DP induction

For merge sort, assume each recursive call sorts its shorter slice and preserves its multiset. Prove that merging sorted slices chooses the smallest remaining item, preserves multiplicity, and terminates when both slices are exhausted. The decreasing measure is slice length, with length 0 or 1 as base cases.

For DP, choose an order in which every dependency is already proved. In minimum-coin DP with **positive** coin denominations, define `dp[s]` as the fewest coins totaling s. `dp[0]=0`; unreachable states are infinity. Every solution for s ends in a coin c, leaving s-c. Minimizing `1+dp[s-c]` over all `c <= s` considers every possible final coin and yields a feasible optimum whenever finite. Positive c ensures s-c is smaller, making induction valid. Zero or negative coins require a different model.

## Variations & Alternatives

Use an exchange argument for greedy optimization, induction on subproblem size for recursion, and induction on a topological state order for DP. A counterexample disproves an algorithm; failing to find one does not prove it. Exhaustive checks against brute force on small inputs complement the proof by catching implementation mistakes.

## Where It Shows Up in Interviews

The useful response to “why does that work?” names the preserved fact and the progress measure. For windows, explain why discarded left endpoints can never become optimal later. For graph search, distinguish “discovered” from “distance finalized.” For DP, explain why the state captures all relevant history.

### Exercises

1. **Boundary repair:** replacing `lo = mid + 1` with `lo = mid` can hang. Find the smallest counterexample and identify the failed obligation.
2. **Greedy falsification:** with coins `{1,3,4}` and target 6, compare largest-coin-first with the optimum.
3. **DP proof:** derive a recurrence for minimum jumps in an array of non-negative maximum jump lengths. State unreachable behavior and an induction order.

### Answer sketches

1. `a=[1], x=2`: mid remains 0 forever. Maintenance alone is insufficient; the width fails to decrease.
2. Greedy uses 4+1+1 (three coins); 3+3 uses two. Local largest choice is unsafe.
3. `dp[0]=0`, other entries infinity; `dp[j]=min(dp[i]+1)` over reachable `i<j` with `i+a[i]>=j`. Process j increasingly. Every path to j has such a last predecessor, proving completeness; each candidate extends a feasible path. O(n²) time and O(n) space. Empty input needs an explicit contract (for example, no destination).

## Trade-offs & Failure Modes

- An invariant that says only “the answer is somewhere in the array” is too weak to imply the result at exit.
- Assuming the desired optimum exists inside the recurrence is circular; prove feasible candidates and completeness separately.
- Sortedness, positive weights, and unique values are preconditions, not details to add after the proof fails.
- Mathematical arithmetic and machine arithmetic differ; overflow can invalidate an otherwise sound proof.

## Interview Follow-up Questions

**Can a correct result on all small inputs prove the algorithm?** No, unless those inputs exhaust the entire allowed domain. It is useful evidence against implementation errors, paired with a general argument.

**Does recursion terminate because it calls itself on fewer items?** Only if size strictly decreases toward a handled base case on every branch.

**Why prove before optimizing?** Optimizations such as rolling DP arrays or stale window counters remove information. A proof identifies which information can safely be discarded.

## Resources

- [Jeff Erickson — Algorithms](https://jeffe.cs.illinois.edu/teaching/algorithms/) — free textbook with recursion, induction, greedy algorithms, and DP.
- [MIT 6.006 lecture materials](https://courses.csail.mit.edu/6.006/fall11/notes.shtml) — algorithm design, computational models, and recurrence-based reasoning.
