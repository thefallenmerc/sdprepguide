---
title: "Diagnose a Slow Query"
description: "A guided investigation: take a deliberately slow query from symptom to fix with EXPLAIN (ANALYZE, BUFFERS), pg_stat_statements, and the right index."
order: 5
status: complete
chapterType: hands-on
difficulty: advanced
tags: [postgresql, explain, performance, debugging, keyset-pagination, lab]
companies: [Google, Stripe, Datadog, Shopify, Robinhood]
---

## What & Why

"Tell me about a slow query you fixed" is a near-guaranteed interview prompt, and behavioral rounds reward a crisp *methodology*, not a lucky guess. This lab manufactures that story end-to-end on a table you build yourself, so you can narrate the full loop: **measure → read the plan → hypothesize → change one thing → re-measure**. Every claim from the [Indexes & the Query Planner](/courses/tech-deep-dives/postgresql/indexes-and-the-query-planner/) chapter gets validated here with real `EXPLAIN (ANALYZE, BUFFERS)` output.

It reuses the Homebrew Postgres and `pg_stat_statements` from the [tuning lab](/courses/tech-deep-dives/postgresql/postgres-on-macos-tuning-lab/) — do that setup first.

## How It Works

The discipline is a loop, and the golden rule is **change exactly one thing between measurements** so every improvement has a known cause.

> **Interview tip:** Interviewers grade the loop, not the answer. Say "I'd start from `pg_stat_statements` to find the real offender, capture `EXPLAIN (ANALYZE, BUFFERS)`, and change one thing at a time" before you touch a single index — that framing signals you've actually done this in production.

```mermaid
flowchart TD
  S[Symptom:<br/>query slow / high total_time] --> M[Measure:<br/>EXPLAIN ANALYZE BUFFERS]
  M --> R[Read plan:<br/>find expensive node,<br/>est vs actual rows,<br/>shared read count]
  R --> H[Hypothesize root cause:<br/>missing index? non-sargable?<br/>stale stats? bad pagination?]
  H --> C[Change ONE thing]
  C --> V[Re-measure same query]
  V --> D{Fixed?}
  D -->|no| R
  D -->|yes| W[Write incident summary]
```

The three signals you read off every plan:

- **Estimated vs actual `rows`** — a large gap means the planner was mis-informed (stale stats or correlation), which is *why* it picked a bad plan.
- **The dominant node's `actual time` × `loops`** — where the wall-clock time actually goes.
- **`Buffers: shared read`** — pages fetched from disk/OS; the hardware-independent ground truth of how much data the query touched.

## Mac Setup (Apple Silicon / Homebrew)

Assuming Postgres 16 is installed and running from the tuning lab:

```bash
export PATH="/opt/homebrew/opt/postgresql@16/bin:$PATH"
brew services start postgresql@16     # if not already running
createdb slowlab
```

If you skipped the tuning lab: `brew install postgresql@16 && brew services start postgresql@16`, and enable `pg_stat_statements` per that chapter's setup.

## Step-by-Step Lab

### Step 1 — Seed a realistic multi-million-row schema

```bash
psql slowlab <<'SQL'
CREATE TABLE users (
  id          bigint PRIMARY KEY,
  email       text,
  created_at  timestamptz
);
INSERT INTO users
SELECT g, 'user'||g||'@example.com', now() - (g % 1000 || ' days')::interval
FROM generate_series(1, 500000) g;

CREATE TABLE orders (
  id          bigserial PRIMARY KEY,
  user_id     bigint NOT NULL,
  status      text NOT NULL,
  amount_cents integer NOT NULL,
  created_at  timestamptz NOT NULL
);
INSERT INTO orders (user_id, status, amount_cents, created_at)
SELECT (random()*499999)::bigint + 1,
       (ARRAY['pending','paid','shipped','cancelled'])[1 + (random()*3)::int],
       (random()*20000)::int,
       now() - (random()*365 || ' days')::interval
FROM generate_series(1, 5000000);

ANALYZE users;
ANALYZE orders;
SQL
```

This creates 500K users and **5,000,000 orders** with no index on `orders.user_id` or `orders.created_at` — the deliberate pathology.

### Step 2 — Reproduce the slow query and read its plan

The query: recent paid orders for one user.

