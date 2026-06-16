---
title: "Distributed Locks & Fencing Tokens"
description: "Why distributed locks are never enough alone, the Redlock controversy, and the fencing-token fix."
order: 5
status: stub
chapterType: pattern
difficulty: advanced
tags: [distributed-locks, fencing-tokens, redlock, mutual-exclusion]
companies: [Redis, Martin-Kleppmann-debate, Amazon, Stripe]
---

## What & Why

- The goal: mutual exclusion across processes — and the fundamental catch: a lock holder can pause, and the lock can expire while it still thinks it holds it
- Efficiency locks (avoid duplicate work) vs correctness locks (prevent data corruption) — different bars, different designs
- The Kleppmann-vs-antirez Redlock debate as required reading for this topic

## How It Works

- Lease-based lock anatomy: acquire with TTL, unique owner token, renew (watchdog), release with check-and-delete
- The failure sequence interviewers want you to narrate: GC pause → lease expiry → new holder → old holder resumes and writes
- Fencing tokens: a monotonically increasing number issued with each grant; the protected resource rejects stale tokens — turning unreliable locks into safe ones

## Variations & Alternatives

- Single-Redis SET NX PX lock vs Redlock (quorum of independent Redis nodes) and why the safety argument is contested
- Consensus-backed locks (ZooKeeper ephemeral-sequential, etcd lease + revision-as-fencing-token)
- Avoiding locks entirely: idempotent operations, optimistic concurrency (compare-and-swap, conditional writes), single-writer queues

## Where It Shows Up in Interviews

- Cron/singleton-worker designs, inventory decrement, "prevent double refund" scenarios
- The direct question: "is your lock safe if the holder stalls?" — fencing is the expected answer
- Choosing between a lock and an idempotency-based design

## Trade-offs & Failure Modes

- TTL tuning: too short causes false expiry, too long delays recovery after real crashes
- Fencing requires the downstream resource to enforce tokens — often the hardest retrofit
- Lock service availability becomes your availability; herd effects on contended locks

## Interview Follow-up Questions

- 6-8 pushes: implement fencing over S3/DB, critique Redlock, lock vs conditional-write for stock decrement
- Each with a 1-3 sentence model answer

## Resources

- Kleppmann's "How to do distributed locking" and antirez's response — read both
- Redis Redlock docs, etcd lock API docs, and a Chubby-paper section on lock use in practice
