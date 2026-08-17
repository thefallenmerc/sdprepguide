---
title: "Deadlocks (Detection, Prevention, Avoidance)"
description: "The four Coffman conditions and the four strategies — with a worked lock-ordering fix and how databases actually kill deadlock victims."
order: 10
status: complete
chapterType: pattern
difficulty: intermediate
tags: [deadlock, coffman-conditions, lock-ordering, databases, thread-dump]
companies: [Oracle, Microsoft, Goldman-Sachs, PayPal, Stripe]
---

## What & Why

A **deadlock** is a state in which a set of threads (or transactions, or
services) are each blocked waiting for a resource held by another member of the
set, so none of them can ever proceed. The system is not slow — it is
permanently stuck. Throughput on the affected path goes to zero, threads sit in
a `WAITING`/`BLOCKED` state forever, and the only cure is to kill something.

Deadlock is not random bad luck. In 1971 Edward Coffman formalized the **four
conditions that must _all_ hold simultaneously** for a deadlock to be possible:

| Condition | Meaning | How you break it |
|-----------|---------|------------------|
| **Mutual exclusion** | A resource is held in a non-shareable mode. | Make it shareable / use lock-free structures. |
| **Hold and wait** | A thread holds one resource while requesting another. | Acquire all resources at once, or none. |
| **No preemption** | A resource cannot be forcibly taken from its holder. | Allow timeout + rollback (preempt the holder). |
| **Circular wait** | A cycle exists in the "who waits for whom" graph. | Impose a global ordering on lock acquisition. |

The entire subject is organized around this table. Every prevention technique is
"pick a condition and make it impossible." Every detection technique is "look
for the circular wait after the fact." If you can recite the four conditions and
map each strategy to the condition it attacks, you already have the skeleton of
a staff-level answer.

> **Interview tip:** When asked "how do you deal with deadlocks?", don't jump to
> "lock ordering." First say: "A deadlock needs all four Coffman conditions, so
> I have four families of fixes — I usually break circular wait with a global
> lock order because it's the cheapest to enforce." That framing signals depth
> before you commit to a specific mechanism.

## How It Works

### A concrete two-lock deadlock

The canonical example is money transfer. Each account has its own lock. A
transfer locks the source, then the destination, and moves the money:

```
transfer(from, to, amount):
    lock(from.mutex)
    lock(to.mutex)
    from.balance -= amount
    to.balance   += amount
    unlock(to.mutex)
    unlock(from.mutex)
```

Now run two transfers concurrently in opposite directions:

- Thread 1: `transfer(A, B)` — grabs `A`, then wants `B`.
- Thread 2: `transfer(B, A)` — grabs `B`, then wants `A`.

If both grab their first lock before either grabs the second, each now holds
what the other needs. Circular wait. Forever.

```mermaid
flowchart LR
  T1["Thread 1<br/>holds A, wants B"] -->|waits for| B["Lock B"]
  B -->|held by| T2["Thread 2<br/>holds B, wants A"]
  T2 -->|waits for| A["Lock A"]
  A -->|held by| T1
```

The cycle `T1 → B → T2 → A → T1` is the deadlock. This same shape appears in the
classic **dining philosophers** problem (five philosophers, five forks, each
grabs left-then-right) — it is the money transfer bug wearing a costume.

### Detection: wait-for graphs

**Detection** lets deadlocks happen, then finds and breaks them. Build a
**wait-for graph**: one node per thread/transaction, a directed edge `Tᵢ → Tⱼ`
whenever `Tᵢ` is blocked waiting for a lock held by `Tⱼ`. A deadlock exists if
and only if the graph contains a cycle. Finding it is a depth-first search
looking for a back-edge — cheap enough to run periodically or on every lock wait.

This is exactly what relational databases do. **MySQL/InnoDB** maintains a
wait-for graph of transactions blocked on row locks; when it detects a cycle it
immediately rolls back the transaction that has done the least work (the cheapest
**victim**) and returns error `1213` (`ER_LOCK_DEADLOCK`). **PostgreSQL** takes a
lazier approach: a waiter that blocks longer than `deadlock_timeout` (default 1s)
triggers a check; if a cycle is found, one transaction gets
`deadlock detected` (SQLSTATE `40P01`). Either way, **your application must catch
the error and retry the transaction** — deadlock is a normal, expected outcome
under contention, not a crash.