```bash
psql slowlab -c "
  EXPLAIN (ANALYZE, BUFFERS)
  SELECT id, amount_cents, created_at
  FROM orders
  WHERE user_id = 12345 AND status = 'paid'
  ORDER BY created_at DESC
  LIMIT 20;"
```

Expected — a **sequential scan over all 5M rows**, high `shared read`, and a big estimate error is unlikely here but the cost is all in the scan:

```
 Limit  (cost=... rows=20 ...) (actual time=402.11..402.14 rows=20 loops=1)
   ->  Sort  (cost=... rows=2503 ...) (actual time=402.10..402.12 rows=20 loops=1)
         Sort Key: created_at DESC
         Sort Method: top-N heapsort  Memory: 27kB
         ->  Seq Scan on orders  (cost=0.00..110854.00 rows=2503 ...)
                                 (actual time=0.34..398.55 rows=2481 loops=1)
               Filter: ((user_id = 12345) AND (status = 'paid'))
               Rows Removed by Filter: 4997519
               Buffers: shared hit=1024 read=60830
 Planning Time: 0.19 ms
 Execution Time: 402.20 ms
```

Read it: **`Seq Scan` … `Rows Removed by Filter: 4997519`** — Postgres scanned 5M rows to keep ~2,481, reading 60,830 pages from disk. That's the smoking gun.

### Step 3 — Add the right composite index and re-measure

Equality columns first (`user_id`, `status`), the sort/range column last (`created_at`), so the index can both filter and supply the order:

```bash
psql slowlab -c "
  CREATE INDEX idx_orders_user_status_created
  ON orders (user_id, status, created_at DESC);"
psql slowlab -c "
  EXPLAIN (ANALYZE, BUFFERS)
  SELECT id, amount_cents, created_at
  FROM orders
  WHERE user_id = 12345 AND status = 'paid'
  ORDER BY created_at DESC
  LIMIT 20;"
```

Expected — an **index scan, no sort node, a handful of buffers**, ~1000x faster:

```
 Limit  (cost=0.43..8.71 rows=20 ...) (actual time=0.041..0.088 rows=20 loops=1)
   ->  Index Scan using idx_orders_user_status_created on orders
         (cost=0.43..1036.20 rows=2503 ...) (actual time=0.039..0.083 rows=20 loops=1)
         Index Cond: ((user_id = 12345) AND (status = 'paid'))
         Buffers: shared hit=6 read=3
 Planning Time: 0.31 ms
 Execution Time: 0.112 ms
```

The `ORDER BY` disappeared because the index already returns rows in `created_at DESC` order, and `shared read` fell from 60,830 to single digits. **402ms → 0.11ms.** That before/after pair is your interview artifact.

### Step 4 — The non-sargable predicate trap

A common real bug: wrapping the indexed column in a function defeats the index.

```bash
psql slowlab -c "
  EXPLAIN (ANALYZE, BUFFERS)
  SELECT count(*) FROM orders
  WHERE date(created_at) = '2026-03-01';"
```

Expected — back to a **seq scan**, because the index (if one existed on `created_at`) is on the raw column, not `date(created_at)`:

```
 Aggregate  (... actual time=520.3..520.3 rows=1 loops=1)
   ->  Seq Scan on orders  (... actual time=0.4..515.1 rows=13698 loops=1)
         Filter: (date(created_at) = '2026-03-01'::date)
         Rows Removed by Filter: 4986302
         Buffers: shared hit=... read=60830
 Execution Time: 520.4 ms
```

> **Pitfall:** Any function or cast on the indexed column — `date(created_at)`, `lower(email)`, `amount::text` — makes the predicate non-sargable and silently forces a seq scan. The value being compared is no longer the value stored in the index.

Rewrite it as a **sargable range** so the raw-column index can serve it:

```bash
psql slowlab -c "CREATE INDEX idx_orders_created ON orders (created_at);"
psql slowlab -c "
  EXPLAIN (ANALYZE, BUFFERS)
  SELECT count(*) FROM orders
  WHERE created_at >= '2026-03-01' AND created_at < '2026-03-02';"
```

Expected — a **bitmap index scan** touching only the relevant pages:

```
 Aggregate  (... actual time=5.9..5.9 rows=1 loops=1)
   ->  Bitmap Heap Scan on orders  (... actual time=1.1..4.8 rows=13698 loops=1)
         Recheck Cond: (created_at >= ... AND created_at < ...)
         ->  Bitmap Index Scan on idx_orders_created (... actual time=0.9.. rows=13698)
               Index Cond: (created_at >= ... AND created_at < ...)
         Buffers: shared hit=... read=142
 Execution Time: 6.0 ms
```

Same result set, `date()` moved off the column: 520ms → 6ms.

### Step 5 — Stale statistics after a bulk load

Simulate the classic post-load catastrophe: insert a lot, don't analyze.

```bash
psql slowlab -c "
  INSERT INTO orders (user_id, status, amount_cents, created_at)
  SELECT 999999, 'paid', 100, now() FROM generate_series(1,200000);"
# Don't ANALYZE yet — check what the planner *thinks*:
psql slowlab -c "
  EXPLAIN
  SELECT * FROM orders WHERE user_id = 999999 AND status='paid';"
```

Expected — the planner underestimates rows for `999999` because its stats predate the insert, risking a nested-loop blowup downstream. Fix the estimate without touching the query:

```bash
psql slowlab -c "ANALYZE orders;"
psql slowlab -c "
  EXPLAIN
  SELECT * FROM orders WHERE user_id = 999999 AND status='paid';"
```

The estimated `rows` now matches reality. `ANALYZE` — not a rewrite — is the fix; that distinction is a favorite follow-up.

### Step 6 — OFFSET pagination cliff vs keyset pagination

Deep `OFFSET` re-scans and discards every skipped row:

```bash
psql slowlab -c "
  EXPLAIN (ANALYZE, BUFFERS)
  SELECT id, created_at FROM orders
  ORDER BY created_at DESC
  OFFSET 100000 LIMIT 20;"
```

Expected — the plan reads **100,020 rows to return 20**:

```
 Limit  (... actual time=88.4..88.4 rows=20 loops=1)
   ->  Index Scan Backward using idx_orders_created on orders
         (... actual time=0.05..84.9 rows=100020 loops=1)
         Buffers: shared hit=... read=...
 Execution Time: 88.5 ms
```

Replace with **keyset (seek) pagination** — carry the last row's `created_at` and page by comparison:

```bash
psql slowlab -c "
  EXPLAIN (ANALYZE, BUFFERS)
  SELECT id, created_at FROM orders
  WHERE created_at < '2025-11-01 00:00:00+00'
  ORDER BY created_at DESC
  LIMIT 20;"
```

Expected — reads only **20 rows** regardless of how deep you page:

```
 Limit  (... actual time=0.05..0.09 rows=20 loops=1)
   ->  Index Scan Backward using idx_orders_created on orders
         (... actual time=0.04..0.07 rows=20 loops=1)
         Index Cond: (created_at < ...)
         Buffers: shared hit=4 read=1
 Execution Time: 0.11 ms
```

Keyset stays flat at page 10,000 because it *seeks* into the index instead of counting past skipped rows.

### Step 7 — Write the incident summary (the deliverable)

> **Symptom:** p99 on "recent paid orders" hit 400ms under load. **Root cause:** no index on `orders(user_id, status, created_at)`; the planner did a seq scan over 5M rows (`Rows Removed by Filter: 4.99M`, 60,830 pages read). **Fix:** composite index `(user_id, status, created_at DESC)`, which also removed the sort. **Verification:** `EXPLAIN (ANALYZE, BUFFERS)` shows an index scan reading 9 pages; execution 402ms → 0.11ms. **Cost:** one more index to maintain on a write-heavy table (~+X% insert time), judged worth it for a hot read path.

### Teardown

```bash
dropdb slowlab
# brew services stop postgresql@16   # if you're done entirely
```

## Variations & Alternatives

- **`auto_explain`** — load it (`session_preload_libraries`) and set `auto_explain.log_min_duration = '200ms'` to capture plans of *live* slow queries automatically, no reproduction needed.
- **explain.dalibo.com / pgMustard** — paste the `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` output for an annotated, node-ranked visualization that flags the worst node and estimate errors.
- **When the answer isn't an index** — heavy aggregations may call for a materialized view or precomputed rollup (see [denormalization and materialized views](/courses/system-design-patterns/storage-engines/denormalization-and-materialized-views/)); read-fan-out load may call for a replica or cache instead.

## Where It Shows Up in Interviews

