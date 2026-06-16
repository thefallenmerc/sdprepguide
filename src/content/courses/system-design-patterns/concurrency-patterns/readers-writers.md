---
title: "Readers-Writers"
description: "Shared reads, exclusive writes: the three RW problem variants and their starvation trade-offs."
order: 4
status: stub
chapterType: pattern
difficulty: intermediate
tags: [readers-writers, rw-lock, starvation, fairness]
companies: [Microsoft, Oracle, Databricks, Sprinklr]
---

## What & Why

- Many readers may proceed together; writers need exclusivity — the pattern behind RW locks, MVCC intuition, and cache refresh design.
- The interesting part is who starves: the three classical variants differ only in priority policy.

## How It Works

- First problem (readers priority): reader count + mutex + write lock — writers starve under read load.
- Second (writers priority): incoming readers blocked while a writer waits; third (fair): FIFO turnstile.
- Implementation sketch with semaphores and with ReentrantReadWriteLock; lock upgrade/downgrade rules.

## Variations & Alternatives

- Sequence locks (retry-based readers), RCU (read-copy-update — readers never block), StampedLock optimistic reads.
- MVCC in databases as readers-writers solved by versioning instead of blocking.

## Where It Shows Up in Interviews

- "Implement a read-write lock" and cache-with-refresh designs (many readers, periodic writer).
- Follow-up trap: prove which variant starves whom.

## Trade-offs & Failure Modes

- Read-heavy assumption: RW locks cost more than plain mutexes when writes are frequent or critical sections tiny.
- Upgrade deadlock (two readers both want write); cacheline ping-pong on the reader count.

## Interview Follow-up Questions

- 5-8 pushes: fair variant implementation, optimistic read validation (StampedLock), RCU intuition, when a plain mutex beats an RW lock, distributed RW-lock feasibility.

## Resources

- Courtois et al. original RW paper (concepts), "Little Book of Semaphores" RW chapter, Java StampedLock/RWLock docs, LWN RCU introduction series.
