---
title: "Amortized Analysis"
description: "Aggregate, banker's, and potential methods — why dynamic array push and union-find are 'O(1)' even when single operations aren't."
order: 3
status: stub
chapterType: concept
difficulty: intermediate
tags: [amortized-analysis, complexity, data-structures]
---

## What & Why

- Some structures are cheap on average across a sequence even with expensive individual operations — amortized analysis makes that claim rigorous
- The canonical example: dynamic array doubling gives amortized O(1) append despite O(n) resizes

## How It Works

- Aggregate method: total cost of n operations divided by n (binary counter increments)
- Banker's method: prepaid credits on cheap operations fund expensive ones (each pushed element pays for its future move)
- Potential method: a potential function over data-structure state; sketch of how it formalizes the credit idea

## Variations & Alternatives

- Amortized vs average-case vs expected — three claims that interviewers routinely conflate
- Real examples: two-stack queue (Implement Queue using Stacks), monotonic stack passes, union-find with path compression

## Where It Shows Up in Interviews

- Defending "each element is pushed and popped at most once, so the loop is O(n)" in monotonic stack solutions (Daily Temperatures)
- Explaining why hash map inserts and StringBuilder appends are amortized O(1)

## Trade-offs & Failure Modes

- Amortized bounds say nothing about latency spikes — a resize mid-request still stalls
- Growth factor trade-offs (2x vs 1.5x) — memory waste vs copy frequency

## Interview Follow-up Questions

- "Your while-loop is nested inside a for-loop — why is the total still O(n)?"
- "When would amortized O(1) be unacceptable in a production system?"

## Resources

- Lecture notes covering all three methods with the binary counter example
- Posts on dynamic array growth factors in real runtimes (folly::fbvector, Python list)
