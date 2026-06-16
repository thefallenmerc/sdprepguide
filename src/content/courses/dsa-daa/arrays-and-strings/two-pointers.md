---
title: "Two Pointers"
description: "Converging, parallel, and read/write pointers: the O(n) pattern behind Two Sum II, 3Sum, Container With Most Water, and in-place array edits."
order: 1
status: stub
chapterType: concept
difficulty: beginner
tags: [two-pointers, arrays, patterns]
---

## What & Why

- Replace nested O(n²) scans with two coordinated indices moving under an invariant
- The three shapes: converging (both ends inward), parallel (fast/slow over one array), and merging (one pointer per array)

## How It Works

- Converging on sorted data: Two Sum II, and the argument for why moving the smaller side is safe (Container With Most Water)
- Read/write pointers for in-place edits: Remove Duplicates from Sorted Array, Move Zeroes
- Sort-then-two-pointers with duplicate skipping: 3Sum as the full worked pattern

## Variations & Alternatives

- Trapping Rain Water: two pointers with running maxes vs the prefix-array version
- When a hash map replaces the pattern on unsorted data (classic Two Sum)

## Where It Shows Up in Interviews

- Valid Palindrome and its "at most one deletion" variant (Valid Palindrome II)
- Sort Colors (Dutch national flag) — three pointers, one pass

## Trade-offs & Failure Modes

- Invariant errors: pointers crossing, off-by-one at loop exit, duplicate handling in 3Sum
- Sorting first costs O(n log n) and destroys original indices — when that matters

## Interview Follow-up Questions

- "Why is it always safe to move the pointer at the shorter line inward?"
- "Extend 3Sum to 4Sum — what generalizes and what's the complexity?"

## Resources

- Pattern write-ups cataloguing the converging vs fast/slow templates
- Visual walkthroughs of Container With Most Water and Trapping Rain Water
