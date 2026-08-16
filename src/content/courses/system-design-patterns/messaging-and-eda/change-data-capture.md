---
title: "Change Data Capture"
description: "Turning the database inside out: log-based CDC vs polling vs triggers, Debezium mechanics, snapshot handoff, and the operational traps."
order: 7
status: complete
chapterType: pattern
difficulty: intermediate
tags: [cdc, debezium, wal, binlog, outbox-pattern, kafka]
companies: [Netflix, Airbnb, Shopify, Uber, Meesho]
---

## What & Why

Change Data Capture (CDC) turns your database's internal changelog into a public event stream. Every committed `INSERT`, `UPDATE`, and `DELETE` is captured — ideally from the write-ahead log itself — and published as an ordered sequence of change events that downstream systems consume: caches, search indexes, data lakes, other services.

The phrase to say in an interview is Martin Kleppmann's: **"turning the database inside out."** The database's log — the same structure covered in the [write-ahead log chapter](/courses/system-design-patterns/storage-engines/write-ahead-log/) — is already a perfect, totally-ordered record of everything that happened. CDC stops treating it as a private implementation detail and makes it the integration backbone.

Why does this matter? Because the naive alternative is the **dual write**: application code writes to Postgres, then publishes to Kafka. Those are two systems with no shared transaction. The process crashes between the two writes, or the Kafka publish fails and the retry logic is subtly wrong, and now your search index disagrees with your database — permanently, silently. CDC eliminates the problem structurally: the database commit is the *only* write, and everything else derives from it.

> **Interview tip:** When an interviewer says "keep Elasticsearch in sync with the DB" or "invalidate the cache on writes," CDC is almost always the expected answer. Name the dual-write problem explicitly before proposing it — that framing is what separates a senior answer from "just publish an event."

## How It Works

### Three capture approaches

There are three ways to observe changes, and only one of them is good.

**1. Polling on `updated_at`.** A cron job runs `SELECT * FROM orders WHERE updated_at > :last_seen` every N seconds. Simple, works anywhere — and broken in three ways: it **misses deletes** entirely (the row is gone, nothing to select), it **misses intermediate states** (a row updated twice between polls yields one event), and it hammers the primary with repeated range scans on exactly the tables that are busiest. Clock skew and uncommitted-transaction visibility add further misses at the boundary.

**2. Triggers.** `AFTER INSERT/UPDATE/DELETE` triggers write a copy of each change into an audit table, which a relay drains. Deletes are captured and it's transactional — but every business write now pays for a second synchronous write inside the same transaction. That **write amplification** lands on the primary's hot path, and trigger logic is invisible schema-coupled code that DBAs grow to hate.

**3. Log tailing.** Read the database's own replication log — the WAL in Postgres, the binlog in MySQL, the oplog in MongoDB. Zero cost on the write path (the log is written anyway), captures deletes and every intermediate state, preserves commit order, and includes transaction boundaries. This is how replicas already work; CDC just adds a non-database consumer. **This is the winner** and the default assumption when anyone says "CDC" today.

| | Polling (`updated_at`) | Triggers | Log-based |
|---|---|---|---|
| Captures deletes | No | Yes | Yes |
| Captures every version | No (coalesces) | Yes | Yes |
| Write-path overhead | None | High (2× writes) | None |
| Read load on primary | High (repeated scans) | Low | Near zero |
| Ordering guarantee | Weak | Per-table | Commit order |
| Schema invasiveness | Needs `updated_at` column | Triggers + audit tables | None |
| Latency | Poll interval (seconds+) | Sub-second | Sub-second |

### Log-based mechanics, per database

- **Postgres — logical replication slots.** The server decodes the physical WAL into logical row changes via an output plugin (`pgoutput`). A *replication slot* is the server-side cursor: it tracks the consumer's confirmed LSN and — crucially — **prevents WAL segments from being recycled** until the consumer confirms them.
- **MySQL — binlog.** With `binlog_format=ROW`, the binlog records full row images. A CDC connector speaks the replica protocol, presents a server ID, and receives the binlog stream exactly like a read replica would. Retention is time/size-based (`binlog_expire_logs_seconds`), so a consumer that falls behind the retention window loses its place and must re-snapshot.
- **MongoDB — change streams.** A cursor over the oplog, exposed as a first-class API with resume tokens. DynamoDB Streams and Spanner change streams are the fully-managed equivalents of the same idea.

