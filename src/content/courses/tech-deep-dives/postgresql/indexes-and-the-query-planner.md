---
title: "Indexes & the Query Planner"
description: "B-trees, GIN, BRIN, partial and covering indexes, and reading EXPLAIN ANALYZE like the planner does."
order: 2
status: stub
chapterType: concept
difficulty: advanced
tags: [postgresql, indexes, query-planner, explain]
---

## What & Why

- Index and planner literacy is the highest-leverage database skill for both interviews and production debugging.
- The planner is a cost model, not magic — once you can read its arithmetic, "why isn't my index used?" answers itself.

## How It Works

- Index types and when each wins: B-tree (default, range/order), GIN (arrays/JSONB/full-text), GiST, BRIN (huge append-only tables), hash.
- Index shapes: composite column order and the leftmost-prefix rule, partial indexes, covering (INCLUDE) indexes and index-only scans, expression indexes.
- Planner mechanics: statistics (`ANALYZE`, `pg_stats`), selectivity estimation, cost parameters, join strategies (nested loop, hash, merge), scan choices (seq/index/bitmap).
- EXPLAIN ANALYZE reading order: estimated vs actual rows, loops, buffers, where time actually goes.

## Variations & Alternatives

- Extended statistics for correlated columns; forcing plans (enable_* GUCs) as diagnosis, not fix.
- pg_trgm for LIKE searches vs handing full-text to Elasticsearch.

## Where It Shows Up in Interviews

- "How would you index this query?" — the composite-order and selectivity reasoning, out loud.
- Schema-design rounds: index write cost vs read speedup, when to deliberately not index.

## Trade-offs & Failure Modes

- Every index taxes writes and vacuum; unused-index audits via `pg_stat_user_indexes`.
- Stale statistics after bulk loads causing catastrophic plans; parameterized-query plan cache surprises.
- Index bloat and REINDEX CONCURRENTLY.

## Interview Follow-up Questions

- Estimated rows 100, actual rows 2M — what went wrong and what do you do?
- Why might the planner choose a seq scan even though a matching index exists?
- Composite index on (a, b): which queries can use it, and can a query on b alone?

## Resources

- Curated links: use-the-index-luke.com, Postgres EXPLAIN docs, pgMustard/Depesz EXPLAIN visualizers, planner cost-model talks.
