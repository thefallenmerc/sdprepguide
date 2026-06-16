---
title: "Deadlocks (Detection, Prevention, Avoidance)"
description: "The four Coffman conditions and the three strategies — plus how databases and engineers actually handle deadlocks."
order: 10
status: stub
chapterType: pattern
difficulty: intermediate
tags: [deadlock, coffman-conditions, lock-ordering, databases]
companies: [Oracle, Microsoft, Goldman-Sachs, PayPal]
---

## What & Why

- Deadlock = circular wait where no thread can proceed; the four Coffman conditions (mutual exclusion, hold-and-wait, no preemption, circular wait) must ALL hold.
- Break any one condition and deadlock is impossible — the framework for every answer.

## How It Works

- Prevention: global lock ordering (the workhorse), acquire-all-or-nothing, tryLock with timeout + backoff.
- Detection: wait-for graph cycle detection — how MySQL/Postgres detect and kill a victim transaction.
- Avoidance: Banker's algorithm (know it conceptually; say why nobody deploys it).

## Variations & Alternatives

- Livelock and starvation as the neighboring pathologies; distributed deadlocks across services/DBs (timeout is the only realistic tool).
- Lock-free structures as sidestepping the problem entirely.

## Where It Shows Up in Interviews

- Classic: transfer(A→B) and transfer(B→A) concurrently — fix with ordering by account ID.
- Dining philosophers; production stories: "the app froze under load, threads all WAITING."

## Trade-offs & Failure Modes

- Lock ordering is simple but must be globally enforced (hard across teams/modules).
- Timeouts convert deadlock into retries — but pick victims arbitrarily and can livelock.

## Interview Follow-up Questions

- 5-8 pushes: diagnose from a thread dump, DB deadlock retry handling in app code, ordering when lock set is dynamic, dining philosophers solutions compared, deadlock vs livelock example.

## Resources

- OSTEP deadlock chapter, Coffman's original paper (survey sections), MySQL InnoDB deadlock detection docs, Java Concurrency in Practice ch. 10.
