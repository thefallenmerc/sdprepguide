---
title: "Two Pointers"
description: "Converging, parallel, and read/write pointers: the O(n) pattern behind Two Sum II, 3Sum, Container With Most Water, and in-place array edits."
order: 1
status: complete
chapterType: concept
difficulty: beginner
tags: [two-pointers, arrays, sorting, in-place, patterns]
companies: [Google, Meta, Amazon, Microsoft, Bloomberg]
---

## What & Why

The two-pointers pattern replaces a nested O(n²) scan with two indices that move under a shared invariant, collapsing many quadratic brute forces to O(n) time and O(1) extra space. The trick is not "use two variables" — it is recognizing that at every step you can rule out a whole class of candidates without checking them, so each pointer only ever moves forward and the total work is linear.

There are three distinct shapes, and naming them is half the battle in an interview:

| Shape | Pointers start | Move rule | Canonical problem |
|-------|----------------|-----------|-------------------|
| **Converging** | opposite ends of a sorted array | move the end that improves the objective | Two Sum II, Container With Most Water |
| **Parallel (fast/slow)** | both at the left, one leads | advance fast always, slow on a condition | Remove Duplicates, Move Zeroes |
| **Merging** | one pointer per input | advance whichever side is behind | Merge Sorted Array, interval intersection |

> **Interview tip:** The recognition trigger for converging two-pointers is *"the array is sorted (or I'm allowed to sort it) and I'm looking for a pair/triplet that hits a target."* The trigger for read/write pointers is *"edit the array in place with O(1) extra space."* Say which shape you're using out loud — it signals you've seen the pattern before.

## How It Works

### Converging on sorted data

For **Two Sum II** (sorted input, find a pair summing to `target`), start with `lo = 0`, `hi = n-1`:

```text
while lo < hi:
    s = a[lo] + a[hi]
    if s == target: return (lo, hi)
    if s < target:  lo += 1      # need a bigger sum
    else:           hi -= 1      # need a smaller sum
```

Why is discarding safe? If `a[lo] + a[hi] < target`, then `a[lo]` paired with *anything* to the left of `hi` is even smaller, so `a[lo]` can never be part of a solution — advance `lo` and never look back. That "prune a whole row/column" argument is the soul of the pattern.

**Container With Most Water** uses the same skeleton with a subtler proof. Area is `min(h[lo], h[hi]) * (hi - lo)`. Always move the pointer at the *shorter* line inward. The width strictly decreases, so the only way to beat the current area is a taller minimum — and the shorter line caps the minimum, so keeping it and shrinking width can never help. Moving the shorter line is the only move that *could* improve the answer; moving the taller line provably cannot.

### Read/write (fast/slow) pointers for in-place edits

Use a `write` index for where the next kept element goes and a `read` index that scans everything:

```text
write = 0
for read in range(n):
    if keep(a[read]):
        a[write] = a[read]
        write += 1
return write   # new logical length
```

**Remove Duplicates from Sorted Array** sets `keep = a[read] != a[write-1]`. **Move Zeroes** keeps non-zeros then fills the tail with zeros. The invariant: everything left of `write` is the finalized, compacted result.

### Sort-then-two-pointers: 3Sum as the full worked pattern

**3Sum** (find all unique triplets summing to zero) is the canonical escalation. Sort, fix index `i`, then run a converging pair search on the suffix:

```text
sort(a)
for i in range(n-2):
    if i > 0 and a[i] == a[i-1]: continue      # skip duplicate anchors
    lo, hi = i+1, n-1
    while lo < hi:
        s = a[i] + a[lo] + a[hi]
        if s < 0:   lo += 1
        elif s > 0: hi -= 1
        else:
            record(a[i], a[lo], a[hi])
            lo += 1; hi -= 1
            while lo < hi and a[lo] == a[lo-1]: lo += 1   # skip dup lows
            while lo < hi and a[hi] == a[hi+1]: hi -= 1   # skip dup highs
```

The three duplicate-skips are exactly where candidates lose points. Complexity is O(n²) time (sort is dominated by the nested scan) and O(1) extra space beyond the sort.

```mermaid
flowchart LR
  A["Fix anchor i (sorted)"] --> B["lo = i+1, hi = n-1"]
  B --> C{"sum vs 0"}
  C -->|"< 0"| D["lo++"]
  C -->|"> 0"| E["hi--"]
  C -->|"== 0"| F["record + skip dups both sides"]
  D --> C
  E --> C
  F --> C
```

## Variations & Alternatives

**Dutch National Flag (Sort Colors)** is a three-pointer, one-pass partition: `lo`, `mid`, `hi` with the invariant `[0,lo)` are 0s, `[lo,mid)` are 1s, `(hi,n)` are 2s. Swap based on `a[mid]` and only advance `mid` when you didn't swap in a 2 from the right (that incoming value is unclassified).

**Trapping Rain Water** has two idioms. The prefix-array version precomputes `leftMax` and `rightMax` in O(n) space. The two-pointer version drops to O(1) space: whichever side has the smaller running max is the bottleneck, so you can safely commit water there and advance that pointer. This is the go-to "reduce space with two pointers" flex.

**When a hash map beats two pointers:** classic unsorted **Two Sum** is O(n) with a hash map and would cost O(n log n) if you sorted for two-pointers — *and* sorting destroys original indices, which the problem wants. Reach for the hash map ([hash-map-patterns](/courses/dsa-daa/stacks-queues-hashing/hash-map-patterns/)) when the input is unsorted, indices matter, or you need existence/count rather than a converging scan.

