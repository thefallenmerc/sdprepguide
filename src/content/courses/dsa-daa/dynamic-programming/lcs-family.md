---
title: "LCS Family (Edit Distance, LIS)"
description: "Two-sequence DP: Longest Common Subsequence, Edit Distance's three operations, and Longest Increasing Subsequence with the O(n log n) upgrade."
order: 4
status: stub
chapterType: concept
difficulty: advanced
tags: [dynamic-programming, lcs, edit-distance, lis]
---

## What & Why

- Two-sequence alignment problems share one 2D state: dp[i][j] compares prefixes of each string — LCS is the archetype
- Edit distance powers diff tools, spellcheck, and DNA alignment — the DP family with the most real-world credibility

## How It Works

- Longest Common Subsequence: match → diagonal + 1, mismatch → max of left/up; rolling-row space compression
- Edit Distance: three transitions (insert, delete, replace) and reading the operation sequence back from the table
- Longest Increasing Subsequence: O(n²) DP, then the patience-sorting O(n log n) with tails + binary search

## Variations & Alternatives

- Delete Operation for Two Strings and Minimum ASCII Delete Sum as LCS re-weightings
- Longest Common Substring (contiguous) vs subsequence — the reset-on-mismatch difference
- Russian Doll Envelopes: sort by width ascending, height descending, then LIS on heights

## Where It Shows Up in Interviews

- Edit Distance and LCS as classic hards-turned-mediums; LIS with the "can you beat O(n²)?" follow-up
- Distinct Subsequences and Interleaving String as the harder two-sequence cousins

## Trade-offs & Failure Modes

- The tails array in O(n log n) LIS is not the LIS itself — reconstructing the sequence needs parent tracking
- Index conventions (1-based table over 0-based strings) — the off-by-one that scrambles transitions

## Interview Follow-up Questions

- "Why sort heights descending within equal widths in Russian Doll Envelopes?"
- "Recover the actual edit operations, not just the count"

## Resources

- LCS/Edit Distance table walkthroughs with traceback arrows
- Patience sorting explainers connecting the card game to LIS
