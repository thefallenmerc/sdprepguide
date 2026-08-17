---
title: "Lock-Free Programming & Atomics"
description: "CAS, the progress hierarchy, the ABA problem, memory ordering, and when non-blocking data structures actually pay off."
order: 11
status: complete
chapterType: pattern
difficulty: advanced
tags: [lock-free, cas, atomics, memory-model, aba-problem]
companies: [Nvidia, Jane-Street, Tower-Research, Google, Cloudflare]
---

## What & Why

A lock protects a critical section by making everyone else *stop* while one thread works.
Lock-free programming does the opposite: threads never block each other, and the system as a
whole always makes progress even if any individual thread is paused, descheduled, or killed
mid-operation. Correctness comes not from mutual exclusion but from *atomic* hardware
primitives — chiefly compare-and-swap — plus careful reasoning about the order memory
operations become visible across cores.

Why bother, when a mutex is simpler? Three reasons that matter at senior level:

- **No deadlock, ever.** With no locks held, there is no lock-ordering hazard and no deadlock
  by construction.
- **No priority inversion or convoying.** A thread holding a mutex that gets descheduled
  stalls everyone waiting on it (a "lock convoy"); in a real-time system a low-priority lock
  holder can block a high-priority thread (priority inversion). Lock-free code has neither: a
  paused thread never holds up the others.
- **Predictable tail latency.** Because progress doesn't depend on any one thread being
  scheduled, worst-case latency is bounded. This is why lock-free structures dominate
  high-frequency trading, kernel internals, and runtime schedulers.

The price is steep: correctness is *extremely* hard, bugs surface only under load on specific
hardware, and safe memory reclamation is a research-grade problem. The honest framing for an
interview is that lock-free is a specialized tool for hot, contended paths where a lock's
blocking behavior is unacceptable — not a general-purpose upgrade over locks.

> **Interview tip:** Lead with *why*, not *how*. "I'd reach for lock-free only on a proven hot
> path where blocking hurts tail latency — otherwise a lock is simpler, easier to prove
> correct, and frequently just as fast." That framing signals you understand the trade-off,
> which is what they're actually probing.

## How It Works

### Compare-and-swap: the universal primitive

Almost all lock-free code is built on **compare-and-swap (CAS)**, a single atomic
instruction (`lock cmpxchg` on x86, `LL/SC` on ARM/RISC-V). CAS does three things
indivisibly: read a memory location, compare it to an expected value, and — only if they
match — write a new value. It returns whether it succeeded.

```
CAS(address, expected, new):
    atomically:
        if *address == expected:
            *address = new
            return true
        else:
            return false
```

Herlihy proved CAS is *universal*: it can implement any other concurrent object in a
wait-free manner. That is why it, not the mutex, is the foundation. The idiom is the **CAS
retry loop**: read the current value, compute the new value from it, then CAS; if CAS fails
(someone else changed it first), loop and try again with the fresh value.

An atomic increment, hand-built from CAS:

```
increment(counter):
    loop:
        old = load(counter)          # read current
        new = old + 1                # compute
        if CAS(counter, old, new):   # publish, only if unchanged
            return new               # won
        # else someone raced us — retry with the new current value
```

Every iteration either succeeds or means *another thread made progress* — which is exactly
the lock-free guarantee: the system advances even though this particular thread had to retry.

### The progress hierarchy

Not all non-blocking is equal. There is a strict hierarchy of progress guarantees:

| Guarantee | Definition | Progress promise | Cost |
| --- | --- | --- | --- |
| **Wait-free** | Every thread finishes in a bounded number of its own steps | *All* threads make progress; no starvation | Hardest to build, most overhead |
| **Lock-free** | At least one thread always makes progress system-wide | System advances; an individual thread may starve | The common target (CAS loops) |
| **Obstruction-free** | A thread makes progress if it runs alone (no contention) | Only in isolation; live contention can stall all | Weakest; needs a contention manager |
| **Blocking (locks)** | A stalled holder halts waiters | None if the holder is descheduled | Simplest to write |

A CAS retry loop is lock-free but *not* wait-free: an unlucky thread can lose the CAS race
forever while others keep winning (starvation), even though the system as a whole never
stalls. Wait-free structures add helping schemes so no thread can be starved, at real
complexity and overhead cost. Most production "lock-free" code targets lock-free, not
wait-free.

### A lock-free stack (Treiber stack)

The Treiber stack is the canonical CAS structure. `push` builds a new node, points it at the
current head, and CASes the head from old to new. If another thread changed the head first,
CAS fails and we retry with the new head.

