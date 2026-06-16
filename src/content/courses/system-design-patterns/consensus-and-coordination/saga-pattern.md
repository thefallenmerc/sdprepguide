---
title: "Saga Pattern"
description: "Long-lived transactions without 2PC: local transactions plus compensations, orchestrated or choreographed."
order: 7
status: stub
chapterType: pattern
difficulty: intermediate
tags: [saga, compensation, distributed-transactions, microservices]
companies: [Uber, Netflix, Amazon, Temporal]
---

## What & Why

- The setting: a business flow (book flight + hotel + charge card) spans services that can't share one ACID transaction
- The saga idea: a sequence of local transactions, each with a compensating action to semantically undo it on failure
- What you give up: atomicity and isolation — intermediate states are visible and must be designed for

## How It Works

- Orchestration: a central saga coordinator (state machine) drives steps and compensations — Temporal/Camunda/Step Functions style
- Choreography: services react to each other's events with no central brain — simpler start, harder debugging
- The compensation design discipline: semantic undo (refund, release hold) not rollback; pivot steps after which you can only roll forward

## Variations & Alternatives

- Reservation/hold patterns (two-step booking) to shrink compensation windows
- Countermeasures for missing isolation: semantic locks, commutative updates, version checks
- Workflow engines (Temporal) as durable-execution sagas with retries and timers built in

## Where It Shows Up in Interviews

- Order placement, trip booking, and payment flows in microservice HLDs — the default expected answer over 2PC
- The orchestration-vs-choreography debate with an opinionated recommendation
- Failure-path walkthroughs: "step 3 of 5 fails — show me exactly what happens"

## Trade-offs & Failure Modes

- Compensations can themselves fail — retry queues, dead-letter handling, human escalation paths
- Dirty reads of intermediate saga state by other flows (missing isolation anomalies)
- Choreography's emergent complexity: event cycles and no single place to see the flow

## Interview Follow-up Questions

- 6-8 pushes: design compensations for a charge, handle non-compensatable steps (sent email, shipped goods), saga vs 2PC decision rule
- Each with a 1-3 sentence model answer

## Resources

- The original Garcia-Molina & Salem saga paper, microservices.io saga pages
- Temporal's saga guide and an Uber/Netflix engineering post on workflow-driven orders