> **Pitfall:** Engineers treat a DB deadlock error as a bug to escalate. It
> isn't. It's the database _saving_ you from a hang. The bug is not having retry
> logic (with jitter and a cap) around transactions that touch multiple rows.

### Prevention: break a condition up front

**Prevention** engineers a condition out of existence so a deadlock is
structurally impossible.

- **Break circular wait — global lock ordering (the workhorse).** Define a total
  order over all lockable resources and require every thread to acquire locks in
  that order. If everyone locks lower-numbered resources before higher-numbered
  ones, no cycle can form. This is the technique you reach for 90% of the time.
- **Break hold-and-wait — all-or-nothing.** Acquire every lock you'll need in one
  atomic step; if you can't get them all, release and retry. Simple but requires
  knowing the full lock set in advance and hurts concurrency.
- **Break no-preemption — `tryLock` with timeout.** Attempt the lock; if it isn't
  granted within a bound, release what you hold and back off. This "preempts"
  yourself rather than the holder.

Here is the money-transfer bug fixed by **ordering locks by a stable account
ID** — the standard senior answer:

```
transfer(from, to, amount):
    # Always lock the lower id first — imposes a global order
    first, second = (from, to) if from.id < to.id else (to, from)
    lock(first.mutex)
    lock(second.mutex)
    from.balance -= amount
    to.balance   += amount
    unlock(second.mutex)
    unlock(first.mutex)
```

