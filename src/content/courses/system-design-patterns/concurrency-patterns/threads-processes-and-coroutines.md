---
title: "Threads, Processes & Coroutines"
description: "The three units of concurrency compared: address-space isolation, context-switch cost, and the M:N scheduling models behind goroutines, virtual threads, and async/await."
order: 1
status: complete
chapterType: pattern
difficulty: beginner
tags: [threads, processes, coroutines, goroutines, virtual-threads]
companies: [Google, Uber, Cloudflare, Zerodha, Netflix]
---

## What & Why

Every concurrent system is built from one of three units of execution, and the entire cost structure of your architecture is decided the moment you pick one. A **process** is an isolated address space with its own memory, file descriptors, and page tables. A **thread** is a schedulable flow of execution that shares its process's address space with sibling threads. A **coroutine** (or fiber, or virtual thread) is a function whose execution can be suspended and resumed at explicit points, multiplexed onto a thread by a user-space scheduler rather than the kernel.

The reason this matters is a cost ladder that spans four orders of magnitude:

| Unit | Creation cost | Memory footprint | Switch cost | Scheduled by | Isolation |
|------|--------------|------------------|-------------|--------------|-----------|
| Process | ~1 ms (fork + COW) | Full address space, page tables | ~5-15 µs (TLB flush) | Kernel | Full (separate memory) |
| OS thread | ~10-100 µs | 512 KB - 8 MB stack (default 1-2 MB) | ~1-5 µs | Kernel | None (shared memory) |
| Coroutine / virtual thread | ~0.1-1 µs | ~few KB (grows on demand) | ~10-100 ns | User-space runtime | None (shared memory) |

A process fork costs roughly a thousand times more than spawning a coroutine and consumes a thousand times more memory. That single fact — process fork ≫ thread ≈ MBs of stack ≫ coroutine ≈ KBs — drives every decision above it: how many concurrent connections you can hold, whether you reach for an event loop or a thread-per-request model, and which language you pick for a given workload.

> **Interview tip:** When asked "what's the difference between a process and a thread," don't just say "threads share memory." Lead with the consequence: threads share memory so communication is a pointer dereference but a bug in one thread can corrupt another; processes are isolated so a crash is contained but every message must be serialized across an IPC boundary. Interviewers want the trade-off, not the definition.

## How It Works

### Context switches: what actually gets saved

A context switch is the mechanism that lets more execution units exist than you have CPU cores. When the kernel switches threads, it saves the current thread's register file (general-purpose registers, program counter, stack pointer) and restores the next thread's. If the next thread belongs to a different process, the kernel also swaps page tables, which invalidates the **TLB** (the cache that maps virtual to physical addresses) — this is why a process switch is markedly more expensive than a thread switch within the same process.

The register save/restore is only the visible cost. The hidden cost is **cache pollution**: the incoming thread's working set isn't in L1/L2, so it runs cold for thousands of cycles after the switch. This is why a benchmark counting "switches per second" understates the real penalty — the ~1-5 µs figure is the direct cost; the indirect cost of cold caches can be several times larger. Every syscall that blocks (a read from a socket, a `mutex` wait) is a potential context switch, which is exactly why blocking-heavy workloads suffer under a naive thread-per-request model.

### The M:N scheduling model

OS threads are a **1:1** model — one user-level thread maps to one kernel thread, and the kernel schedules everything. Coroutines use an **M:N** model — M user-space tasks are multiplexed onto N kernel threads (the "carriers"). A user-space scheduler in the language runtime decides which task runs on which carrier, and switching between tasks never enters the kernel.

```mermaid
flowchart TB
  subgraph User["User space (M:N runtime)"]
    G1[Task 1]
    G2[Task 2]
    G3[Task 3]
    G4[Task 4]
    G5[Task 5]
    G6[Task 6]
  end
  subgraph Kernel["Kernel-scheduled carriers (N = GOMAXPROCS)"]
    C1[OS thread 1]
    C2[OS thread 2]
  end
  G1 --> C1
  G2 --> C1
  G3 --> C1
  G4 --> C2
  G5 --> C2
  G6 --> C2
  C1 --> CPU1[Core 1]
  C2 --> CPU2[Core 2]
```

Concrete implementations of this same idea:

- **Go goroutines** run on a pool of OS threads sized by `GOMAXPROCS` (defaults to core count). The Go scheduler uses a GMP model — Goroutines assigned to logical Processors that each hold a run queue and are executed by machine threads (M). When a goroutine makes a blocking syscall, the runtime detaches the carrier so other goroutines keep running, and it uses **work stealing** across per-P run queues to balance load.
- **Java virtual threads (Project Loom, JEP 444)** are stackful coroutines that "mount" onto platform-thread carriers. When a virtual thread hits a blocking operation (a socket read, a `synchronized`-free lock), it **unmounts** — its continuation is parked on the heap and the carrier is freed to run another virtual thread. To the programmer it looks like plain blocking code; underneath it's cooperative.
- **Kotlin coroutines** are stackless: `suspend` functions are compiled into state machines, and a `Dispatcher` decides which thread pool resumes them.

