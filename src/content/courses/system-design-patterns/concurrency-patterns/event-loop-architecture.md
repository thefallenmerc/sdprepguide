---
title: "Event Loop Architecture"
description: "Single-threaded concurrency: the task/microtask queues, epoll-driven I/O, the never-block rule, and how Node.js, Nginx, Redis, and Netty serve thousands of connections per thread."
order: 7
status: complete
chapterType: pattern
difficulty: intermediate
tags: [event-loop, epoll, reactor, nodejs, microtasks]
companies: [Cloudflare, Netflix, PayPal, Redis, Shopify]
---

## What & Why

An **event loop** is a single thread that services thousands of concurrent connections by never waiting on any one of them. Instead of dedicating a thread (and its multi-megabyte stack) to each client and blocking on `read()`, the loop asks the kernel "which of these ten thousand sockets are ready *right now*?", handles exactly those, and asks again. One thread, one stack, no per-connection memory, no lock contention between connections because there is only one worker touching the data.

This is the answer to the **C10K problem** — Dan Kegel's 1999 observation that a web server wanting to handle 10,000 simultaneous connections cannot afford a thread per connection: 10,000 threads means gigabytes of stack, brutal context-switch overhead, and a scheduler thrashing. The event loop trades the thread-per-connection model for **non-blocking I/O plus readiness notification**, and that trade is why Node.js, Nginx, Redis, and Netty can saturate a NIC from a handful of threads.

The mechanism rests on two OS capabilities:

1. **Non-blocking sockets** — a `read()` on an empty socket returns `EWOULDBLOCK` immediately instead of parking the thread.
2. **Readiness notification** — a syscall (`epoll` on Linux, `kqueue` on BSD/macOS, IOCP on Windows) that lets one thread register N file descriptors and block *once* until any subset becomes ready, then returns just those.

This structure is the **reactor pattern**: demultiplex incoming events and dispatch each to its handler.

## How It Works

### The loop, one tick at a time

Conceptually every iteration ("tick") does four things: poll the kernel for I/O readiness, run the callbacks for ready events, drain the queued work, and repeat. The two queues are the crux and the most common interview trap:

- **Macrotask queue** (aka task queue): I/O callbacks, timers (`setTimeout`), `setInterval`. One macrotask runs per tick.
- **Microtask queue**: promise reactions (`.then`), `queueMicrotask`, `process.nextTick`. The microtask queue is **fully drained after each macrotask, before the loop moves on**.

```mermaid
flowchart TD
    Start([tick begins]) --> Poll[epoll_wait: block until<br/>an fd is ready or timer due]
    Poll --> Ready{ready events?}
    Ready -->|yes| RunCB[run one macrotask:<br/>an I/O or timer callback]
    Ready -->|no, timeout| RunCB
    RunCB --> Drain[drain ALL microtasks<br/>promise .then, nextTick]
    Drain --> More{more microtasks<br/>queued during drain?}
    More -->|yes| Drain
    More -->|no| Start
```

The rule to memorize: **after every single macrotask, the entire microtask queue drains to empty** — and microtasks scheduled *during* the drain also run before the next macrotask. This is why a `.then` callback always beats a `setTimeout(…, 0)` registered at the same moment.

> **Pitfall (the JS gotcha):** `console.log('A'); setTimeout(() => log('B')); Promise.resolve().then(() => log('C')); console.log('D')` prints **A, D, C, B**. `A` and `D` are synchronous; `C` is a microtask that drains before any macrotask; `B` is a timer macrotask that waits for the next tick. Getting this ordering right — and explaining *why* — is a standard front-end/Node screen.

Node's loop has named **phases** (timers → pending callbacks → poll → check (`setImmediate`) → close callbacks), and microtasks drain between *every* phase transition, not just once per full loop. That phase ordering is why `setImmediate` (check phase) and `setTimeout(fn, 0)` (timers phase) can fire in either order depending on where in the loop you schedule them.

### Readiness vs completion: reactor vs proactor

There are two families of async I/O, and staff interviews probe the difference:

| Model | Question the kernel answers | Examples | You do the I/O... |
|---|---|---|---|
| **Reactor** (readiness) | "is this fd *ready* to read/write?" | `epoll`, `kqueue`, `select`/`poll` | yourself, after being told it won't block |
| **Proactor** (completion) | "the I/O you asked for is *done*, here's the data" | `io_uring`, Windows IOCP | the kernel does it, hands you the buffer |

`epoll` is readiness: it wakes you when a socket has bytes, then *you* call `read()`. `io_uring` is completion: you submit "read 4 KB into this buffer," the kernel does the whole thing and posts a completion, eliminating syscall round-trips and copies. `io_uring` is the significant recent shift — it moves Linux toward the proactor model and can dramatically cut syscall overhead at high throughput.

