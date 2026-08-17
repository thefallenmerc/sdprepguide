---
title: "Replication, Partitioning & Connection Pooling"
description: "Streaming vs logical replication, sync vs async, declarative partitioning, and why PgBouncer — scaling Postgres beyond one box."
order: 3
status: complete
chapterType: concept
difficulty: advanced
tags: [postgresql, replication, partitioning, pgbouncer, connection-pooling]
companies: [Amazon, GitLab, Instacart, Notion, Robinhood]
---

## What & Why

"Postgres is a single box — how does it scale?" is the guaranteed follow-up after you pick Postgres in a system-design round. The honest answer has three levers, each buying headroom on a *different* axis, and none of them is sharding:

1. **Replication** — copy the database to more machines to scale **reads** and survive failover.
2. **Partitioning** — split one giant table into physical chunks to keep **table/index size** manageable and make retention cheap.
3. **Connection pooling** — front the database with `PgBouncer` so thousands of app connections map to a few hundred backends, defeating Postgres's **per-connection cost**.

You reach for these *before* application-level sharding, which is a last resort. Getting the ordering and the trade-offs right — especially the replication-lag consistency conversation — is what separates a senior answer from a memorized one. This builds directly on the WAL and process model from [Postgres Internals](/courses/tech-deep-dives/postgresql/postgres-internals/) and the general [replication pattern](/courses/system-design-patterns/partitioning-and-replication/replication/).

## How It Works

### Streaming (physical) replication

The primary ships its **WAL** stream to one or more **standbys**, which replay it to stay byte-for-byte identical. Because the WAL already exists for durability (see [write-ahead log](/courses/system-design-patterns/storage-engines/write-ahead-log/)), replication is nearly free on the primary.

```mermaid
flowchart LR
  App -->|writes + reads| P[(Primary)]
  P -->|WAL stream| S1[(Hot Standby 1)]
  P -->|WAL stream| S2[(Hot Standby 2)]
  App -->|read-only| S1
  App -->|read-only| S2
  P -.replication slot.-> S1
  P -.replication slot.-> S2
```

A **hot standby** serves read-only queries while replaying — this is your read-scaling fan-out. Key mechanics:

- **Replication slots** make the primary retain WAL until each standby has consumed it, so a briefly-disconnected replica can catch up without a full re-sync. The danger: a **dead** slot retains WAL forever and fills the primary's disk. Bound it with `max_slot_wal_keep_size`.
- **Sync vs async** is the durability/latency dial:

| Mode | Commit waits for | Data-loss window | Latency |
|---|---|---|---|
| **Async** (default) | Local WAL flush only | Last few ms–s of commits on primary loss | Lowest |
| **Sync** (`synchronous_commit = on` + `synchronous_standby_names`) | Standby to receive/flush WAL | Zero on single-node loss | +network RTT per commit |

Sync replication guarantees no acknowledged commit is lost, but every commit now pays a network round-trip and *stalls if the sync standby is down* — so production setups use `quorum` (`ANY 1 (s1, s2, s3)`) so any one of several standbys satisfies the guarantee.

- **Failover**: promoting a standby makes it the new primary (`pg_promote`). Orchestrators like **Patroni** (using etcd/Consul for leader election) automate detection, promotion, and reconfiguring the others to follow the new leader — you rarely do this by hand in production.

### Replica lag and stale reads

A standby is always *slightly* behind — **replication lag**, measured as the WAL LSN difference or `now() - pg_last_xact_replay_timestamp()`. This creates the canonical bug: a user posts a comment, the write goes to the primary, the immediate refresh reads a replica that hasn't applied it yet, and **the comment vanishes**. This is a read-after-write consistency violation, and how you fix it is a favorite interview probe (see follow-ups).

### Logical replication

Instead of shipping raw WAL, **logical replication** decodes the WAL into row-level change events (`INSERT`/`UPDATE`/`DELETE`) and replays them by *executing SQL* on the subscriber. It works per-table via **publications** (on the source) and **subscriptions** (on the target).

Because it's logical, it can do things physical replication can't:

- **Cross-version replication** → the standard **zero-downtime major-version upgrade** path (replicate 14→16, then cut over).
- **Selective / partial** replication — only certain tables or columns.
- **Change Data Capture** — tools like **Debezium** (via `pgoutput`/`wal2json`) tap the logical stream to feed Kafka, search indexes, and data warehouses. See [change data capture](/courses/system-design-patterns/messaging-and-eda/change-data-capture/).

