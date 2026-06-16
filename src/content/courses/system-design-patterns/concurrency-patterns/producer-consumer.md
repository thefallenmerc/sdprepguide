---
title: "Producer-Consumer"
description: "The bounded buffer: the most-asked concurrency implementation question, from wait/notify to channels."
order: 3
status: stub
chapterType: pattern
difficulty: intermediate
tags: [producer-consumer, bounded-buffer, blocking-queue, backpressure]
companies: [Amazon, Flipkart, Goldman-Sachs, Confluent]
---

## What & Why

- Decouple producers from consumers through a bounded buffer — rate mismatch absorbed by the queue, bounded so memory can't explode.
- The in-process ancestor of every message queue; the #1 "implement this live" concurrency question.

## How It Works

- Classic implementation: mutex + two condition variables (notFull, notEmpty), while-loop guards, signal on transitions.
- Semaphore formulation (empty/full/mutex) and why two conditions beat one.
- Language-native forms: BlockingQueue, Go channels, Python queue.Queue.

## Variations & Alternatives

- Multiple producers/consumers, priority buffers, batching consumers.
- Ring buffers (LMAX Disruptor) for single-producer high throughput; unbounded queues and why they're a memory-leak trap.

## Where It Shows Up in Interviews

- "Implement a bounded blocking queue" verbatim; also hidden inside thread pool and rate limiter questions.
- Backpressure discussions: what happens when the producer is faster, forever.

## Trade-offs & Failure Modes

- Buffer sizing: too small throttles throughput, too large hides lag and eats memory.
- Failure modes: lost wakeups from if-instead-of-while, deadlock from signaling the wrong condition, poison-pill shutdown handling.

## Interview Follow-up Questions

- 5-8 pushes: graceful shutdown with in-flight items, fairness between producers, exception in a consumer, converting to multi-priority, lock-free version feasibility.

## Resources

- "The Little Book of Semaphores" producer-consumer section, Java BlockingQueue source notes, LMAX Disruptor paper, Go channel internals posts.
