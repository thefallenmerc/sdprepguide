---
title: "Change Data Capture"
description: "Streaming database changes from the WAL/binlog: Debezium, the outbox pattern, and dual-write avoidance."
order: 7
status: stub
chapterType: pattern
difficulty: intermediate
tags: [cdc, debezium, outbox-pattern, kafka]
companies: [Netflix, Airbnb, Meesho, Shopify]
---

## What & Why

- CDC tails the database's own log (binlog/WAL) and emits row changes as events — the DB commit is the only write.
- Solves the dual-write problem: never write to DB and Kafka separately and hope both succeed.

## How It Works

- Log-based capture: Debezium reads MySQL binlog / Postgres logical replication slots; initial snapshot + streaming phase.
- The transactional outbox pattern: write event to an outbox table in the same transaction, CDC relays it.
- Delivery is at-least-once; consumers must be idempotent.

## Variations & Alternatives

- Log-based vs trigger-based vs polling (updated_at) capture — and why polling misses deletes.
- DynamoDB Streams, MongoDB change streams, Postgres logical decoding as managed variants.

## Where It Shows Up in Interviews

- Cache invalidation, search-index sync (DB → Elasticsearch), microservice data replication, feeding the analytics lake.
- The expected answer whenever a design has "keep X in sync with Y".

## Trade-offs & Failure Modes

- Replication slot bloat / binlog retention when the connector falls behind.
- Schema changes rippling into consumers; snapshot vs stream consistency boundaries.

## Interview Follow-up Questions

- 5-8 pushes: outbox vs listening to raw table changes, ordering across tables, handling connector failover, backfill strategy.

## Resources

- Debezium docs and Gunnar Morling's outbox post, Netflix DBLog paper, Airbnb SpinalTap post, DDIA on CDC.
