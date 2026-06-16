---
title: "Big-O and Reality"
description: "What asymptotic analysis hides: constant factors, cache behavior, and why the O(n log n) solution sometimes loses to O(n²)."
order: 1
status: stub
chapterType: concept
difficulty: beginner
tags: [complexity, big-o, performance]
---

## What & Why

- Big-O, Big-Theta, Big-Omega — what each actually claims, and why interviewers say O when they mean Theta
- Asymptotics describe growth, not speed: constants and lower-order terms dominate at interview-sized n

## How It Works

- Reading complexity off code: loops, halving, recursion depth × work per level
- Amortized vs worst-case vs expected — three different answers to "how fast is this?"
- Cache lines and memory locality: why an array scan beats a linked-list walk with identical O(n)

## Variations & Alternatives

- When n is small (n ≤ 20 hints at bitmask/backtracking; n ≤ 5000 tolerates O(n²))
- Insertion sort inside real-world sorts (Timsort, introsort) — small-n crossover in practice

## Where It Shows Up in Interviews

- "What's the complexity?" after every solution — and the follow-up "can you do better?"
- Reading constraints to reverse-engineer the intended complexity before you code

## Trade-offs & Failure Modes

- Hash map O(1) average vs O(n) adversarial worst case; when a sorted array + binary search wins
- Hidden costs: string concatenation in loops, slicing, copying arguments

## Interview Follow-up Questions

- "Your solution is O(n log n) — is that optimal, and how would you argue it?"
- "The input is 10^9 elements streaming — what changes about your approach?"

## Resources

- Curated posts on the comparison-sort lower bound and cache-aware data layout
- Talks on "constant factors matter" from performance engineering teams
