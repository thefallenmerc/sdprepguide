---
title: "Futures, Promises & Async/Await"
description: "Values that arrive later: composition combinators, cooperative scheduling, structured concurrency, and what await actually compiles to."
order: 6
status: complete
chapterType: pattern
difficulty: intermediate
tags: [futures, promises, async-await, composition, structured-concurrency]
companies: [Meta, Twitter, Stripe, Razorpay, Cloudflare]
---

## What & Why

A **future** is a placeholder for a value that does not exist yet. You get the handle immediately; the value shows up later — when the HTTP call returns, the disk read finishes, or the timer fires. The code holding the handle can register interest ("run this when it's ready") and get on with other work instead of parking a thread against the wall.

The vocabulary splits along a read/write seam:

- **Future** — the *read* side. A consumer holds it and asks "are you done? give me the value or the error."
- **Promise** — the *write* side. A producer holds it and eventually calls `resolve(value)` or `reject(error)`, which completes the future the consumer is watching.

In JavaScript the two are fused into one `Promise` object; in Java they are split into `Future` (read) and `CompletableFuture` / `Promise` (write); in Scala/Twitter and Rust the split is explicit. Same shape everywhere: one side produces exactly once, the other side observes.

**Why the abstraction won.** Before futures, asynchronous I/O meant callbacks, and callbacks nest. A request that reads a user, then their orders, then each order's line items, becomes a staircase of closures — the infamous *callback hell* — where error handling is copy-pasted into every level and the control flow is inside-out. Futures make an eventual value a *first-class object you can pass around, store in a list, and combine*. `async/await` then lets you write that combination as if it were straight-line synchronous code while the runtime keeps the non-blocking behaviour underneath. This is the model that made structured concurrent I/O mainstream across JS, C#, Python, Rust, Kotlin, and Swift.

```mermaid
sequenceDiagram
    participant C as Consumer (holds Future)
    participant P as Producer (holds Promise)
    participant IO as I/O / Timer
    C->>P: start async op, get Future
    Note over C: registers .then(cb),<br/>continues other work
    P->>IO: issue non-blocking request
    IO-->>P: readiness / completion
    P->>P: resolve(value) or reject(err)
    P-->>C: future completes → callback scheduled
    Note over C: cb runs with value/error
```

## How It Works

### Composition: the combinators

A single future is boring; the power is combining them. Two families of operations do the work:

| Operator | Meaning | Analogue |
|---|---|---|
| `map` / `then(fn)` | transform the eventual value | `Array.map` for one future |
| `flatMap` / `then(→future)` | chain a *dependent* async step | avoids nesting; flattens `Future<Future<T>>` |
| `all` / `join` | wait for **all** N; fail on first error | fan-out aggregation |
| `race` / `any` | take the **first** to settle | hedged requests, timeouts |
| `allSettled` | wait for all, keep per-item success/failure | partial-result dashboards |
| `recover` / `catch` | handle the error channel | try/catch for the chain |

The distinction between `map` and `flatMap` is the one interviewers probe. `map` applies a plain function to the result. `flatMap` applies a function that *itself returns a future* and flattens the result so you don't end up with a future of a future. `then` in JS is overloaded to do both — it auto-flattens returned thenables, which is why `.then(x => fetch(...))` "just works."

**Fan-out aggregation** is the canonical interview use: call five services concurrently, combine their results, and impose a single timeout on the whole batch.

```javascript
const [profile, orders, prefs] = await Promise.all([
  getProfile(id),          // three requests fire concurrently,
  getOrders(id),           // not one-after-another
  getPreferences(id),
]);
// total latency ≈ slowest of the three, not the sum
```

Wrap that in `Promise.race([Promise.all([...]), timeout(200)])` and the whole aggregation either completes or fails as one unit at 200 ms.

### What `await` actually compiles to

This is the line between people who *use* async and people who *understand* it. `async/await` is **syntactic sugar over a compiler-generated state machine**. The compiler splits your function at every `await` into segments — the code between suspension points — and turns the function into an object with a `state` field and a `resume(value)` method.

```mermaid
flowchart TD
    S0[State 0: run until first await] -->|await A| SUSP1{suspend, register resume}
    SUSP1 -->|A ready| S1[State 1: resume, run to next await]
    S1 -->|await B| SUSP2{suspend, register resume}
    SUSP2 -->|B ready| S2[State 2: run to return]
    S2 --> DONE[complete the outer future]
```

Each `await` is a **suspend/resume point**. When execution hits `await someFuture`, the state machine records where it was, registers itself as the future's completion callback, and *returns control to the scheduler* — the thread is not blocked, it goes off to run other tasks. When the awaited future completes, the scheduler calls `resume(value)`, which jumps back into the middle of your function via the saved state and continues from exactly where it left off. These are **stackless coroutines**: no OS thread stack is parked; the "stack" is a heap-allocated state object.

