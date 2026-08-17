---
title: "Indexes & the Query Planner"
description: "B-tree, GIN, GiST, BRIN and hash indexes, the cost-based planner, join strategies, and reading EXPLAIN ANALYZE like the planner does."
order: 2
status: complete
chapterType: concept
difficulty: advanced
tags: [postgresql, indexes, query-planner, explain, cost-model]
companies: [Google, Stripe, Datadog, Shopify, Meta]
---

## What & Why

Index and planner literacy is the highest-leverage database skill for both interviews and production. Nearly every "the database is slow" incident resolves to one of three things: a missing or wrong index, a plan the planner chose badly because its statistics were stale, or a query written so the planner *can't* use an index. If you can read `EXPLAIN ANALYZE` and reason about cost, "why isn't my index being used?" stops being a mystery and becomes arithmetic.

The core idea to internalize: **the Postgres planner is a cost model, not magic.** For each way of executing a query it estimates a cost (in abstract units calibrated to sequential page reads) and picks the cheapest. Every surprising plan is the model doing exactly what its inputs told it to. Master the inputs and you master the plans.

This chapter assumes the B-tree and heap mechanics from [Postgres Internals](/courses/tech-deep-dives/postgresql/postgres-internals/) and the general index theory in [indexes in depth](/courses/system-design-patterns/storage-engines/indexes-in-depth/) and [B-trees vs LSM-trees](/courses/system-design-patterns/storage-engines/b-trees-vs-lsm-trees/).

## How It Works

### Index types and when each wins

| Type | Structure | Best for | Not for |
|---|---|---|---|
| **B-tree** (default) | Balanced tree | Equality, range (`<`, `>`, `BETWEEN`), `ORDER BY`, prefix `LIKE 'abc%'` | Full-text, containment |
| **GIN** | Inverted index | `jsonb`, arrays, full-text `tsvector`, `pg_trgm` for `LIKE '%x%'` | Range/order; slow to update |
| **GiST** | Generalized search tree | Geometric/GIS (`PostGIS`), ranges, nearest-neighbor (`<->`) | Plain equality (B-tree wins) |
| **BRIN** | Block-range min/max summaries | Huge, physically-ordered append-only tables (time-series) | Randomly-ordered data |
| **Hash** | Hash table | Equality only, large keys | Ranges, ordering |