### Debezium: the reference architecture

Debezium is the open-source standard: a set of Kafka Connect source connectors that tail each database's log and emit normalized change events (`before` image, `after` image, source metadata, operation type) to Kafka topics, typically one topic per table.

```mermaid
flowchart LR
  App[Application] -->|writes| PG[(Postgres)]
  PG -->|WAL via replication slot| DBZ[Debezium connector<br/>on Kafka Connect]
  DBZ -->|change events, 1 topic per table| K[(Kafka)]
  K --> ES[Search indexer → Elasticsearch]
  K --> C[Cache invalidator → Redis]
  K --> DL[Sink → data lake / warehouse]
  K --> SVC[Other services]
```

The connector records the log position (LSN / binlog offset) it has published, so on restart it resumes from where it left off — which is also why delivery is at-least-once, never exactly-once: a crash after publishing but before checkpointing replays events.

### The snapshot-to-streaming handoff

A new consumer needs current state, not just future changes — the log doesn't stretch back to the beginning of time. So CDC has two phases: an **initial snapshot** (read every existing row, emit them as synthetic "read" events) and then **streaming**. The consistency dance is the interesting part:

1. Record the current log position *before* the snapshot begins.
2. Snapshot the tables (classically under a repeatable-read transaction; modern Debezium uses incremental, chunk-based snapshots with watermarking so it doesn't hold a long transaction).
3. Start streaming from the recorded position.

Because the snapshot and the stream overlap in time, some changes appear in both. That's fine *only because* delivery is already at-least-once and consumers are idempotent — a duplicate upsert converges to the same state. What you can never tolerate is a *gap*, and recording the log position first guarantees there isn't one.

### Delivery guarantees

CDC gives you **at-least-once delivery in commit order per key** (events for one row land in one Kafka partition, keyed by primary key). Consumers must therefore be idempotent. The standard tricks:

- **Natural idempotency:** change events carry the full `after` row image, so sinks do upserts — replaying an upsert is harmless. This is why CDC pipelines prefer full-row events over deltas.
- **Version fencing:** compare an LSN/version column and ignore stale or duplicate events.
- **Dedupe store:** track processed event IDs when the side effect isn't naturally idempotent (e.g., sending an email).

This is the same at-least-once + idempotent-consumer discipline covered in the delivery-semantics chapter — CDC just makes it non-negotiable.

## Variations & Alternatives

**The transactional outbox + CDC relay.** Raw table CDC exposes your *internal schema* as your public contract. The refinement: the service writes a domain event into an `outbox` table **in the same transaction** as the business write, and CDC captures only the outbox table. You get atomicity (one commit) plus a deliberately designed event contract. This is the single most common pairing in production; the full pattern is in the [outbox chapter](/courses/system-design-patterns/consensus-and-coordination/outbox-pattern-and-transactional-messaging/).

**Managed CDC variants.** DynamoDB Streams, MongoDB change streams, Spanner/AlloyDB change streams, and Postgres logical replication consumed directly (no Debezium) — same pattern, less operational surface, usually shorter retention windows.

**Application-level events instead of CDC.** Publish domain events from application code (via outbox). Richer semantics ("OrderPlaced", not "row in `orders` changed") but requires touching every write path; CDC catches everything, including writes from migrations and admin scripts.

**Log-native architectures.** Event sourcing makes the event log the source of truth and derives the tables — the inverse of CDC. If a design already event-sources, CDC is redundant.

**Netflix DBLog / Airbnb SpinalTap.** In-house CDC frameworks worth name-dropping: DBLog's contribution is interleaving snapshot chunks with the live stream using watermarks, so full-table dumps don't pause change delivery.

## Where It Shows Up in Interviews

CDC is the expected mechanism whenever a design contains "keep X in sync with Y":

- **Search-index sync** — DB → Elasticsearch in almost any marketplace/catalog design. The interviewer is fishing for dual-write awareness.
- **Cache invalidation** — a CDC consumer invalidates or updates Redis keys on row changes, so writes from *any* source (including manual fixes) invalidate correctly.
- **Data-lake / warehouse feed** — continuous replication into Iceberg/Snowflake instead of nightly batch dumps.
- **Outbox relay** — the delivery half of transactional messaging in any microservices/saga question.
- **Cross-service data sharing** — service A needs a local read model of service B's data; B publishes changes (ideally through an outbox), A materializes its own copy.
- **Feed/notification triggers** — new-post events feeding fan-out pipelines in a [news feed design](/courses/system-design/social-and-feeds/design-a-news-feed/).

> **Pitfall:** Consuming another team's *raw table* CDC stream couples you to their private schema — every column rename they make breaks you, and they can't refactor without a cross-team negotiation. In an interview, propose the outbox (or a translated "public events" topic) as the contract boundary, and call raw-table sharing out as the anti-pattern it is.

## Trade-offs & Failure Modes

**Replication slot bloat → primary disk fill.** The Postgres failure everyone learns the hard way. A slot pins WAL until its consumer confirms progress. If the connector is down or slow — or the slot is *forgotten after decommissioning a consumer* — WAL accumulates without bound on the **primary** until the disk fills and the database stops accepting writes. Your integration pipeline can take down your OLTP database. Mitigations: alert on `pg_replication_slots` retained-WAL bytes, set `max_slot_wal_keep_size` (Postgres 13+) to cap retention at the cost of invalidating a lagging slot, and treat slot removal as part of consumer decommissioning.

**Replication lag.** CDC is asynchronous; downstream is always seconds (or, during incidents, hours) behind. Any design that reads the derived store must tolerate staleness — read-your-writes needs a different mechanism (read from primary, or version-checked reads).

**MySQL binlog retention.** No slot to pin data: if a consumer lags past `binlog_expire_logs_seconds`, its position is simply gone and the only recovery is a full re-snapshot. Retention that's too long instead eats disk. Either way, lag monitoring is the control.

**Schema changes rippling downstream.** `ALTER TABLE` changes the shape of every subsequent event. Log-based connectors handle DDL tracking (Debezium parses MySQL DDL from the binlog; Postgres decodes per-relation metadata), and Schema Registry with compatibility rules keeps consumers from breaking on additive changes. Destructive changes (drop/rename/type change) still require an expand-migrate-contract dance coordinated with consumers — CDC doesn't exempt you from schema evolution discipline, it just moves where it bites.

**PK-less tables.** Without a primary key there's no event key: Kafka partitioning by key breaks, updates/deletes can't be matched to prior state, and Postgres requires `REPLICA IDENTITY FULL` (logging the entire old row on every update — expensive). Practical rule: every CDC-captured table has a PK, full stop.

**Duplicates and replays.** At-least-once means every consumer, forever, must be idempotent. One team writing a non-idempotent consumer ("send an SMS per event") discovers this during the first connector restart.

> **Deep dive:** Ordering is per-key, not global. Events for one row are totally ordered, but a transaction touching `orders` and `order_items` fans out to two topics with no cross-topic ordering — a consumer can see the item before the order. If a consumer needs transactional atomicity, use Debezium's transaction-metadata topic to buffer until it sees the transaction-end marker, or design consumers to tolerate transient referential gaps (usually the right call).

## Interview Follow-up Questions

**"Why not just have the service publish to Kafka after committing?"**
That's a dual write across two systems with no shared transaction: a crash between commit and publish loses the event; publish-then-commit can emit an event for a rolled-back write. CDC (or outbox + CDC) makes the DB commit the single atomic write and derives the event from it.

**"Outbox table vs CDC on the business tables directly — when do you choose which?"**
Direct table CDC for infrastructure-shaped consumers that genuinely want row state (search index, cache, warehouse). Outbox when other *services* consume, because it gives a designed, stable event contract and decouples them from your internal schema. Many systems run both simultaneously for different consumers.

**"How do you get ordering across two related tables in one transaction?"**
You don't get it for free — per-key ordering only. Options: emit a single outbox event per business transaction (best), consume Debezium's transaction metadata and buffer until transaction-end, or make consumers tolerant of transient inconsistency between related entities.

**"The connector was down for six hours. What breaks and how do you recover?"**
Postgres: the slot pins six hours of WAL — primary disk pressure is the immediate risk; on restart the connector resumes from the slot and drains the backlog (watch consumer lag and duplicate rate). MySQL: fine if within binlog retention; if the position expired, you must re-snapshot, and downstream must handle the resulting flood of duplicate upserts — which idempotent sinks do by design.

**"How do you backfill a brand-new consumer against a table with a billion rows?"**
Incremental snapshot (DBLog-style): read the table in PK-ordered chunks while streaming continues, using watermarks to deduplicate rows that changed mid-chunk. Avoids a long-running repeatable-read transaction and doesn't pause live change delivery. Trigger it per-table via Debezium's signal mechanism.

**"Consumers are seeing events but the sink must never double-apply. Exactly-once?"**
Frame it as effectively-once at the sink: idempotent upserts keyed by PK plus version/LSN fencing, or transactional sinks that store the source offset atomically with the data (the Kafka Connect sink pattern). True end-to-end exactly-once across arbitrary systems isn't achievable; idempotency is the honest answer.

**"How would you handle a `DELETE` in the downstream search index?"**
The change event has operation type `d` with the `before` image (given proper replica identity) — the consumer issues a delete by PK. This is precisely what polling-based capture can't do, and it's worth saying so. Debezium also emits a null-value tombstone so Kafka log compaction eventually drops the key.

**"What's the staleness story for the cache fed by CDC?"**
Bounded staleness equal to end-to-end pipeline lag — measure it (event source timestamp vs apply time) and alert on it. For read-your-writes flows, bypass the cache and hit the primary, or attach a version to the write and have reads validate against it. Never claim the CDC-fed cache is strongly consistent.

## Resources

- [Debezium documentation — connector architecture](https://debezium.io/documentation/reference/stable/) — the reference implementation's docs are the best practical description of snapshots, offsets, and per-database log mechanics.
- [Gunnar Morling — "Reliable Microservices Data Exchange With the Outbox Pattern"](https://debezium.io/blog/2019/02/19/reliable-microservices-data-exchange-with-the-outbox-pattern/) — the canonical outbox + CDC write-up, from Debezium's former lead.
- [Martin Kleppmann — "Turning the Database Inside-Out"](https://martin.kleppmann.com/2015/03/04/turning-the-database-inside-out.html) — the talk that made CDC an architectural philosophy rather than an ETL trick; also see DDIA chapter 11.
- [Netflix Tech Blog — "DBLog: A Generic Change-Data-Capture Framework"](https://netflixtechblog.com/dblog-a-generic-change-data-capture-framework-69351fb9099b) — the watermark-based interleaved snapshot algorithm, the answer to the billion-row backfill question.
- [Airbnb Engineering — "Capturing Data Evolution in a Service-Oriented Architecture" (SpinalTap)](https://medium.com/airbnb-engineering/capturing-data-evolution-in-a-service-oriented-architecture-72f7c643ee6f) — production CDC at scale on MySQL, with the failover and ordering problems named honestly.
- [Shopify Engineering — "Capturing Every Change From Shopify's Sharded Monolith"](https://shopify.engineering/capturing-every-change-shopify-sharded-monolith) — CDC across ~100 MySQL shards; good on sharding and schema-change realities.
- [Postgres docs — logical decoding and replication slots](https://www.postgresql.org/docs/current/logicaldecoding.html) — read this before you run a slot in production; the WAL-retention behavior described here is the root of the classic disk-fill incident.