> **Deep dive:** Rust makes the machinery visible. An `async fn` compiles to a type implementing `Future`, whose `poll(cx)` method returns `Poll::Pending` (not ready — I'll wake you) or `Poll::Ready(value)`. Rust futures are **lazy**: nothing runs until an executor (Tokio, async-std) polls them. JavaScript promises are **eager**: the work starts the moment the promise is constructed. This eager-vs-lazy split explains why `await`ing a Rust future starts it, while awaiting an already-started JS promise just observes it.

### Cooperative scheduling and the cardinal rule

Async runtimes are **cooperative**: a task runs until it voluntarily yields at an `await`, then the scheduler picks the next ready task. There is no preemption inside a single-threaded executor. This gives you the golden rule:

> **Pitfall:** Never make a blocking call inside an async context. `Thread.sleep()`, a synchronous file read, `JSON.parse` on a 50 MB body, or a CPU-bound loop does **not** yield — it holds the executor thread and stalls *every other task* sharing it. The whole point of async is that one thread juggles thousands of tasks; one blocking call freezes all of them. The fix: use the async equivalent (`await sleep()`), or offload CPU/blocking work to a dedicated thread pool (`worker_threads`, `spawn_blocking`, a bounded executor). This is the same "never block the loop" law explored in [Event Loop Architecture](/courses/system-design-patterns/concurrency-patterns/event-loop-architecture/).

### Error propagation and cancellation

Errors travel down the chain on a separate channel. A rejected future short-circuits every downstream `then`/`map` until a `catch`/`recover` handles it — exactly like an exception unwinding a call stack, which is why `try/catch` around `await` works. The failure mode is a **swallowed rejection**: a promise that rejects with no attached handler. Node crashes the process on `unhandledRejection` by default precisely because a silently dropped error is worse than a loud one.

**Cancellation** is where the model gets leaky. A future represents work already in flight; cancelling it means propagating a signal so the producer stops. JS uses `AbortController`/`AbortSignal` threaded into `fetch`; Rust cancels by *dropping* the future (its destructor stops the work); Kotlin coroutines and Java's structured concurrency propagate cancellation through the scope. The gap is that cancellation is cooperative too — a task must reach a suspension point to observe it, so a blocking segment ignores cancellation until it yields.

### Structured concurrency

The modern answer to leaked tasks and orphaned errors is **structured concurrency**: child tasks have a lexically scoped lifetime bound to a parent block (a *nursery* in Trio, `coroutineScope` in Kotlin, `StructuredTaskScope` in Java 21+). The scope does not exit until all children finish, cancellation flows from parent to children automatically, and an error in any child cancels its siblings and propagates up. The effect is that concurrency composes like function calls — you cannot accidentally leave a background task running past the block that spawned it.

## Variations & Alternatives

| Model | Style | Notable trait |
|---|---|---|
| **JS Promises** | eager, callback + async/await | microtask queue, one built-in scheduler |
| **Rust futures** | lazy, `poll`-based | zero-cost, executor-agnostic (Tokio) |
| **Python asyncio** | eager, event-loop coroutines | explicit loop, `async def` / `await` |
| **Java CompletableFuture** | eager, combinator-heavy | `thenCompose`/`thenCombine`, executor param |
| **Java virtual threads (Loom)** | blocking-style, cheap threads | write sync code, runtime parks the carrier |

The most important *alternative* to know is **virtual threads / green threads** (Go goroutines, Java Loom). They flip the trade-off: you write ordinary *blocking* code, and the runtime transparently parks a cheap user-mode thread on a blocking call and resumes it later — no `async` keyword, no function coloring. Also relevant: **reactive streams** (RxJava, Reactor) add first-class backpressure for streams of values rather than a single value, and **CSP channels** (see [Producer-Consumer](/courses/system-design-patterns/concurrency-patterns/producer-consumer/)) pass values over queues instead of returning them.

## Where It Shows Up in Interviews

- **Fan-out aggregation** in any "design a feed / dashboard / gateway" question: call N downstreams concurrently, combine, and timeout as a unit. Say `Promise.all` + `race` out loud.
- **"What does async/await actually do?"** — describe the state machine, suspend/resume points, and stackless coroutines. This is a fast filter for depth.
- **The blocking-in-async footgun** appears in debugging prompts: "our async service has terrible p99 under load." The answer is usually a synchronous CPU or I/O call starving the executor.
- Building the connection layer for a chat backend like [WhatsApp](/courses/system-design/messaging-and-realtime/design-whatsapp/) or a [collaborative editor](/courses/system-design/messaging-and-realtime/design-a-collaborative-editor/), where thousands of sockets are multiplexed on an async runtime.

## Trade-offs & Failure Modes

> **Interview tip:** Name **function coloring** unprompted. Once a function is `async`, every caller that wants its result must also be `async` (or block) — the "color" infects the call graph upward. This is the core ergonomic cost of the futures model and the main reason Go and Java Loom chose virtual threads instead.

- **Forgotten `await`** — the function returns a pending future instead of the value; the caller sees a `Promise` object where it expected a string, or the work races ahead unsequenced.
- **Swallowed rejections** — a rejected promise with no handler; errors vanish silently. Always attach a terminal `catch` or await inside a `try`.
- **Blocking the executor** — the cardinal-rule violation; one CPU-bound task freezes all peers on that thread.
- **`get()` deadlock** — calling a blocking `future.get()` from *within* a task running on the same bounded thread pool the future needs to complete. The pool has no free thread to run the completion, and the caller waits forever. Never block on a future from inside the same executor.
- **Cancellation gaps** — cancellation is cooperative; a task ignores it until it hits a suspension point, so a long blocking segment is uncancellable.

## Interview Follow-up Questions

**1. Implement `Promise.all` with first-error semantics.** Track a countdown of pending promises and an ordered results array; attach `then` to each — on success write the result at its index and decrement the counter, resolving the outer promise at zero; on the first rejection, reject the outer promise immediately (later results are ignored). The subtlety: preserve input order even though completion order is arbitrary, and don't resolve twice.

**2. How would you design cancellation for a chain of three dependent async calls?** Thread a cancellation token (`AbortSignal`) through every call; check it at each suspension point and before starting each stage; on cancel, propagate the signal to the in-flight request so the producer stops and releases resources. Structured concurrency does this automatically by scoping the children.

**3. Why can't you `await` in a constructor, and what do you do instead?** A constructor must return the fully built object synchronously; it can't suspend. Use a static async factory method (`static async create()`) that does the async work and returns the constructed instance, or lazily initialize on first use.

**4. Compare futures/async-await to virtual threads (Loom/goroutines).** Futures make suspension explicit (`await`) and cause function coloring but are cheap and portable. Virtual threads let you write blocking-style code with no coloring — the runtime parks a lightweight thread on blocking calls — at the cost of a runtime that must intercept blocking operations. Same non-blocking I/O underneath; different ergonomics.

**5. How does a `get()` on the same thread pool deadlock?** If a task on a bounded pool calls `blockingFuture.get()`, and that future's completion needs a thread from the *same* saturated pool, no thread is free to run the completion — mutual wait. Fix: never block on futures inside the executor, or use separate pools for dependent work.

**6. Eager vs lazy futures — why does it matter?** Eager (JS) starts work at construction, so awaiting twice doesn't re-run it and you can fire concurrently by constructing early. Lazy (Rust) does nothing until polled, so constructing a future is free and combinators build a computation graph that runs only when driven — you must actually `.await` or spawn it, or nothing happens.

**7. What ordering guarantee does a microtask queue give promise callbacks?** Promise reactions run on the microtask queue, which fully drains *before* the next macrotask (timer, I/O). So `.then` callbacks always run before a `setTimeout(…, 0)` scheduled at the same time — see [Event Loop Architecture](/courses/system-design-patterns/concurrency-patterns/event-loop-architecture/).

## Resources

- **["What Color Is Your Function?" — Bob Nystrom](https://journal.stuffwithstuff.com/2015/02/01/what-color-is-your-function/)** — the definitive essay on function coloring; explains *why* async infects call graphs and what virtual threads avoid.
- **[Rust Async Book — the `Future` trait & `poll`](https://rust-lang.github.io/async-book/)** — makes the lazy poll model and executors concrete; the clearest window into the state machine.
- **["In the Loop" / "The Event Loop" — Jake Archibald](https://www.youtube.com/watch?v=cCOL7MC4Pl0)** — the canonical talk on tasks vs microtasks and how `await` schedules; pairs with the event-loop chapter.
- **["Notes on Structured Concurrency" — Nathaniel J. Smith](https://vorpus.org/blog/notes-on-structured-concurrency-or-go-statement-considered-harmful/)** — the essay that reframed nurseries/scopes; argues the `go`/`spawn` statement is the new `goto`.
- **[Python `asyncio` docs — Coroutines and Tasks](https://docs.python.org/3/library/asyncio-task.html)** — precise semantics for `gather`, cancellation, and the event loop in a mainstream runtime.
- **[Java `CompletableFuture` API & JEP 453 Structured Concurrency](https://docs.oracle.com/en/java/javase/21/core/structured-concurrency.html)** — combinator-heavy futures plus the modern structured-concurrency scope in one ecosystem.
