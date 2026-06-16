---
title: "Postgres Internals"
description: "Process-per-connection model, MVCC row versioning, WAL, and vacuum — how Postgres actually executes and survives crashes."
order: 1
status: stub
chapterType: concept
difficulty: intermediate
tags: [postgresql, mvcc, wal, vacuum]
---

## What & Why

- Postgres is the default database in most interview designs; internals fluency lets you defend it (or reject it) with specifics.
- The four pillars to master: process model, MVCC, WAL, vacuum — most production incidents trace to one of them.

## How It Works

- Process model: postmaster forking a backend per connection, shared buffers vs OS page cache, why connection pooling exists at all.
- MVCC: tuple versions with xmin/xmax, snapshots and visibility rules, no read locks — readers never block writers.
- WAL: write-ahead logging, checkpoints, full-page writes, crash recovery replay; how commit durability maps to `fsync`/`synchronous_commit`.
- Vacuum: dead tuple cleanup, freezing and transaction ID wraparound, autovacuum triggers and cost limits, HOT updates.

## Variations & Alternatives

- MySQL/InnoDB contrast: undo-log MVCC vs Postgres's in-place tuple versions; clustered vs heap storage.
- Aurora/Neon-style storage-disaggregated Postgres: WAL as the interface.

## Where It Shows Up in Interviews

- "Why do long-running transactions hurt Postgres?" (vacuum can't clean, bloat, wraparound risk).
- Justifying pooling (PgBouncer) in any design with >100 app connections.

## Trade-offs & Failure Modes

- Table/index bloat from update-heavy workloads; autovacuum falling behind under sustained writes.
- Checkpoint I/O spikes; idle-in-transaction sessions holding back the xmin horizon.
- Connection exhaustion: per-backend memory cost and context-switch overhead.

## Interview Follow-up Questions

- Walk through exactly what happens on COMMIT — what's on disk before the client gets an ack?
- Why does an UPDATE write a whole new row version, and when does HOT avoid index updates?
- What is transaction ID wraparound and how would you see it coming?

## Resources

- Curated links: Postgres docs (MVCC, WAL chapters), "The Internals of PostgreSQL" (interdb.jp), egor-rogov internals series, vacuum deep-dive posts.