Its costs: no automatic DDL replication, sequences aren't synced automatically, and it needs a replica identity (usually a primary key) on updated/deleted tables.

### Declarative partitioning

A large table is split into child **partitions** by a key, so each partition is a smaller heap with its own indexes:

```sql
CREATE TABLE events (id bigint, created_at timestamptz, ...)
  PARTITION BY RANGE (created_at);
CREATE TABLE events_2026_08 PARTITION OF events
  FOR VALUES FROM ('2026-08-01') TO ('2026-09-01');
```

| Strategy | Key shape | Typical use |
|---|---|---|
| **Range** | Ordered (dates, IDs) | Time-series, retention windows |
| **List** | Discrete values | Per-region, per-tenant |
| **Hash** | Hash of key | Even spread when no natural range |

The two payoffs:

- **Partition pruning** — a query with `WHERE created_at >= '2026-08-10'` skips every partition outside that range at plan time (or execution time for parameters), scanning one small table instead of the whole thing.
- **Cheap retention** — dropping last year's data is `DETACH`/`DROP` of a partition: an instant metadata operation, versus a bulk `DELETE` that scans the table, generates dead tuples, bloats it, and floods the WAL. **This is the interview's favorite partitioning point.**

> **Pitfall:** Indexes are effectively per-partition, and a query that *can't* prune (no partition key in the `WHERE`) scans every partition — often slower than an unpartitioned table. Too many partitions (thousands) also inflate planning time. Partition on the column you actually filter by, and keep the count reasonable.

### Connection pooling and why PgBouncer

Recall from internals: **each connection is a forked OS process** with real memory overhead. A Node/Python/Rails fleet with 50 app servers × 40 pool connections each wants 2,000 database connections; Postgres is happy with maybe 200. Raising `max_connections` to 2,000 doesn't help — it multiplies per-backend memory and context-switch overhead and *reduces* throughput.

**PgBouncer** is a lightweight proxy that multiplexes many client connections onto a small pool of real backends:

```mermaid
flowchart LR
  subgraph App Fleet
    A1[App 1]
    A2[App 2]
    A3[App 3]
  end
  A1 --> PB[PgBouncer<br/>2000 client conns → 100 server conns]
  A2 --> PB
  A3 --> PB
  PB --> PG[(Postgres<br/>max_connections=200)]
```

It offers three pooling modes:

| Mode | A server connection is returned to the pool | Breaks |
|---|---|---|
| **Session** | When the client disconnects | Nothing; but low multiplexing |
| **Transaction** | At each `COMMIT`/`ROLLBACK` | Session state: `SET`, advisory locks, `WITH HOLD` cursors, server-side prepared statements* |
| **Statement** | After every statement | Multi-statement transactions (rarely used) |

**Transaction pooling** is the workhorse — it gives the highest multiplexing because a backend is only "checked out" for the duration of a transaction, not the whole session. The catch is that anything relying on **session state surviving between transactions breaks in subtle ways**: a `SET search_path` from one transaction leaks or vanishes, advisory locks don't behave, and server-prepared statements collide (PgBouncer 1.21+ mitigates prepared statements). That's the trade you must call out.

> **Interview tip:** The crisp framing: "Postgres pays a per-connection process cost, so I put PgBouncer in transaction-pooling mode in front of it to turn 2,000 app connections into ~150 backends. I have to keep my app free of cross-transaction session state, or I disable that per-query."

### Read-replica routing

To use replicas you route **writes to the primary and reads to replicas**, typically at the app or a proxy layer. The routing must handle read-after-write: **pin to primary** for a short window after a user's write, or track the write's **LSN** and only serve the read from a replica that has replayed past it (`pg_wait_for_lsn`-style logic).

## Variations & Alternatives

- **Citus** — a Postgres extension for true horizontal **sharding** (distributed tables across worker nodes); reach for it when one primary's *write* volume or dataset genuinely exceeds a single box.
- **Patroni + etcd** — the standard HA orchestration for automated failover, versus manual promotion.
- **App-level sharding** — routing by tenant/hash in the application; maximal control, maximal complexity, and cross-shard joins/transactions become your problem.
- **Read-your-writes strategies** — sticky-primary sessions vs LSN watermarking vs simply routing a user's reads to the primary for N seconds after a write.

## Where It Shows Up in Interviews

- Read-heavy designs (feeds, dashboards): replica fan-out + the replication-lag consistency discussion.
- Time-series/audit retention: partition-per-month + `DETACH` vs `DELETE`.
- Any design with a large stateless app fleet: "how many DB connections?" → PgBouncer.
- Zero-downtime migrations/upgrades: logical replication cutover.

