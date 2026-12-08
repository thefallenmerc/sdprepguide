---
title: "Practice Ladder & Mastery Checks"
description: "Two concrete exercises per module, with expected results, hints, complexity targets, and a repeatable review rubric."
order: 5
status: complete
chapterType: pattern
difficulty: intermediate
tags: [practice, exercises, study-plan, review]
updated: 2026-12-08
---

## What & Why

Reading a pattern and recognizing it in a chapter title are different from selecting it unaided. Use this ladder after studying each module: solve the first exercise with notes, then the transfer exercise without the pattern name in view. The prompts below are self-contained; the linked chapters supply worked techniques.

For every exercise, write the contract, a baseline, the improved algorithm, a correctness argument, time and auxiliary space, and three boundary tests. The expected outputs are checks, not complete solutions.

## How It Works

### 1. Analysis and algorithm design

Prerequisites: [complexity](/courses/dsa-daa/analysis-and-design/big-o-and-reality/) and [correctness](/courses/dsa-daa/analysis-and-design/correctness-invariants-and-induction/).

- **Foundation:** derive `T(n)=2T(n/2)+n`, with `T(1)=1` and powers-of-two n. **Check:** Θ(n log n); every level contributes n. **Transfer:** change the combine cost to n log n. **Check:** Θ(n log²n); sum decreasing log factors across levels, rather than applying the basic equal-case formula.
- **Mastery:** distinguish an upper bound from a tight bound and state the base case. Continue with the [DAA exercise lab](/courses/dsa-daa/analysis-and-design/daa-exercise-lab/).

### 2. Arrays and strings

Prerequisites: [windows](/courses/dsa-daa/arrays-and-strings/sliding-window/) and [prefix sums](/courses/dsa-daa/arrays-and-strings/prefix-sums-and-difference-arrays/).

- **Foundation:** return the length of the longest substring with no repeated character. Input `"abba"` → **2**. **Hint/target:** frequency or last-seen state; expected O(n) time and O(distinct characters) space. Test empty text and one repeated character.
- **Transfer:** count contiguous subarrays summing to 2 in `[2,-1,2,1,-2]` → **4**. **Hint/target:** prefix-frequency map with prefix 0 seeded once; expected O(n) time, O(n) space. Explain why a positive-sum window is invalid here.

### 3. Linked lists

Prerequisite: [reversal patterns](/courses/dsa-daa/linked-lists/reversal-patterns/).

- **Foundation:** reverse `1→2→3→null` → **3→2→1→null** in O(n) time and O(1) extra space. **Hint:** save the next node before changing its link. Test an empty list.
- **Transfer:** reverse full groups of size 2 in `1→2→3→4→5` → **2→1→4→3→5**. Leave a short final group unchanged. **Hint/target:** verify k nodes before reversing; O(n) time, O(1) extra space. Test k=1 and k greater than length; require k≥1.

### 4. Stacks, queues, and hashing

Prerequisites: [monotonic stack](/courses/dsa-daa/stacks-queues-hashing/monotonic-stack/) and [cache design](/courses/dsa-daa/stacks-queues-hashing/design-lru-and-lfu-cache/).

- **Foundation:** for each value, return how many positions until a strictly larger value, or 0. `[3,3,2,4]` → **[3,2,1,0]**. **Hint/target:** unresolved indices on a stack; O(n) time and O(n) space. Equal values must not resolve one another.
- **Transfer:** implement capacity-2 LRU: `put(a,1), put(b,2), get(a), put(c,3)`. **Check:** `get(a)` returned 1; b is evicted; a and c remain. **Hint/target:** hash map plus doubly linked list, expected O(1) operations and O(capacity) storage. Also define capacity-zero behavior.

### 5. Binary search

Prerequisites: [boundaries](/courses/dsa-daa/binary-search/boundaries-on-indexes/) and [answer-space search](/courses/dsa-daa/binary-search/binary-search-on-the-answer-space/).

- **Foundation:** return first index at least target in `[1,2,2,5]`. Target 2 → **1**; target 6 → **4**. **Hint/target:** half-open interval; O(log n) time and O(1) space. Explain why returning any matching index is insufficient.
- **Transfer:** ship positive package weights `[1,2,3,1,1]` in order within 4 days. Find minimum daily capacity → **3**. **Hint/target:** greedy day-count predicate and binary search between max weight and total; O(n log(S-M+1)) time, O(1) space, with S=sum and M=max. Require a nonempty array and positive day budget.

### 6. Trees and tries

Prerequisites: [BST validation](/courses/dsa-daa/trees-and-tries/bst-properties-and-validation/) and [tries](/courses/dsa-daa/trees-and-tries/tries/).

- **Foundation:** validate a strict BST whose root is 5, left child 1, right child 7, and 7's left child 4. **Check:** false, despite every parent-child comparison passing. **Hint/target:** inherited exclusive bounds; O(n) time, O(h) stack. Define duplicate policy.
- **Transfer:** insert `cat, car, dog`; answer whether prefix `ca` exists and whether exact word `ca` exists. **Check:** true, false. **Hint/target:** terminal marker separate from path existence; O(L) query time. Test an empty prefix and duplicate insertion.

### 7. Heaps and greedy

Prerequisites: [running median](/courses/dsa-daa/heaps-and-greedy/two-heaps/) and [interval scheduling](/courses/dsa-daa/heaps-and-greedy/interval-scheduling-and-greedy-classics/).

- **Foundation:** return medians after inserting `5,15,1,3` → **5,10,5,4**. **Hint/target:** ordered halves, size difference at most one; O(log n) insert, O(1) query, O(n) retained data.
- **Transfer:** maximize non-overlapping half-open intervals from `[1,3),[2,4),[3,5),[0,6)`. **Check:** choose `[1,3),[3,5)`, count **2**. **Hint/target:** sort by finish and give an exchange proof; O(n log n) time. Auxiliary space depends on the sorting implementation. Now assign weights 1,1,1,100: explain why this greedy rule no longer maximizes value (the last interval alone wins).

