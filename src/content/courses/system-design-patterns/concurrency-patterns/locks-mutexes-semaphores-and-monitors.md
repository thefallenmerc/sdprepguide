---
title: "Locks, Mutexes, Semaphores & Monitors"
description: "The mutual-exclusion toolbox: critical sections, mutex vs spinlock, counting semaphores, monitors and condition variables, RW locks, lock granularity, and what to reach for per language."
order: 2
status: complete
chapterType: pattern
difficulty: intermediate
tags: [mutex, semaphore, monitor, condition-variable, synchronization]
companies: [Google, Microsoft, Nvidia, Rubrik, Databricks]
---

## What & Why

The moment two threads share mutable state, correctness depends on controlling *when* each one touches it. The region of code that reads and writes shared state and must not be interleaved is the **critical section**, and the family of primitives in this chapter exists to guarantee that only the intended number of threads occupy it at once.

The canonical bug they prevent is a **data race**: two threads execute `balance = balance + 1` concurrently. Each reads the old value, adds one, and writes back — and one increment is silently lost because the read-modify-write is not atomic.

```mermaid
sequenceDiagram
  participant T1 as Thread 1
  participant M as balance (=100)
  participant T2 as Thread 2
  T1->>M: read 100
  T2->>M: read 100
  T1->>M: write 101
  T2->>M: write 101
  Note over M: Lost update — should be 102
```

The three primitives differ in a single dimension — *who is allowed in, and who is allowed to let others out*:

| Primitive | Semantics | Ownership | Primary use |
|-----------|-----------|-----------|-------------|
| Mutex | Exactly one holder at a time | Owned — only the locker unlocks | Protect a critical section |
| Semaphore | Up to N permits held at once | Unowned — any thread may release | Resource pools, signaling |
| Monitor | Mutex + condition variables bundled with data | Owned | Wait for a state condition |

> **Interview tip:** The distinction interviewers probe is **ownership**. A mutex has an owner: the thread that locked it must be the one to unlock it, which is what lets a mutex be reentrant and support priority inheritance. A semaphore has no owner — one thread can `acquire` and a completely different thread can `release`. That is exactly why a semaphore can signal an event across threads while a mutex cannot.

## How It Works

### Mutex internals: fast path and slow path

A modern mutex is a two-tier structure. The **fast path**, when uncontended, is a single atomic compare-and-swap (CAS): flip a word from `0` (unlocked) to `1` (locked). No syscall, a handful of nanoseconds. The **slow path**, when the CAS fails because someone holds the lock, is where the design choices live: the thread must wait, and it can either spin or sleep.

On Linux the sleeping path is built on the **futex** (fast userspace mutex) syscall: the uncontended case stays entirely in user space, and only under contention does the thread call into the kernel to be parked on a wait queue and later woken. Java's `synchronized` and `ReentrantLock`, Go's `sync.Mutex`, and pthreads all follow this "optimistic userspace, pessimistic kernel" shape.

### Mutex vs spinlock: when to spin

A **spinlock** never sleeps — it busy-waits in a loop re-testing the lock. This trades CPU cycles for latency. The decision is a straight cost comparison:

- **Spinning wins** when the expected wait is *shorter than the cost of two context switches* (sleep + wake, ~1-5 µs). If the critical section is a few instructions and held by a thread running on another core, spinning for a few hundred nanoseconds and grabbing the lock beats a round trip through the scheduler.
- **Blocking wins** when the wait is long or uncertain, when you might contend with a thread that holds the lock but *isn't currently running* (on the same core — spinning then just burns the very CPU the holder needs), or when you're oversubscribed.

