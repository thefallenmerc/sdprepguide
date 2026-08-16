---
title: "Column Stores & OLAP"
description: "Why analytics engines store columns, not rows: the I/O math, 10x compression, vectorized scans, and the OLTP-to-warehouse pipeline."
order: 6
status: complete
chapterType: pattern
difficulty: intermediate
tags: [olap, columnar, clickhouse, data-warehouse, compression, star-schema]
companies: [ClickHouse, Snowflake, Google, Uber, Netflix]
---

## What & Why

Databases serve two workloads with opposite shapes. **OLTP** (online transaction processing): many small operations — fetch one order, update one balance — touching a handful of rows each, latency-critical, all columns of each row needed. **OLAP** (online analytical processing): few large queries — "revenue by country by month for two years" — scanning millions or billions of rows but reading only 3-5 of a table's many columns, throughput-critical.

A row store loses at analytics for a brutally simple reason: rows are stored contiguously, so reading 3 columns of a 100-column table drags the other 97 through the I/O path. Column stores flip the layout — **each column's values stored contiguously** — so a query reads exactly the bytes it aggregates. That one decision then compounds: same-typed adjacent values compress 10-100x, and tight arrays of one type enable vectorized, CPU-cache-friendly execution. The result is analytics engines (ClickHouse, BigQuery, Redshift, Snowflake, Druid, DuckDB) that answer scan-and-aggregate queries 100-1000x faster than an OLTP database on the same hardware.

In interviews, this pattern is the answer to a recurring cue: *"analysts run reports over billions of events"* — the signal to stop scaling Postgres and add an analytical store, plus the pipeline that feeds it.

### The I/O math

Take an `events` table: 1B rows, 100 columns, average 4 bytes per column → ~400 GB. The query: `SELECT country, COUNT(*) FROM events WHERE event_date >= '2026-07-01' GROUP BY country` touches 2 columns.

| | Row store | Column store |
|---|---|---|
| Bytes that must be scanned | all 100 columns: ~400 GB | 2 columns: ~8 GB |
| After ~10x columnar compression | n/a (row compression is far weaker) | ~0.8 GB |
| After partition/zone-map pruning (1 month of 24) | index helps only if one exists on `event_date` | ~35 MB actually read |
| Time at 2 GB/s effective scan | ~200 s | well under a second |

Three orders of magnitude, from layout + compression + pruning — before any cleverness.

```mermaid
flowchart TB
    subgraph ROW["Row store (OLTP) — one row contiguous"]
        R1["id₁ user₁ country₁ amount₁ …97 more…"]
        R2["id₂ user₂ country₂ amount₂ …97 more…"]
        R3["id₃ user₃ country₃ amount₃ …97 more…"]
    end
    subgraph COL["Column store (OLAP) — one column contiguous"]
        C1["id₁ id₂ id₃ id₄ …"]
        C2["country₁ country₂ country₃ …"]
        C3["amount₁ amount₂ amount₃ …"]
    end
    Q["SELECT country, SUM(amount)"] -->|"must read every block"| ROW
    Q -->|"reads only 2 column files"| COL
```

## How It Works

### Compression: the columnar superpower

Compression is where column stores earn their biggest multiplier, and the reason is homogeneity: a column file contains millions of values of one type, usually with low cardinality or gentle trends — ideal input for lightweight encodings that general-purpose row compression can't exploit:

| Encoding | Works on | Example | Typical win |
|---|---|---|---|
| Dictionary | Low-cardinality strings | `country` → int codes (`"IN"`=1, `"US"`=2), values stored as 1-2 byte ints | 10-50x on strings |
| Run-length (RLE) | Sorted / repetitive columns | sorted `event_date` column: `('2026-07-01', ×48M)` instead of 48M copies | extreme on sort keys |
| Delta (+ frame-of-reference) | Monotonic ints, timestamps | store `t₀, +3, +2, +5…` as small ints, then bit-pack | 4-10x on time series |
| Bit-packing / general (LZ4, ZSTD) | Everything, layered on top | applied per column block after the above | 2-4x more |

Sorting amplifies everything: ClickHouse's `ORDER BY` key in a `MergeTree` table physically sorts data so the leading columns become long runs (RLE gold) and correlated columns cluster (better LZ4). This is why "choose the sort key to match the dominant filter" is the single most important ClickHouse tuning decision. Compression doesn't just save disk — it multiplies effective scan bandwidth, since 1 GB read from disk decompresses into 10 GB of scanned data.

### Vectorized execution

