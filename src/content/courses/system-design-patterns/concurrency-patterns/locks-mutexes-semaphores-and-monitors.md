---
title: "Locks, Mutexes, Semaphores & Monitors"
description: "The mutual-exclusion toolbox: what each primitive guarantees and when each is the right tool."
order: 2
status: stub
chapterType: pattern
difficulty: intermediate
tags: [mutex, semaphore, monitor, synchronization]
companies: [Google, Microsoft, Nvidia, Rubrik]
---

## What & Why

- Mutex = exclusive ownership; semaphore = counted permits (no owner); monitor = mutex + condition variables bundled with the data.
- Interviews test whether you know the semantic differences, not just the names.

## How It Works

- Mutex internals: atomic CAS on fast path, futex/park on contention; recursive and timed variants.
- Semaphores: acquire/release counting, binary vs counting, signaling use (semaphore as event) vs resource-pool use.
- Monitors/condition variables: wait releases the lock atomically, spurious wakeups, and why `while (!condition) wait()` is mandatory.

## Variations & Alternatives

- Read-write locks and their writer-starvation modes; spinlocks (when spinning beats sleeping).
- Higher-level alternatives: channels/queues, immutability, atomics — "don't communicate by sharing memory".

## Where It Shows Up in Interviews

- Implementing bounded blocking queues live; "mutex vs semaphore" is a screening staple.
- Debugging questions: lost wakeup, notify vs notifyAll.

## Trade-offs & Failure Modes

- Coarse locks (simple, contended) vs fine-grained (fast, deadlock-prone); priority inversion (the Mars Pathfinder story).
- Convoy effects and lock contention as the hidden scalability ceiling.

## Interview Follow-up Questions

- 5-8 pushes: build a mutex from a semaphore (and the ownership caveat), spurious wakeup handling, RW-lock fairness policy, when to spin vs block.

## Resources

- "The Little Book of Semaphores" (Downey), OSTEP locks/condition-variables chapters, Java Concurrency in Practice ch. 2-3, Mars Pathfinder priority-inversion write-up.
