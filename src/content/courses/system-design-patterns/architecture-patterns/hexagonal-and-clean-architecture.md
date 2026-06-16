---
title: "Hexagonal & Clean Architecture"
description: "Ports and adapters: keeping domain logic independent of frameworks, databases, and transports."
order: 7
status: stub
chapterType: pattern
difficulty: intermediate
tags: [hexagonal, clean-architecture, ports-adapters, ddd]
companies: [ThoughtWorks, Zalando, Zerodha, Booking.com]
---

## What & Why

- Dependency rule: source dependencies point inward — domain core knows nothing about HTTP, SQL, or Kafka.
- Why it matters in interviews: it's the vocabulary for testable, swappable, long-lived service design (and LLD rounds).

## How It Works

- Ports (interfaces owned by the core) and adapters (DB repo, REST controller, Kafka consumer implementing/driving them).
- Layer map: entities → use cases → interface adapters → frameworks; where DTO mapping happens.
- Testing payoff: core tested with in-memory adapters, no containers needed.

## Variations & Alternatives

- Hexagonal vs onion vs Clean Architecture — same rule, different diagrams; vertical-slice architecture as a pragmatic rival.
- Transaction-script simplicity when the domain is thin (knowing when layers are ceremony).

## Where It Shows Up in Interviews

- LLD/machine-coding rounds: structuring the solution earns explicit points at many companies.
- "How would you swap Postgres for Dynamo?" and testability follow-ups.

## Trade-offs & Failure Modes

- Mapping boilerplate and indirection cost; anemic domain model if logic drifts to services.
- Over-layering small CRUD apps — the classic junior mistake.

## Interview Follow-up Questions

- 5-8 pushes: where transactions live, adapter for a message bus, avoiding leaky ORM entities in the core, when NOT to use it.

## Resources

- Alistair Cockburn's hexagonal architecture original, Uncle Bob's Clean Architecture post/book, Netflix hexagonal architecture post, Herberto Graça's "Explicit Architecture" mega-post.
