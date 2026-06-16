---
title: "Complexity Follow-ups & Optimization Ladders"
description: "Answering 'can you do better?': standard optimization ladders per pattern, lower-bound arguments, and trading space, preprocessing, or exactness."
order: 4
status: stub
chapterType: concept
difficulty: advanced
tags: [complexity, optimization, follow-ups, interview-strategy]
---

## What & Why

- "Can you do better?" is a structured game: either descend a known ladder or argue a lower bound — flailing is the only wrong answer
- Senior rounds often start where the ladder ends: the follow-ups are the interview

## How It Works

- Canonical ladders: Two Sum O(n²) → sort+pointers O(n log n) → hash O(n); LIS O(n²) → patience O(n log n); k-th largest sort → heap → quickselect
- Lower-bound arguments you can make live: must-read-all-input Ω(n), comparison sorting Ω(n log n), output-size bounds for enumeration
- The trade-off menu when time won't drop: space for time, preprocessing for query time, approximate for exact, amortized for worst-case

## Variations & Alternatives

- Constraint-shift follow-ups: "now it streams" (one pass, O(k) memory), "now it's on disk" (external merge), "now it's concurrent" (sharding, locks)
- Knowing when optimal is reached and saying so with a reason — confidence backed by an argument beats hedging
- The reverse ladder: offering the simpler slower solution first as strategy, not weakness

## Where It Shows Up in Interviews

- Nearly every round's second half; bar-raisers push until you either improve or prove you can't
- System-design crossover: the same ladder logic applied to QPS and storage budgets

## Trade-offs & Failure Modes

- Claiming optimality without an argument — "I think that's the best" invites a counter you can't handle
- Optimizing the wrong term: shaving log factors while an O(n) memory blowup goes unaddressed

## Interview Follow-up Questions

- "You're at O(n log n) — is O(n) possible here? Why or why not?"
- "Same problem, but queries arrive forever and updates interleave — what structure changes?"

## Resources

- Pattern-to-ladder cheat sheets mapping brute force to optimal per family
- Write-ups on interview lower-bound arguments accessible without formal proofs
