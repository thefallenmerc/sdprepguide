---
title: "Postgres on macOS: Tuning Lab"
description: "Install Postgres via Homebrew, load a realistic dataset with pgbench, and measure what shared_buffers, work_mem, and autovacuum actually do."
order: 4
status: stub
chapterType: hands-on
difficulty: intermediate
tags: [postgresql, macos, tuning, pgbench, lab]
---

## What & Why

- Tuning claims are cheap; this lab makes you measure them — before/after TPS numbers you can quote in interviews.
- Builds the local instance and dataset the slow-query lab reuses.

## How It Works

- What each knob touches: shared_buffers (cache hit ratio), work_mem (sort/hash spills), maintenance_work_mem, wal settings, autovacuum thresholds.
- pgbench as a repeatable workload generator; pg_stat_statements as the measurement backbone.

## Mac Setup (Apple Silicon / Homebrew)

- `brew install postgresql@17`, `brew services start postgresql@17`; config lives at `/opt/homebrew/var/postgresql@17/postgresql.conf`.
- Enable `pg_stat_statements` in `shared_preload_libraries`, restart, `CREATE EXTENSION`.
- Optional: `brew install pgcli` for a friendlier shell; note Apple Silicon paths (`/opt/homebrew`) vs Intel (`/usr/local`).

## Step-by-Step Lab

- Initialize pgbench at scale factor 50; capture baseline TPS and latency with default config.
- Raise shared_buffers and re-run; verify cache behavior via `pg_stat_database` blks_hit ratio and EXPLAIN (BUFFERS).
- Force a sort spill with tiny work_mem, observe "external merge" in EXPLAIN ANALYZE, then size work_mem to make it in-memory.
- Run an update-heavy workload, watch dead tuples in `pg_stat_user_tables`, trigger autovacuum, and measure bloat before/after.
- Inspect top queries by total time in pg_stat_statements and record the lab's findings as a tuning checklist.

## Variations & Alternatives

- Repeat under a `postgres:17` container (colima/Docker Desktop) to compare brew vs container I/O behavior.
- Try `synchronous_commit=off` and quantify the durability-for-latency trade.

## Where It Shows Up in Interviews

- Concrete cause-and-effect stories ("work_mem spill doubled query time; here's how I saw it") beat memorized defaults.

## Trade-offs & Failure Modes

- Laptop SSD vs production storage: which lab numbers transfer and which don't.
- Over-sizing work_mem: per-sort, per-connection multiplication danger.

## Interview Follow-up Questions

- How would you detect that queries are spilling to disk in production?
- Which two metrics tell you autovacuum is falling behind?

## Resources

- Curated links: pgbench docs, postgresqlco.nf annotated config, PGTune, pg_stat_statements docs, tuning talks (Christophe Pettus).
