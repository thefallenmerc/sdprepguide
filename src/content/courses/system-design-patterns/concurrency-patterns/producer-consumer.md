---
title: "Producer-Consumer"
description: "The bounded buffer up close: mutex plus two condition variables, poison-pill shutdown, batching, and why it is the mental model for every message queue."
order: 3
status: complete
chapterType: pattern
difficulty: intermediate
tags: [producer-consumer, bounded-buffer, blocking-queue, backpressure, graceful-shutdown]
companies: [Amazon, Flipkart, Goldman-Sachs, Confluent, Stripe]
---

## What & Why

Producer-consumer is the pattern where one set of threads (producers) generates
work and another set (consumers) processes it, with a **bounded buffer** sitting
between them as the only shared state. Producers never call consumers directly;
they enqueue an item and move on. Consumers never poll producers; they dequeue
an item and process it. The buffer is the entire contract.

The reason this pattern is worth memorizing — and the reason it is the single
most-asked "implement this live" concurrency question — is that it solves three
problems at once with one data structure:

- **Decoupling.** Producers and consumers evolve, scale, and fail independently.
  A slow consumer does not block a fast producer's *code path*; it only fills
  the buffer.
- **Rate smoothing.** Real workloads are bursty. A producer that emits 1,000
  items in a 50 ms spike and then idles can hand off to a consumer that drains
  at a steady 200/s — the buffer absorbs the burst.
- **Bounded resource use.** Because the buffer has a fixed capacity, a producer
  that is *permanently* faster than the consumer cannot grow memory without
  limit. When the buffer is full, the producer **blocks** (or is rejected).
  That blocking is [backpressure](/courses/system-design-patterns/load-balancing-and-traffic/backpressure-and-load-shedding/)
  in its purest, in-process form.

```mermaid
flowchart LR
  P1[Producer 1] --> Q
  P2[Producer 2] --> Q
  P3[Producer 3] --> Q
  Q["Bounded buffer (capacity N)"] --> C1[Consumer 1]
  Q --> C2[Consumer 2]
  Q --> C3[Consumer 3]
```

> **Interview tip:** State the invariant before you write code: "the buffer
> holds between 0 and N items; producers block when full, consumers block when
> empty." Every bug in this problem is a violation of that one sentence.

## How It Works

The classic in-process implementation uses a mutex to protect the buffer and
**two condition variables** to park threads that cannot make progress. (If you
are shaky on these primitives, see
[locks, mutexes, semaphores & monitors](/courses/system-design-patterns/concurrency-patterns/locks-mutexes-semaphores-and-monitors/).)

- `mutex` — guards the queue and its count so only one thread mutates at a time.
- `notFull` — producers wait on this when the buffer is full; a consumer signals
  it after removing an item.
- `notEmpty` — consumers wait on this when the buffer is empty; a producer
  signals it after adding an item.

```text
put(item):
  lock(mutex)
  while (count == capacity):        # WHILE, never IF
      wait(notFull, mutex)
  enqueue(item); count++
  signal(notEmpty)
  unlock(mutex)

take():
  lock(mutex)
  while (count == 0):               # WHILE, never IF
      wait(notEmpty, mutex)
  item = dequeue(); count--
  signal(notFull)
  unlock(mutex)
  return item
```

Two details separate a correct answer from a buggy one:

1. **`while`, not `if`.** A thread woken from `wait` must **re-check** the
   predicate. Two facts force this: *spurious wakeups* (the OS may wake a waiter
   with no signal) and, more importantly, the **wake-loser race** — with
   multiple consumers, thread A is signaled, but thread B grabs the mutex first
   and empties the buffer; A must see `count == 0` again and go back to sleep.
   Using `if` here is the canonical "lost wakeup / woke into an invalid state"
   bug interviewers hunt for.

2. **Signal the *right* condition.** Producers signal `notEmpty`; consumers
   signal `notFull`. Signal the wrong one and you get a slow-motion deadlock:
   everyone eventually parks and no one wakes them.

### Two conditions vs one

You *can* use a single condition variable and `broadcast` (wake everyone) on
every change. It is correct but wasteful: a `put` wakes other blocked producers
who immediately re-sleep — the **thundering herd** on a condition variable. Two
targeted conditions wake only the class of thread that can actually proceed.

### The semaphore formulation

The same pattern falls out of three semaphores, which many find cleaner because
the counting is implicit:

```text
empty = Semaphore(capacity)   # free slots
full  = Semaphore(0)          # filled slots
mutex = Semaphore(1)          # mutual exclusion

put(item):  empty.acquire(); mutex.acquire(); enqueue(item); mutex.release(); full.release()
take():     full.acquire();  mutex.acquire(); item=dequeue(); mutex.release(); empty.release(); return item
```

> **Pitfall:** Order matters. Acquire the *counting* semaphore (`empty`/`full`)
> **before** `mutex`. Reverse them and a producer can hold `mutex` while
> blocked on a full `empty` — no consumer can ever acquire `mutex` to make room.
> That is a textbook deadlock; being able to explain the ordering is the point
> of the question.

