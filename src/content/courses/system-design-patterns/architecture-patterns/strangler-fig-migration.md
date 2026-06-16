---
title: "Strangler Fig Migration"
description: "Incrementally replacing a legacy system behind a routing facade — without a big-bang rewrite."
order: 5
status: stub
chapterType: pattern
difficulty: intermediate
tags: [strangler-fig, migration, legacy, incremental-rewrite]
companies: [Shopify, Monzo, Airbnb, ICICI-Bank]
---

## What & Why

- Put a facade in front of the legacy system, peel off capabilities one at a time to new services, retire the old core last.
- The alternative — big-bang rewrite — fails often enough to be an interview cautionary tale.

## How It Works

- The routing facade: proxy/gateway sends each route to legacy or new implementation; flip per-route flags.
- Data migration underneath: dual-write or CDC-based sync, dark reads for verification, then cutover per domain.
- Shadow traffic and comparison testing before flipping real traffic.

## Variations & Alternatives

- Branch-by-abstraction (in-process strangler), parallel-run with reconciliation, event-interception variant.
- Anti-pattern: strangler that never finishes — both systems live forever.

## Where It Shows Up in Interviews

- "Migrate this monolith to services with zero downtime" — the expected framework.
- Database migration questions (change vendor/schema under live traffic) reuse the same moves.

## Trade-offs & Failure Modes

- Long dual-running period: double infra, sync bugs, consistency drift between old and new.
- The facade must handle both systems' auth/session semantics; rollback paths per slice.

## Interview Follow-up Questions

- 5-8 pushes: choosing the first capability to extract, verifying parity, handling writes during cutover, when to declare the legacy dead.

## Resources

- Fowler's StranglerFigApplication bliki, "Monolith to Microservices" (Newman) migration patterns, Shopify/Monzo migration write-ups, AWS migration-pattern docs.