> **Deep dive:** 3Sum generalizes to **kSum** by recursion: peel off one anchor loop per extra term until you bottom out at the two-pointer base case, giving O(n^{k-1}). 4Sum is O(n³). Beyond that, meet-in-the-middle (hash all pair-sums) becomes competitive.

## Where It Shows Up in Interviews

- **Two Sum II — Input Array Is Sorted** (LC 167): converging pair; O(n)/O(1). The "sorted" in the title is the whole hint.
- **3Sum** (LC 15): sort + fixed anchor + converging pair with triple duplicate-skip; O(n²).
- **Container With Most Water** (LC 11): converging with the "move the shorter line" greedy; O(n).
- **Trapping Rain Water** (LC 42): two pointers with running maxes; O(n)/O(1).
- **Sort Colors** (LC 75): Dutch-flag three-pointer one-pass partition; O(n)/O(1).
- **Valid Palindrome** (LC 125) and **Valid Palindrome II** (LC 680, at most one deletion): converging from both ends; the II variant branches into two sub-checks on the first mismatch.
- **Remove Duplicates from Sorted Array** (LC 26) / **Move Zeroes** (LC 283): read/write compaction.

This pattern is a sibling of [sliding-window](/courses/dsa-daa/arrays-and-strings/sliding-window/) — a variable window is literally two same-direction pointers with a validity invariant on the span between them. If the "second pointer" needs to remember extrema rather than just a boundary, you've crossed into [monotonic-deque](/courses/dsa-daa/stacks-queues-hashing/monotonic-deque-and-sliding-window-maximum/) territory.

## Trade-offs & Failure Modes

- **Pointers crossing / off-by-one at exit.** Decide up front whether `lo == hi` is a valid state (palindrome center) or a stop condition (distinct pair). `while lo < hi` vs `while lo <= hi` is a per-problem decision, not a default.
- **Duplicate handling in 3Sum.** Forgetting the anchor skip yields duplicate triplets; forgetting the inner skips yields duplicates *and* can TLE on inputs like all-zeros.
- **Sorting cost and index destruction.** Sorting is O(n log n) and permutes indices. If the problem returns original indices (classic Two Sum) or forbids reordering, two-pointers-after-sort is disqualified.
- **Dutch-flag pointer advance bug.** After swapping `a[mid]` with `a[hi]`, do *not* advance `mid` — the value that came from the right is still unclassified.
- **Container With Most Water "move the taller line" instinct.** It feels symmetric but is wrong; internalize the proof so you don't second-guess under pressure.

## Interview Follow-up Questions

**"Why is it always safe to move the pointer at the shorter line inward in Container With Most Water?"**
The area is width times the shorter height. Moving the taller line inward keeps the same (or lower) height cap while strictly shrinking width, so it can never increase area. Only moving the shorter line has any chance of raising the height bottleneck, so that's the only move worth making.

**"Extend 3Sum to 4Sum — what generalizes and what's the complexity?"**
Add one more outer loop (a second fixed anchor) around the converging pair, with duplicate-skips at each level; kSum is O(n^{k-1}). Beyond k≈4, meet-in-the-middle hashing of pair sums can be faster in practice.

**"Why can't you use two pointers on an *unsorted* array for Two Sum?"**
The move rule ("sum too small → advance the low end") relies on monotonic order; without it, advancing a pointer tells you nothing about what you've eliminated. Use a hash map instead, which needs no ordering.

**"Trapping Rain Water in O(1) space — justify the pointer you advance."**
Whichever side has the smaller running max bounds the water at that column regardless of the far side, so you can finalize that column and advance inward. The larger-max side is still uncertain, so you never touch it until it becomes the smaller side.

**"Valid Palindrome II allows one deletion — how do you keep it O(n)?"**
Converge from both ends; on the first mismatch, try skipping the left char *or* the right char and check whether either remaining substring is a plain palindrome. Two linear sub-checks, still O(n).

**"How do you recover the actual indices after sorting for a two-pointer solution?"**
Pair each value with its original index before sorting (sort tuples), or sort a permutation array of indices. This is exactly why unsorted Two Sum prefers the hash map — it sidesteps the bookkeeping.

## Resources

- [LeetCode Explore — Two Pointer Technique](https://leetcode.com/explore/learn/card/array-and-string/205/array-two-pointer-introduction/) — the official card with the fast/slow vs converging framing and starter problems.
- [Two Sum II editorial](https://leetcode.com/problems/two-sum-ii-input-array-is-two-sum/editorial/) — the cleanest statement of the converging-prune argument.
- [Container With Most Water — NeetCode walkthrough](https://www.youtube.com/watch?v=UuiTKBwPgAo) — animates why moving the shorter line is the only productive move.
- [Trapping Rain Water — NeetCode](https://www.youtube.com/watch?v=ZI2z5pq0TqA) — contrasts the prefix-array and O(1) two-pointer solutions side by side.
- [Sort Colors / Dutch National Flag (Wikipedia)](https://en.wikipedia.org/wiki/Dutch_national_flag_problem) — the invariant and the classic pointer-advance pitfall.
- [3Sum editorial](https://leetcode.com/problems/3sum/editorial/) — the reference implementation with all three duplicate-skips spelled out.
