---
title: "Monolith vs Microservices"
description: "The real trade-off: organizational scaling vs operational complexity, and the modular-monolith middle path."
order: 1
status: stub
chapterType: pattern
difficulty: intermediate
tags: [microservices, monolith, modular-monolith, service-boundaries]
companies: [Amazon, Shopify, Netflix, Razorpay]
---

## What & Why

- Microservices trade in-process calls for network calls to buy independent deploys, scaling, and team autonomy.
- The honest framing: it's an organizational pattern (Conway's law) more than a technical one.

## How It Works

- Service boundary heuristics: bounded contexts, data ownership per service, database-per-service rule.
- What you must build to run them: service discovery, distributed tracing, CI/CD per service, contract testing.
- Modular monolith: enforced module boundaries in one deployable (Shopify's approach) as the default starting point.

## Variations & Alternatives

- Distributed monolith (the failure mode: services that must deploy together), macroservices, Prime Video's microservice→monolith reversal.
- SOA history vs modern microservices; serverless functions as the extreme decomposition.

## Where It Shows Up in Interviews

- "Would you start this design as microservices?" — correct answer usually starts modular and splits on pain.
- Migration scenarios and org-scaling discussions in staff rounds.

## Trade-offs & Failure Modes

- Network fallibility, distributed transactions, and debugging across 40 services vs merge conflicts and deploy trains.
- Data joins across services; version-skew between services during rollouts.

## Interview Follow-up Questions

- 5-8 pushes: when to split the first service, handling cross-service transactions, shared library vs duplication, team size thresholds.

## Resources

- Fowler "MonolithFirst" + microservices article, Shopify modular monolith post, Prime Video architecture post, "Building Microservices" (Newman) key chapters.
