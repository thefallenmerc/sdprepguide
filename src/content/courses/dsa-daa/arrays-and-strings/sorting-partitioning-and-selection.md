---
title: "Sorting, Partitioning & Selection"
description: "Choose stable sorts, exploit bounded keys, and derive three-way partitioning without losing original indices."
order: 8
status: complete
chapterType: pattern
difficulty: intermediate
tags: [sorting, partitioning, counting-sort, radix-sort, selection]
updated: 2026-12-08
---

## What & Why

Sorting often supplies the missing invariant for [two pointers](/courses/dsa-daa/arrays-and-strings/two-pointers/), interval merging, and greedy scheduling. Choosing a sort requires more than remembering O(n log n): stability, memory, key range, and whether input order may change all matter.

## How It Works

### Match the algorithm to the contract

| Algorithm | Time | Auxiliary space | Stable in the usual implementation? |
|---|---|---|---|
| Insertion sort | O(n²) worst, O(n) on sorted input | O(1) | Yes, if only strictly greater keys shift |
| Array merge sort | O(n log n) | O(n) buffer plus O(log n) stack | Yes, if equal keys come from left first |
| In-place quicksort | Expected O(n log n) with random pivots; O(n²) worst | Expected O(log n), worst O(n) recursion stack | No |
| Heapsort | O(n log n) | O(1) with iterative heap operations | No |
| Stable counting sort | O(n+U) for U possible key values | O(n+U) | Yes |
| LSD radix sort | O(d(n+b)) for d digits, radix b | O(n+b) with reusable buffers | Yes, if every digit pass is stable |

These are algorithm properties, not promises about every language's built-in sort. Account for key extraction and comparison cost when keys are strings or large integers.

### Three-way partition: duplicates are a region

For values restricted to 0, 1, and 2, maintain four regions: `[0,lo)` zeros, `[lo,mid)` ones, `[mid,hi]` unknown, and `(hi,n)` twos.

```python
def sort_colors(a):
    lo = mid = 0
    hi = len(a) - 1
    while mid <= hi:
        if a[mid] == 0:
            a[lo], a[mid] = a[mid], a[lo]
            lo += 1
            mid += 1
        elif a[mid] == 1:
            mid += 1
        else:  # precondition: the value is 2
            a[mid], a[hi] = a[hi], a[mid]
            hi -= 1
```

After swapping with `hi`, do **not** advance mid: the incoming value is unclassified. Each step reduces the unknown region by one, so time is O(n), space O(1). `[2,0,1]` becomes `[1,0,2]`, then `[0,1,2]`. This partition is not stable.

For quickselect, partition around a pivot into less-than, equal-to, and greater-than regions. If the desired rank is in the equal region, stop; otherwise continue only on the relevant side. Handling equals together avoids repeated near-empty partitions on all-equal input. See [top-k patterns](/courses/dsa-daa/heaps-and-greedy/top-k-patterns/) for rank conventions.

### Stable counting sort

For integer keys in `[0,U)`, count occurrences, compute starting offsets, then scatter records in original order while advancing each key's offset. That preserves the order of equal-key records. Merely outputting each key its count number of times is enough for numbers, but loses record payloads.

Example: `[(2,A),(1,B),(2,C)]` becomes `[(1,B),(2,A),(2,C)]`; A stays before C. For negative keys, subtract the minimum and use `U=max-min+1`, but reject this approach if that range makes the count array too large.

### Why radix sorting needs stability

LSD radix sort processes the least significant digit first. After each pass, items are ordered by the digits processed so far. A stable next pass preserves that order among equal new digits. For `[21,12,11]`, the units pass gives `[21,11,12]`; the tens pass gives `[11,12,21]`. An unstable tens pass could reverse 11 and 12.

Comparison sorting needs Ω(n log n) comparisons in the worst case on distinct arbitrary keys: its decision tree must distinguish n! permutations. Counting and radix sorting exploit key structure outside that model, so they do not contradict the bound.

## Variations & Alternatives

Sort decorated `(key, originalIndex, payload)` records when original positions matter. When only k extreme items are needed, compare a size-k heap against selection; sorting all n items may do unnecessary work. Coordinate compression preserves ordering, but computing ranks by sorting still costs O(n log n); it does not automatically turn arbitrary-key sorting into linear time.

## Where It Shows Up in Interviews

Sort Colors (LC 75), Sort an Array (LC 912), Kth Largest Element (LC 215), and grouping records with stable tie order all test this choice. Merge Intervals adds endpoint semantics after sorting.

### Exercises

1. Trace `[2,2,0,1]` and explain why incrementing mid after a high-end swap fails.
2. Sort a million records whose keys are integers 0 through 100, preserving arrival order. Give time and space.
3. Sort only by timestamp, then by priority. What property makes the final order priority-first and timestamp-second?

### Answer sketches

1. The swap can bring a zero into mid. Skipping it leaves the zero outside the zero region; the correct output is `[0,1,2,2]`.
2. Stable counting sort, O(n+101) time and O(n+101) auxiliary space, including output records.
3. The second sort must be stable. Alternatively compare the composite key `(priority,timestamp)`; add original index when ties need a prescribed order independent of sort stability.

## Trade-offs & Failure Modes

- “In place” does not necessarily exclude recursion stack memory.
- A comparator must be consistent; subtraction-based comparison can overflow in fixed-width languages.
- Radix sorting signed integers or variable-length strings requires an explicit encoding/order strategy.
- Randomization gives an expected bound, not a per-run worst-case guarantee.

## Interview Follow-up Questions

**Can sorting be O(n)?** Yes under key-domain assumptions, such as bounded keys for counting sort. State U or digit count instead of hiding it.

**Why not sort before Two Sum?** Sorting changes positions. Preserve indices or use a hash map if the original indices are required.

**When choose heapsort?** When a deterministic O(n log n) bound and constant auxiliary space matter more than stability.

## Resources

- [MIT — Sorting lecture notes](https://courses.csail.mit.edu/6.006/fall11/notes.shtml) — lectures 3, 4, and 7 cover comparison sorts and integer sorting.
- [MIT — Lower bound and radix-sort recitation](https://courses.csail.mit.edu/6.006/fall10/handouts/recitation10-15.pdf) — decision-tree and bounded-key arguments.
