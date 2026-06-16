---
title: "Column Stores & OLAP"
description: "Why analytics engines store columns not rows: compression, vectorized scans, and the OLTP/OLAP divide."
order: 6
status: stub
chapterType: pattern
difficulty: intermediate
tags: [olap, columnar, clickhouse, data-warehouse, compression]
companies: [ClickHouse, Snowflake, Google, Uber]
---

## What & Why

- The workload split: OLTP (many small point reads/writes) vs OLAP (scan millions of rows, few columns, aggregate)
- Why row stores lose at analytics: reading 3 columns of 100 drags the other 97 through I/O
- The columnar lineup: ClickHouse, Snowflake, BigQuery, Redshift, DuckDB; Parquet/ORC as the file-format cousins

## How It Works

- Columnar layout mechanics: per-column contiguous storage, late materialization, vectorized execution on CPU-cache-friendly batches
- Compression as the superpower: dictionary, run-length, delta encoding — and why sorted columns compress 10-100x
- Pruning machinery: sort keys, zone maps/min-max sketches, partitioning — skipping data instead of scanning it

## Variations & Alternatives

- HTAP attempts (TiDB, SingleStore, AlloyDB) — one system, both workloads, with replicated columnar copies
- The lakehouse pattern: Parquet on object storage + table formats (Iceberg/Delta) + query engines
- Pre-aggregation alternatives: OLAP cubes, materialized views, streaming aggregation (link to materialized-views chapter)

## Where It Shows Up in Interviews

- Analytics/dashboard/metrics designs: "users run reports over billions of events" — the cue to leave Postgres
- The ETL/CDC pipeline from OLTP to warehouse in almost every mature-system HLD
- Ad-hoc question: "why is ClickHouse fast?" — expected mechanism-level answer

## Trade-offs & Failure Modes

- Columnar writes: point updates/deletes are expensive; batch-append ingestion patterns required
- Freshness lag between OLTP truth and warehouse copy; eventual-consistency of dashboards
- Small-query overhead: columnar engines are poor at OLTP-style point lookups

## Interview Follow-up Questions

- 5-7 pushes: why compression works better columnwise, design the events pipeline into the warehouse, HTAP vs two systems
- Each with a 1-3 sentence model answer

## Resources

- The C-Store paper (skim), ClickHouse architecture docs, DDIA's column-storage section
- A Snowflake architecture overview and DuckDB's "why columnar" explainers
