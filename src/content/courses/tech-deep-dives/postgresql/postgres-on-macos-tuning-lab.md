---
title: "Postgres on macOS: Tuning Lab"
description: "Install Postgres via Homebrew on Apple Silicon, load a pgbench dataset, and measure what shared_buffers, work_mem, and autovacuum actually do."
order: 4
status: complete
chapterType: hands-on
difficulty: intermediate
tags: [postgresql, macos, tuning, pgbench, pg-stat-statements, lab]
companies: [Amazon, Datadog, Stripe, Heroku, GitLab]
---

## What & Why

Tuning claims are cheap in interviews — "I'd raise `shared_buffers`" means nothing without a number behind it. This lab makes you *measure* each knob on your own machine so you can say "raising `work_mem` from 4MB to 64MB turned an external-merge sort into an in-memory sort and cut the query from 900ms to 280ms — here's the `EXPLAIN` before and after." That specificity is what lands a senior signal.

It also builds the local Postgres instance and dataset that the [Diagnose a Slow Query](/courses/tech-deep-dives/postgresql/diagnose-a-slow-query/) lab reuses, so do this one first. The concepts behind every knob live in [Postgres Internals](/courses/tech-deep-dives/postgresql/postgres-internals/).

> **Note:** Laptop SSD numbers are directional, not production truth — absolute TPS won't transfer, but the *cause-and-effect* (spill vs no-spill, cache hit vs miss) does. That's the point.

## How It Works

The knobs you'll touch and what each controls:

| GUC | Default | What it governs | Lab effect you'll see |
|---|---|---|---|
| `shared_buffers` | 128MB | Postgres-managed page cache | `blks_hit` ratio, `Buffers: shared hit` in plans |
| `work_mem` | 4MB | Per-sort/hash memory before spilling | "external merge Disk" vs "quicksort Memory" |
| `maintenance_work_mem` | 64MB | VACUUM / index-build memory | Faster `CREATE INDEX`, vacuum |
| `effective_cache_size` | 4GB | Planner's *estimate* of total cache | Favors index scans when higher |
| `autovacuum_*` | various | Dead-tuple cleanup cadence | `n_dead_tup` rising then reclaimed |

`pgbench` is Postgres's built-in load generator (a simple banking OLTP workload), and **`pg_stat_statements`** is the extension that aggregates execution stats per normalized query — your measurement backbone.

The lab is a disciplined change-one-thing-and-measure loop:

```mermaid
flowchart LR
  BL[Capture baseline<br/>TPS + plan] --> CH[Change ONE GUC<br/>shared_buffers / work_mem]
  CH --> RS[Restart or SET]
  RS --> ME[Re-measure<br/>pgbench + EXPLAIN BUFFERS]
  ME --> CMP{Better?}
  CMP -->|yes| KEEP[Record delta + why]
  CMP -->|no| REV[Revert, form new hypothesis]
  KEEP --> CH
  REV --> CH
```

## Mac Setup (Apple Silicon / Homebrew)

On Apple Silicon, Homebrew lives under `/opt/homebrew` (Intel Macs use `/usr/local` — adjust paths accordingly).

```bash
# 1. Install Postgres 16 and start it as a background service
brew install postgresql@16
brew services start postgresql@16

# 2. Put the versioned bin dir on PATH for this shell
export PATH="/opt/homebrew/opt/postgresql@16/bin:$PATH"

# 3. Verify the server is up (Homebrew creates a DB named after your macOS user)
psql postgres -c "SELECT version();"
```

Expected output:

```
                                          version
------------------------------------------------------------------------------------------
 PostgreSQL 16.x on aarch64-apple-darwin..., compiled by Apple clang ...
(1 row)
```

Enable `pg_stat_statements` — it must be preloaded, which requires a restart:

```bash
# Config file location on Apple Silicon:
#   /opt/homebrew/var/postgresql@16/postgresql.conf
psql postgres -c "ALTER SYSTEM SET shared_preload_libraries = 'pg_stat_statements';"
brew services restart postgresql@16
psql postgres -c "CREATE EXTENSION IF NOT EXISTS pg_stat_statements;"
```