> **Deep dive — edge vs level triggering:** `epoll` offers two notification modes. **Level-triggered** (the default) keeps signalling "ready" as long as data remains — forgiving, you can read part of it. **Edge-triggered** signals *once* on the transition to ready; you must drain the socket to `EWOULDBLOCK` in that handler or you'll never be told again. Edge triggering means fewer wakeups (better for very high fan-out) but demands you loop until drained. Nginx uses edge-triggered epoll for exactly this efficiency.

### The cardinal rule: never block the loop

Because one thread serves everyone, **any callback that runs long stalls every connection** — head-of-line blocking at the process level. A synchronous `JSON.parse` of a 50 MB body, a `bcrypt` round, a tight CPU loop, or a synchronous file read holds the loop, and every other client's latency inflates by that duration. A single 200 ms CPU task on the loop adds 200 ms to the p99 of *all* concurrent requests.

The mitigations:

- **Offload CPU work** to a worker-thread pool (`worker_threads` in Node, a thread pool feeding the loop results) so the loop only orchestrates.
- **Chunk** large synchronous work and yield between chunks (`setImmediate`) so the loop can interleave other callbacks.
- **Measure loop lag** — sample the delay between a scheduled timer and its actual firing; rising lag means the loop is saturated. This is the standard production alarm (`perf_hooks.monitorEventLoopDelay`).

This is the same law as the "don't block the executor" rule in [Futures, Promises & Async/Await](/courses/system-design-patterns/concurrency-patterns/futures-promises-and-async-await/) — cooperative scheduling only works if every task yields promptly.

### Backpressure in streams

When a fast producer feeds a slow consumer over the loop — reading a file faster than the socket drains to the client — unbounded buffering blows up memory. **Backpressure** is the feedback signal: `writable.write()` returns `false` when its buffer is full; a well-behaved producer *pauses* until the `drain` event, then resumes. Node's `pipe()` and `pipeline()` wire this automatically. Ignoring backpressure is a top cause of memory-blowup incidents in streaming services. This is the streaming cousin of the [Producer-Consumer](/courses/system-design-patterns/concurrency-patterns/producer-consumer/) bounded-buffer pattern.

### Scaling past one core

One loop uses one core. Real deployments run **one loop per core** and shard connections across them:

- **Nginx**: a master process spawns N worker processes (one per core), each with its own event loop, all accepting on the same listening socket via `SO_REUSEPORT` so the kernel load-balances new connections across workers.
- **Node.js**: the `cluster` module (or a process manager) forks one worker per core sharing the listen socket; each worker runs an independent loop.
- **Redis**: classically single-threaded for command execution (the data structures need no locks because one thread owns them), with **Redis 6+ I/O threads** offloading only socket read/write and parsing while the command execution stays single-threaded.
- **Netty**: a *boss* event-loop group accepts connections and hands each to a *worker* group of loops (typically 2× cores), each worker owning a fixed set of channels.

## Variations & Alternatives

| Dimension | Event loop (reactor) | Thread-per-request |
|---|---|---|
| Concurrency unit | callback / task on one thread | one OS (or virtual) thread per request |
| Memory per connection | ~KBs (a closure + buffer) | ~MBs (thread stack) or ~KBs (virtual thread) |
| Blocking call cost | **stalls all connections** | stalls only that request |
| Code style | callbacks / async-await, coloring | straight-line blocking code |
| Multicore | explicit sharding (N loops) | free (scheduler spreads threads) |
| Debugging | async stack traces, harder | linear stack traces, easier |
| Best for | high-fan-out I/O-bound work | CPU-mixed workloads, simpler code |

The modern alternative is **virtual threads / green threads** (Go goroutines, Java Loom): keep the blocking-style code, but the runtime multiplexes millions of cheap user-mode threads onto a small pool of carriers, parking them on blocking I/O — effectively an event loop hidden under a blocking API, dodging both function coloring and the multi-MB stack. See [Threads, Processes & Coroutines](/courses/system-design-patterns/concurrency-patterns/threads-processes-and-coroutines/).

## Where It Shows Up in Interviews

- **"How does Node handle 10,000 connections on one thread?"** — non-blocking I/O + epoll readiness + the loop; contrast with thread-per-connection and C10K.
- **"Why is Redis single-threaded and still so fast?"** — no lock contention, everything in memory, work is O(1)/O(log n) so no single command hogs the thread; the bottleneck is network/memory bandwidth, not CPU parallelism.
- **Debugging p99 spikes**: "our Node service tail latency jumps under load" → a synchronous CPU or large-parse call blocking the loop; the fix is offload/chunk.
- Designing the socket layer of realtime systems like [WhatsApp](/courses/system-design/messaging-and-realtime/design-whatsapp/) or a [collaborative editor](/courses/system-design/messaging-and-realtime/design-a-collaborative-editor/), where each node holds hundreds of thousands of persistent connections on event loops.

