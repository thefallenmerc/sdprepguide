---
title: "Backpressure & Load Shedding"
description: "Surviving overload: bounded queues, propagating slowdown upstream, shedding by priority, and avoiding metastable failure."
order: 7
status: stub
chapterType: pattern
difficulty: advanced
tags: [backpressure, load-shedding, overload, queueing, circuit-breaker]
companies: [Amazon, Netflix, Google, Uber]
---

## What & Why

- The overload truth: past saturation, accepting more work reduces useful throughput — queues grow, latency explodes, everything times out while the server "works" on dead requests
- Two complementary answers: backpressure (push the slowdown upstream to the producer) and load shedding (reject excess deliberately, cheaply, early)
- Queueing intuition: Little's Law and why unbounded queues convert overload into unbounded latency rather than errors

## How It Works

- Backpressure mechanics through the stack: TCP flow control, HTTP/2 stream windows, bounded thread pools and semaphores, reactive-streams demand signaling, Kafka consumer lag as implicit backpressure
- Shedding mechanics: admission control at the front (cheapest rejection wins), priority tiers (drop analytics before checkout), request timeouts with deadline propagation so no one works on expired requests
- Adaptive concurrency: gradient/Vegas-style limits (Netflix concurrency-limits) discovering capacity from latency instead of static tuning

## Variations & Alternatives

- Circuit breakers and retry budgets as client-side overload cooperation — and how naive retries amplify outages (retry storms)
- Queue-and-degrade alternatives: sync-to-async conversion, serving cached/degraded responses instead of rejecting
- Metastable failure states: why systems stay down after load drops (cold caches, retry amplification) and how shedding breaks the loop

## Where It Shows Up in Interviews

- The staff-level probe after any design: "traffic is 5x your capacity for 10 minutes — what happens, component by component?"
- Flash-sale, ticketing, and viral-event designs where shedding strategy IS the product decision
- Queue-based designs: "what happens when consumers fall behind?"

## Trade-offs & Failure Modes

- Shedding requires knowing request priority at the cheapest layer — often before authentication, where you know the least
- Backpressure propagated naively stalls shared producers, spreading one slow consumer's problem (head-of-line blocking)
- Bounded queues need a sizing argument: too small rejects normal bursts, too large just delays the latency explosion

## Interview Follow-up Questions

- 6-8 pushes: design overload behavior for checkout vs browse traffic, why unbounded queues are a bug, deadline propagation mechanics, break a metastable retry loop
- Each with a 1-3 sentence model answer

## Resources

- AWS Builders' Library "Using load shedding to avoid overload" and "Timeouts, retries, and backoff with jitter"
- Netflix's adaptive concurrency-limits post, the metastable-failures paper (HotOS), and "Applying Back Pressure When Overloaded" (Thompson)
