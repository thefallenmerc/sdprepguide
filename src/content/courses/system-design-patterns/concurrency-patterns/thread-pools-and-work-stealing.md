---
title: "Thread Pools & Work Stealing"
description: "Reusing threads, sizing pools, rejection policies, and fork-join work-stealing schedulers."
order: 5
status: stub
chapterType: pattern
difficulty: intermediate
tags: [thread-pool, work-stealing, executor, fork-join]
companies: [Amazon, Netflix, LinkedIn, PhonePe]
---

## What & Why

- Thread creation is expensive; pools amortize it and — more importantly — bound concurrency so load can't spawn unbounded threads.
- Work stealing spreads uneven task loads: idle workers steal from busy workers' deques.

## How It Works

- Executor anatomy: core/max size, work queue, keep-alive, rejection policies (abort, caller-runs, drop) — and how queue choice changes behavior.
- Sizing math: CPU-bound ≈ cores; IO-bound ≈ cores × (1 + wait/compute) — Little's law applied.
- Work stealing: per-worker deques, LIFO local push/pop, FIFO steal from the tail (ForkJoinPool, Go scheduler, Tokio).

## Variations & Alternatives

- Separate pools per workload class (bulkheading); scheduled pools; virtual threads making pools-for-IO obsolete.
- Single global queue vs per-thread deques: contention vs balance.

## Where It Shows Up in Interviews

- "Implement a thread pool" machine-coding question; sizing questions with real numbers.
- Incident scenarios: caller-runs saved us / unbounded queue OOMed us.

## Trade-offs & Failure Modes

- Unbounded queue + fixed pool = hidden latency and OOM; bounded queue = rejections you must handle.
- Deadlock from pool tasks waiting on same-pool tasks; thread-local leakage on reuse.

## Interview Follow-up Questions

- 5-8 pushes: sizing for a mixed workload, rejection policy for a payment path, why LIFO locally but FIFO stealing, detecting pool starvation in prod.

## Resources

- Java Concurrency in Practice executor chapters, ForkJoinPool/Doug Lea's work-stealing paper, Tokio scheduler blog post, Netflix thread-pool incident write-ups (Hystrix docs).