Real implementations do both: **adaptive mutexes** spin briefly, then fall back to blocking (Java's biased/lightweight locking, glibc's adaptive pthread mutex, Go's mutex spinning). The kernel itself uses pure spinlocks in interrupt context, where sleeping is forbidden.

> **Pitfall:** Never spin on a single-core machine or a pinned single vCPU. The thread you're waiting for can't make progress while you monopolize the only core spinning — you've built a livelock. Spinning only pays when the holder can run *concurrently* on another core.

### Semaphores: counting permits

A semaphore holds an integer count. `acquire` (P/wait) decrements it, blocking if it would go negative; `release` (V/signal) increments it and wakes a waiter. Two shapes:

- **Counting semaphore** — count > 1, used for **resource pools**: a database connection pool of 20 is a semaphore initialized to 20; each checkout acquires, each return releases, and the 21st concurrent request blocks until one is freed.
- **Binary semaphore** — count of 1, used for **signaling**: thread A does `acquire` (starts at 0, so it blocks) and thread B does `release` when an event happens. This is a mutex-shaped thing but *not a mutex* — no ownership, so it's the right tool for "wake me when X is ready" and the wrong tool for protecting a critical section.

### Monitors and condition variables

A **monitor** bundles a mutex with one or more **condition variables** and the data they protect. The critical operations are `wait` and `signal`/`notify`. The subtle, load-bearing detail: `wait` **atomically releases the lock and blocks**, then **re-acquires the lock before returning**. That atomicity is what prevents the lost-wakeup race — if `wait` released the lock and *then* blocked as two steps, a `signal` could slip in between and be missed.

```mermaid
sequenceDiagram
  participant C as Consumer
  participant L as Monitor lock
  participant P as Producer
  C->>L: lock()
  C->>L: while(empty) wait()  [releases lock, sleeps]
  P->>L: lock()
  P->>P: enqueue(item)
  P->>C: signal()  [wakes consumer]
  P->>L: unlock()
  C->>L: reacquire lock, recheck condition
  C->>C: dequeue(item)
  C->>L: unlock()
```

The **always-loop-on-wait rule** is non-negotiable:

```java
synchronized (lock) {
    while (!condition) {   // while, never if
        lock.wait();
    }
    // condition is now true, act on it
}
```

Two reasons it must be `while`, not `if`. First, **spurious wakeups**: POSIX and the JVM are explicitly permitted to wake a waiter with no corresponding signal, so you must re-check. Second, and more common in practice, **stolen wakeups** under `notifyAll`: several threads wake, but by the time a given thread re-acquires the lock another already consumed the item, so the condition is false again. Looping re-validates the predicate every time you hold the lock.

> **Pitfall:** `notify` (wake one) vs `notifyAll` (wake all). `notify` is more efficient but only safe when all waiters are interchangeable and wait on the same condition; if waiters wait on *different* predicates and you `notify` the wrong one, the right one sleeps forever — a lost wakeup. When in doubt, `notifyAll` (or use separate condition variables per predicate, which `Condition` in `java.util.concurrent` supports).

### Reentrant locks

A **reentrant** (recursive) lock lets the thread that already holds it acquire it again without deadlocking — it tracks the owner and a hold count, releasing only when the count hits zero. This matters when a `synchronized` method calls another `synchronized` method on the same object. Java's `synchronized` and `ReentrantLock` are reentrant by design; a raw binary semaphore is not, which is one reason you don't build a mutex from a semaphore casually.

### Read-write locks and granularity

A **read-write lock** allows either many concurrent readers *or* one exclusive writer. It's the right tool for read-heavy shared state (a config map read on every request, updated rarely) but it introduces a fairness problem — a steady stream of readers can starve a waiting writer forever unless the lock is write-preferring. That whole design space, including `StampedLock`'s optimistic reads, is the subject of the [readers-writers](/courses/system-design-patterns/concurrency-patterns/readers-writers/) chapter.

**Lock granularity** is the throughput knob. A **coarse** lock (one big lock over the whole structure) is simple and deadlock-free but becomes a contention bottleneck — every operation serializes. **Fine-grained** locking (a lock per bucket, per node, per shard) cuts contention and raises throughput but multiplies the risk of deadlock and the cognitive cost. Java's `ConcurrentHashMap` evolved from lock striping (16 segment locks) to per-bin CAS precisely to push this trade-off. This is exactly the reasoning you'd apply when making an [LRU cache](/courses/system-design-patterns/lld-and-gof-patterns/lld-lru-cache/) thread-safe: a single mutex around the whole map-plus-list is the correct first answer, and only if it's the measured bottleneck do you shard.

## Variations & Alternatives

- **Atomics and CAS** — for a single word (a counter, a flag, a pointer), skip the lock entirely and use an atomic. Covered in [lock-free programming & atomics](/courses/system-design-patterns/concurrency-patterns/lock-free-programming-and-atomics/).
- **Channels / message passing** — Go's mantra, "don't communicate by sharing memory; share memory by communicating." A [producer-consumer](/courses/system-design-patterns/concurrency-patterns/producer-consumer/) queue often replaces a tangle of locks with one owned queue.
- **Immutability** — data that never changes needs no synchronization at all. The cheapest lock is the one you delete.
- **Optimistic concurrency** — assume no conflict, validate on commit, retry if you lost. Contrasted with pessimistic locking in [optimistic vs pessimistic locking](/courses/system-design-patterns/concurrency-patterns/optimistic-vs-pessimistic-locking/).

## Where It Shows Up in Interviews

- **Implement a bounded blocking queue.** The bread-and-butter live-coding task: a mutex plus two condition variables (`notFull`, `notEmpty`), producers wait on full, consumers wait on empty, each loops on its predicate. Get the `while` loop and the `signal`-the-other-condition right and you've demonstrated the whole chapter.
- **"Mutex vs semaphore"** — a screening staple. Lead with ownership and the signaling-vs-mutual-exclusion distinction.
- **"Build a mutex from a semaphore"** — a binary semaphore initialized to 1. The gotcha they're fishing for: it lacks ownership and reentrancy, so it's a lock-shaped object but not a true mutex.
- **Debugging questions** — "the consumer never wakes up." Answer: lost wakeup from `notify` on the wrong predicate, or an `if` instead of `while`.

## Trade-offs & Failure Modes

| Choice | Buys you | Costs you |
|--------|----------|-----------|
| Coarse lock | Simplicity, no deadlock | Contention, serialized throughput |
| Fine-grained lock | Concurrency, throughput | Deadlock risk, complexity |
| Spinlock | Low latency for short holds | Wasted CPU, disastrous on 1 core |
| Blocking mutex | CPU-efficient under long waits | Context-switch latency |

> **Deep dive:** **Priority inversion** — the Mars Pathfinder story. A low-priority task holds a mutex; a high-priority task blocks waiting for it; a medium-priority task preempts the low-priority holder, so the low task never releases the lock and the high task is stuck behind a medium task indefinitely. Pathfinder's watchdog kept rebooting the lander until JPL enabled **priority inheritance** (temporarily boost the holder to the waiter's priority). It's a classic staff-level "why did latency spike" answer.

