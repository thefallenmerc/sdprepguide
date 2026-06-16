---
title: "Lock-Free Programming & Atomics"
description: "CAS, memory ordering, and non-blocking data structures — the deep end of concurrency interviews."
order: 11
status: stub
chapterType: pattern
difficulty: advanced
tags: [lock-free, cas, atomics, memory-model]
companies: [Nvidia, Jane-Street, Tower-Research, Google]
---

## What & Why

- Progress without locks: threads never block each other; at least one always makes progress (lock-free) or all do (wait-free).
- Why it matters: no priority inversion, no deadlock, predictable latency — the toolkit of trading systems and runtime internals.

## How It Works

- Compare-and-swap as the universal primitive; the CAS retry loop (read, compute, CAS, repeat).
- Memory ordering: why the compiler/CPU reorder, acquire/release semantics, happens-before, sequential consistency cost.
- Worked structures: Treiber stack, Michael-Scott queue, atomic counters vs LongAdder-style striping.

## Variations & Alternatives

- The ABA problem and fixes (tagged pointers, hazard pointers, epochs); memory reclamation as the hardest part.
- Alternatives: fine-grained locks, RCU, single-writer designs that need no CAS at all.

## Where It Shows Up in Interviews

- "Implement a lock-free counter/stack" at HFT and infra teams; "why is volatile not enough?" everywhere.
- Explaining false sharing and cacheline padding for a hot counter.

## Trade-offs & Failure Modes

- Correctness difficulty is extreme — subtle ordering bugs surface only under load on specific hardware.
- CAS contention: retry storms on hot variables can be slower than a lock; fairness is nonexistent.

## Interview Follow-up Questions

- 5-8 pushes: ABA scenario walk-through, acquire vs release fences on a flag handoff, when a mutex outperforms CAS, striped counters trade-off, testing lock-free code.

## Resources

- "The Art of Multiprocessor Programming" (Herlihy & Shavit), Preshing's memory-ordering blog series, 1024cores (Vyukov) lock-free pages, Michael-Scott queue paper, JMM/C++ memory model summaries.