```
push(stack, value):
    node = new Node(value)
    loop:
        old_head = load(stack.head)
        node.next = old_head
        if CAS(stack.head, old_head, node):   # swing head to our node
            return
        # head moved under us — retry

pop(stack):
    loop:
        old_head = load(stack.head)
        if old_head == null: return EMPTY
        new_head = old_head.next
        if CAS(stack.head, old_head, new_head):
            return old_head.value
        # head moved — retry
```

```mermaid
flowchart LR
    subgraph before["head → A → B → null"]
        H1[head] --> A1[A] --> B1[B] --> N1[null]
    end
    subgraph after["push X: CAS head A→X"]
        H2[head] --> X2[X] --> A2[A] --> B2[B] --> N2[null]
    end
    before -->|"CAS(head, A, X) succeeds"| after
```

The Michael-Scott queue applies the same idea to a FIFO with separate head and tail pointers
and is the basis for `ConcurrentLinkedQueue` in Java and many others. Both are only a dozen
lines — and both hide two vicious problems: the ABA problem and memory ordering.

## Variations & Alternatives

### The ABA problem

CAS checks that a value is *unchanged*, but "same value" is not "never changed." Consider the
Treiber `pop`:

1. Thread 1 reads `head = A`, and `A.next = B`. It is about to `CAS(head, A, B)`.
2. Thread 1 is descheduled.
3. Thread 2 pops A, pops B, then pushes A back. The head is `A` again — but now `A.next`
   points somewhere else (B may have been freed and reused).
4. Thread 1 resumes and runs `CAS(head, A, B)`. **It succeeds** — the head *is* A — but B is
   stale/freed. The stack is now corrupt.

The pointer went A → (something) → A, so the CAS was fooled. Fixes:

- **Tagged pointers / version stamps.** Pack a monotonically increasing counter alongside the
  pointer and CAS both together (a double-width CAS, `cmpxchg16b` on x86). Now the value is
  `(A, 7)` vs `(A, 9)` — the tag differs even when the pointer repeats. This is the same
  version trick used in [optimistic
  locking](/courses/system-design-patterns/concurrency-patterns/optimistic-vs-pessimistic-locking/).
- **Hazard pointers.** Each thread publishes the pointers it is currently using; memory can't
  be reclaimed while any hazard pointer references it, so A can't be freed and reused under
  thread 1.
- **Epoch-based reclamation / RCU.** Defer freeing until all threads have passed a
  quiescent point, guaranteeing no one still holds a reference. This is how the Linux kernel's
  RCU works.