Two more failure modes to name: the **lock convoy** — many threads repeatedly acquiring the same hot lock, so they march in lockstep and the lock becomes a serialization point that also thrashes the scheduler; and plain **contention as a scalability ceiling** — Amdahl's Law made concrete, where the fraction of time spent holding a shared lock caps how many cores you can usefully add. And the ever-present risk when you hold two locks at once: **deadlock**, the entire subject of the [deadlocks](/courses/system-design-patterns/concurrency-patterns/deadlocks/) chapter.

The overarching guidance: **prefer higher-level constructs.** Reach for a `ConcurrentHashMap`, a `BlockingQueue`, an `AtomicLong`, or a channel before you hand-roll a mutex and condition variable. The library authors have already handled the spurious wakeups, the fairness policy, and the memory-model fences. Raw locks are for when the library doesn't fit.

## What you actually reach for, per language

| Need | Java | Go | C++ | Python |
|------|------|-----|------|--------|
| Mutual exclusion | `synchronized` / `ReentrantLock` | `sync.Mutex` | `std::mutex` | `threading.Lock` |
| Counting / pool | `Semaphore` | buffered channel / `x/sync/semaphore` | `std::counting_semaphore` | `threading.Semaphore` |
| Condition wait | `Object.wait` / `Condition` | `sync.Cond` (rare; prefer channels) | `std::condition_variable` | `threading.Condition` |
| Read-write | `ReentrantReadWriteLock` / `StampedLock` | `sync.RWMutex` | `std::shared_mutex` | (no stdlib RW lock) |
| Preferred idiom | `java.util.concurrent` collections | channels | RAII `lock_guard` / `scoped_lock` | `queue.Queue`, `with lock:` |

