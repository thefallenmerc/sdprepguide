---
title: "Boundaries on Indexes (First/Last Occurrence)"
description: "One correct binary search template, lower/upper bound semantics, and Find First and Last Position — killing off-by-one bugs for good."
order: 1
status: stub
chapterType: concept
difficulty: beginner
tags: [binary-search, boundaries, templates]
---

## What & Why

- Most binary search bugs are boundary bugs: the fix is committing to one template with a stated invariant, not memorizing three
- Lower bound / upper bound as the two primitives everything else composes from

## How It Works

- The half-open [lo, hi) template: invariant, loop condition, mid computation, and why it can't infinite-loop
- First and last occurrence as lower_bound(target) and lower_bound(target+1) - 1 (Find First and Last Position of Element in Sorted Array)
- Search Insert Position and the "answer is where lo lands" mental model

## Variations & Alternatives

- Closed-interval [lo, hi] template — equivalent, but pick one and never mix
- Mid overflow (lo + (hi - lo) / 2) and language-specific concerns
- Built-in bisect / lower_bound and when interviewers let you use them

## Where It Shows Up in Interviews

- First Bad Version as the boundary drill in API disguise
- Peak Index in a Mountain Array — comparing mid to mid+1 as a boundary condition

## Trade-offs & Failure Modes

- lo <= hi vs lo < hi mismatched with the update rules → infinite loop or skipped answer
- Duplicates: plain "found it" searches return an arbitrary occurrence, not the first

## Interview Follow-up Questions

- "State your loop invariant — what's true about everything left of lo?"
- "Count occurrences of target in a sorted array in O(log n)"

## Resources

- The single-template binary search essays (invariant-first framing)
- Boundary-condition drills: first/last/insert-position problem sets