> **Deep dive:** ABA is really a symptom of the deeper hard problem — **safe memory
> reclamation**. In a garbage-collected language (Java, Go, C#), the GC won't reclaim A while
> any thread references it, so ABA-by-reuse mostly evaporates and Treiber stacks are
> comparatively easy. In C/C++/Rust with manual memory management, deciding *when it is safe
> to free* a node another thread might still be reading is the genuinely hard part — hazard
> pointers and epochs exist precisely for this, and getting them wrong is a use-after-free.

### Memory ordering — the part that actually breaks

Even with correct CAS logic, lock-free code fails if you assume operations become visible to
other cores in program order. **They don't.** Compilers reorder instructions, and CPUs
execute and commit memory operations out of order and cache writes per-core. The classic
hazard is a publish handoff:

```
// Thread 1 (producer)          // Thread 2 (consumer)
data = 42;                      while (!ready) {}   // spin
ready = true;                   use(data);          // may read data == 0 (!)
```

Without ordering constraints, thread 2 can observe `ready == true` *before* it sees `data ==
42`, because the two stores in thread 1 can be reordered or propagate to thread 2's core in a
different order. The fix is memory ordering / barriers:

| Ordering | Guarantee | Use |
| --- | --- | --- |
| **Relaxed** | Atomicity only, no ordering | Counters where only the final total matters |
| **Acquire** (loads) | No later op moves before this load | Reading a flag/head before its payload |
| **Release** (stores) | No earlier op moves after this store | Publishing a flag after writing payload |
| **Sequential consistency (seq-cst)** | Single global total order over all seq-cst ops | Default; safest, most expensive |

The fix above: store `ready` with **release** and load it with **acquire**. Release-store
guarantees `data = 42` is visible to any thread that sees `ready == true` via an acquire-load
— this is the **happens-before** relationship. Acquire/release is cheaper than seq-cst
(which needs a full fence and global ordering) and is the workhorse of well-tuned lock-free
code. Getting these annotations wrong produces bugs that appear only on weakly-ordered
hardware (ARM, POWER) and vanish on x86, which is strongly ordered — a debugging nightmare.

Language memory models formalize all of this:

- **C++11** `std::atomic` with `memory_order_{relaxed,acquire,release,seq_cst}` — the most
  explicit model; you choose per operation.
- **Java** — the JMM; `volatile` gives acquire/release semantics on reads/writes,
  `java.util.concurrent.atomic` gives CAS (`AtomicInteger.compareAndSet`), `VarHandle` exposes
  explicit orderings.
- **Go** — `sync/atomic` (sequentially consistent) plus the Go memory model; idiom is to
  prefer channels and let the runtime handle ordering.
- **Rust** — mirrors the C++ model via `std::sync::atomic::Ordering`, with the borrow checker
  preventing data races on non-atomic access.

> **Pitfall:** "`volatile` makes it thread-safe" is wrong in C/C++ — there `volatile` is
> about hardware registers and prevents *compiler* optimization but provides *no* inter-thread
> ordering or atomicity. In Java, `volatile` *does* give ordering (acquire/release) but not
> compound atomicity, so `volatile int x; x++` is still a race. The correct atomic-increment
> tool is `AtomicInteger`/`std::atomic`, not `volatile`.

### False sharing and cache lines

Cores cache memory in **cache lines** (typically 64 bytes). If two hot atomics that different
threads hammer land on the same cache line, every write by one core invalidates the other
core's copy of the whole line, bouncing it back and forth over the coherence protocol. The
atomics are logically independent but *physically* contend — **false sharing** — and
throughput craters. The fix is **padding**: force each hot variable onto its own cache line
(Java's `@Contended`, a `char pad[64]` in C, `crossbeam::CachePadded` in Rust). Striped
counters like Java's `LongAdder` do exactly this: N padded cells, each thread bumps a
different cell, sum on read — trading read cost for near-zero write contention, the
counter-equivalent of sharded rows.

### Alternatives that are usually better

- **Fine-grained locks** — a lock per bucket/shard often gives most of the scalability with a
  fraction of the complexity.
- **RCU (read-copy-update)** — near-zero-cost reads, writers copy-modify-swap-and-defer-free;
  ideal for read-mostly structures (the kernel's routing tables, `dcache`).
- **Single-writer designs** — give one thread exclusive write ownership and let it own the
  data via a queue (the actor / LMAX Disruptor approach). No CAS on the data at all, and often
  faster than contended lock-free because there's no coherence traffic on the hot state.

## Where It Shows Up in Interviews

- **"Implement a lock-free counter / stack."** The CAS retry loop and the Treiber stack are
  the expected answers at HFT (Jane Street, Tower) and infra teams. Bonus points for naming
  the ABA problem *before* being asked.
- **"Why isn't `volatile` enough?"** — asked everywhere Java/C++ is used. The answer is the
  atomicity-vs-ordering distinction above.
- **"This counter is a bottleneck under load — what's wrong?"** — likely false sharing or a
  single hot cache line; answer with padding or striped counters (`LongAdder`).
- **"Walk me through an ABA scenario and fix it."** — the descheduled-pop story plus tagged
  pointers / hazard pointers / epochs.
- **"When would a mutex beat lock-free?"** — the trade-off question; see below.

## Trade-offs & Failure Modes

**Correctness is brutally hard.** Subtle ordering bugs surface only under specific
contention on specific hardware and can pass millions of test runs before failing in
production. Reasoning tools (TLA+, model checkers, `tsan`, `relacy`) exist because human
review is insufficient. Treat every hand-rolled lock-free structure as high-risk.

**CAS contention can be slower than a lock.** On a hot variable, many threads spin the retry
loop, each doing work and throwing it away — a livelock-like retry storm. Under heavy
contention a well-implemented lock (which parks waiters instead of spinning) can *outperform*
a naive CAS loop. Lock-free is a win when contention is moderate or the blocking behavior of
locks is the specific problem — not universally.

**No fairness.** A CAS loop offers no ordering guarantee; a thread can lose repeatedly and
starve while others progress. Lock-free guarantees *system* progress, not *per-thread*
progress. If you need fairness, you need wait-freedom (harder) or a fair lock.

**Memory reclamation is the real boss.** In non-GC languages, freeing memory another thread
might still read is a use-after-free waiting to happen; hazard pointers / epochs / RCU are
mandatory and themselves hard to get right.

> **Interview tip:** The strongest answer to "should we use lock-free here?" is usually
> **"probably not — and here's how I'd decide."** Profile first, confirm the lock is actually
> the bottleneck, try a lock-free structure from a battle-tested library (`java.util.concurrent`,
> Boost.Lockfree, crossbeam, folly) before writing your own, and only hand-roll as a last
> resort on a proven-critical path with the hardware pinned down. "Usually don't hand-roll
> this" is the senior answer, not a cop-out.

## Interview Follow-up Questions

**Q: Walk me through an ABA scenario and how you'd fix it.**
A thread reads head = A, is descheduled; another thread pops A and B then pushes A back, so
head is A again but the structure changed; the first thread's `CAS(head, A, B)` wrongly
succeeds. Fix with a tagged pointer (version-stamp the pointer so `(A,7) != (A,9)`), hazard
pointers (prevent A's reclamation while referenced), or epoch/RCU reclamation.

**Q: Explain acquire vs release on a flag handoff.**
The producer writes the payload then stores the ready-flag with **release** semantics; the
consumer loads the flag with **acquire** semantics before reading the payload. Release
guarantees all prior writes are visible to any thread that observes the flag via acquire —
that's the happens-before edge that makes the payload safe to read. Without them the consumer
can see the flag set but the payload stale.

**Q: When does a mutex outperform CAS?**
Under high contention on a hot variable: a good mutex parks waiters (no CPU spin) while a CAS
loop has every contender burning cycles on retries it throws away. Also when the critical
section is large — CAS only helps for tiny, single-word updates. Profile before assuming
lock-free is faster.

**Q: Why isn't `volatile` (Java) or `volatile` (C++) enough for a thread-safe counter?**
In Java `volatile` gives visibility/ordering but not compound atomicity, so `x++`
(read-modify-write) still races — you need `AtomicInteger.incrementAndGet`. In C++ `volatile`
gives *neither* atomicity nor inter-thread ordering (it's for memory-mapped hardware); you
need `std::atomic`.

**Q: A hot atomic counter isn't scaling with cores. Why?**
Likely false sharing (the counter shares a cache line with another hot variable, bouncing the
line between cores) or single-cache-line contention on the counter itself. Fix with cache-line
padding or a striped counter (`LongAdder`) where each thread updates its own padded cell and
reads sum across cells.

**Q: What's the difference between lock-free and wait-free?**
Lock-free guarantees *some* thread always makes system-wide progress (an individual thread can
starve on repeated CAS failures). Wait-free guarantees *every* thread finishes in a bounded
number of its own steps — no starvation — but needs helping mechanisms and costs more.

**Q: How would you test lock-free code?**
Stress tests with many threads and randomized scheduling, thread sanitizers (`tsan`),
model checkers (`relacy`, CDSChecker), and formal specs (TLA+) for the algorithm. Crucially,
test on weakly-ordered hardware (ARM/POWER), since x86's strong ordering hides missing
acquire/release barriers.

## Resources

- *The Art of Multiprocessor Programming*, Herlihy & Shavit — the standard text; the
  progress hierarchy, universality of CAS, Treiber stack, and Michael-Scott queue all come
  from here with rigor.
- [Preshing on Programming — memory-ordering
  series](https://preshing.com/archives/) (start with "An Introduction to Lock-Free
  Programming" and "Acquire and Release Semantics") — the clearest practical explanation of
  barriers and reordering anywhere.
- [1024cores](https://www.1024cores.net/) by Dmitry Vyukov — deep, practitioner-grade notes
  on lock-free/wait-free algorithms and memory models from the author of Go's race detector
  and `tsan`.
- Michael & Scott, ["Simple, Fast, and Practical Non-Blocking and Blocking Concurrent Queue
  Algorithms"](https://www.cs.rochester.edu/~scott/papers/1996_PODC_queues.pdf) — the queue
  paper behind `ConcurrentLinkedQueue` and countless others; short and readable.
- [cppreference: `std::memory_order`](https://en.cppreference.com/w/cpp/atomic/memory_order)
  — the precise definitions of relaxed/acquire/release/seq-cst you'll actually reference when
  writing atomics.
- [The Java Language Specification, Ch. 17 (Threads and
  Locks)](https://docs.oracle.com/javase/specs/jls/se17/html/jls-17.html) — the JMM, the
  formal happens-before rules, and the real semantics of `volatile`.
