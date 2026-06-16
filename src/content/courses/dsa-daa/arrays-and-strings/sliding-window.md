---
title: "Sliding Window (Fixed & Variable)"
description: "Fixed-size and grow/shrink windows with frequency maps: Longest Substring Without Repeating Characters, Minimum Window Substring, and friends."
order: 2
status: stub
chapterType: concept
difficulty: intermediate
tags: [sliding-window, arrays, strings, hash-map]
---

## What & Why

- Contiguous subarray/substring problems with an "at most / at least / exactly" condition collapse from O(n²) to O(n) with a window
- The invariant mindset: the window is always valid (or minimally invalid) after each step

## How It Works

- Fixed-size template: slide, add right, remove left (Maximum Average Subarray I)
- Variable-size template: expand right, shrink left while invalid — Longest Substring Without Repeating Characters
- Window state as a frequency map + counters: Minimum Window Substring's have/need counting

## Variations & Alternatives

- "Exactly k" = "at most k" minus "at most k-1" (Subarrays with K Different Integers)
- Anagram windows with fixed-size count arrays: Permutation in String, Find All Anagrams in a String
- When windows fail: negative numbers in sum constraints → prefix sums or monotonic deque instead

## Where It Shows Up in Interviews

- Longest Repeating Character Replacement — the non-shrinking window trick
- Fruit Into Baskets, Max Consecutive Ones III as the "at most k" family

## Trade-offs & Failure Modes

- Shrink-condition bugs: while vs if, updating the answer before vs after shrinking
- O(n) claim justification: each index enters and leaves the window once

## Interview Follow-up Questions

- "Why can't sliding window handle 'subarray sum equals k' with negatives?"
- "Your window state uses a map — can it degrade to O(nk), and does it matter here?"

## Resources

- The canonical sliding-window template posts with problem lists by variant
- Editorial comparisons of the shrinking vs non-shrinking window for character replacement
