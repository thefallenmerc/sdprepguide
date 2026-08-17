---
title: "Thread Pools & Work Stealing"
description: "Why pools exist, sizing with Little's Law, per-worker deques and work stealing, saturation policies, and the blocking-task-in-a-CPU-pool trap."
order: 5
status: complete
chapterType: pattern
difficulty: intermediate
tags: [thread-pool, work-stealing, executor, fork-join, pool-sizing]
companies: [Amazon, Netflix, LinkedIn, PhonePe, Uber]
---

## What & Why

Spawning a thread per unit of work looks natural and is a trap. A thread is not
free: on the JVM each carries roughly a **1 MB stack** by default, plus kernel
scheduler bookkeeping, and creating and destroying one costs on the order of
tens of microseconds. Under load — a burst of 50,000 requests — thread-per-task
means 50,000 threads, ~50 GB of stack reservations, and a scheduler thrashing
between them via context switches. The machine doesn't do 50,000 things faster;
it collapses. This is the **unbounded-thread failure mode**: the system's
response to overload is to consume more memory and more scheduling overhead
until it dies, exactly when you needed it to shed load gracefully.

A **thread pool** fixes both problems at once. It creates a fixed set of worker
threads once and **reuses** them across many tasks, amortizing creation cost to
near zero. More importantly, it **bounds concurrency**: no matter how much work
arrives, at most _N_ tasks run at a time and the rest wait in a queue. That
bound is what turns a load spike from a crash into a controlled backlog.

```mermaid
flowchart LR
  P["Producers<br/>(request handlers)"] -->|submit| Q[["Task Queue"]]
  Q --> W1["Worker 1"]
  Q --> W2["Worker 2"]
  Q --> W3["Worker N"]
  W1 --> D["done"]
  W2 --> D
  W3 --> D
```

The pool decouples **task submission** from **task execution**. Producers hand
work to a queue; a fixed crew of workers pulls from it. This is the
[producer-consumer](/courses/system-design-patterns/concurrency-patterns/producer-consumer/)
pattern with the consumer count as your concurrency dial.

> **Interview tip:** Frame the pool's value as _two_ things, not one:
> "amortizes thread creation" is the obvious half; "bounds concurrency so
> overload degrades instead of exploding" is the half that gets you to senior.

## How It Works

### Anatomy of an executor

