---
title: "Monotonic Stack"
description: "The next-greater-element machine: Daily Temperatures, Largest Rectangle in Histogram, and the amortized O(n) argument that justifies it."
order: 2
status: stub
chapterType: concept
difficulty: intermediate
tags: [monotonic-stack, stack, amortized-analysis]
---

## What & Why

- "Next/previous greater or smaller element" questions collapse to O(n) with a stack that stays sorted
- The recognition cue: for each element, you need the nearest element in one direction beating some comparison

## How It Works

- The template: pop while the top loses to the current element; each pop resolves a pending answer (Next Greater Element I/II, Daily Temperatures)
- Increasing vs decreasing stack — which one for which question, and storing indices vs values
- The amortized O(n) argument: every index is pushed once and popped at most once

## Variations & Alternatives

- Largest Rectangle in Histogram: previous/next smaller bounds define each bar's rectangle; Maximal Rectangle stacks it per row
- Contribution counting: Sum of Subarray Minimums via spans between smaller elements
- Circular arrays via doubled iteration (Next Greater Element II)

## Where It Shows Up in Interviews

- Daily Temperatures and Online Stock Span as the standard mediums
- Remove K Digits / Remove Duplicate Letters — greedy stack building for lexicographic problems

## Trade-offs & Failure Modes

- Strict vs non-strict comparison decides duplicate handling — the most common wrong-answer source
- Sentinel values (append a 0 to the histogram) to flush the stack cleanly

## Interview Follow-up Questions

- "There's a while inside your for — prove the whole thing is O(n)"
- "Why does Sum of Subarray Minimums need 'strictly less' on one side only?"

## Resources

- Monotonic stack visual explainers with pop-resolution animations
- Contribution-technique write-ups for subarray min/max sum problems