## Trade-offs & Failure Modes

> **Interview tip:** State the core trade-off crisply: the event loop buys massive I/O concurrency at near-zero per-connection memory, but it is *fragile to any blocking work* and needs explicit sharding to use multiple cores. Thread-per-request is the mirror image — robust to a slow request, trivially multicore, but expensive per connection.

- **Head-of-line blocking**: one long callback delays every pending connection.
- **Single point of failure per loop**: an unhandled exception can crash the process and drop every connection it served — hence process managers that restart workers and graceful-shutdown draining.
- **Multicore requires effort**: you must run N loops and shard; a naive single-loop deployment leaves cores idle.
- **Fairness**: a connection sending a firehose of small requests can starve others unless you rate-limit or yield.
- **Harder debugging**: causal chains span callbacks, so stack traces don't tell the whole story without async-context tracing.

## Interview Follow-up Questions

**1. How do you detect that the event loop is overloaded?** Measure **event-loop lag** — schedule a timer for T ms and record how much later than T it actually fires; sustained lag (tens of ms) means callbacks are running long and starving the poll phase. Node exposes `perf_hooks.monitorEventLoopDelay`; alert on the p99.

**2. A request needs a 500 ms CPU computation. What do you do?** Get it off the loop: hand it to a worker-thread pool (`worker_threads`) or a separate CPU service and `await` the result, so the loop keeps servicing I/O. If it must stay in-process, chunk it and yield with `setImmediate` between chunks so other callbacks interleave.

**3. Edge-triggered vs level-triggered epoll — when does it bite you?** Level-triggered re-signals while data remains, so a partial read is safe. Edge-triggered signals only on the ready-transition; if you don't drain the socket to `EWOULDBLOCK` in the handler, you never get another notification and the connection hangs. Edge triggering reduces wakeups at extreme fan-out but requires drain-in-a-loop discipline.

**4. How does `io_uring` change the event-loop model?** It shifts Linux from readiness (reactor) to completion (proactor): you submit I/O operations to a shared ring and the kernel performs them and posts completions, eliminating per-operation syscalls and reducing copies. The loop drains a completion queue instead of a readiness list, cutting syscall overhead dramatically at high throughput.

**5. Explain the microtask vs macrotask ordering.** Each tick runs one macrotask (timer/I/O callback), then drains the *entire* microtask queue (promise reactions, `nextTick`) before the next macrotask — including microtasks queued during the drain. So promise callbacks always run before the next timer, and a `nextTick` recursion can starve the loop.

**6. When does thread-per-request beat the event loop?** When the workload is CPU-heavy or mixed (the loop's weakness), when code simplicity and linear stack traces matter, or when using virtual threads that make thread-per-request cheap again — you get free multicore scaling and no blocking-call footgun.

**7. Why can Redis stay single-threaded and Nginx cannot?** Redis command execution is in-memory and per-command cheap, so one thread saturates memory bandwidth before CPU — and single-threading removes all locking. Nginx terminates TLS and proxies real network/CPU work per connection, so it needs one loop per core (worker processes) to use the whole machine.

## Resources

- **["The C10K Problem" — Dan Kegel](http://www.kegel.com/c10k.html)** — the founding document; lays out why thread-per-connection fails and enumerates the non-blocking I/O strategies that led to modern loops.
- **[Node.js — "The Node.js Event Loop" official guide](https://nodejs.org/en/learn/asynchronous-work/event-loop-timers-and-nexttick)** — authoritative phase-by-phase walkthrough, including `nextTick` vs `setImmediate`.
- **["In the Loop" — Jake Archibald (JSConf)](https://www.youtube.com/watch?v=cCOL7MC4Pl0)** — the clearest visual explanation of task vs microtask ordering; settles the A/D/C/B question for good.
- **["Redis is single-threaded" — Redis FAQ / antirez](https://redis.io/docs/latest/develop/reference/faq/)** — why a single thread is fast enough and where Redis 6 I/O threads help.
- **["An Introduction to the io_uring Asynchronous I/O Framework" — LWN / Kernel docs](https://lwn.net/Articles/810414/)** — the completion-model shift and why it beats epoll on syscall overhead.
- **[Netty — Reactor / EventLoopGroup docs](https://netty.io/wiki/user-guide-for-4.x.html)** — the boss/worker multi-loop architecture that backs high-throughput JVM servers.
