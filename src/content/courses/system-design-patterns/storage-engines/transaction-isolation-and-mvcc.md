---
title: "Transaction Isolation Levels & MVCC"
description: "Read committed to serializable, the anomalies between them, and how MVCC serves readers without blocking writers."
order: 4
status: stub
chapterType: pattern
difficulty: advanced
tags: [isolation-levels, mvcc, snapshot-isolation, serializable, anomalies]
companies: [PostgreSQL, Oracle, CockroachDB, Stripe]
---

## What & Why

- Isolation as the "I" in ACID: what concurrent transactions may observe of each other — and why "serializable by default" is rare
- The anomaly zoo interviewers test: dirty read, non-repeatable read, phantom, lost update, write skew
- Why MVCC won: readers don't block writers — the mechanism behind Postgres, InnoDB, Oracle

## How It Works

- MVCC mechanics: versioned tuples with txid ranges, snapshots deciding visibility, garbage collection (vacuum/purge)
- Level-by-level with concrete anomaly examples: read committed (per-statement snapshot), repeatable read/snapshot isolation (per-transaction snapshot), serializable
- Write skew worked through (the on-call doctors example) and why snapshot isolation permits it; SSI's detection approach in Postgres

## Variations & Alternatives

- Lock-based serializability (2PL) vs optimistic (SSI) vs deterministic (Calvin) approaches
- SELECT FOR UPDATE, advisory locks, and application-level guards for the lost-update problem
- Distributed MVCC: timestamps in Spanner/CockroachDB and the clock dependency

## Where It Shows Up in Interviews

- The double-booking / oversell scenario: which isolation level (or explicit lock) actually prevents it
- "Postgres default is read committed — what bugs can that cause in this design?"
- Financial-flow LLD rounds where lost updates equal lost money

## Trade-offs & Failure Modes

- Serializable's cost: aborts/retries under contention — code must be retry-safe (link to idempotency)
- MVCC bloat and long-running transactions holding back garbage collection
- Anomalies that only appear under production concurrency — untestable-by-accident bugs

## Interview Follow-up Questions

- 6-8 pushes: prevent double-booking at SI, explain write skew, why long transactions hurt vacuum
- Each with a 1-3 sentence model answer

## Resources

- Postgres transaction-isolation docs, "A Critique of ANSI SQL Isolation Levels" (skimmable)
- Martin Kleppmann's isolation-anomaly talk/posts and the Jepsen consistency map for the vocabulary
