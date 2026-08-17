---
title: "Readers-Writers"
description: "Shared reads, exclusive writes: reader- vs writer- vs fair-preference, the starvation trade-offs, upgrade hazards, and the copy-on-write / RCU escapes."
order: 4
status: complete
chapterType: pattern
difficulty: intermediate
tags: [readers-writers, rw-lock, starvation, fairness, rcu, copy-on-write]
companies: [Microsoft, Oracle, Databricks, Sprinklr, Cloudflare]
---

## What & Why

The readers-writers problem governs concurrent access to shared state where
**reads vastly outnumber writes**. The rule set is simple:

- Any number of **readers** may hold the resource *simultaneously* — reads don't
  conflict with each other.
- A **writer** needs **exclusive** access — no other writer, and no readers,
  while it mutates.

A plain mutex would be correct but wasteful: it serializes reads that could
safely run in parallel. A **read-write lock (RW lock)** relaxes that by letting
readers share, and it is the concurrency primitive behind in-memory caches,
config stores, routing tables, and the intuition for database MVCC.

The genuinely interesting part — and the whole reason interviewers like this
problem — is not the mechanics but the **policy**: when readers and writers both
want in, *who waits?* The three classical variants differ only in that answer,
and each starves someone.

> **Interview tip:** The moment you propose an RW lock, say out loud: "this only
> pays off if reads dominate *and* the critical section is non-trivial —
> otherwise a plain mutex is faster." That single sentence signals you know RW
> locks are not a free upgrade.

## How It Works

The core state is tiny: a **reader count**, a **writer flag**, and a mutex
guarding both (plus condition variables to park waiters). A reader increments
the count on entry and decrements on exit; the last reader out signals waiting
writers. A writer waits until the count is zero and no writer holds the lock.

```mermaid
flowchart TD
  R[Reader arrives] --> C{Writer active or waiting?}
  C -- no --> RC[readers++ , read , readers--]
  C -- yes --> RW[wait]
  W[Writer arrives] --> D{readers==0 and no writer?}
  D -- yes --> WC[write exclusively]
  D -- no --> WW[wait]
  RC --> S1[last reader signals writers]
  WC --> S2[writer signals readers/writers]
```

### The three variants and who starves

The policy question is: while readers hold the lock and a writer is waiting,
should **newly arriving readers** join the ongoing read party or queue behind
the writer?

| Variant | Policy | Who starves |
| --- | --- | --- |
| **Reader-preference** (1st problem) | New readers always join if any reader is active | **Writers starve** — under continuous read traffic the reader count never hits zero |
| **Writer-preference** (2nd problem) | Once a writer is waiting, new readers block behind it | **Readers starve** — a stream of writers keeps readers out |
| **Fair / FIFO** (3rd problem) | Requests served in arrival order via a turnstile | Nobody starves; slightly lower read throughput |

**Reader-preference** maximizes read throughput and is the naive
"increment a counter" implementation — but it is a production hazard: a busy
cache with constant reads can block a config update *forever*.

**Writer-preference** guarantees writers get in promptly (good when writes carry
fresh, important data) at the risk of stalling readers during write bursts.

**Fair** uses a FIFO turnstile (e.g., a fair semaphore or a ticket lock) so a
waiting writer lets the readers ahead of it finish, then goes, then the readers
that arrived *after* it proceed. This is what most production RW locks default
toward, because unbounded starvation of either side is an outage waiting to
happen.

> **Pitfall:** The naive reader-preference sketch — "readers++ under a mutex,
> first reader grabs the write lock, last reader releases it" — is the version
> that *starves writers*. If the interviewer asks "which variant did you just
> implement and who starves?", the answer is: reader-preference, writers starve.
> Being able to name that is the trap they set.

### Implementation sketch (reader-preference, with semaphores)

```text
readCount = 0
rcMutex   = Semaphore(1)   # guards readCount
wLock     = Semaphore(1)   # exclusive write / first-reader gate

reader():
  rcMutex.acquire()
  readCount++
  if readCount == 1: wLock.acquire()   # first reader locks out writers
  rcMutex.release()
  ...read...
  rcMutex.acquire()
  readCount--
  if readCount == 0: wLock.release()   # last reader lets writers in
  rcMutex.release()

writer():
  wLock.acquire()
  ...write...
  wLock.release()
```

To make it **writer-preference**, add a writer-count + a gate that blocks new
readers whenever a writer is queued. To make it **fair**, put a single FIFO
turnstile semaphore in front that every arrival must pass through, so ordering
is preserved.

### Language-native locks and upgrade/downgrade

Real platforms hand you these:

| Runtime | Primitive | Notes |
| --- | --- | --- |
| Java | `ReentrantReadWriteLock` | Writer-preference-ish; fair mode optional; supports **downgrade** |
| Java | `StampedLock` | Adds **optimistic reads** (no lock, validate a stamp) — big win for read-heavy |
| C++ | `std::shared_mutex` | `lock_shared()` for readers, `lock()` for writers |
| Go | `sync.RWMutex` | `RLock`/`Lock`; writer-preference to avoid writer starvation |
| Rust | `std::sync::RwLock` / `parking_lot::RwLock` | `parking_lot` is faster, configurable fairness |

