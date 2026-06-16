---
title: "Futures, Promises & Async/Await"
description: "Values that arrive later: composition, error propagation, and what await actually compiles to."
order: 6
status: stub
chapterType: pattern
difficulty: intermediate
tags: [futures, promises, async-await, composition]
companies: [Meta, Twitter, Stripe, Razorpay]
---

## What & Why

- Future = read handle for an eventual value; promise = the write side; async/await = syntax that flattens callback composition.
- The abstraction that made structured concurrent IO mainstream (JS, Rust, Python, C#, Kotlin).

## How It Works

- Composition: then/map/flatMap chains, all/any combinators, error channels flowing through the chain.
- What await desugars to: state-machine transformation (stackless coroutines), continuations, and which thread resumes the body.
- Blocking vs non-blocking futures: `get()` vs callback registration; executors/dispatchers behind the scenes.

## Variations & Alternatives

- Eager promises (JS) vs lazy futures (Rust polls, Scala/Twitter Futures); structured concurrency (nurseries, supervision scopes).
- Alternatives: reactive streams (backpressure built in), CSP channels, plain virtual threads with blocking style.

## Where It Shows Up in Interviews

- Fan-out aggregation: call 5 services concurrently, combine, timeout as a unit.
- "What does async/await actually do?" separates users from understanders.

## Trade-offs & Failure Modes

- Function coloring (async infects callers); forgotten awaits and swallowed rejections.
- Blocking inside async contexts starving the event loop/dispatcher; cancellation propagation gaps.

## Interview Follow-up Questions

- 5-8 pushes: implement Promise.all semantics with first-error, cancellation design, async in constructors problem, comparing to virtual threads, deadlock via get() on the same pool.

## Resources

- "What color is your function?" (Nystrom), Rust async book (poll model), JS event-loop + microtask explainers (Jake Archibald talk), structured concurrency essay (Notes on... — njs).