### The memory model

"Shared memory" is more subtle than it sounds. Two threads on two cores each have their own caches, and a write by one is not automatically visible to the other. The language's **memory model** defines the rules: Java's happens-before relationships (established by `volatile`, `synchronized`, and `java.util.concurrent`), Go's happens-before via channels and the `sync` package, and C++'s `std::memory_order` acquire/release semantics all exist to tell the compiler and CPU when a write in one thread must become visible to a read in another. This is the foundation the next chapters build on — see [locks, mutexes, semaphores & monitors](/courses/system-design-patterns/concurrency-patterns/locks-mutexes-semaphores-and-monitors/) for the primitives and [lock-free programming & atomics](/courses/system-design-patterns/concurrency-patterns/lock-free-programming-and-atomics/) for working directly with the memory model.

## Variations & Alternatives

### The two coroutine families

Cooperative scheduling comes in two flavors, and the distinction is a favorite interview probe:

- **Stackless (async/await)**: The compiler transforms a function into a state machine. There is no separate stack; the "stack frame" is a heap-allocated object holding the saved state at each suspension point. This is how Python `asyncio`, JavaScript `async`/`await`, Rust `async`, and Kotlin coroutines work. Cheap, but the async-ness is **viral** — an `async` function can only be awaited from another `async` function, which is Bob Nystrom's "What Color Is Your Function?" problem: red (async) and blue (sync) functions don't compose freely.
- **Stackful (fibers / virtual threads)**: Each coroutine gets a real, growable stack. It can suspend from anywhere — deep inside a call chain, inside a library that knows nothing about coroutines — without special syntax. Go goroutines and Java virtual threads are stackful. This is why Loom code looks identical to blocking code: there's no function coloring.

| | Stackless (async/await) | Stackful (goroutines, virtual threads) |
|---|---|---|
| Suspension point | Explicit `await` only | Anywhere (any blocking call) |
| Memory per task | Minimal (just saved state) | Small growable stack (~KB) |
| Function coloring | Yes — async is viral | No — same code as sync |
| Examples | Python, JS, Rust, C#, Kotlin | Go, Java (Loom), Lua |

The [futures, promises & async/await](/courses/system-design-patterns/concurrency-patterns/futures-promises-and-async-await/) chapter goes deep on the stackless model, and [event-loop architecture](/courses/system-design-patterns/concurrency-patterns/event-loop-architecture/) covers the runtime that drives it.

### Process-based parallelism

Sometimes you deliberately choose processes. **Python's multiprocessing** exists because CPython's Global Interpreter Lock (GIL) serializes bytecode execution — only one thread runs Python at a time — so CPU-bound Python parallelism requires separate processes each with their own interpreter and GIL. **Chrome's process-per-tab** model chooses isolation over cheapness: a renderer crash or a memory-corruption exploit is contained to one process. The cost is IPC serialization overhead, but the fault and security isolation is worth it.

## Where It Shows Up in Interviews

- **"You need to handle 10,000 concurrent connections — threads or event loop?"** This is the C10k problem (Dan Kegel, 1999). A thread-per-connection model at 10k connections means ~10k × 1 MB = 10 GB of stack alone, plus scheduler thrashing. The classic answer was an event loop (nginx, Node). The modern answer: virtual threads or goroutines give you the simple blocking programming model *and* the scalability, pushing us toward C10M.
- **"Explain what a goroutine actually is."** A concurrency-round opener. The strong answer names the M:N scheduler, the GMP model, growable stacks starting at ~2 KB, and cooperative-plus-preemptive scheduling (Go added async preemption in 1.14).
- **"Why is Python slow at CPU-bound parallelism?"** The GIL. Follow-up: how do you work around it (multiprocessing, C extensions that release the GIL, or the no-GIL builds landing in 3.13+).

## Trade-offs & Failure Modes

Choosing the wrong unit is a common production failure:

- **CPU-bound work → threads/processes across cores.** Coroutines give you *concurrency* (many tasks in flight) but not *parallelism* beyond your carrier count. A CPU-bound goroutine hogs its carrier; you need real threads on real cores, ideally sized to `numCores`.
- **IO-bound work → async / virtual threads.** Here the tasks spend their lives waiting on the network or disk. Blocking OS threads waste MBs of stack sitting idle; coroutines let you hold hundreds of thousands of waiting tasks cheaply.

> **Pitfall:** The single biggest coroutine failure mode is **blocking the carrier**. One CPU-bound loop or one blocking syscall that the runtime doesn't intercept (a native call, a `synchronized` block that pins a Loom virtual thread, a blocking file read on Node's event loop) stalls every task sharing that carrier. In Java virtual threads this is called **pinning**; in Node it's "blocking the event loop." Symptom: latency spikes across unrelated requests with low CPU usage.

