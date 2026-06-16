---
title: "Replication, Partitioning & Connection Pooling"
description: "Streaming and logical replication, declarative partitioning, and PgBouncer — scaling Postgres beyond one box."
order: 3
status: stub
chapterType: concept
difficulty: advanced
tags: [postgresql, replication, partitioning, pgbouncer]
---

## What & Why

- The "how does Postgres scale?" interview follow-up: read replicas, partitions, and pooling before any talk of sharding.
- Each mechanism buys headroom on a different axis — reads, table size, connection count.

## How It Works

- Streaming replication: WAL shipping, sync vs async standbys, replication slots, failover and the promotion dance; replica lag and stale reads.
- Logical replication: publications/subscriptions, per-table streaming, use for zero-downtime major upgrades and selective fan-out/CDC (wal2json/Debezium).
- Declarative partitioning: range/list/hash, partition pruning, detach for cheap retention drops; indexes are per-partition.
- Pooling: why per-backend cost forces PgBouncer; session vs transaction pooling and what transaction pooling breaks (prepared statements, advisory locks, SET).

## Variations & Alternatives

- Citus for real sharding; Patroni for HA orchestration; app-level sharding trade-offs.
- Read-your-writes strategies: pin-to-primary after write, LSN tracking.

## Where It Shows Up in Interviews

- Read-heavy designs: replica fan-out plus the replication-lag consistency conversation.
- Time-series retention: partition-per-month + detach vs DELETE (and why DELETE bloats).

## Trade-offs & Failure Modes

- Sync replication latency vs async data-loss window; forgotten replication slots filling the primary's disk.
- Cross-partition queries losing pruning; too many partitions bloating planning time.
- Transaction pooling breaking session state in subtle, hard-to-debug ways.

## Interview Follow-up Questions

- A user posts a comment and doesn't see it on refresh — trace the cause and give two fixes.
- Why is dropping a partition preferable to a bulk DELETE for retention?
- Your app opens 2,000 connections; Postgres allows 200 — walk through the PgBouncer topology you'd deploy.

## Resources

- Curated links: Postgres replication docs, PgBouncer docs, Patroni, GitLab/Instacart scaling-Postgres engineering posts, Debezium Postgres connector.