Optional niceties:

```bash
brew install pgcli   # friendlier autocompleting shell (optional)
```

> **Pitfall:** `ALTER SYSTEM SET shared_preload_libraries` writes to `postgresql.auto.conf` but does **not** take effect until a full restart — not a reload. If `CREATE EXTENSION` errors with "must be loaded via shared_preload_libraries", you skipped the `brew services restart`.

## Step-by-Step Lab

### Step 1 — Create a database and load pgbench data

```bash
createdb tuninglab
pgbench -i -s 50 tuninglab      # -s 50 ≈ 5,000,000 rows in pgbench_accounts (~800MB)
```

Expected tail of output:

```
generating data (client-side)...
5000000 of 5000000 tuples (100%) done (elapsed 6.42 s, remaining 0.00 s)
vacuuming...
creating primary keys...
done in 12.31 s (drop tables 0.01 s, create tables 0.02 s, client-side generate 6.60 s, vacuum 1.98 s, primary keys 3.70 s).
```

### Step 2 — Capture a baseline TPS with default config

```bash
psql tuninglab -c "SHOW shared_buffers;"     # expect 128MB
pgbench -c 10 -j 2 -T 30 -S tuninglab        # -S = read-only (SELECT) workload
```

Expected (numbers vary by machine — record *yours*):

```
transaction type: <builtin: select only>
scaling factor: 50
number of clients: 10
number of threads: 2
duration: 30 s
number of transactions actually processed: 1284530
latency average = 0.233 ms
tps = 42817.6 (without initial connection latency)
```

Write down this TPS. This is your control.

### Step 3 — Raise shared_buffers and re-measure cache behavior

Reset the cache counters, then check the current hit ratio:

```bash
psql tuninglab -c "SELECT pg_stat_reset();"
pgbench -c 10 -j 2 -T 15 -S tuninglab >/dev/null
psql tuninglab -c "
  SELECT blks_hit, blks_read,
         round(100.0*blks_hit/nullif(blks_hit+blks_read,0),2) AS hit_pct
  FROM pg_stat_database WHERE datname='tuninglab';"
```

Now raise `shared_buffers` from 128MB to 1GB and restart:

```bash
psql tuninglab -c "ALTER SYSTEM SET shared_buffers = '1GB';"
psql tuninglab -c "ALTER SYSTEM SET effective_cache_size = '4GB';"
brew services restart postgresql@16
psql tuninglab -c "SELECT pg_stat_reset();"
pgbench -c 10 -j 2 -T 15 -S tuninglab >/dev/null
psql tuninglab -c "
  SELECT round(100.0*blks_hit/nullif(blks_hit+blks_read,0),2) AS hit_pct
  FROM pg_stat_database WHERE datname='tuninglab';"
```

Expected: the hit ratio climbs toward `99.9`+ once the working set fits in `shared_buffers`, and `blks_read` (actual disk/OS reads) drops sharply. On a laptop the TPS gain may be modest because the OS page cache was already serving the data — call that out; it's the double-caching effect from the internals chapter.

### Step 4 — Force a sort spill, then size work_mem to fix it

Run a query that must sort the whole accounts table with the default 4MB `work_mem`:

```bash
psql tuninglab -c "SET work_mem='4MB';
  EXPLAIN (ANALYZE, BUFFERS)
  SELECT aid FROM pgbench_accounts ORDER BY abalance;"
```

Expected — note the **external merge Disk** and the temp-file reads:

```
 Sort  (cost=... rows=5000000 ...) (actual time=1650.2..2410.7 rows=5000000 loops=1)
   Sort Key: abalance
   Sort Method: external merge  Disk: 88304kB
   Buffers: shared hit=... read=..., temp read=11038 written=11038
 ...
 Execution Time: 2637.145 ms
```

Now give the sort enough memory and re-run:

```bash
psql tuninglab -c "SET work_mem='256MB';
  EXPLAIN (ANALYZE, BUFFERS)
  SELECT aid FROM pgbench_accounts ORDER BY abalance;"
```

Expected — the method flips to **quicksort Memory** and `temp read/written` disappears:

```
 Sort  (cost=... rows=5000000 ...) (actual time=980.4..1290.1 rows=5000000 loops=1)
   Sort Key: abalance
   Sort Method: quicksort  Memory: 447963kB
   Buffers: shared hit=...   (no temp read/written)
 ...
 Execution Time: 1454.882 ms
```

The disappearance of `temp read/written` is the proof — that's the in-memory vs on-disk sort you can describe in an interview.

> **Pitfall:** `work_mem` is **per sort/hash node, per connection**, not global. A query with 3 sorts × 100 connections at 256MB can request 75GB. Set it modestly globally and raise it per-session for known-heavy queries (`SET work_mem` before the statement).

### Step 5 — Watch dead tuples and autovacuum on an update-heavy workload

```bash
# Reset stats, then hammer updates for 30s (default pgbench = UPDATE-heavy TPC-B)
psql tuninglab -c "SELECT pg_stat_reset();"
pgbench -c 8 -j 2 -T 30 tuninglab >/dev/null
psql tuninglab -c "
  SELECT relname, n_live_tup, n_dead_tup, last_autovacuum
  FROM pg_stat_user_tables WHERE relname='pgbench_accounts';"
```

Expected — dead tuples have accumulated from all the in-place-superseded row versions:

```
     relname      | n_live_tup | n_dead_tup |        last_autovacuum
------------------+------------+------------+-------------------------------
 pgbench_accounts |    5000000 |     143927 | 2026-08-17 10:22:05.11+00
```

Trigger a manual vacuum and confirm reclamation:

```bash
psql tuninglab -c "VACUUM (VERBOSE, ANALYZE) pgbench_accounts;"
psql tuninglab -c "SELECT n_dead_tup FROM pg_stat_user_tables WHERE relname='pgbench_accounts';"
```

Expected: `n_dead_tup` drops back toward `0`. The two metrics that tell you autovacuum is falling behind in production: a persistently **high and rising `n_dead_tup`**, and a **stale `last_autovacuum`** relative to write volume.

### Step 6 — Find the heaviest queries with pg_stat_statements

```bash
psql tuninglab -c "
  SELECT round(total_exec_time::numeric,1) AS total_ms,
         calls,
         round(mean_exec_time::numeric,3) AS mean_ms,
         left(query,60) AS query
  FROM pg_stat_statements
  ORDER BY total_exec_time DESC
  LIMIT 5;"
```

Expected — ranked by **total** time (frequency × cost), which is what actually loads the database:

```
 total_ms  | calls  | mean_ms |                     query
-----------+--------+---------+-----------------------------------------------
 18422.6   | 512340 |   0.036 | UPDATE pgbench_accounts SET abalance = aba...
  9310.2   | 512340 |   0.018 | SELECT abalance FROM pgbench_accounts WHER...
   ...
```

Record your findings as a tuning checklist: baseline vs tuned TPS, hit ratio before/after, the sort-spill fix, and the top queries by total time.

### Teardown

```bash
dropdb tuninglab
# Optional: revert the config changes you made
psql postgres -c "ALTER SYSTEM RESET shared_buffers;"
psql postgres -c "ALTER SYSTEM RESET effective_cache_size;"
brew services stop postgresql@16
# Full removal (optional):
# brew uninstall postgresql@16 && rm -rf /opt/homebrew/var/postgresql@16
```

## Variations & Alternatives