A production pool (Java's `ThreadPoolExecutor` is the reference model) has a few
knobs, and their _interaction_ is where interviews live:

| Parameter | What it controls |
|-----------|------------------|
| **core pool size** | Threads kept alive even when idle. |
| **max pool size** | Ceiling on threads when the queue is full. |
| **work queue** | Where tasks wait; its type changes everything (below). |
| **keep-alive** | How long non-core idle threads survive before teardown. |
| **rejection policy** | What happens when queue _and_ max threads are saturated. |

The subtle rule: a `ThreadPoolExecutor` prefers **queueing over new threads**. It
adds threads up to core size, then **fills the queue**, then adds threads up to
max, and only when both are full does it **reject**. So with an unbounded queue,
max pool size is dead code — the queue never fills, threads never grow past core,
and tasks pile up invisibly.

### Sizing the pool

The right size depends entirely on whether tasks are **CPU-bound** or
**IO-bound**.

- **CPU-bound** work (hashing, compression, computation) keeps a core busy the
  whole time. More threads than cores just adds context-switch overhead. Size ≈
  **number of cores** (or cores + 1 to cover the occasional page fault).

- **IO-bound** work (calling a database, an HTTP service, disk) spends most of
  its time _waiting_, holding a thread but not a core. You want enough threads
  that while some wait, others keep the cores busy. **Brian Goetz's formula**
  (from _Java Concurrency in Practice_), which is just **Little's Law** applied to
  a pool:

  ```
  threads = cores × targetUtilization × (1 + waitTime / computeTime)
  ```

**Worked example.** An 8-core box handles requests that spend **90 ms waiting**
on a downstream service and **10 ms computing**, and you target ~100%
utilization:

```
threads = 8 × 1.0 × (1 + 90/10)
        = 8 × (1 + 9)
        = 80 threads
```

Eighty threads to keep 8 cores busy — because at any instant ~90% of them are
parked on IO. Change the downstream to 40 ms wait / 10 ms compute and you need
`8 × (1 + 4) = 40`. The formula makes the intuition quantitative: **the more a
task waits, the more threads you need to hide that wait.** (This is the same
Little's Law reasoning behind connection-pool sizing.)

> **Deep dive:** The formula assumes the downstream can absorb the concurrency.
> Sizing your pool to 80 in-flight calls means you're offering 80 concurrent
> requests to that dependency — coordinate the number with its capacity, or your
> well-sized pool becomes a load generator that tips the dependency over.

### Task queue design: one queue vs many deques

The simplest pool uses a **single shared queue** that every worker pulls from.
It's easy and perfectly balanced, but every worker contends on the same
head/tail under a lock. At a few workers that's fine; at dozens of cores the
queue's lock becomes the bottleneck — workers spend their time fighting over the
queue instead of running tasks.

The scalable design gives **each worker its own double-ended queue (deque)**. A
worker pushes and pops its own tasks from **one end** with no contention at all
(it's the only one touching that end). This is great for cache locality and
throughput — until one worker's deque empties while others are backed up. That
imbalance is what **work stealing** solves.

### Work stealing

When a worker's own deque runs dry, instead of idling it becomes a thief: it
picks another worker and **steals a task from the _opposite_ end** of that
worker's deque.

```mermaid
flowchart LR
  subgraph W1["Worker 1 (busy)"]
    direction TB
    A1["push/pop<br/>LIFO end"] --- B1["steal end"]
  end
  subgraph W2["Worker 2 (idle)"]
    direction TB
    A2["push/pop<br/>LIFO end"] --- B2["steal end"]
  end
  B1 -->|"steal from tail"| W2
```

The **LIFO-local / FIFO-steal** split is a deliberate, clever choice:

- The owner works its deque **LIFO** — it pushes and pops the _newest_ task.
  Recently-created tasks are hot in cache and, in divide-and-conquer workloads,
  are the smallest sub-tasks, so the owner finishes quickly.
- Thieves steal from the **opposite (oldest) end**. The oldest task is the
  _largest_ unsplit chunk of work, so one steal transfers a big batch and steals
  are rare — minimizing contention between owner and thief (they touch different
  ends) and maximizing the work moved per steal.

This is the engine inside **Java's `ForkJoinPool`** (and `parallelStream`), the
**Go runtime scheduler** (each P has a local run queue; idle Ps steal halves of
others' queues), and **Rust's Tokio** multi-threaded runtime. Different
languages, same deque-per-worker + steal-from-the-other-end design.

## Variations & Alternatives

- **Bounded queue + rejection (backpressure).** A pool with a bounded queue that
  rejects when full is the cleanest way to apply
  [backpressure](/courses/system-design-patterns/load-balancing-and-traffic/backpressure-and-load-shedding/):
  the pool says "no" instead of buffering unboundedly, and the caller sheds or
  slows. `CallerRunsPolicy` is a particularly elegant variant — the submitting
  thread runs the task itself, which naturally throttles producers because they
  can't submit again while executing.
- **Separate pools per workload class.** Don't share one pool between your
  latency-critical request path and a batch/report job. A slow batch task can
  occupy every thread and starve requests. Dedicating pools is the
  [bulkhead pattern](/courses/system-design-patterns/resilience-and-reliability/bulkhead-pattern/):
  a failure or slowdown in one class can't sink the others.
- **Scheduled pools** run tasks on a delay or interval.
- **Virtual threads / green threads.** JVM virtual threads (Project Loom), Go
  goroutines, and coroutines make threads so cheap that thread-per-request is
  viable again _for IO-bound work_, blunting the need to size IO pools carefully.
  You still want bounded pools (or semaphores) for CPU-bound work and for
  bounding load on downstreams — see
  [Threads, Processes & Coroutines](/courses/system-design-patterns/concurrency-patterns/threads-processes-and-coroutines/).

| Queue / pool design | Balance | Contention | Best for |
|---------------------|---------|-----------|----------|
| Single shared queue | Perfect | High at scale | Few workers, simple pools |
| Per-worker deques + stealing | Self-balancing | Low | Many cores, uneven task sizes |
| Bounded queue + reject | N/A | — | Applying backpressure |
| Separate pools per class | — | — | Isolation / bulkheading |

## Where It Shows Up in Interviews

- **"Implement a thread pool."** A staple machine-coding question: a fixed set of
  worker threads looping on a blocking queue, plus `submit`, graceful
  `shutdown`, and (bonus) a rejection policy. Get the producer-consumer bones
  right and handle shutdown cleanly.
- **Sizing with real numbers.** "This endpoint calls a service that takes 200 ms;
  we have 16 cores. How big is the pool?" — apply Goetz's formula out loud.
- **Incident narratives.** "Our latency spiked and the box OOMed" → unbounded
  queue swallowing a backlog. "We added `CallerRunsPolicy` and it stabilized" →
  backpressure. Be ready to reason both directions.
- **Fork-join / parallelism.** "How does `parallelStream` / the Go scheduler
  spread work?" → per-worker deques with LIFO-local, FIFO-steal.

## Trade-offs & Failure Modes

- **Unbounded queue = hidden latency and OOM.** The default `Executors.newFixedThreadPool`
  uses an unbounded `LinkedBlockingQueue`. Under sustained overload the queue
  grows without limit: memory climbs toward OOM, and queued tasks accumulate
  latency (a task might wait seconds before a worker sees it) with **no
  backpressure signal** to the caller. Prefer an explicitly **bounded** queue so
  saturation surfaces as visible rejections, not silent latency and death.
- **Bounded queue = rejections you must handle.** The flip side: you now get
  `RejectedExecutionException` and must choose a policy (`Abort`, `CallerRuns`,
  `DiscardOldest`, or a custom shed-to-fallback). That's a feature — it's the
  system telling you it's overloaded.
- **Fairness vs throughput.** Work stealing and LIFO-local execution optimize
  throughput and cache locality but not fairness — a task can sit at the bottom
  of a deque while newer tasks jump ahead. For latency-sensitive tasks that need
  FIFO fairness, a shared FIFO queue (or a separate pool) is the safer default.
- **Thread-local leakage on reuse.** Because threads are reused, anything left in
  a `ThreadLocal` (a security context, a tenant id, a transaction) bleeds into
  the next task on that thread. Always clear thread-locals in a `finally`.

### The blocking-task-in-a-CPU-pool pitfall

The most dangerous mistake is running **blocking IO on a pool sized for CPU
work** — especially a `ForkJoinPool` (which defaults to _cores − 1_ threads, and
is the common pool behind `parallelStream`). If those few threads block on
network or disk, the pool has **no spare threads** to make progress, and
crucially there's nothing to steal — a stolen task is just as blocked. A handful
of slow calls freezes the entire pool. Two related traps: **pool self-deadlock**,
where tasks in a pool submit sub-tasks to the _same_ pool and then block waiting
for them, exhausting all threads with no one left to run the sub-tasks; and
starvation of the request pool by a shared batch job.

> **Pitfall:** Never put a blocking call — a JDBC query, an HTTP client, a
> `future.get()` — inside a task running on `ForkJoinPool.commonPool()` or any
> CPU-sized pool. Use a separate, generously sized IO pool (or virtual threads,
> or async non-blocking IO). "It worked in dev" because dev had no contention;
> prod, with all cores blocked on a slow dependency, hangs.

## Interview Follow-up Questions

1. **"Size a pool for a mixed workload — some tasks are CPU-heavy, some call a
   slow API."** Split it. Run CPU tasks on a pool sized ≈ cores and IO tasks on a
   separate pool sized by Goetz's formula for their wait/compute ratio. One pool
   sized for both is wrong for both and lets one class starve the other — this is
   a bulkheading answer.

2. **"Which rejection policy for a payment endpoint?"** Not `Abort` silently and
   not `DiscardOldest` (you'd drop payments). Prefer `CallerRuns` to apply
   backpressure and slow intake, or a custom policy that returns a clear
   "try again" (HTTP 429/503) so the client retries with backoff. Never silently
   drop a payment.

3. **"Why LIFO for a worker's own tasks but FIFO when stealing?"** Local LIFO
   keeps the freshest, cache-hot (and in divide-and-conquer, smallest) tasks with
   the owner. Stealing from the far end grabs the oldest, largest chunk — so one
   steal moves a lot of work, steals are rare, and thief and owner touch
   different ends of the deque, avoiding contention.

4. **"How do you detect pool starvation in production?"** Watch active-thread
   count pinned at max, a growing/full queue, rising queue-wait time, and
   climbing rejection counts. Thread dumps showing all workers `BLOCKED` on the
   same downstream (or on `future.get()`) confirm blocking-in-a-CPU-pool or
   self-deadlock. Alarm on queue depth and rejection rate.

5. **"Your pool deadlocks even though each task is simple — how?"** Tasks in the
   pool submit sub-tasks to the _same_ pool and block waiting for them. When
   every thread is a blocked parent, no thread is free to run the children.
   Fix: use a separate pool for sub-tasks, use `ForkJoinPool` (designed for this
   with `join` compensating threads), or restructure to not block.

6. **"Single global queue vs per-worker deques — when does the difference
   matter?"** At low worker counts, a shared queue is simpler and its contention
   is negligible. As you scale to many cores, the shared queue's head/tail lock
   becomes the bottleneck; per-worker deques remove that contention and
   self-balance via stealing. It's a throughput-at-scale vs simplicity call.

7. **"When do virtual threads make IO pool sizing irrelevant?"** For IO-bound
   work, virtual threads/goroutines are cheap enough to spin one per request and
   block freely — the runtime multiplexes them onto few OS threads, so you don't
   hand-tune an IO pool. You still bound CPU-bound work and still bound
   concurrency toward fragile downstreams (via a semaphore), so pools don't fully
   disappear.

8. **"A `parallelStream` in your web handler made unrelated requests slow — why?"**
   `parallelStream` uses the shared `ForkJoinPool.commonPool()`. A big or
   blocking stream monopolizes that JVM-wide pool, starving every other
   `parallelStream` and any code sharing it. Use a dedicated `ForkJoinPool` for
   that work, or don't parallelize IO with it.

## Resources

- **[Java Concurrency in Practice — Ch. 8 ("Applying Thread Pools")](https://jcip.net/)** — the canonical treatment of executor tuning, the sizing formula, and the deadlock/starvation traps. If you read one thing, read this.
- **[Doug Lea — "A Java Fork/Join Framework" (2000)](https://gee.cs.oswego.edu/dl/papers/fj.pdf)** — the original paper behind `ForkJoinPool`; explains the per-worker deque and the LIFO-local/FIFO-steal design from the source.
- **[The Go Scheduler ("Scheduling in Go", Ardan Labs)](https://www.ardanlabs.com/blog/2018/08/scheduling-in-go-part2-go-scheduler.html)** — how Go's G-M-P model uses local run queues and work stealing; the clearest walkthrough of stealing in a real runtime.
- **[Tokio internals — "Making the Tokio scheduler 10x faster"](https://tokio.rs/blog/2019-10-scheduler)** — a production write-up of a work-stealing scheduler's design and the concrete performance wins; excellent for "how does this look in the real world?"
- **[Netflix Hystrix — thread-pool isolation (wiki)](https://github.com/Netflix/Hystrix/wiki/How-it-Works#isolation)** — the classic case for separate pools per dependency (bulkheading) with real incident motivation.
- **[Brian Goetz — "Java theory and practice: Thread pools and work queues"](https://web.archive.org/web/20210124195319/https://www.ibm.com/developerworks/library/j-jtp0730/)** — a short, focused piece on queue choice and the unbounded-queue trap.