### Language-native forms

In practice you never hand-roll this. You reach for the platform's blocking
queue, which *is* a production-hardened producer-consumer buffer:

| Language / runtime | Primitive | Backpressure when full |
| --- | --- | --- |
| Java | `ArrayBlockingQueue`, `LinkedBlockingQueue` | `put()` blocks; `offer(t, timeout)` fails |
| Go | buffered channel `make(chan T, n)` | send blocks on full channel |
| Python | `queue.Queue(maxsize=n)` | `put()` blocks; `put_nowait` raises `Full` |
| C++ | none in std; build on `std::condition_variable` | your choice |
| Rust | `crossbeam::channel::bounded(n)` / `tokio::sync::mpsc` | send `.await`s / blocks |

## Variations & Alternatives

**Multiple producers and consumers.** The code above already handles N:M — the
mutex serializes access and `while` loops handle the wake races. The only new
concern is *fairness*, covered below.

**Batching consumers.** A consumer that drains items one at a time pays
per-item overhead (a DB round-trip, a network call). Have it dequeue *up to* K
items (or wait a bounded linger time) and process them as a batch. This is
exactly how Kafka consumers, log shippers, and bulk-insert pipelines work — the
buffer plus a batch-size/linger knob. It trades a little latency for large
throughput gains.

**Priority buffers.** Replace the FIFO queue with a priority queue when some
items must jump the line (e.g., control messages ahead of data). You lose FIFO
fairness and risk starving low-priority items — bound that with aging.

