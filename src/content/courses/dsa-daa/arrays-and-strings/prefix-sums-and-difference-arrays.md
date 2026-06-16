---
title: "Prefix Sums & Difference Arrays"
description: "O(1) range queries after O(n) preprocessing, prefix-sum + hash map counting, and difference arrays for batched range updates."
order: 3
status: stub
chapterType: concept
difficulty: intermediate
tags: [prefix-sum, difference-array, arrays, hash-map]
---

## What & Why

- Precompute cumulative sums once; answer any range-sum query in O(1) (Range Sum Query - Immutable)
- The dual trick: difference arrays turn m range updates into O(n + m) total work

## How It Works

- prefix[i] conventions and the off-by-one that the length-n+1 array avoids
- Prefix sum + hash map of seen sums: Subarray Sum Equals K, Contiguous Array
- Difference array mechanics: add at l, subtract at r+1, prefix-sum to materialize (Corporate Flight Bookings, Car Pooling)

## Variations & Alternatives

- 2D prefix sums with inclusion-exclusion (Range Sum Query 2D - Immutable)
- Prefix products with zero handling: Product of Array Except Self
- Prefix XOR and prefix mod-k counting (Subarray Sums Divisible by K)

## Where It Shows Up in Interviews

- Any "count subarrays with property X" ask — the hash-map-of-prefixes reflex
- Booking/calendar problems where difference arrays replace interval simulation

## Trade-offs & Failure Modes

- Static only: one point update invalidates all suffixes → Fenwick/segment tree territory
- Initialization bugs: forgetting map[0] = 1 in the counting pattern

## Interview Follow-up Questions

- "Updates and queries are interleaved now — what structure replaces the prefix array?"
- "Why does storing counts of prefix sums find subarrays summing to k in one pass?"

## Resources

- Pattern guides linking prefix-sum counting to its hash-map variants
- Difference-array explainers with the flight-bookings worked example
