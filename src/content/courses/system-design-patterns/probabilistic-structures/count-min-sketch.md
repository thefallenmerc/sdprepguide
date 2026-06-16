---
title: "Count-Min Sketch"
description: "Frequency estimation in sublinear space: heavy hitters, trending topics, and rate tracking."
order: 3
status: stub
chapterType: pattern
difficulty: advanced
tags: [count-min-sketch, heavy-hitters, streaming, frequency]
companies: [Twitter, Cloudflare, Pinterest, Akamai]
---

## What & Why

- Answers "how many times has X appeared?" over a stream using a fixed small matrix — always overestimates, never under.
- The backbone of heavy-hitter detection: trending hashtags, hot keys, top-k abusive IPs.

## How It Works

- d rows × w counters; each item increments one counter per row via d hashes; query takes the min across rows.
- Error bounds: overestimate ≤ εN with probability 1-δ, w = e/ε, d = ln(1/δ).
- Pairing with a min-heap for top-k; conservative update to reduce overestimation.

## Variations & Alternatives

- Count sketch (unbiased, can underestimate), sliding-window sketches for recency.
- Alternatives: Space-Saving / Misra-Gries for guaranteed top-k, exact counting with sampling.

## Where It Shows Up in Interviews

- "Top 10 trending searches right now" and rate limiting with millions of keys.
- Hot-partition detection in a sharded store design.

## Trade-offs & Failure Modes

- Overestimation hurts long-tail items most (collisions with heavy hitters).
- Fixed capacity: error grows with stream length N unless windowed or decayed.

## Interview Follow-up Questions

- 5-8 pushes: sizing for a target error, sketch merging across nodes, decaying old counts, CMS vs exact top-k hybrid design.

## Resources

- Cormode & Muthukrishnan CMS paper + Cormode's "Sketch of the Day" notes, Redis Bloom module CMS docs, Twitter trending architecture talks, streaming-algorithms lecture notes (Stanford CS168).
