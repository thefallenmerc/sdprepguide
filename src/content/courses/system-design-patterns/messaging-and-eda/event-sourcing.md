---
title: "Event Sourcing"
description: "Storing state as an append-only sequence of events, with projections, snapshots, and replay."
order: 5
status: stub
chapterType: pattern
difficulty: advanced
tags: [event-sourcing, audit-log, projections, ddd]
companies: [Walmart, Zerodha, Klarna, Netflix]
---

## What & Why

- State = fold(events): the event log is the source of truth, current state is derived.
- Wins: perfect audit trail, temporal queries ("what was the balance on March 3?"), natural fit for ledgers.

## How It Works

- Event store mechanics: streams per aggregate, optimistic concurrency via expected version, append-only writes.
- Projections/read models built by replaying events; snapshots to bound replay cost.
- Command → validate against current state → emit events → apply.

## Variations & Alternatives

- Full event sourcing vs event-carried audit log alongside a CRUD store; CQRS pairing.
- Purpose-built stores (EventStoreDB, Axon) vs Kafka-as-event-store (and why compaction makes that tricky).

## Where It Shows Up in Interviews

- Banking/ledger design, order lifecycle tracking, and "how would you support undo/audit?" follow-ups.
- Often the interviewer tests whether you know when NOT to use it.

## Trade-offs & Failure Modes

- Schema evolution of events (upcasting, versioning) is the long-term tax.
- Eventual consistency of projections; GDPR deletion vs immutable logs (crypto-shredding).

## Interview Follow-up Questions

- 5-8 pushes: snapshot frequency, rebuilding a projection live, event versioning strategy, querying across aggregates.

## Resources

- Fowler's Event Sourcing bliki, Greg Young's CQRS/ES docs, EventStoreDB guides, Kleppmann DDIA ch. 11.
