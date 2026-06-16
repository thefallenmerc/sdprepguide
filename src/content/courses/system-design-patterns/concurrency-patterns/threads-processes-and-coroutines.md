---
title: "Threads, Processes & Coroutines"
description: "The three units of concurrency: isolation, cost, and scheduling models from OS threads to goroutines."
order: 1
status: stub
chapterType: pattern
difficulty: beginner
tags: [threads, processes, coroutines, goroutines]
companies: [Google, Uber, Cloudflare, Zerodha]
---

## What & Why

- Process = isolated address space; thread = shared memory, kernel-scheduled; coroutine = user-scheduled, thousands-per-thread cheap.
- The cost ladder (process fork ≫ thread ≈ MBs of stack ≫ coroutine ≈ KBs) drives every architecture choice above it.

## How It Works

- Context switches: what the kernel saves/restores, why syscalls and cache pollution make them expensive (~1-10 µs).
- M:N scheduling: goroutines on GOMAXPROCS threads, Kotlin coroutines on dispatchers, Java virtual threads (Loom) parking on carriers.
- Memory model basics: what "shared memory" means for visibility between threads.

## Variations & Alternatives

- Green threads history → async/await (stackless) vs fibers/virtual threads (stackful) — the two coroutine families.
- Process-based parallelism where GILs bite (Python multiprocessing) and for fault isolation (Chrome).

## Where It Shows Up in Interviews

- "10k concurrent connections — threads or event loop?" and language-choice justifications.
- Concurrency-round openers: explain what a goroutine actually is.

## Trade-offs & Failure Modes

- Threads: preemption safety but stack memory and switch cost; coroutines: cheap but cooperative — one blocking call stalls the carrier.
- Process isolation vs IPC serialization overhead.

## Interview Follow-up Questions

- 5-8 pushes: virtual threads vs async/await, pinning issues in Loom, GIL implications, sizing thread counts for CPU-bound vs IO-bound work.

## Resources

- "Operating Systems: Three Easy Pieces" concurrency chapters, Go scheduler design doc (Dmitry Vyukov), JEP 444 virtual threads, "What color is your function?" (Nystrom).
