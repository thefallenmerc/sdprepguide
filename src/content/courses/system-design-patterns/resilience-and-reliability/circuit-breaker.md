---
title: "Circuit Breaker"
description: "Failing fast when a dependency is down: closed/open/half-open states and cascading-failure prevention."
order: 1
status: stub
chapterType: pattern
difficulty: intermediate
tags: [circuit-breaker, fault-tolerance, cascading-failure, hystrix]
companies: [Netflix, Amazon, PayPal, Myntra]
---

## What & Why

- Stops a caller from hammering a failing dependency; converts slow failures into fast ones.
- The primary defense against cascading failure and thread-pool exhaustion in service graphs.

## How It Works

- State machine: closed (count failures) → open (reject instantly) → half-open (probe with limited traffic) → closed.
- Trip criteria: error-rate threshold over a rolling window, plus minimum request volume; slow-call rate as a trigger.
- Fallbacks on open: cached value, default response, or explicit degraded error.

## Variations & Alternatives

- Library-level (Resilience4j, Polly, Hystrix legacy) vs mesh/sidecar-level (Envoy outlier detection).
- Adaptive concurrency limits and load shedding as complementary or alternative controls.

## Where It Shows Up in Interviews

- "Service B is timing out — what protects service A?" in any microservices design.
- Payment gateway integrations and third-party API wrappers.

## Trade-offs & Failure Modes

- Wrong thresholds: too sensitive trips on blips, too lax defeats the purpose.
- Shared breaker across endpoints hides which route is failing; half-open thundering probe storms.

## Interview Follow-up Questions

- 5-8 pushes: per-endpoint vs per-host breakers, choosing window size, breaker + retry interaction, testing breakers in prod.

## Resources

- Fowler's CircuitBreaker bliki, Resilience4j docs, Netflix Hystrix wiki (retrospective), Google SRE book on handling overload.