### 8. Graphs

Prerequisites: [traversal](/courses/dsa-daa/graphs/bfs-dfs-templates-and-grid-islands/) and [shortest paths](/courses/dsa-daa/graphs/shortest-paths/).

- **Foundation:** count components in 5 vertices with edges `0-1,1-2,3-4` → **2**. **Hint/target:** restart BFS/DFS from each unseen vertex; O(V+E) time and O(V) traversal state, excluding adjacency.
- **Transfer:** directed edges `s→a=5, s→b=1, b→a=1, a→t=1`. Cheapest s-to-t route with at most 2 edges → **6**, despite unrestricted optimum **3**. **Hint/target:** two snapshot relaxation rounds; O(H(V+E)) time, O(V) distance state. Plain per-node visited state loses the hop constraint.

### 9. Backtracking

Prerequisite: [subset and permutation framework](/courses/dsa-daa/backtracking/subsets-permutations-combinations-framework/).

- **Foundation:** enumerate unique subsets of `[1,2,2]` → **6**: `[],[1],[2],[1,2],[2,2],[1,2,2]`. **Hint:** sort and skip equal choices at the same recursion depth, not globally. Worst-case O(n·2ⁿ) output time/space; O(n) recursion state excluding output and sorting.
- **Transfer:** enumerate unique permutations of `[1,1,2]` → **3**: `[1,1,2],[1,2,1],[2,1,1]`. **Hint:** frequency counts or per-level duplicate skipping. With P distinct permutations, output alone costs Ω(nP); state beyond output is O(n).

### 10. Dynamic programming

Prerequisites: [knapsack](/courses/dsa-daa/dynamic-programming/knapsack-family/) and [LCS family](/courses/dsa-daa/dynamic-programming/lcs-family/).

- **Foundation:** minimum unlimited coins from `[1,3,4]` totaling 6 → **2**. **Hint/target:** `dp[s]=min(1+dp[s-c])`; O(amount·coinCount) time, O(amount) space. Test unreachable target with coins `[2]`, amount 3.
- **Transfer:** count combinations (order irrelevant) of coins `[1,2]` totaling 3 → **2**, while ordered sequences total **3**. **Hint/target:** explain the loop-order difference; both O(amount·coinCount) time and O(amount) space. Require distinct positive denominations and count the empty combination for amount 0.

### 11. Advanced topics

Prerequisites: [bit manipulation](/courses/dsa-daa/advanced-topics/bit-manipulation-patterns/) and [meet in the middle](/courses/dsa-daa/advanced-topics/meet-in-the-middle/).

- **Foundation:** in `[4,1,2,1,2]`, every value except one occurs exactly twice. Return **4** in O(n) time, O(1) extra space. **Hint:** XOR cancellation. Explain why changing “twice” to “three times” breaks this proof.
- **Transfer:** 40 signed integers of large magnitude; decide if any subset equals target. **Hint/target:** split half sums and join complements. For `[7,-3,2,5]`, target 4 → **true**. Sorted join/search costs O(n·2^ceil(n/2)) time and O(2^ceil(n/2)) space. Estimate memory rather than claiming all n=40 inputs are cheap.

### 12. Interview execution

Prerequisite: [testing discipline](/courses/dsa-daa/interview-execution/testing-and-edge-case-discipline/).

- **Foundation:** diagnose `while lo < hi: mid=(lo+hi)//2; if a[mid]<x: lo=mid; else: hi=mid`. **Check:** `[1]`, x=2 loops forever. **Hint:** state a strictly decreasing interval measure and repair `lo=mid+1`.
- **Transfer:** run a 35-minute mock on the signed-subarray exercise above: 5 minutes contract/examples, 8 baseline and invariant, 15 implementation, 7 testing and follow-ups. **Check:** four subarrays, expected O(n) time, explicit hash assumption. Follow up by asking for the longest matching subarray: retain the earliest prefix index rather than counts.

## Variations & Alternatives

For a shorter review, choose one transfer exercise from each weak module. For a deeper pass, change one constraint (negative numbers, duplicates, streaming, memory limit) and justify whether the same invariant survives. Use small brute-force oracles before optimizing unfamiliar variants.

## Where It Shows Up in Interviews

These exercises deliberately separate similar-looking tasks: combinations versus sequences, exact lookup versus prefix lookup, unrestricted shortest path versus bounded hops, and counting intervals versus maximizing weighted value. Selecting the right state is the skill being assessed.

## Trade-offs & Failure Modes

A memorized solution is not mastery if you cannot explain why a competing pattern fails. Expected outputs only cover the shown instances. Add tests for empty input where allowed, smallest nonempty input, duplicates, unreachable results, and constraint extremes.

## Interview Follow-up Questions

**When should I mark a pattern learned?** When you can solve a new variant without notes, state its invariant, justify its complexity, and pass boundary tests. A chapter checkbox alone does not measure that.

**What should I record after a failed attempt?** The mistaken assumption, the smallest counterexample, and the corrected invariant. Reattempt later without the answer open.

## Resources

- [DAA exercise lab](/courses/dsa-daa/analysis-and-design/daa-exercise-lab/) — proof, recurrence, reduction, and approximation drills with answers.
- [CSES Problem Set](https://cses.fi/problemset/) — external practice with executable judge feedback.
- [MIT 6.006 materials](https://courses.csail.mit.edu/6.006/fall11/notes.shtml) — lecture and recitation exercises for the theory behind the patterns.