> **Deep dive:** Sizing thread pools. For CPU-bound work, pool size ≈ number of cores (more just adds context-switch overhead). For IO-bound work on *platform* threads, Little's Law gives the answer: pool size ≈ target throughput × average latency. If each request blocks for 100 ms on a downstream call and you want 1,000 req/s, you need ~100 concurrent threads. Virtual threads sidestep the sizing problem entirely — you spawn one per task and let the runtime multiplex — but the downstream connection pool and semaphores then become your real concurrency limit. See [thread pools & work-stealing](/courses/system-design-patterns/concurrency-patterns/thread-pools-and-work-stealing/).

Two more cousins worth naming: **structured concurrency** (Java's `StructuredTaskScope`, Kotlin's `coroutineScope`, Go's `errgroup`) ties task lifetimes to a lexical scope so you can't leak or orphan tasks — a child task can't outlive its parent, and cancellation and errors propagate down the tree. It's the modern answer to "how do I not leak goroutines." And **cooperative vs preemptive scheduling**: pure cooperative schedulers can be starved by a task that never yields, which is why Go added preemption and why classic event loops warn against long synchronous work.

## Interview Follow-up Questions

**Q: Virtual threads vs async/await — if both give you cheap concurrency, why does Java prefer Loom over adding async/await?**
Loom keeps the synchronous, blocking programming model that all existing Java code and libraries already use — no function coloring, no rewriting `InputStream` into async variants, and stack traces stay meaningful. Async/await forces a viral `async` keyword through the call graph and splits the ecosystem into sync and async versions of every library.

**Q: What is pinning in virtual threads and how do you avoid it?**
A virtual thread pins its carrier when it can't unmount — historically inside a `synchronized` block or a native (JNI) call. While pinned, the carrier can't run other virtual threads, defeating the point. The fix is to replace `synchronized` with `java.util.concurrent.locks.ReentrantLock` around blocking operations (and recent JDKs have largely eliminated the `synchronized` pinning case).

**Q: What does the GIL actually protect, and why not just remove it?**
It protects CPython's internal state (reference counts, interned objects) from concurrent mutation, making the interpreter simple and single-threaded C extensions safe. Removing it (PEP 703, the free-threaded builds) requires fine-grained locking or atomic refcounts, which historically slowed single-threaded code — the ecosystem cost, not a technical impossibility, kept it around.

**Q: How would you size a thread pool for a service that calls three downstream APIs per request?**
Measure the total blocking time per request and apply Little's Law: concurrency = throughput × latency. If each request blocks ~150 ms total and you target 500 req/s, you need ~75 in-flight threads; round up for headroom and cap it to protect the downstreams. Better: use virtual threads and let a bounded connection pool / semaphore be the real limit.

**Q: Why is a context switch between threads cheaper than between processes?**
Same-process threads share page tables, so the kernel doesn't swap address spaces or flush the TLB — it only saves and restores registers. A process switch additionally reloads page tables and invalidates the TLB, so memory accesses run cold until the TLB refills.

**Q: You have a CPU-bound task and reach for goroutines — what goes wrong?**
Goroutines give concurrency, not extra parallelism. With `GOMAXPROCS` carriers, only that many CPU-bound goroutines run at once; the rest wait. Spawning 10,000 of them just adds scheduling overhead. You want a worker pool sized to core count, feeding results back over a channel.

**Q: When would you still choose separate processes in 2025?**
For fault or security isolation (a crash or exploit must not touch other work — browsers, database connection proxies), for hard memory limits per unit of work, or to escape a runtime-wide lock like the GIL for CPU-bound parallelism.

## Resources

- [Operating Systems: Three Easy Pieces — Concurrency chapters](https://pages.cs.wisc.edu/~remzi/OSTEP/) — the free, canonical treatment of threads, the API, and why context switches cost what they do. Read chapters 26-27 first.
- [The Go scheduler design doc (Dmitry Vyukov)](https://golang.org/s/go11sched) — the GMP model straight from the source; explains work stealing and why goroutines are cheap.
- [JEP 444: Virtual Threads](https://openjdk.org/jeps/444) — the definitive spec for Loom, including mounting/unmounting and the pinning caveats.
- ["What Color Is Your Function?" (Bob Nystrom)](https://journal.stuffwithstuff.com/2015/02/01/what-color-is-your-function/) — the clearest argument for why stackful coroutines beat async/await ergonomically.
- [The C10k problem (Dan Kegel)](http://www.kegel.com/c10k.html) — the historical framing that started the event-loop-vs-threads debate; still the best way to explain why the question matters.
- [Java Concurrency in Practice, ch. 8 (Goetz)](https://jcip.net/) — the definitive guide to thread-pool sizing and applying Little's Law in practice.
