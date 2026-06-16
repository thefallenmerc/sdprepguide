---
title: "Recurrences & the Master Theorem"
description: "Setting up and solving recurrences for divide & conquer: recursion trees, the master theorem's three cases, and when it doesn't apply."
order: 2
status: stub
chapterType: concept
difficulty: intermediate
tags: [recurrences, master-theorem, divide-and-conquer]
---

## What & Why

- Recursive algorithms cost T(n) = aT(n/b) + f(n) — solving that recurrence is how you state their complexity with confidence
- Why "it's log n levels times n work" is the recursion-tree intuition behind the formal theorem

## How It Works

- Building the recursion tree: branching factor, depth, work per level, summing the geometric series
- The three master theorem cases (leaf-heavy, balanced, root-heavy) with mergesort, binary search, and Karatsuba as anchors
- Substitution method as the fallback proof technique

## Variations & Alternatives

- Recurrences the master theorem can't handle: T(n) = T(n-1) + n, uneven splits, T(n) = T(n/3) + T(2n/3) + n
- Akra-Bazzi as the generalization (name-drop only — never required in an interview)

## Where It Shows Up in Interviews

- Justifying O(n log n) for merge sort and O(n) average for quickselect
- "Why is this O(n) and not O(n log n)?" on divide & conquer with linear combine steps

## Trade-offs & Failure Modes

- Quicksort's O(n²) worst case as a recurrence with an unbalanced split
- Forgetting the combine cost — the classic error when analyzing tree recursion

## Interview Follow-up Questions

- "Derive the complexity of your recursive solution without citing the theorem"
- "What happens to the recurrence if the split is 10/90 instead of 50/50?"

## Resources

- CLRS chapter 4 and visual recursion-tree walkthroughs
- Short lectures deriving master theorem cases from the recursion tree
