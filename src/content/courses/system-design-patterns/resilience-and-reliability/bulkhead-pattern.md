---
title: "Bulkhead Pattern"
description: "Partitioning resources so one failing dependency can't sink the whole service."
order: 4
status: stub
chapterType: pattern
difficulty: intermediate
tags: [bulkhead, isolation, thread-pools, fault-tolerance]
companies: [Netflix, Amazon, Airbnb, Paytm]
---

## What & Why

- Named after ship compartments: isolate resources (threads, connections, instances) per dependency or tenant.
- Without bulkheads, one slow downstream consumes every worker thread and takes down unrelated endpoints.

## How It Works

- Thread-pool / semaphore isolation per dependency (the Hystrix model); sized from concurrency = throughput × latency.
- Connection-pool partitioning; per-tenant rate limits as logical bulkheads.
- Infrastructure bulkheads: separate node pools, AZ-scoped deployments, shuffle sharding.

## Variations & Alternatives

- Semaphore (cheap, same thread) vs dedicated pool (full isolation, context-switch cost).
- Shuffle sharding as a probabilistic bulkhead (AWS Route 53 story).

## Where It Shows Up in Interviews

- Multi-tenant SaaS: "one noisy customer degrades everyone — fix it."
- API gateway designs isolating critical vs best-effort routes.

## Trade-offs & Failure Modes

- Static partitioning wastes capacity; pools sized wrong become the new bottleneck.
- More pools = more tuning and monitoring surface.

## Interview Follow-up Questions

- 5-8 pushes: sizing a bulkhead with Little's law, bulkhead vs circuit breaker roles, dynamic resizing, shuffle sharding math.

## Resources

- Release It! (Nygard) bulkhead chapter, AWS builders' library on shuffle sharding, Resilience4j bulkhead docs, Hystrix isolation wiki.
