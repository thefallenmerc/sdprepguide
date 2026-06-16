---
title: "Randomized Algorithms (Reservoir Sampling, Quickselect)"
description: "Uniformity proofs you can say out loud: reservoir sampling for streams, Fisher-Yates shuffling, quickselect's expected O(n), and weighted picks."
order: 3
status: stub
chapterType: concept
difficulty: advanced
tags: [randomized-algorithms, sampling, quickselect]
---

## What & Why

- Randomization buys simplicity and speed where deterministic answers are costly — sampling streams, selecting order statistics, shuffling
- The interview bar is the correctness argument: each element ends up chosen with exactly the right probability

## How It Works

- Reservoir sampling: keep item i with probability k/i — the telescoping-product proof of uniformity (Linked List Random Node, Random Pick Index)
- Fisher-Yates shuffle: swap i with uniform j ≤ i (Shuffle an Array), and why naive "swap with anywhere" is biased
- Quickselect: random pivot, expected O(n), the expected-work recurrence sketch

## Variations & Alternatives

- Weighted sampling: prefix sums + binary search (Random Pick with Weight); alias method as the O(1) name-drop
- Random Pick with Blacklist: remapping blacklisted slots into the tail
- Las Vegas vs Monte Carlo framing; hashing's randomization as the everyday example

## Where It Shows Up in Interviews

- Shuffle an Array and Random Pick with Weight as the practical asks
- The streaming question: "pick a uniform random line from a file too big for memory"

## Trade-offs & Failure Modes

- Off-by-one ranges in random(0, i) inclusive/exclusive — the bias bugs that pass casual testing
- Quickselect's adversarial O(n²): random pivots vs median-of-medians for guarantees

## Interview Follow-up Questions

- "Prove every permutation is equally likely under Fisher-Yates"
- "Why does keeping the i-th stream element with probability 1/i give uniformity?"

## Resources

- Reservoir sampling proofs with the telescoping cancellation shown
- Alias method explainers for the weighted-sampling follow-up
