---
title: "Optimistic vs Pessimistic Locking"
description: "Lock first vs detect conflicts later: version checks, SELECT FOR UPDATE, and choosing by contention."
order: 9
status: stub
chapterType: pattern
difficulty: intermediate
tags: [optimistic-locking, pessimistic-locking, versioning, contention]
companies: [Amazon, Stripe, Flipkart, Juspay]
---

## What & Why

- Pessimistic: acquire the lock before touching data (SELECT FOR UPDATE). Optimistic: read freely, validate a version at write time, retry on conflict.
- The decision hinges on one variable: expected contention.

## How It Works

- Optimistic mechanics: version column / ETag / CAS — `UPDATE ... WHERE id=? AND version=?`, affected-rows check, retry loop.
- Pessimistic mechanics: row locks, lock waits and timeouts, NOWAIT/SKIP LOCKED for queue-like workloads.
- HTTP expression: If-Match ETags; DynamoDB conditional writes; JPA @Version.

## Variations & Alternatives

- MVCC as the database's built-in middle path; hybrid (optimistic read, pessimistic upgrade on retry storms).
- Escrow/sharded counters when everyone fights over one row (inventory counters).

## Where It Shows Up in Interviews

- Seat booking, wallet balance updates, inventory decrement — the interviewer wants the contention analysis, not a memorized answer.
- Distributed variants: conditional writes replacing distributed locks.

## Trade-offs & Failure Modes

- Optimistic under high contention: retry storms and wasted work; livelock without backoff.
- Pessimistic: lock waits cap throughput, deadlocks between multi-row transactions, orphaned locks needing timeouts.

## Interview Follow-up Questions

- 5-8 pushes: retry policy design for optimistic conflicts, SKIP LOCKED job-queue pattern, ABA-style version pitfalls, cross-service versions (ETags), when you'd combine both.

## Resources

- PostgreSQL explicit-locking + MVCC docs, Martin Fowler's offline-locking patterns (PoEAA), DynamoDB conditional-write docs, "Designing Data-Intensive Applications" ch. 7.
