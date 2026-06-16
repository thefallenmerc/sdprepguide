---
title: "CQRS"
description: "Command Query Responsibility Segregation: separate write and read models, and the sync between them."
order: 6
status: stub
chapterType: pattern
difficulty: advanced
tags: [cqrs, read-models, eventual-consistency, ddd]
companies: [Microsoft, Flipkart, Uber, Booking.com]
---

## What & Why

- Split the write model (validated commands, normalized) from read models (denormalized, query-shaped).
- Motivation: read/write workloads scale and evolve differently; one model serving both becomes the bottleneck.

## How It Works

- Command side accepts writes; events/CDC propagate changes; projectors build read stores (Elasticsearch, Redis, materialized views).
- Read-your-writes tactics: version tokens, sticky reads, client-side echo.
- Spectrum: same DB with separate query paths → fully separate stores.

## Variations & Alternatives

- CQRS with vs without event sourcing (they are independent — a classic interview trap).
- Lightweight alternatives: database read replicas, materialized views, GraphQL BFF aggregation.

## Where It Shows Up in Interviews

- Feed/timeline design, order-history screens, search-over-transactional-data, reporting on OLTP systems.
- Interviewers probe the staleness window and how you explain it to product.

## Trade-offs & Failure Modes

- Two models to maintain; projector lag and rebuild complexity; duplicate bug surfaces.
- Overkill for simple CRUD — knowing when to say no scores points.

## Interview Follow-up Questions

- 5-8 pushes: bounding projection lag, handling projector crashes, migrating a read model schema, exactly-once projection updates.

## Resources

- Fowler CQRS bliki, Microsoft Azure architecture CQRS doc, Oskar Dudycz's posts, DDIA on derived data.
