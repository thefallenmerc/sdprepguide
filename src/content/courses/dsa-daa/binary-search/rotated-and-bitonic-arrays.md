---
title: "Rotated & Bitonic Arrays"
description: "Search in Rotated Sorted Array, minimum-in-rotation, duplicates ruining guarantees, and peak finding in bitonic (mountain) arrays."
order: 3
status: stub
chapterType: concept
difficulty: intermediate
tags: [binary-search, rotated-array, bitonic]
---

## What & Why

- Rotation breaks global order but preserves a key property: one half around any midpoint is still sorted
- The skill: identifying the sorted half and deciding which side the target can live in

## How It Works

- Search in Rotated Sorted Array: compare nums[mid] to nums[lo] to classify halves, then range-check the target
- Find Minimum in Rotated Sorted Array: compare mid to hi (not lo) and why that asymmetry matters
- Find Peak Element / mountain arrays: follow the ascending slope by comparing mid to mid+1

## Variations & Alternatives

- Search in Rotated Sorted Array II: duplicates force lo++/hi-- shrinking, degrading worst case to O(n)
- Find in Mountain Array: three composed searches (peak, ascending side, descending side)
- Single Element in a Sorted Array: parity-based halving as a cousin trick

## Where It Shows Up in Interviews

- Search in Rotated Sorted Array as a top-frequency medium at large tech companies
- Follow-up chains: no-duplicates solve, then "what changes with duplicates and what's the new complexity?"

## Trade-offs & Failure Modes

- Boundary comparisons using nums[lo] vs nums[hi] inconsistently — pick the anchor and justify it
- Assuming O(log n) survives duplicates — it provably doesn't in the worst case

## Interview Follow-up Questions

- "Why compare against nums[hi] rather than nums[lo] when finding the minimum?"
- "Why do duplicates break the O(log n) guarantee? Show the adversarial input"

## Resources

- Case-analysis diagrams for rotated-array searching
- Editorials on the duplicates variant and its lower-bound argument