**Downgrade** (write lock → read lock without releasing) is generally safe and
supported: you hold exclusivity, then relax to shared while still holding.
**Upgrade** (read lock → write lock) is the hazard — see below.

## Variations & Alternatives

Often the best answer to "which RW variant?" is "don't use an RW lock at all."
These sidestep the reader-writer conflict entirely:

- **Copy-on-write (COW).** Readers read the current immutable snapshot with *no
  lock*. A writer builds a **new** copy with its change and atomically swaps a
  pointer/reference. Readers never block and never see a torn state. Perfect for
  read-mostly config and routing tables (Java's `CopyOnWriteArrayList`). Cost:
  every write copies the whole structure, so it's for *rare* writes.
- **RCU (Read-Copy-Update).** The kernel's answer: readers run in a lock-free
  critical section with essentially zero overhead; writers publish a new version
  and defer freeing the old one until a **grace period** proves no reader still
  references it. Readers *never block writers and never block each other*. This
  is how the Linux kernel scales read-mostly structures (dcache, routing) across
  hundreds of cores.
- **Immutable snapshots / persistent data structures.** Hand each reader an
  immutable version; writers produce a new version via structural sharing. No
  locks on the read path.
- **Seqlocks (sequence locks).** Writers bump an odd/even sequence counter
  around the write; readers read the counter before and after and **retry** if
  it changed or was odd. Extremely cheap reads, but readers can be forced to
  retry under write pressure, and the protected data must be safely re-readable.
- **MVCC (databases).** The industrial-scale answer: instead of blocking, keep
  **multiple versions** of each row keyed by transaction timestamp. Readers see
  a consistent snapshot; writers create new versions. Readers and writers almost
  never block each other — readers-writers "solved" by versioning rather than
  mutual exclusion. This connects to
  [optimistic vs pessimistic locking](/courses/system-design-patterns/concurrency-patterns/optimistic-vs-pessimistic-locking/).

| Approach | Reader cost | Writer cost | Best when |
| --- | --- | --- | --- |
| RW lock | Cheap-ish (shared lock) | Exclusive, may starve | Non-trivial critical section, moderate writes |
| Copy-on-write | Zero (read snapshot) | Full copy per write | Reads ≫ writes, small-ish structure |
| RCU | ~Zero | Publish + grace period | Read-mostly, many cores, kernel-grade |
| Seqlock | Cheap, may retry | Cheap | Tiny data, rare writes |
| MVCC | Snapshot read | Version + GC | Databases, transactional stores |

## Where It Shows Up in Interviews

- **"Implement a read-write lock."** A direct LLD/machine-coding ask. They watch
  for the reader count under a mutex, correct first-reader/last-reader gating,
  and whether you *notice* you built the writer-starving variant.
- **Cache with periodic refresh.** "Many threads read a hot in-memory cache; a
  background job refreshes it every minute." The instinct is an RW lock — but
  the stronger answer is copy-on-write: readers stay lock-free, the refresher
  swaps the map atomically. Naming that trade-off is a differentiator. (Related:
  [caching strategies](/courses/system-design-patterns/caching-and-cdn/caching-strategies/).)
- **The starvation follow-up.** "Which side starves in your implementation, and
  how would you fix it?" — the interviewer is checking you understand policy, not
  just mechanics.
- **Config store / feature-flag service.** Read on every request, written rarely
  by an admin — the canonical read-mostly shape.

## Trade-offs & Failure Modes

**RW locks are not free.** They carry more state than a mutex (reader count,
writer flag, two condition queues), so each acquire/release does more work. That
overhead only pays off when:

1. Reads genuinely dominate (say, 10:1 or more), **and**
2. The critical section is long enough that the *parallelism* among readers
   outweighs the lock's extra bookkeeping.

If writes are frequent, or the critical section is a few instructions, a plain
mutex is *faster* — less overhead, no reader-count contention. Reaching for an
RW lock reflexively is a common over-engineering tell.

**Cacheline ping-pong.** The shared reader count is written by *every* reader on
entry and exit. Under high read concurrency, that single cacheline bounces
between cores (cache coherence traffic), and reads that were supposed to be
"parallel and cheap" serialize on the counter. This is why RCU and per-CPU
counters exist. See [lock-free programming & atomics](/courses/system-design-patterns/concurrency-patterns/lock-free-programming-and-atomics/).

**Upgrade deadlock.** If two threads each hold a **read** lock and each tries to
**upgrade** to a write lock, both wait for the other to drop its read lock —
classic [deadlock](/courses/system-design-patterns/concurrency-patterns/deadlocks/).
This is why Java's `ReentrantReadWriteLock` **forbids upgrade** (it deadlocks or
throws) but **allows downgrade**. Safe upgrade requires releasing the read lock
first and re-checking state after acquiring the write lock — you must handle the
window where another writer sneaks in.

