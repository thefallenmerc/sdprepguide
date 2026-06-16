---
title: "Hash Map Patterns"
description: "Frequency counting, grouping by canonical key, and prefix-sum counts — the map idioms behind Group Anagrams, Top K Frequent, and Subarray Sum Equals K."
order: 1
status: stub
chapterType: concept
difficulty: beginner
tags: [hash-map, frequency-count, grouping]
---

## What & Why

- The hash map is the default O(n) accelerator: trade memory for a lookup that deletes an inner loop
- Three recurring idioms: count things, group things by a canonical key, remember what you've seen

## How It Works

- Frequency maps: Valid Anagram, Ransom Note, majority element via counting
- Canonical-key grouping: sorted string or char-count tuple as key in Group Anagrams
- Seen-set / index-map patterns: Two Sum, Longest Consecutive Sequence's O(n) trick

## Variations & Alternatives

- Prefix-sum counts in a map (Subarray Sum Equals K) — covered deeper in the prefix-sums chapter
- Arrays as maps when keys are bounded (26 letters); bitmask keys for character sets
- When sorting beats hashing: small n, ordered output required, or memory-constrained

## Where It Shows Up in Interviews

- First-round staples: Two Sum, Group Anagrams, Top K Frequent Elements (map + heap or bucket sort)
- Insert Delete GetRandom O(1) — map + array as a composed design

## Trade-offs & Failure Modes

- Average O(1) vs worst-case O(n); hash-flooding as the adversarial story
- Mutable keys, float keys, and hashing pitfalls in your interview language

## Interview Follow-up Questions

- "How does Longest Consecutive Sequence stay O(n) when there's a while-loop inside the for-loop?"
- "Your map key is a sorted string — what's the total complexity and can you avoid the sort?"

## Resources

- Idiom catalogs: counting, grouping, seen-sets with problem lists
- Write-ups on hash map internals (open addressing vs chaining) for follow-up depth
