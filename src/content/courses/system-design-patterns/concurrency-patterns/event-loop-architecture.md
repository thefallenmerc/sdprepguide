---
title: "Event Loop Architecture"
description: "Single-threaded concurrency: epoll, the reactor pattern, and how Node.js/Redis/Nginx serve thousands of connections."
order: 7
status: stub
chapterType: pattern
difficulty: intermediate
tags: [event-loop, epoll, reactor, nodejs]
companies: [Cloudflare, Netflix, PayPal, Redis]
---

## What & Why

- One thread multiplexing thousands of connections via readiness notification — no thread-per-connection stacks, no lock contention.
- Why Redis, Node.js, and Nginx chose it, and the C10K history that forced it.

## How It Works

- Kernel primitives: select → poll → epoll/kqueue; readiness (reactor) vs completion (proactor, io_uring/IOCP) models.
- Loop anatomy: poll for events → run callbacks → drain microtasks/timers → repeat; Node's phase ordering.
- The golden rule: never block the loop — offload CPU work to worker pools.

## Variations & Alternatives

- Multi-loop scaling: one loop per core with SO_REUSEPORT (Nginx workers), Redis 6 IO threads.
- Alternatives: thread-per-connection with virtual threads, hybrid (Netty boss/worker groups).

## Where It Shows Up in Interviews

- "How does Node handle 10k connections on one thread?" and Redis single-thread performance discussions.
- Debugging: p99 spikes caused by a synchronous JSON.parse of a 50MB body.

## Trade-offs & Failure Modes

- Head-of-line blocking on any long callback; one crash kills all connections on the loop.
- Multicore utilization requires explicit sharding; fairness between connections.

## Interview Follow-up Questions

- 5-8 pushes: detecting loop lag, CPU-heavy task strategy, epoll edge vs level triggered, io_uring's change to the model, when threads beat the loop.

## Resources

- "The C10K problem" (Kegel), Node.js event-loop official docs + Jake Archibald's tasks talk, Redis single-threaded FAQ/antirez posts, io_uring introduction (LWN).