Now `transfer(A, B)` and `transfer(B, A)` both lock `A` (lower id) before `B`.
Whichever thread wins `A` runs to completion; the other simply waits its turn.
The cycle is impossible because both edges of the potential cycle now point the
same direction. (If two accounts could share an id — e.g., hashing — add a
tiebreaker like the object's memory address or a monotonic sequence.)

### Avoidance: the Banker's Algorithm (know it, don't ship it)

**Avoidance** sits between detection and prevention: the system grants a lock
only if doing so leaves it in a **safe state** — one where some ordering of
threads can still finish. **Dijkstra's Banker's Algorithm** models this: each
thread declares its maximum resource claim up front, and the allocator refuses
any request that could lead to an unsafe state.

Know it conceptually and know why it's essentially never deployed: it requires
every thread to declare its **maximum resource needs in advance**, it's `O(n²·m)`
to check on every request, and the resource set in real systems is dynamic and
unbounded. It's an exam favorite and a production ghost.

### Recovery: timeout, abort, retry

When you can't prevent and don't want a detector, the pragmatic recovery loop is
**timeout → abort → retry with backoff**. Cap how long a thread waits on a lock;
on timeout, release everything it holds, back off a randomized interval, and try
again. This is how distributed systems cope, because there is no global wait-for
graph to inspect across machines.

## Variations & Alternatives

**Livelock** is deadlock's noisier cousin: threads _are_ running, but their
states keep changing in response to each other so no one makes progress — two
people stepping side to side in a hallway. The naive "timeout, release, retry
immediately" fix _causes_ livelock when both threads back off and retry in
lockstep. The cure is the same one TCP uses: **randomized (jittered) backoff** so
the symmetry breaks.

**Starvation** is when a thread makes progress in principle but is perpetually
denied a resource because others keep jumping the queue — e.g., a writer starved
by a stream of readers under a naive readers-writer lock (see
[Readers-Writers](/courses/system-design-patterns/concurrency-patterns/readers-writers/)).
Fair locks and aging counter it.

| Pathology | Are threads running? | Root cause | Typical fix |
|-----------|----------------------|------------|-------------|
| Deadlock | No — all blocked | Circular wait | Lock ordering / detection + retry |
| Livelock | Yes — but no progress | Symmetric reaction | Randomized backoff |
| Starvation | Some progress overall | Unfair scheduling | Fairness / aging |

**Lock-free structures** sidestep the whole problem: with no locks there is no
mutual exclusion and no circular wait. See
[Lock-Free Programming & Atomics](/courses/system-design-patterns/concurrency-patterns/lock-free-programming-and-atomics/)
— but note lock-free algorithms can still livelock (CAS retry storms) and are
far harder to get right.

**Distributed deadlocks** span services or databases: service A holds a row lock
and calls service B, which is waiting on a lock A holds. No single node can see
the full wait-for graph, and building a global one (edge-chasing algorithms like
Chandy–Misra–Haas) is expensive and racy. In practice the realistic tool is
**timeouts plus idempotent retries**, and, for coordinated resources,
**fencing tokens** so a preempted holder can't corrupt state after it's evicted —
see
[Distributed Locks & Fencing Tokens](/courses/system-design-patterns/consensus-and-coordination/distributed-locks-and-fencing-tokens/).

## Where It Shows Up in Interviews

- **The transfer bug.** "Two threads call `transfer` in opposite directions and
  the app hangs — why, and how do you fix it?" Answer: circular wait; order locks
  by account id. This is the single most common concurrency-debugging question.
- **Dining philosophers.** A dressed-up version. Solutions: lock ordering
  (one philosopher grabs right-then-left), a waiter/arbitrator (a semaphore
  allowing at most N−1 diners), or `tryLock` with backoff.
- **"The service froze under load."** You're handed a thread dump; every request
  thread is `BLOCKED`. You're expected to find the cycle.
- **Database contention.** "Users report intermittent `deadlock detected`
  errors" — expect a discussion of consistent update ordering and retry logic.
- It also underpins connection-pool and
  [thread-pool](/courses/system-design-patterns/concurrency-patterns/thread-pools-and-work-stealing/)
  starvation, where tasks in a pool block on other tasks in the _same_ pool.

## Trade-offs & Failure Modes

- **Lock ordering is cheap but demands global discipline.** It's free at runtime,
  but the ordering must be honored by _every_ code path in _every_ module. One
  team acquiring locks out of order reintroduces the cycle. Encode the order in a
  helper (like the `transfer` fix) so it can't be gotten wrong locally.
- **Timeouts convert deadlock into retries — and possibly livelock.** They're the
  only option in distributed settings, but they pick victims arbitrarily, waste
  the work already done, and can livelock without jitter. Always add randomized
  backoff and a retry cap.
- **Detection has latency and a victim cost.** A detector runs periodically or on
  a timeout, so the system is stuck for up to that interval, and the rolled-back
  victim loses its work. Under heavy multi-row contention, high deadlock+retry
  rates can dominate throughput — the real fix is reducing contention (shorter
  transactions, consistent access order), not faster detection.
- **Dynamic lock sets defeat naive ordering.** If you don't know the full lock
  set up front (e.g., locking a variable number of rows chosen at runtime), sort
  the set before acquiring, or fall back to `tryLock` + timeout.

### Debugging deadlocks in production

The senior skill is reading a **thread dump**. In the JVM, `jstack <pid>` (or a
`kill -3`) prints every thread's stack and, crucially, a `Found one Java-level
deadlock:` section that names the two threads and the two locks forming the
cycle. Look for threads in `BLOCKED (on object monitor)` with a "waiting to lock
`<0x...>`" that another thread already holds. `pstack`/`gdb` for native code and
`SHOW ENGINE INNODB STATUS` (its `LATEST DETECTED DEADLOCK` block) for MySQL do
the same job. The durable fix is a documented **lock hierarchy** — an agreed
global order — plus tooling (e.g., a debug-mode lock-order checker like
ThreadSanitizer's or Java's) that flags any acquisition that violates it in CI.

> **Deep dive:** The strongest closing line in an interview is the operational
> one: "In production I don't try to _avoid_ deadlocks algorithmically — I make
> them impossible on the hot paths with a documented lock order, keep every
> critical section short, catch and retry DB deadlock errors with jittered
> backoff, and alarm on deadlock rate. If the rate climbs, the answer is almost
> always _less locking_ (finer granularity or lock-free reads), not smarter
> deadlock handling."

## Interview Follow-up Questions

1. **"You're handed a thread dump where every request thread is `BLOCKED`. Walk
   me through the diagnosis."** Scan for the JVM's `Found one Java-level deadlock`
   block, or manually find two threads each `waiting to lock` a monitor the other
   `- locked`. That pair and their two locks are the cycle; the fix is to make
   both acquire those locks in the same order.

2. **"How should app code handle a database deadlock?"** Treat error `1213`/
   `40P01` as expected: wrap the transaction in a retry loop with a small cap
   (say 3) and exponential jitter, and ensure the transaction is idempotent or
   re-derives its reads. Also reduce the odds by updating rows in a consistent
   order (e.g., sorted by primary key).

3. **"How do you apply lock ordering when the set of locks is only known at
   runtime?"** Collect all the objects you need to lock, sort them by a stable
   key (id, then address as tiebreaker), and acquire in that order. If even that
   isn't feasible, use `tryLock` with timeout and back off on failure.

4. **"Deadlock vs livelock — give me a one-line distinguisher and an example of
   each."** Deadlock: everyone is blocked and nothing runs (transfer A↔B).
   Livelock: everyone is running but no one progresses (two threads that both
   release-and-retry in lockstep). Livelock's fix is randomized backoff.

5. **"Compare three dining-philosophers solutions."** (a) Resource ordering — one
   philosopher picks up forks in the opposite order, breaking the cycle, zero
   central coordination. (b) Arbitrator/waiter — a semaphore permits at most N−1
   eaters, so one fork is always free. (c) `tryLock` + backoff — simple but risks
   livelock without jitter. Ordering is usually the cleanest.

6. **"Why isn't the Banker's Algorithm used in practice?"** It needs every
   thread's maximum resource claim declared up front, it's expensive to evaluate
   on each request, and real workloads have dynamic, unbounded resource sets.
   It's a teaching tool, not a production strategy.

7. **"Your two services deadlock across a network — service A waits on B while B
   waits on A. Now what?"** No node sees the full wait-for graph, so global
   detection is impractical. Use request timeouts plus idempotent retries, break
   the mutual call dependency (async messaging / redesign the ownership), and use
   fencing tokens so an evicted holder can't corrupt shared state.

8. **"How would you _prevent_ deadlock at design time in a large codebase?"**
   Publish a lock hierarchy (a documented total order), funnel multi-lock
   acquisition through a single helper so the order can't be violated locally,
   keep critical sections short, prefer lock-free reads, and run a lock-order
   checker in CI to catch violations before they ship.

## Resources

- **[OSTEP — "Deadlock" chapter](https://pages.cs.wisc.edu/~remzi/OSTEP/threads-bugs.pdf)** — the clearest free treatment of the four conditions and each strategy, with real bug taxonomy. Start here.
- **[Java Concurrency in Practice, Ch. 10 ("Avoiding Liveness Hazards")](https://jcip.net/)** — the definitive practitioner guide to lock ordering, open calls, and `tryLock`-based recovery. The chapter every backend engineer should read.
- **[MySQL — InnoDB Deadlock Detection and Rollback](https://dev.mysql.com/doc/refman/8.0/en/innodb-deadlock-detection.html)** — exactly how a real database builds a wait-for graph, picks a victim, and why you must retry. Ties theory to something you'll actually hit.
- **[PostgreSQL — Explicit Locking & `deadlock_timeout`](https://www.postgresql.org/docs/current/explicit-locking.html)** — contrasts Postgres's timeout-triggered detection with InnoDB's eager approach; good for "how do different DBs handle this?" follow-ups.
- **[Coffman, Elphick & Shoshani — "System Deadlocks" (1971)](https://dl.acm.org/doi/10.1145/356586.356588)** — the original paper that named the four conditions; skim the survey sections to cite the source, not just the folklore.
- **[Dining Philosophers Problem (Wikipedia)](https://en.wikipedia.org/wiki/Dining_philosophers_problem)** — a compact catalogue of the standard solutions (resource hierarchy, arbitrator, Chandy–Misra) you can name in an interview.