> **Deep dive:** `StampedLock`'s optimistic read avoids the reader-count write
> entirely: you take a `stamp`, read the fields, then `validate(stamp)`. If no
> writer intervened, you paid *zero* synchronization on the read path. If
> validation fails, you fall back to a real read lock and retry. It is a lock in
> name only for the happy path — closer to a seqlock — and it is the answer to
> "how do you make the read path cheaper than a shared lock?"

## Interview Follow-up Questions

**Q: In your implementation, who starves, and why?**
A: The simple "readers++ under a mutex, first reader takes the write gate"
version is reader-preference: while any reader is active new readers join, so
under steady read traffic the count never reaches zero and **writers starve**.
Fix it with writer-preference (block new readers once a writer waits) or a FIFO
turnstile for fairness.

**Q: Implement the fair variant.**
A: Put a single FIFO turnstile semaphore in front that every reader and writer
must pass through before touching the reader-count logic. A waiting writer
therefore sits behind readers that arrived earlier and ahead of readers that
arrive later — arrival order is preserved and neither side starves unboundedly.

**Q: When does a plain mutex beat an RW lock?**
A: When writes are frequent or the critical section is tiny. The RW lock's extra
state and the reader-count cacheline contention then cost more than the
parallelism among readers buys you. RW locks win only on read-heavy workloads
with non-trivial critical sections.

**Q: What is the upgrade deadlock and how do you avoid it?**
A: Two readers each holding a read lock and each trying to upgrade to write both
block on the other. Avoid it by disallowing upgrade (release the read lock, then
acquire the write lock and re-validate state) — which is exactly why
`ReentrantReadWriteLock` permits downgrade but not upgrade.

**Q: Explain RCU intuitively.**
A: Readers run lock-free with near-zero cost. A writer copies the item, modifies
the copy, and atomically publishes it as the new version; the old version is
freed only after a **grace period** during which every pre-existing reader has
finished, guaranteeing no one still references it. Readers never block writers or
each other — ideal for read-mostly data on many cores.

**Q: How does StampedLock's optimistic read work?**
A: You obtain a stamp, read the fields *without* acquiring a lock, then call
`validate(stamp)`. If no writer took the lock in between, the read is valid and
cost you no synchronization; otherwise you retry, optionally falling back to a
real read lock. It trades occasional retries for a near-free happy path.

**Q: For a hot cache refreshed every minute, RW lock or something else?**
A: Prefer copy-on-write: readers read an immutable snapshot with no lock; the
refresher builds a new map and swaps the reference atomically. Writes are rare
and reads are constant, so paying a full copy per refresh to keep the read path
lock-free is the right trade — better than serializing millions of reads through
an RW lock's shared gate.

**Q: Can you build a distributed read-write lock?**
A: Yes but weigh it carefully. A coordination service (ZooKeeper, etcd, Redis
Redlock) can grant shared/exclusive leases, but you inherit network latency,
lease-expiry/fencing concerns, and split-brain risk. Often a versioned/optimistic
approach (compare-and-set on a version number, i.e., MVCC-style) scales better
than a distributed pessimistic RW lock.

## Resources

- [Concurrent Control with "Readers" and "Writers" — Courtois, Heymans, Parnas (1971)](https://dl.acm.org/doi/10.1145/362759.362813) —
  the original paper that names the first and second problems; read it for the
  precise framing of the starvation trade-off.
- [The Little Book of Semaphores — Readers-Writers chapter](https://greenteapress.com/wp/semaphores/) —
  builds all three variants (reader-preference, writer-preference, no-starve)
  from semaphores step by step; the clearest walk-through of the turnstile.
- [Java `StampedLock` API docs](https://docs.oracle.com/en/java/javase/17/docs/api/java.base/java/util/concurrent/locks/StampedLock.html) —
  optimistic reads, the read/write/downgrade methods, and the explicit warning
  that it is not reentrant and upgrade is manual; the reference for the modern
  approach.
- [What is RCU, Fundamentally? — LWN series (McKenney)](https://lwn.net/Articles/262464/) —
  the definitive introduction to read-copy-update: publish/subscribe,
  grace periods, and why readers pay almost nothing. Staff-level context for
  read-mostly scaling.
- [`ReentrantReadWriteLock` API docs](https://docs.oracle.com/en/java/javase/17/docs/api/java.base/java/util/concurrent/locks/ReentrantReadWriteLock.html) —
  documents fairness policy, the supported **downgrade** and forbidden
  **upgrade**, and lock-acquisition ordering; a concrete production RW lock.
- [Copy-on-write — `CopyOnWriteArrayList` docs](https://docs.oracle.com/en/java/javase/17/docs/api/java.base/java/util/concurrent/CopyOnWriteArrayList.html) —
  the canonical read-lock-free, write-copies collection, with the trade-offs
  spelled out for read-mostly workloads.