## Trade-offs & Failure Modes

| Failure mode | Cause | Mitigation |
|---|---|---|
| Stale read after write | Async replica lag | Pin-to-primary window or LSN tracking |
| Primary disk fills | Orphaned/lagging replication slot retaining WAL | Monitor slots; `max_slot_wal_keep_size` |
| Commit latency spike | Sync standby slow or down | Quorum sync (`ANY 1 (...)`) not a single named standby |
| Query scans all partitions | Partition key absent from `WHERE` | Ensure filters carry the partition key; limit partition count |
| Planning-time blowup | Thousands of partitions | Coarser partitions; PG16 improved pruning |
| Session state breaks | Transaction pooling + `SET`/advisory locks/prepared stmts | Session pooling for those paths, or make app stateless |

## Interview Follow-up Questions

**A user posts a comment and doesn't see it on refresh — trace the cause and give two fixes.**
The write hit the primary; the refresh read a replica that hasn't yet replayed that WAL (replication lag). Fix 1: route that user's reads to the primary for a short window after any write (sticky-primary). Fix 2: capture the commit's LSN, and only serve the read from a replica whose replay LSN has caught up to it; otherwise fall back to the primary.

**Why is dropping a partition preferable to a bulk DELETE for retention?**
`DROP`/`DETACH` of a partition is an O(1) metadata operation — the storage is unlinked instantly. A bulk `DELETE` scans and marks every row dead, generating massive dead-tuple bloat that vacuum must clean, flooding the WAL (and replicas), and holding locks — far slower and heavier, with a table that stays large until vacuumed.

**Your app opens 2,000 connections; Postgres allows 200 — walk through the PgBouncer topology.**
Put PgBouncer between the app fleet and Postgres in **transaction** pooling mode: the app connects to PgBouncer (cheap), which multiplexes those 2,000 client connections onto ~100–150 real backends, checking a backend back into the pool at each `COMMIT`. I'd size the server pool to roughly `cores × 2–4`, and confirm the app doesn't depend on cross-transaction session state (`SET`, advisory locks) or handle those on a session-pool sidecar.

**Sync vs async replication — when would you accept the latency of sync?**
When losing an acknowledged commit is unacceptable — payments, ledgers, anything where "the user was told it succeeded" must survive a primary failure. Sync makes commits wait for a standby to persist the WAL, adding a network round-trip, so I'd use quorum sync (`ANY 1 of N`) to avoid stalling when one standby is down, and keep async for everything latency-sensitive and loss-tolerant.

**Physical vs logical replication — when do you need logical?**
Physical replicates the whole cluster byte-for-byte (read scaling, HA/failover). Logical decodes WAL into row events and replays SQL per-table, enabling cross-version replication (zero-downtime major upgrades), selective replication, and CDC into Kafka/search via Debezium. If you need to replicate a subset, transform, or cross versions, it's logical.

**A replication slot filled the primary's disk — what happened and how do you prevent it?**
A slot makes the primary retain all WAL until its consumer acknowledges it. If the consumer (a standby or a CDC subscriber) disconnects and never returns, WAL accumulates without bound and fills the disk. Prevent it by monitoring slot lag, dropping abandoned slots, and setting `max_slot_wal_keep_size` so the primary sacrifices a too-far-behind slot rather than its own uptime.

**When do replicas and partitions stop being enough, and you must shard?**
When a single primary can't absorb the **write** throughput or the working set no longer fits one machine — replicas only scale reads, partitions only scale one table's size on one box. At that point you shard writes across nodes (Citus or app-level), accepting cross-shard query and transaction complexity.

## Resources

- **PostgreSQL docs — "High Availability, Load Balancing, and Replication"** — authoritative on streaming, slots, sync standbys, and hot standby.
- **PostgreSQL docs — "Logical Replication" and "Table Partitioning"** — the reference for publications/subscriptions and declarative partitioning with pruning.
- **PgBouncer documentation** — pooling modes and exactly what transaction pooling breaks; read the "features" matrix.
- **Patroni docs (Zalando)** — how automated HA/failover orchestration actually works with a DCS.
- **GitLab — "Scaling the GitLab database"** and **Instacart engineering on Postgres partitioning** — real-world posts on read replicas, PgBouncer, and partition retention at scale.
- **Debezium PostgreSQL connector docs** — the canonical CDC-on-Postgres setup using logical decoding.