- **Container comparison** — run `docker run -e POSTGRES_PASSWORD=x -p 5433:5432 postgres:16` (via Colima or Docker Desktop) and repeat Step 2 to compare brew-native vs container I/O; the virtualized filesystem usually shows different write latency.
- **`synchronous_commit=off`** — set it, re-run the UPDATE workload, and quantify the TPS gain against the durability cost (you risk losing the last ~200ms of commits on crash). A great "durability-for-latency knob" story.
- **PGTune / postgresqlco.nf** — generate a starting config for a given RAM/core/workload and diff it against defaults to see what a tuner actually changes.

## Where It Shows Up in Interviews

Concrete cause-and-effect beats memorized defaults every time. "I lowered `work_mem` and watched a sort spill to disk in `EXPLAIN`, then sized it up and the temp files vanished" demonstrates you've operated the database, not just read about it. Interviewers use these to separate people who've run Postgres from people who've only configured it once.

## Trade-offs & Failure Modes

- **Laptop SSD vs production storage**: relative effects transfer (spill vs no-spill), absolute TPS does not. NVMe on a MacBook can mask `random_page_cost` effects that dominate on networked storage.
- **Over-sizing `work_mem`**: per-sort × per-connection multiplication can OOM the box; the danger scales with concurrency, not just the value.
- **Over-sizing `shared_buffers`** past ~40% of RAM starves the OS page cache and double-buffers, often *reducing* throughput.
- **Measuring on a cold cache**: the first run reads from disk, later runs from cache — always warm up and take the steady-state number.

## Interview Follow-up Questions

**How would you detect that queries are spilling to disk in production?**
Watch for `temp_files` / `temp_bytes` climbing in `pg_stat_database`, set `log_temp_files = 0` to log every temp-file spill, and look for "Sort Method: external merge Disk" or "Batches: N" in captured plans (e.g. via `auto_explain`). Rising temp I/O means `work_mem` is too small for those queries.

**Which two metrics tell you autovacuum is falling behind?**
A persistently high and growing `n_dead_tup` in `pg_stat_user_tables`, and a stale `last_autovacuum` timestamp relative to the table's write rate. Table size growing while live-row count is flat (bloat) is the confirming third signal.

**Why is `shared_buffers` usually only ~25% of RAM, not 80%?**
Postgres relies on the OS page cache underneath its own buffer cache, so pages can be double-cached. Allocating most of RAM to `shared_buffers` starves the kernel cache and wastes memory to duplication, and leaves nothing for per-connection `work_mem`; ~25% balances the two caches.

**You raised `work_mem` and the box ran out of memory — why?**
`work_mem` is allocated per sort/hash/aggregate node, per connection — not once globally. A complex query with several sorts across many concurrent connections multiplies the value manyfold. Keep the global default modest and raise it per-session only for specific heavy queries.

**What does `pg_stat_statements` order-by-`total_exec_time` tell you that `mean_exec_time` doesn't?**
Total time = mean × calls, so it surfaces the queries that actually consume the most database time — a 0.03ms query called 10 million times outweighs a 2-second report run once. You optimize by total load, not by which single execution looks slowest.

**How do you make these lab findings credible for production despite laptop hardware?**
By reporting the *mechanism and relative deltas* (spill eliminated, hit ratio 92%→99.9%, plan node changed) rather than absolute TPS, and by noting which effects are storage-dependent (`random_page_cost`, checkpoint I/O) versus hardware-independent (a sort fitting in memory, a partition pruned).

## Resources

- **PostgreSQL docs — `pgbench`** — every flag for scale factor, clients, threads, and the built-in scripts.
- **PostgreSQL docs — `pg_stat_statements`** — column meanings and how to reset/normalize.
- **postgresqlco.nf** — annotated, searchable reference for every GUC with sane ranges and cross-links to the docs.
- **PGTune (pgtune.leopard.in.ua)** — quick starting configs by RAM/cores/workload; good for diffing against defaults.
- **Christophe Pettus — "PostgreSQL Configuration for Humans" (talk/slides)** — the canonical, opinionated walkthrough of which knobs matter and which don't.
- **Crunchy Data / EDB blogs on `work_mem` and `shared_buffers` sizing** — practical, numbers-driven tuning guidance.