## Interview Follow-up Questions

**Q: Build a mutex from a semaphore — and what's the caveat?**
Initialize a binary semaphore to 1; `acquire` locks, `release` unlocks. The caveat is ownership: a semaphore doesn't record who holds it, so any thread can release it, and it isn't reentrant — the same thread re-acquiring will deadlock against itself. A real mutex enforces owner-only release and can support recursion and priority inheritance.

**Q: Why must you always wait in a `while` loop, never an `if`?**
Two reasons. Spurious wakeups: the OS/JVM may wake a waiter with no signal, so the predicate must be re-checked. And stolen wakeups: with `notifyAll` several threads wake but only one can act, so the others must re-test and go back to sleep. `if` checks once and proceeds on a stale condition.

**Q: When do you spin instead of block?**
When the expected wait is shorter than two context switches (~µs), the critical section is tiny, and the lock holder is running on a different core so it can release while you spin. Never spin when oversubscribed or on a single core — you starve the very holder you're waiting for. Adaptive locks spin briefly then block.

**Q: `notify` vs `notifyAll` — when is `notify` a bug?**
`notify` wakes one arbitrary waiter. It's a bug when waiters block on different predicates: waking the "wrong" thread (whose predicate is still false) sends it back to sleep while the thread that could have proceeded is never woken — a lost wakeup. Use `notifyAll`, or one `Condition` per predicate.

**Q: How do read-write locks starve writers, and how do you fix it?**
A read-preferring lock admits new readers while a writer waits, so a continuous read stream never lets the writer in. Fix with a write-preferring policy (block new readers once a writer is queued) or a fair lock; `StampedLock` sidesteps it with optimistic reads that don't block writers at all.

**Q: You have a hot lock capping throughput at high concurrency — what do you do?**
Measure first, then in order: shrink the critical section (do work outside the lock), split into finer-grained locks or lock striping, switch to a lock-free/atomic structure for simple state, or replace shared mutation with a per-thread copy or a message queue. Sometimes the real fix is a `ConcurrentHashMap`-style purpose-built structure.

**Q: What is priority inversion and how is it prevented?**
A high-priority thread waits on a lock held by a low-priority thread that a medium-priority thread has preempted, so the high thread is blocked indefinitely. Priority inheritance fixes it by temporarily raising the holder to the highest waiter's priority so it can finish and release; priority ceiling protocols are the alternative.

## Resources

- [The Little Book of Semaphores (Allen Downey)](https://greenteapress.com/wp/semaphores/) — free; works through every classic synchronization problem (producer-consumer, readers-writers, dining philosophers) using only semaphores. The best way to build intuition.
- [OSTEP — Locks & Condition Variables chapters](https://pages.cs.wisc.edu/~remzi/OSTEP/) — chapters 28-30 explain futexes, spin-vs-block, and why `while`-on-wait is mandatory, from first principles.
- [Java Concurrency in Practice, ch. 2-3, 13-14 (Goetz)](https://jcip.net/) — the definitive treatment of intrinsic locks, explicit `Lock`/`Condition`, and building blocking state-dependent classes correctly.
- [The Mars Pathfinder priority-inversion story (Mike Jones / Glenn Reeves)](http://www.cs.cornell.edu/courses/cs614/1999sp/papers/pathfinder.html) — the real incident report; the canonical interview anecdote for priority inversion.
- [cppreference: std::mutex, std::condition_variable, std::counting_semaphore](https://en.cppreference.com/w/cpp/thread) — precise semantics and the RAII `lock_guard`/`scoped_lock` idioms that prevent whole classes of bugs.
- [Go sync package documentation](https://pkg.go.dev/sync) — shows the idiomatic minimal surface (`Mutex`, `RWMutex`, `Once`, `WaitGroup`) and the deliberate steering toward channels over `Cond`.