Row-at-a-time interpretation (the classic Volcano `next()` iterator) pays a function-call and branch cost *per row per operator* — fine for OLTP's 10 rows, ruinous for a billion. Columnar engines process **batches of a few thousand values per column** through each operator: a filter becomes a tight loop over an int array producing a selection bitmap; a sum becomes a loop the compiler auto-vectorizes into SIMD instructions. Per-row overhead amortizes across the batch, data stays in L1/L2 cache, and branches nearly disappear. Add **late materialization** — carrying only row IDs through filters and fetching other columns just for surviving rows — and the engine touches minimal data end to end. This trio (columnar layout → compression → vectorization) is the mechanism-level answer to "why is ClickHouse fast?"

### Star schemas and dimensional modeling

Warehouses conventionally model data as a **star schema**: a huge, narrow **fact table** of events/measurements (order lines, page views — billions of rows: foreign keys + numeric measures) surrounded by small **dimension tables** holding descriptive attributes (products, customers, dates — thousands to millions of rows). Queries filter and group by dimension attributes and aggregate fact measures. The shape is deliberately columnar-friendly: facts compress brutally well, dimensions are small enough to broadcast-join, and the "which columns of the fact table does this query touch" set stays tiny. A **snowflake schema** further normalizes dimensions; most modern warehouses prefer flat (even denormalized-into-the-fact) dimensions because storage is cheap and joins aren't. Knowing the fact/dimension vocabulary is enough for interviews; the cue to use it is any "design the analytics side" follow-up.

### The OLTP → OLAP pipeline

The warehouse is a *copy*, so every mature architecture includes the pipeline that feeds it:

```mermaid
flowchart LR
    OLTP[(Postgres / MySQL<br/>system of record)] -->|CDC: WAL/binlog| K[Kafka / Debezium]
    APP[Services] -->|event streams| K
    K --> STG[Object storage staging<br/>S3 / GCS, Parquet]
    STG -->|ELT: load then transform<br/> dbt/SQL| DW[(Warehouse / column store<br/>BigQuery · Snowflake · ClickHouse)]
    K -->|streaming ingest, seconds-fresh| RT[(ClickHouse / Druid<br/>real-time analytics)]
    DW --> BI[Dashboards / analysts]
    RT --> BI
```

Two ingestion styles: classic **ETL/ELT batch** (periodic extract to object storage, load, transform in-warehouse with SQL/dbt — hours of freshness, cheap and simple) and **streaming CDC** (tail the OLTP write-ahead log with Debezium into Kafka, apply continuously — seconds-to-minutes freshness). CDC is the standard answer for "how does the warehouse stay in sync without hammering the primary?" — it reads the log, not the tables, and captures every change in order. The mechanics get their own chapter: [Change Data Capture](/courses/system-design-patterns/messaging-and-eda/change-data-capture/).

> **Interview tip:** In any mature-system HLD, sketch this pipeline unprompted the moment analytics is mentioned: "OLTP stays Postgres; Debezium streams the WAL through Kafka into ClickHouse; dashboards read the column store with ~1 minute of lag." Naming the freshness lag before being asked is a senior signal.

## Variations & Alternatives

**The lakehouse.** The modern default for large-scale analytics decouples storage from compute: data lives as **Parquet** files (the open columnar file format — column chunks, per-chunk min/max stats, dictionary/RLE encoding baked in) on object storage, organized by a **table format** like **Apache Iceberg** or Delta Lake, which adds what raw files lack: ACID commits, schema evolution, partition management, and time travel via metadata/manifest layers. Any engine — Spark, Trino, Snowflake, BigQuery, DuckDB — can then query the same tables. One paragraph of this vocabulary ("Parquet on S3 with Iceberg, queried by Trino") is high-yield in data-heavy interviews.

**Pre-aggregation** attacks the problem from the other side: instead of scanning fast, scan less by materializing rollups — warehouse materialized views, Druid rollup at ingest, or streaming aggregation jobs maintaining counters. Cheapest queries of all, but each rollup answers only the questions it was built for.

**HTAP** (hybrid transactional/analytical processing) systems promise one database for both workloads, typically by maintaining a columnar replica alongside the row store and routing queries by shape: TiDB (TiKV rows + TiFlash columns), SingleStore, AlloyDB's columnar engine, Oracle In-Memory. Attractive for freshness (no pipeline) and operational simplicity; the trade is a young ecosystem, coupled failure domains, and analytics contending with transactional resources. In interviews, mention HTAP as the alternative, then usually still recommend two specialized systems at large scale.

### Real systems: when to use which

