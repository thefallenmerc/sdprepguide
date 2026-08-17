---
title: "Postgres Internals"
description: "Process-per-connection model, MVCC row versioning, WAL, and vacuum — how Postgres actually executes queries and survives crashes."
order: 1
status: complete
chapterType: concept
difficulty: intermediate
tags: [postgresql, mvcc, wal, vacuum, buffer-manager]
companies: [Amazon, Stripe, Datadog, GitLab, Instacart]
---

## What & Why

Postgres is the default relational database in most interview designs, and "we'd use Postgres" is only a credible answer if you can defend *how* it behaves under load. Four subsystems explain nearly every production incident, latency cliff, and scaling limit you will ever be asked about:

1. The **process model** — one OS process per connection — which is why `PgBouncer` exists.
2. **MVCC** — multi-version concurrency control — which is why readers never block writers, and why `UPDATE` is secretly an insert.
3. The **WAL** (write-ahead log) — which is why a `COMMIT` is durable and how replicas stay in sync.
4. **Vacuum** — which is why an update-heavy table bloats and why a forgotten long transaction can threaten to shut your database down.

> **Interview tip:** When an interviewer asks "why Postgres?", the weak answer is "it's reliable and open source." The strong answer names a mechanism: "MVCC gives me lock-free reads, WAL gives me point-in-time recovery and streaming replicas, and I know its failure modes — bloat and XID wraparound — well enough to operate it."

This chapter is the mental model that the [indexes and query planner](/courses/tech-deep-dives/postgresql/indexes-and-the-query-planner/) chapter and the two hands-on labs build on.

## How It Works

### The process model

Postgres is a **multi-process** system, not a multi-threaded one. A supervisor process — the **postmaster** — listens on port 5432. For every new client connection it `fork()`s a dedicated **backend** process that handles all queries for that session until disconnect.

```mermaid
flowchart TD
  Client1[Client] -->|connect| PM[Postmaster<br/>listener]
  Client2[Client] -->|connect| PM
  PM -->|fork| B1[Backend 1]
  PM -->|fork| B2[Backend 2]
  subgraph Shared Memory
    SB[(shared_buffers)]
    WB[(WAL buffers)]
  end
  B1 --> SB
  B2 --> SB
  B1 --> WB
  B2 --> WB
  subgraph Background Workers
    CKPT[Checkpointer]
    BGW[Background writer]
    WW[WAL writer]
    AV[Autovacuum launcher]
  end
  CKPT --> SB
  BGW --> SB
  WW --> WB
```

Each backend costs real memory — a base footprint plus per-operation allocations like `work_mem`. This is the single most important operational fact about Postgres: **a connection is expensive**, so a few thousand idle connections can exhaust memory and drown the scheduler in context switches long before they do any useful work. That cost is the entire justification for a pooler; see the [pooling chapter](/courses/tech-deep-dives/postgresql/replication-partitioning-and-connection-pooling/).

Memory is split between **shared memory**, visible to every backend, and **local memory**, private to one backend:

| Region | Scope | Governs |
|---|---|---|
| `shared_buffers` | Shared | The page cache Postgres manages itself (default 128MB; tune to ~25% of RAM) |
| WAL buffers | Shared | In-flight WAL records before flush |
| `work_mem` | Per operation, per backend | Sort/hash memory before spilling to disk |
| `maintenance_work_mem` | Per maintenance op | VACUUM, index builds |

Note that `shared_buffers` is *not* the whole story — Postgres relies on the OS page cache underneath it, so a page can be cached twice. That double-caching is why the tuning rule of thumb is ~25% of RAM to `shared_buffers`, not 80%.

### MVCC and tuple visibility

Postgres never updates a row in place for concurrent readers. Every row version (a **tuple**) carries hidden system columns, the two that matter being:

- `xmin` — the transaction ID (XID) that created this version.
- `xmax` — the XID that deleted or superseded it (0 if still live).

A transaction takes a **snapshot** — the set of XIDs committed at the moment it began (under `READ COMMITTED`, at the start of each statement). A tuple is **visible** to that snapshot if its `xmin` is committed-and-visible and its `xmax` is not. This is how Postgres gives every transaction a consistent view without read locks: **readers never block writers, and writers never block readers.**

```mermaid
sequenceDiagram
  participant T1 as Txn 1 (writer)
  participant Heap
  participant T2 as Txn 2 (reader)
  T1->>Heap: UPDATE row → new tuple (xmin=101)<br/>old tuple gets xmax=101
  T2->>Heap: SELECT (snapshot before 101 commits)
  Heap-->>T2: sees OLD tuple (xmax=101 not yet committed)
  T1->>Heap: COMMIT
  Note over Heap: old tuple now dead → future vacuum reclaims it
```

