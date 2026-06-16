---
title: "HyperLogLog"
description: "Counting a billion distinct items in 12 KB: cardinality estimation for uniques at scale."
order: 2
status: stub
chapterType: pattern
difficulty: intermediate
tags: [hyperloglog, cardinality, unique-counts, redis]
companies: [Redis, Google, Reddit, Cloudflare]
---

## What & Why

- Exact distinct-count needs a set the size of the data; HLL estimates within ~0.81% using 12 KB.
- Powers unique visitors, distinct search terms (Google BigQuery APPROX_COUNT_DISTINCT), reddit view counts.

## How It Works

- Intuition: longest run of leading zeros in hashes estimates cardinality; registers + harmonic mean tame variance.
- Precision knob: 2^p registers → error ≈ 1.04/√(2^p).
- Mergeability: union two HLLs by taking max per register — perfect for sharded and time-windowed counting.

## Variations & Alternatives

- HLL++ (Google): sparse representation and bias correction at low cardinalities.
- Alternatives: linear counting for small n, exact sets with roaring bitmaps, MinHash when you also need similarity.

## Where It Shows Up in Interviews

- "Count unique daily/monthly active users across 500M events" — the expected answer.
- Ad-impression dedupe counting and trending-topics designs.

## Trade-offs & Failure Modes

- Approximate only — never for billing or exactness-critical counts.
- No deletion, no intersection (only via inclusion-exclusion with compounding error).

## Interview Follow-up Questions

- 5-8 pushes: error vs memory sizing, merging across shards/days, why intersections are unreliable, exact-count fallback design.

## Resources

- Flajolet's HLL paper (intuition sections), Google HLL++ paper, Redis PFCOUNT docs and antirez's post, Reddit view-counting engineering post.