| System | Model | Sweet spot | Watch out for |
|---|---|---|---|
| ClickHouse | Self-hosted/cloud, MergeTree storage | Real-time event analytics at huge scale; sub-second over billions of rows; powering user-facing dashboards | You operate it (or pay ClickHouse Cloud); joins weaker than warehouses; batch inserts required |
| BigQuery | Serverless, storage/compute separated (Dremel/Colossus) | Zero-ops ad-hoc SQL over petabytes; spiky analyst workloads | Per-bytes-scanned billing surprises; not for sub-second user-facing serving |
| Redshift | Provisioned/serverless AWS warehouse | AWS-native BI stack, predictable nightly + dashboard load | Cluster sizing/vacuum ops (classic), less elastic than Snowflake/BigQuery |
| Snowflake | Managed, multi-cluster shared-data | Enterprise warehouse, data sharing, elastic concurrency | Cost governance; per-second compute credits add up |
| Druid / Pinot | Real-time OLAP with ingest-time rollup | Sub-second slice-and-dice on streaming events (observability, ad tech, LinkedIn's "Who viewed my profile") | Limited joins/SQL surface; rollup discards raw detail |
| DuckDB | Embedded, in-process | Single-node analytics on Parquet, data science, edge analytics | Not a shared multi-user warehouse |

> **Deep dive:** BigQuery's ancestor paper (Dremel) introduced the other big idea: massively parallel execution trees over columnar storage on a distributed file system — thousands of workers each scanning a shard of a column. Columnar layout makes each worker efficient; the serving tree makes the fleet scale. Modern warehouses are all descendants of this "separate storage from compute, scan columns in parallel" design.

## Where It Shows Up in Interviews

- **Analytics bolt-ons to any HLD**: "now product wants dashboards over all orders" — the expected move is a column store fed by CDC, not `GROUP BY` on the primary.
- **Metrics/observability system design** (design Datadog/Prometheus-scale metrics): columnar or purpose-built TSDB storage, delta+RLE compression of timestamps, rollups for old data.
- **"Why is ClickHouse/BigQuery fast?"** as a knowledge probe: the expected answer is mechanism-level — column pruning, compression multiplying scan bandwidth, vectorized SIMD execution, sort-key/zone-map data skipping.
- **Ad-click / event-pipeline designs** (design an ad analytics platform): Kafka → streaming ingest → Druid/ClickHouse for real-time, Parquet/Iceberg lake for historical.
- **The "one database for everything?" pushback**: your cue to explain the OLTP/OLAP workload split and, optionally, name HTAP as the researched-but-not-default alternative.

## Trade-offs & Failure Modes

- **Writes are the weak side.** Columnar formats are immutable-block oriented: point `UPDATE`/`DELETE` means rewriting column blocks (ClickHouse "mutations" are literally asynchronous part rewrites). Ingestion must be **batch-append**; a service doing single-row inserts into ClickHouse will drown it in tiny parts and merge load. Buffer through Kafka or batch at the client.
- **No OLTP serving.** Point lookups ("get order 123") on a column store decompress whole blocks per column to return one row — the exact inverse of its strength. Keep serving reads on the row store; don't let dashboards' success tempt product features onto the warehouse.
- **Freshness lag is a product decision.** The warehouse trails the OLTP truth by the pipeline's lag (seconds with CDC, hours with batch). Dashboards are eventually consistent; finance-grade reconciliation needs explicit cutoffs. State the lag; don't let it be discovered.
- **Pipeline fragility**: schema changes upstream breaking downstream tables, CDC consumer lag turning "real-time" dashboards stale, duplicate delivery corrupting counts (design ingest to be idempotent — e.g., ClickHouse `ReplacingMergeTree` or exactly-once sinks).
- **Cost surprise modes**: BigQuery's `SELECT *` over an unpartitioned petabyte table is a four-figure query; Snowflake warehouses left running burn credits. Partitioning, clustering, and query governance are operational requirements, not tuning.
- **Wrong-sort-key rot**: a column store sorted/partitioned for yesterday's query pattern degrades to full scans on today's; unlike adding a B-tree index, re-sorting means rewriting the data.

> **Pitfall:** The classic junior mistake in interviews is running analytics on the OLTP primary "with a read replica for reports." A replica fixes *load isolation*, not the layout problem — the scan is still row-oriented and still slow, and long analytical transactions on a replica cause replication conflicts/lag. The layout, not just the location, has to change.

## Interview Follow-up Questions

**Q: Why does the same data compress ~10x better stored by column than by row?**
A: Compression exploits local redundancy, and a column file is maximally redundant: millions of same-typed values, often low-cardinality or slowly-varying, so dictionary, run-length, and delta encodings apply directly — especially after sorting creates long runs. A row store interleaves heterogeneous types every few bytes, destroying those patterns and leaving only generic byte-level compression.

**Q: Design the pipeline from our Postgres order system into a warehouse. Dashboards need ~1-minute freshness.**
A: Debezium tails the Postgres WAL (logical replication) and publishes ordered change events to Kafka — no query load on the primary; a streaming sink batch-inserts into ClickHouse (or Snowflake Snowpipe) with idempotent upserts keyed on primary key + LSN to absorb replays; dashboards query the column store. Batch ELT to Parquet/Iceberg runs in parallel for heavy historical jobs.

**Q: HTAP database or two specialized systems?**
A: Default to two systems at scale: each engine is best-in-class, failure domains are isolated, and CDC pipelines are well-trodden. HTAP (TiDB+TiFlash, SingleStore) wins when freshness must be transactional-consistent, the team is small, and scale is moderate — the trade is resource contention between workloads and a less mature ecosystem.

**Q: Why is a column store slow at `SELECT * WHERE id = 123`?**
A: There's no row to seek to — the "row" is scattered across N column files, so the engine must locate and decompress a block in each column to reassemble it, and there's typically only a sparse sort-key index, not a per-row B-tree. It's the mirror image of the row store's analytics weakness; that's why point serving stays on OLTP.

**Q: What do zone maps / data skipping do, and how do they interact with the sort key?**
A: The engine stores min/max (and other sketches) per block of each column; a filter like `event_date >= '2026-07-01'` skips every block whose max is below the bound without reading it. Skipping is only effective if the filtered column is clustered — which the sort key controls — so sort-key choice is really a data-skipping decision for your dominant filters.

**Q: Where do Parquet and Iceberg fit relative to a warehouse like Snowflake?**
A: Parquet is the open columnar *file* format; Iceberg is the *table* layer above the files providing ACID commits, schema evolution, and partition metadata on object storage. Together they make the lake queryable by any engine — the lakehouse — while a warehouse bundles proprietary storage + compute; increasingly warehouses (Snowflake, BigQuery) can read/write Iceberg, blurring the line.

**Q: Analysts' dashboards recompute the same daily aggregates on every load. Fix it?**
A: Pre-aggregate: incremental materialized views (or dbt incremental models) maintaining day-grain rollups, so dashboards read thousands of rows instead of scanning billions; for streaming freshness, ClickHouse materialized views or Druid ingest rollup compute the aggregates at write time. Keep raw events for ad-hoc drill-down — rollups answer only the questions they were built for.

## Resources

- [C-Store: A Column-oriented DBMS (Stonebraker et al., VLDB 2005)](https://web.mit.edu/dna/www/vldb.pdf) — the paper that launched modern column stores (and Vertica); skim for the read-optimized/write-buffer split and compression arguments that every modern engine inherited.
- [Designing Data-Intensive Applications, ch. 3 "Column-Oriented Storage" (Kleppmann)](https://dataintensive.net/) — the most efficient prose explanation of columnar layout, compression, and star schemas; the exact depth interviews require.
- [ClickHouse — Why is ClickHouse so fast?](https://clickhouse.com/docs/concepts/why-clickhouse-is-so-fast) — the vendor's own mechanism-level answer (vectorization, MergeTree, data skipping); reading it arms you for the ad-hoc "why is it fast" probe verbatim.
- [Dremel: Interactive Analysis of Web-Scale Datasets (Google, VLDB 2010)](https://research.google/pubs/dremel-interactive-analysis-of-web-scale-datasets/) — BigQuery's ancestor: columnar storage for nested data plus serving trees; skim to understand serverless-warehouse architecture.
- [The Snowflake Elastic Data Warehouse (SIGMOD 2016)](https://info.snowflake.net/rs/252-RFO-227/images/Snowflake_SIGMOD.pdf) — the storage/compute-separation design that reshaped the warehouse market; read sections 2-3 for the architecture vocabulary.
- [MonetDB/X100: Hyper-Pipelining Query Execution (CIDR 2005)](https://www.cidrdb.org/cidr2005/papers/P19.pdf) — the vectorized-execution paper behind DuckDB and most modern engines; skim the intro for why row-at-a-time interpretation wastes 90%+ of CPU cycles.
- [Uber Engineering — Building Scalable Real-Time Analytics with ClickHouse](https://www.uber.com/blog/logging/) — a production migration (ELK → ClickHouse for logs) with concrete compression and cost numbers; good real-world evidence to cite in interviews.
- [Apache Iceberg — Table Format Specification & Docs](https://iceberg.apache.org/docs/latest/) — the reference for lakehouse table semantics (snapshots, schema evolution, hidden partitioning); skim the concepts pages for working vocabulary.