Debugging rounds ("here's a slow query and its plan — what do you do?") and behavioral "hardest technical problem" stories both reward the *loop*, not the answer. Narrate measure → hypothesize → change-one-thing → verify, and quote a real before/after with buffer counts. It also proves every claim from the indexes chapter with numbers.

## Trade-offs & Failure Modes

- **The index fixed reads but taxes writes** — quantify it: each new index means an extra structure to update per insert (minus HOT). On a hot-write table, measure the insert regression before shipping.
- **Build indexes with `CREATE INDEX CONCURRENTLY`** on live tables — a plain `CREATE INDEX` takes an `ACCESS EXCLUSIVE` lock and blocks writes for the whole build.
- **Cold vs warm cache** distorts everything — the first run reads from disk, the rest from cache. Run twice and report the steady-state number, and use `Buffers` (hardware-independent) alongside wall-clock time.
- **Fixing the wrong query** — always confirm with `pg_stat_statements` (total time = mean × calls) that you're optimizing what actually loads the database.

## Interview Follow-up Questions

**Why did the planner mis-estimate, and which command fixed the estimate without touching the query?**
Its statistics were stale after a bulk insert, so it thought far fewer rows matched than actually do — leading it toward a plan (e.g. nested loop) that's catastrophic at the real cardinality. `ANALYZE` (or autovacuum's analyze) refreshes `pg_statistic`, and the estimate — and thus the plan — corrects itself.

**Why does keyset pagination stay fast at page 10,000 when OFFSET doesn't?**
`OFFSET 100000` still reads and discards all 100,000 skipped rows before returning the next 20, so cost grows linearly with page depth. Keyset carries the last row's sort key and does `WHERE created_at < $last`, seeking straight to that point in the index and reading only the 20 rows it returns — constant cost at any depth.

**What makes a predicate non-sargable, and how do you fix it?**
Wrapping the indexed column in a function or expression — `date(created_at) = ...`, `lower(email) = ...`, `amount::text = ...` — so the value being compared isn't the indexed one. Fix by rewriting to compare the raw column (a range for dates) or by creating an expression index matching the predicate.

**You see `Rows Removed by Filter: 4,997,519` in a plan — what does that tell you?**
Postgres scanned ~5M rows and threw almost all of them away after reading them, i.e. it had no index to pre-filter and did a sequential scan. It's the direct signature of a missing (or unusable) index on the filter columns; add one covering the equality predicates.

**How do you decide whether adding the index is worth it?**
Weigh the read win against the write and space cost: the index accelerates a hot read path (quantified via before/after `EXPLAIN` and `pg_stat_statements` total time), but adds per-insert maintenance and storage, and must be vacuumed. If the table is write-heavy and the query is rare, it may not be worth it; audit `pg_stat_user_indexes` later to drop unused ones.

**What's the difference between `shared hit` and `shared read` in the BUFFERS output, and why prefer it over timing?**
`shared hit` = pages served from `shared_buffers` (cache); `shared read` = pages fetched from the OS/disk. Together they measure how much data the query touched, independent of machine speed or cache warmth — so a plan reading 9 pages vs 60,830 is unambiguously better even if wall-clock times fluctuate run to run.

**How would you catch these slow queries in production without reproducing them?**
Enable `auto_explain` to log plans of queries over a latency threshold, monitor `pg_stat_statements` for queries with high total execution time, and set `log_min_duration_statement`. That surfaces the real offenders with their plans, so you diagnose from captured evidence instead of guessing.

## Resources

- **pgMustard — "EXPLAIN glossary"** — plain-language definitions of every plan node and metric; the fastest way to learn to read plans.
- **Markus Winand — "Pagination Done the PostgreSQL Way" / use-the-index-luke.com** — the definitive explanation of keyset vs OFFSET pagination.
- **PostgreSQL docs — `auto_explain`** — how to capture plans of live slow queries automatically.
- **explain.dalibo.com and Depesz's explain.depesz.com** — paste-a-plan analyzers that rank nodes and highlight estimate errors.
- **PostgreSQL docs — "Using EXPLAIN"** — authoritative on `ANALYZE`, `BUFFERS`, and interpreting cost vs actual.
- **Crunchy Data / pganalyze blog — real Postgres slow-query post-mortems** — worked examples of the same measure-hypothesize-verify loop on production incidents.