**Ring buffers (LMAX Disruptor).** For extreme throughput, the
[Disruptor](https://lmax-exchange.github.io/disruptor/) replaces the
lock-and-condition queue with a pre-allocated **ring buffer** and sequence
counters coordinated by atomic operations and memory barriers — no locks, no
per-item allocation, mechanical-sympathy-friendly cache behavior. It hits tens
of millions of ops/sec on a single thread's worth of coordination. It shines
when the topology is fixed (single or few producers) and GC/allocation pressure
matters. See [lock-free programming & atomics](/courses/system-design-patterns/concurrency-patterns/lock-free-programming-and-atomics/)
for why the Disruptor avoids locks.

**Unbounded queues — the trap.** An unbounded queue (`LinkedBlockingQueue` with
no capacity, an unbuffered-then-grown list) makes `put` *never block*. That
feels convenient and is a latent outage: if producers outpace consumers even
slightly, forever, the queue grows until the process OOMs. You have not removed
backpressure — you have deferred it to the OOM killer. **Always bound the
buffer** and decide explicitly what happens when it fills.

## Where It Shows Up in Interviews

- **"Implement a bounded blocking queue."** Asked verbatim at Amazon, Goldman
  Sachs, and countless others. Interviewers watch for `while`-guards, correct
  signaling, and lock-acquisition order.
- **Hidden inside bigger questions.** A [thread pool](/courses/system-design-patterns/concurrency-patterns/thread-pools-and-work-stealing/)
  *is* producers (task submitters) feeding a bounded queue drained by consumers
  (workers). A rate limiter, a log pipeline, and a metrics aggregator all have a
  producer-consumer core.
- **Distributed framing.** The in-process bounded buffer is the mental model for
  a real [message queue](/courses/system-design-patterns/messaging-and-eda/queues-vs-streams/):
  the queue is the buffer, `put`/`take` become `publish`/`consume`, "buffer
  full" becomes broker back-pressure or disk-based retention, and a crashed
  consumer becomes a [dead-letter queue](/courses/system-design-patterns/messaging-and-eda/dead-letter-queues-and-poison-pills/)
  concern. When you can say "this is producer-consumer with the buffer moved to
  Kafka," you have connected LLD to HLD — exactly what staff interviews reward.

## Trade-offs & Failure Modes

**Buffer sizing** is the central tuning knob:

| Buffer size | Effect |
| --- | --- |
| Too small | Producers block constantly; throughput throttled; latency spikes on bursts the buffer can't absorb |
| Too large | Hides consumer lag (you can't *see* you're falling behind), inflates end-to-end latency, and eats memory |
| Right-sized | Absorbs expected burst size; small enough that a persistent backlog surfaces as backpressure quickly |

Rule of thumb: size the buffer to your **expected burst**, not your worst-case
volume, and treat "buffer frequently near full" as a scaling signal, not
something to fix by enlarging the buffer.

**Failure modes to name:**

- **Lost wakeup** — `if` instead of `while` around `wait`; a thread proceeds
  into an empty or full buffer.
- **Wrong-condition signal** — producers signal `notFull`; the system quietly
  wedges.
- **Lock-order deadlock** — acquiring `mutex` before the counting semaphore.
- **Consumer exception poisoning the pool** — an unhandled exception kills a
  consumer thread; over time all consumers die and the buffer fills silently.
  Wrap consumer work in try/catch, log/route the failed item, keep the thread
  alive.

### Graceful shutdown

Stopping cleanly is where most candidates freeze. You must drain in-flight work
without dropping items or hanging forever. Two standard techniques:

- **Poison pill.** Enqueue a sentinel item that means "stop." Each consumer that
  dequeues a pill re-enqueues one for its siblings (or you enqueue exactly one
  per consumer) and exits. Because the pill travels *through the buffer*, all
  items enqueued before it are processed first — a natural drain.
- **Flag + drain.** Set an atomic `shutdown` flag, stop accepting new items, and
  let consumers loop until the buffer is empty *and* the flag is set. Use
  `poll(timeout)` so a consumer parked on an empty buffer wakes to re-check the
  flag instead of blocking forever.

```mermaid
sequenceDiagram
  participant Prod as Producer
  participant Buf as Bounded Buffer
  participant Con as Consumers
  Prod->>Buf: enqueue items...
  Prod->>Buf: enqueue POISON x N
  Con->>Buf: take() -> real item -> process
  Con->>Buf: take() -> POISON -> exit
  Note over Con: each consumer drains, then stops
```

> **Deep dive:** With multiple consumers and a single poison pill, only one
> consumer stops. Either enqueue one pill per consumer, or have the consumer
> that receives a pill re-broadcast it before exiting. Getting this right — "how
> do you stop *all* consumers?" — is a common follow-up.

## Interview Follow-up Questions

**Q: Why `while` and not `if` around the wait?**
A: Two reasons: spurious wakeups (the OS may return from `wait` with no signal),
and the wake-loser race — with multiple consumers, a signaled thread can lose
the mutex to another that empties the buffer, so the woken thread must re-verify
the predicate. `if` lets it proceed into an invalid state.

**Q: How do you shut down without losing in-flight items?**
A: Stop accepting new work, then drain. Use a poison pill (one per consumer, or
re-broadcast on receipt) that flows through the buffer so prior items process
first, or an atomic shutdown flag with `poll(timeout)` so parked consumers wake
and exit once the buffer is empty.

**Q: Producers are permanently faster than consumers. What happens?**
A: The buffer fills and producers block on `put` — that is backpressure. If the
buffer were unbounded, memory grows until OOM. The real fix is upstream: shed
load, scale consumers, or reject with a clear signal. Enlarging the buffer only
delays the failure.

**Q: How do you ensure fairness among producers?**
A: A plain mutex offers no ordering guarantee; a thread can be starved.
Use a fair lock (e.g., Java's `ReentrantLock(true)` or a `fair` semaphore),
which grants in FIFO order — at some throughput cost from reduced batching.

**Q: A consumer throws an exception mid-item. Now what?**
A: Catch it inside the consumer loop so the thread survives; route the failed
item to a retry queue or dead-letter sink and continue. An uncaught exception
kills the consumer thread, and silent consumer attrition eventually stalls the
whole pipeline.

**Q: Can you make it lock-free?**
A: Yes, for constrained topologies. A single-producer/single-consumer ring
buffer needs only two atomic indices and memory fences (the Disruptor
generalizes this). Multi-producer multi-consumer lock-free queues (Michael-Scott
queue) exist but are subtle — ABA problems, memory reclamation. For most
interviews, a lock-based bounded queue is the expected answer; mention lock-free
as the high-throughput escalation.

**Q: How does batching change the design?**
A: Consumers dequeue up to K items or wait a bounded linger time, then process
as a batch — amortizing per-item overhead (DB round-trips, network calls). It
trades a little latency for throughput and mirrors how Kafka consumers and
bulk-insert pipelines actually run.

## Resources

- [The Little Book of Semaphores](https://greenteapress.com/wp/semaphores/) —
  Allen Downey. The producer-consumer and bounded-buffer sections build the
  primitives up from scratch; the definitive free reference for the semaphore
  formulation.
- [Java `ArrayBlockingQueue` source](https://github.com/openjdk/jdk/blob/master/src/java.base/share/classes/java/util/concurrent/ArrayBlockingQueue.java) —
  a production bounded buffer in ~400 lines: one `ReentrantLock`, two
  `Condition`s (`notEmpty`, `notFull`), exactly the pattern above. Read it once.
- [LMAX Disruptor technical paper](https://lmax-exchange.github.io/disruptor/disruptor.html) —
  why they abandoned queues for a ring buffer, and the mechanical-sympathy
  reasoning (cache lines, false sharing, memory barriers) behind the high-perf
  variant.
- [Go channels — "Curious Channels" by Dave Cheney](https://dave.cheney.net/2013/04/30/curious-channels) —
  buffered channels as language-native bounded buffers, including close
  semantics that make graceful shutdown ergonomic.
- [Python `queue` module docs](https://docs.python.org/3/library/queue.html) —
  `Queue(maxsize)`, `task_done()`/`join()` for drain-based shutdown, and the
  blocking vs `_nowait` distinction, all with worked examples.
- [Effective Go — sharing by communicating](https://go.dev/doc/effective_go#concurrency) —
  the "don't communicate by sharing memory; share memory by communicating"
  framing that reinterprets producer-consumer as the default concurrency model.