The two most interview-relevant nuances: **GIN** is what makes `jsonb` and full-text search fast (and it's why bulk-loading into a GIN-indexed column is slow — tune `gin_pending_list_limit`). **BRIN** is astonishingly small — a few KB can index a billion-row time-series table — but only works when the column correlates with physical row order, e.g. an append-only `created_at`.

### Index shapes that change everything

- **Composite (multi-column) indexes** obey the **leftmost-prefix rule**. An index on `(a, b, c)` can serve predicates on `a`, on `a, b`, and on `a, b, c` — and can help `ORDER BY a, b`. It **cannot** efficiently serve a predicate on `b` alone, because `b` is only sorted *within* each value of `a`. Column order is therefore a design decision: put equality columns first, the range/sort column last.
- **Partial indexes** index only rows matching a `WHERE` clause: `CREATE INDEX ... WHERE status = 'active'`. Smaller, cheaper to maintain, and perfect for skewed data (index only the 2% of `active` rows).
- **Covering indexes** with `INCLUDE (col)` store extra columns in the leaf so a query can be answered from the index alone — an **index-only scan** — without touching the heap.
- **Expression indexes** index a computed value: `CREATE INDEX ON users (lower(email))` makes `WHERE lower(email) = ...` sargable.

> **Interview tip:** When asked "how would you index this query?", say the composite order reasoning out loud: "equality predicates first so they narrow the tree, the range column last so the scan reads a contiguous leaf range, and I'd `INCLUDE` the selected columns to get an index-only scan."

### Index-only scans and the visibility map

An index-only scan still has to confirm each tuple is visible to the current snapshot (MVCC — indexes don't store `xmin`/`xmax`). It avoids heap fetches only for pages marked all-visible in the **visibility map**, which vacuum maintains. So a freshly-loaded, un-vacuumed table won't get index-only scans even with a perfect covering index — a subtle, real gotcha. Run `ANALYZE`/`VACUUM` and the plan flips.

### The cost-based planner

The planner needs **statistics**, gathered by `ANALYZE` (and autovacuum's analyze) into `pg_statistic`, readable via `pg_stats`: per-column null fraction, number of distinct values (`n_distinct`), most-common values and their frequencies, and a histogram. From these it estimates **selectivity** — what fraction of rows a predicate keeps — and thus the row count each node emits.

It then costs plans using tunable parameters:

| Parameter | Default | Meaning |
|---|---|---|
| `seq_page_cost` | 1.0 | Cost of a sequential page read (the unit) |
| `random_page_cost` | 4.0 | Cost of a random page read — lower to ~1.1 on SSD |
| `cpu_tuple_cost` | 0.01 | Per-row CPU cost |
| `effective_cache_size` | 4GB | Planner's *estimate* of OS+PG cache; higher favors index scans |

The single most common misconfiguration on modern hardware is leaving `random_page_cost` at 4.0 (a spinning-disk value) on SSD, which biases the planner toward sequential scans and away from indexes.

### Scan choices

```mermaid
flowchart TD
  Q[Predicate on indexed column] --> Sel{Selectivity?}
  Sel -->|"few rows (high selectivity)"| IDX[Index scan:<br/>walk tree, fetch matching heap tuples]
  Sel -->|"moderate, scattered"| BMP[Bitmap index scan:<br/>collect TIDs, sort, one heap pass]
  Sel -->|"large fraction of table"| SEQ[Seq scan:<br/>read whole heap sequentially]
```

The counterintuitive result interviewers love: **for a query returning a large fraction of the table, a sequential scan is cheaper than an index scan**, because random heap fetches (4x the cost each) outnumber the pages read. A bitmap scan is the middle ground — it collects matching tuple IDs from the index, sorts them into physical order, and makes a single mostly-sequential heap pass.

### Join strategies

| Strategy | Mechanism | Wins when |
|---|---|---|
| **Nested loop** | For each outer row, probe inner (ideally via index) | Small outer side, indexed inner |
| **Hash join** | Build a hash table on the smaller side, probe with the larger | Large unsorted inputs, equality join, enough `work_mem` |
| **Merge join** | Sort both sides, merge in order | Both inputs already sorted (e.g. index order) |

A nested loop over a large outer side with no inner index is the classic accidental O(n·m). Hash joins need `work_mem`; too little and the hash spills to disk in batches — visible in `EXPLAIN ANALYZE` as "Batches: N" with a temp-file read.

### Reading EXPLAIN ANALYZE

Read plans **inside-out and bottom-up**: the deepest, most-indented node runs first, feeding its parent. Key things to check:

- **`rows=` estimated vs `actual rows`** — the first place plans go wrong. A big gap means bad statistics or correlated columns the planner assumed were independent.
- **`loops=`** — a node's cost is `(per-loop) × loops`; a nested loop with `loops=2000000` is your smoking gun.
- **`Buffers: shared hit/read`** (with `BUFFERS`) — the ground truth of I/O: `hit` = cache, `read` = disk. This, not wall-clock time, is what transfers across machines.
- **`actual time=start..end`** — startup time vs total; a high startup on a Sort means it materialized everything before emitting a row.

> **Deep dive:** `rows` estimate ×10000 too low is the signature of correlated columns — e.g. `WHERE city='SF' AND state='CA'`. The planner multiplies the two selectivities as if independent, but they're perfectly correlated. Fix with `CREATE STATISTICS ... (dependencies)` extended statistics, then `ANALYZE`.

### When the planner ignores an index

Common, all diagnosable:

1. **Non-sargable predicate** — a function or cast wraps the column: `WHERE date(created_at) = '...'` or `WHERE amount::text = '5'`. The index is on the raw column, not the expression. Rewrite to `created_at >= '...' AND created_at < '...'`, or add an expression index.
2. **Low selectivity** — the query returns most of the table; a seq scan genuinely is cheaper.
3. **Stale statistics** — after a bulk load `ANALYZE` hasn't run, so the planner thinks the table is tiny (or huge).
4. **Type mismatch** — `WHERE bigint_col = '5'` where the literal is inferred incompatibly, or a `varchar` column compared to a differently-collated constant.
5. **Wrong composite order** — predicate on the non-leading column.

## Variations & Alternatives

- **Extended statistics** (`CREATE STATISTICS`) for correlated columns — capture functional dependencies, n-distinct groupings, and MCVs across columns.
- **`enable_seqscan = off`** and friends are **diagnosis tools, not fixes** — they let you see the plan the planner rejected and confirm your index would help; never ship them.
- **`pg_trgm` + GIN** for `LIKE '%substring%'` and fuzzy search, versus offloading real full-text/relevance to Elasticsearch when you need ranking, faceting, and analyzers Postgres doesn't have.
- **Covering indexes vs materialized views** — when even a perfect index isn't enough (heavy aggregation), precompute; see [denormalization and materialized views](/courses/system-design-patterns/storage-engines/denormalization-and-materialized-views/).

## Where It Shows Up in Interviews

- "How would you index this query?" — the composite-order + selectivity + index-only reasoning.
- Schema-design rounds — write cost of each index vs read speedup, and *deciding not to index* a low-read high-write column.
- Debugging rounds — reading a pasted `EXPLAIN ANALYZE` and naming the culprit node.

## Trade-offs & Failure Modes

- **Every index taxes writes and vacuum.** N indexes means an insert touches N+1 structures (minus HOT savings). Audit unused indexes via `pg_stat_user_indexes` (`idx_scan = 0`) before adding more.
- **Stale statistics after bulk loads** cause catastrophic plans — always `ANALYZE` after a big `COPY`.
- **Parameterized-query plan caching**: a prepared statement may pick a **generic plan** that's great for common parameters and terrible for a skewed one; watch for the flip after the 6th execution.
- **Index bloat** mirrors table bloat; rebuild with `REINDEX INDEX CONCURRENTLY` to avoid an exclusive lock.

## Interview Follow-up Questions

**Estimated rows 100, actual rows 2,000,000 — what went wrong and what do you do?**
The planner's selectivity estimate is off by 20000x, so it likely chose a nested loop that's now catastrophic. Usual causes: stale statistics (run `ANALYZE`), or correlated columns the planner treated as independent (add extended statistics with `CREATE STATISTICS`). After fixing stats, re-check the plan; the join strategy should flip to a hash join.

**Why might the planner choose a seq scan even though a matching index exists?**
Because for that query the seq scan is genuinely cheaper: the predicate is low-selectivity (returns a big fraction of the table), so random heap fetches through the index would cost more than one sequential pass. Other causes: stale stats making the table look small, a non-sargable predicate the index can't serve, or `random_page_cost` set too high for SSD.

**Composite index on `(a, b)` — which queries use it, and can a query on `b` alone?**
It serves `WHERE a = ?`, `WHERE a = ? AND b = ?`, and `ORDER BY a, b`. A query on `b` alone generally can't use it efficiently, because `b` is only ordered within each `a` value — the best it might do is a full index scan if the index is much narrower than the heap. If `b`-only lookups matter, add an index leading with `b`.

**What's the difference between an index scan and a bitmap index scan?**
An index scan walks the tree and fetches each matching heap tuple immediately — great for a handful of rows, bad when they're scattered. A bitmap index scan collects all matching tuple IDs first, sorts them by physical location, then does one heap pass in order — better when the match set is moderate and scattered, because it turns random I/O into near-sequential I/O.

**When is a GIN index the right choice, and what's its downside?**
For containment queries — `jsonb @>`, array membership, full-text `@@`, and `pg_trgm` substring/fuzzy `LIKE`. Downside: writes are expensive (it maintains a posting list per key), so it slows inserts/updates and uses a pending-list buffer that must be flushed; not for high-write columns where you rarely search.

**How do you make a query with `WHERE lower(email) = $1` use an index?**
The raw-column index can't serve the `lower()` expression. Either create an expression index `CREATE INDEX ON users (lower(email))`, or use a case-insensitive `citext` column. After creating it, confirm with `EXPLAIN` that the plan switched to an index scan.

**Why does an index-only scan sometimes still hit the heap?**
Because indexes don't store MVCC visibility info. Postgres can skip the heap only for pages marked all-visible in the visibility map, which vacuum maintains. On a recently-modified or un-vacuumed table many pages aren't all-visible, so the "index-only" scan still fetches from the heap to check visibility.

## Resources

- **use-the-index-luke.com (Markus Winand)** — the best free resource on B-tree indexing, composite order, and why indexes go unused; SQL-standard but Postgres-applicable.
- **PostgreSQL docs — "Using EXPLAIN" and the EXPLAIN reference** — authoritative on node types and what each cost/row field means.
- **explain.dalibo.com and pgMustard** — paste a plan and get an annotated, node-by-node visualization that highlights the expensive node and estimate mismatches.
- **Depesz's explain.depesz.com** — classic plan analyzer that surfaces per-node timing and row-estimate errors at a glance.
- **PostgreSQL docs — "Row Estimation Examples" and "Extended Statistics"** — exactly how selectivity is computed and how to fix correlated-column misestimates.
- **Bruce Momjian, "Explaining the Postgres Query Optimizer" (talk + slides)** — a clear walk through the cost model and join strategy selection.