The consequence: an `UPDATE` writes an **entirely new tuple** and marks the old one dead. A `DELETE` just sets `xmax`. The dead versions accumulate as **bloat** until vacuum reclaims them. This design is the mirror image of MySQL/InnoDB, which keeps the current row in place and stores old versions in a separate undo log — a trade-off covered in [transaction isolation and MVCC](/courses/system-design-patterns/storage-engines/transaction-isolation-and-mvcc/).

> **Deep dive:** Because dead tuples pile up in the same heap, a table that is updated 10 times per row can occupy 10x its logical size if vacuum falls behind. This is why "update the same counter row constantly" is a Postgres anti-pattern.

### The Write-Ahead Log

Durability comes from the WAL. The rule is simple and absolute: **a change is written to the WAL and flushed to disk before the corresponding data pages are.** On `COMMIT`, Postgres writes a commit record to the WAL and (by default) `fsync`s it. Only then does the client get its acknowledgment.

Walk through exactly what is on disk at COMMIT:

1. The modified pages sit dirty in `shared_buffers` — **not yet** on the data files.
2. The WAL records describing those changes are flushed to the WAL segment on disk.
3. The client receives `COMMIT` acknowledgment.

The dirty data pages are written lazily, later, by the **checkpointer**. A **checkpoint** flushes all dirty buffers and records a point from which crash recovery can start. On restart after a crash, Postgres **replays** WAL from the last checkpoint forward, redoing every committed change. Because a crash can tear an 8KB page mid-write, Postgres also writes **full-page images** to the WAL the first time a page is touched after a checkpoint (`full_page_writes`), which is why WAL volume spikes right after each checkpoint.

`synchronous_commit` controls the durability/latency trade:

| Setting | Behavior | Risk |
|---|---|---|
| `on` (default) | fsync WAL before ack | None; slower commits |
| `off` | ack before fsync; flush within `wal_writer_delay` | Lose last ~200ms of commits on crash (no corruption) |
| `remote_apply` | wait for a sync replica to apply | Highest latency; zero-loss failover |

The WAL is also the interface for replication and for storage-disaggregated systems like Amazon Aurora and Neon, where "the log *is* the database." See the [write-ahead log pattern](/courses/system-design-patterns/storage-engines/write-ahead-log/).

### The buffer manager and HOT updates

When a backend needs a page, it looks in `shared_buffers`. A hit avoids I/O entirely; a miss reads from the OS/disk into a buffer, evicting a victim via a clock-sweep algorithm. Dirty victims must be WAL-flushed before eviction. The `blks_hit / (blks_hit + blks_read)` ratio from `pg_stat_database` is your cache-hit metric — you will measure it in the [tuning lab](/courses/tech-deep-dives/postgresql/postgres-on-macos-tuning-lab/).

**HOT (Heap-Only Tuple) updates** are a key optimization. Normally an `UPDATE` must insert a new tuple *and* add a pointer to it in every index. But if (a) no indexed column changed and (b) the new tuple fits on the same page, Postgres does a **HOT update**: it chains the new version on the same page and skips all index updates. HOT dramatically reduces index bloat and write amplification for update-heavy tables — which is why leaving `fillfactor` headroom on hot tables pays off.

### Vacuum, freezing, and XID wraparound

**Vacuum** reclaims space from dead tuples and, critically, **freezes** old tuples. XIDs are 32-bit and wrap around after ~4 billion transactions. Postgres treats XIDs as a circular space where "older" means "in the past half." A tuple older than `autovacuum_freeze_max_age` must be marked **frozen** (permanently visible) before its XID falls into the future half — otherwise it would suddenly appear to be from the future and become invisible, causing catastrophic data loss.

To prevent this, if a table approaches wraparound, Postgres launches an **aggressive anti-wraparound autovacuum**, and if that still can't keep up it will **refuse new write transactions** to protect the data. A production Postgres going read-only because of wraparound is a genuine outage — usually caused by autovacuum being disabled or a long-running transaction pinning the `xmin` horizon so vacuum can't advance.

> **Pitfall:** A single idle-in-transaction session or a forgotten replication slot holds the `xmin` horizon back. Vacuum cannot clean any tuple newer than the oldest running transaction, so bloat grows unbounded and wraparound risk climbs — even though the database looks busy and healthy.

**Autovacuum** triggers per table when dead tuples exceed `autovacuum_vacuum_threshold + autovacuum_vacuum_scale_factor * reltuples` (default scale factor 0.2, i.e. 20% of the table). On large tables 20% is a lot of bloat, so lowering the scale factor for big hot tables is standard tuning.

## Variations & Alternatives

- **MySQL/InnoDB**: current row updated in place, old versions in a rollback/undo segment, clustered (primary-key-ordered) storage instead of Postgres's heap. InnoDB has no vacuum problem but pays purge and undo-tablespace costs, and secondary indexes store the PK not a physical pointer.
- **Aurora / Neon**: separate compute from a distributed storage layer that consumes the WAL stream directly, so checkpoints and full-page writes work differently; the compute node ships WAL, storage materializes pages.
- **CockroachDB / Spanner**: distributed MVCC keyed on commit timestamps rather than a single-node XID counter — no wraparound, but a global-clock/consensus cost instead.

## Where It Shows Up in Interviews

- "Why do long-running transactions hurt Postgres?" — they pin the `xmin` horizon, block vacuum, grow bloat, and raise wraparound risk.
- Justifying a pooler in any design with more than ~100–200 app connections.
- "Walk me through crash recovery" — checkpoint + WAL replay.
- Explaining stale reads on a replica, which is WAL apply lag (next chapter).

## Trade-offs & Failure Modes

| Failure mode | Cause | Signal | Mitigation |
|---|---|---|---|
| Table/index bloat | Update/delete-heavy load, vacuum behind | Table size ≫ live rows | Tune autovacuum, lower scale factor, HOT-friendly `fillfactor` |
| XID wraparound | Autovacuum off, or `xmin` pinned by long txn | `age(datfrozenxid)` climbing | Kill long txns, let anti-wraparound vacuum run |
| Checkpoint I/O spikes | Too-infrequent checkpoints flushing huge batches | Latency sawtooth | Spread with `checkpoint_completion_target`, tune `max_wal_size` |
| Connection exhaustion | Per-backend memory + context switches | `too many clients` errors | PgBouncer transaction pooling |
| Replication slot fills disk | Disconnected/lagging consumer slot | WAL dir growing unbounded | Monitor slots, set `max_slot_wal_keep_size` |

## Interview Follow-up Questions

**Walk through exactly what happens on COMMIT — what's on disk before the client gets an ack?**
The modified data pages are still dirty in `shared_buffers`. What is guaranteed on disk is the WAL: Postgres writes the commit record and `fsync`s the WAL segment, then acks the client. Data pages are flushed later by the checkpointer; crash recovery replays WAL to reconstruct them.

**Why does an UPDATE write a whole new row version, and when does HOT avoid the index work?**
MVCC keeps old versions visible to concurrent snapshots, so an update inserts a new tuple and marks the old one dead. If no indexed column changed and the new tuple fits on the same page, a HOT update chains it in-page and skips updating every index — cutting write amplification and index bloat.

**What is transaction ID wraparound and how would you see it coming?**
XIDs are 32-bit and wrap at ~2 billion in the visible range; unfrozen old tuples would appear to be from the future and vanish. Monitor `age(datfrozenxid)` per database and `age(relfrozenxid)` per table; rising age means vacuum-for-freeze isn't keeping up. Postgres will force anti-wraparound vacuums and ultimately reject writes to protect data.

**Why do readers never block writers in Postgres?**
Because a reader works from a snapshot against immutable tuple versions — a writer creates a *new* version rather than mutating the one the reader can see. No shared read locks are needed for consistency at `READ COMMITTED`/`REPEATABLE READ`.

**A table is 40GB but holds 2GB of live rows. What happened and how do you fix it?**
Bloat: dead tuples vacuum never reclaimed, usually because a long transaction or replication slot pinned the `xmin` horizon, or autovacuum was too conservative. Fix the blocker, then `VACUUM` (space becomes reusable) or `VACUUM FULL`/`pg_repack` (returns space to the OS, the latter without an exclusive lock).

**What does a checkpoint do and why can it cause latency spikes?**
It flushes all dirty buffers to data files and records a recovery start point. If checkpoints are infrequent, each one flushes a huge batch of pages, saturating I/O. Spread the write with `checkpoint_completion_target` near 0.9 and size `max_wal_size` so checkpoints are time-driven, not forced by WAL volume.

**Why is `shared_buffers` typically only ~25% of RAM?**
Because Postgres also benefits from the OS page cache; a page can live in both. Giving Postgres 80% would starve the OS cache and double-buffer without net benefit, so ~25% leaves room for the kernel cache plus per-backend `work_mem`.

## Resources

- **PostgreSQL docs — Chapter 13 (Concurrency Control) and Chapter 30 (WAL)** — the authoritative reference on MVCC visibility and write-ahead logging.
- **"The Internals of PostgreSQL" (interdb.jp/pg)** — Hironobu Suzuki's free book with excellent diagrams of the buffer manager, vacuum, and MVCC.
- **Egor Rogov, "PostgreSQL 14 Internals"** — the deepest freely available treatment of MVCC, WAL, and vacuum; the isolation and vacuum chapters are gold.
- **Postgres docs — "Routine Vacuuming"** — the definitive explanation of freezing and XID wraparound prevention.
- **"Why Uber Engineering Switched from Postgres to MySQL"** — a controversial but instructive read on write amplification and replication of Postgres's tuple model (read the rebuttals too).
- **Citus/Crunchy Data blog — "Postgres bloat"** — practical bloat detection queries and remediation with `pg_repack`.
