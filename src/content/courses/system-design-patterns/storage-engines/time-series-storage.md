---
title: "Time-Series Storage"
description: "Why metrics workloads break generic databases: time-partitioned chunks, delta-of-delta compression, downsampling tiers, and cardinality as the real scaling axis."
order: 7
status: complete
chapterType: pattern
difficulty: intermediate
tags: [time-series, metrics, prometheus, downsampling, cardinality, retention]
companies: [Datadog, InfluxData, Timescale, Uber, Netflix, Grafana Labs]
---

## What & Why

Time-series workloads have a signature so distinctive that a whole category of storage engines exists to exploit it:

- **Append-mostly, in time order.** New points arrive with timestamps at or near "now." Updates to old points are rare to nonexistent; deletes happen only as bulk expiry.
- **Reads are range scans over recent data.** "CPU for service X, last 6 hours, averaged per minute" — a contiguous time range on a small set of series, almost never a point lookup on an old timestamp.
- **Aggregation-heavy.** Queries want `avg`, `max`, `p99`, `rate` over windows, not individual rows.
- **Age-based lifecycle.** Data value decays: full resolution for days, rollups for months, then deletion. Retention is a first-class requirement, not an afterthought.
- **Enormous write volume, high series count.** 1M active series scraped every 10s is 100K points/sec — 8.6B points/day. At a naive 16 bytes per point (8-byte timestamp + 8-byte float), that's ~138 GB/day before indexes and replication.

A generic B-tree row store fights every one of these properties. Each insert dirties random index pages once you index by anything other than time; per-row overhead (tuple headers, MVCC metadata — ~23 bytes per row in Postgres before your data) dwarfs the 16-byte payload; and expiring old data means running `DELETE FROM metrics WHERE ts < ...` across billions of rows, which bloats the table, thrashes the WAL, and leaves vacuum cleaning up for hours. The time-series engine's answer is structural: organize physically by time so that appends are sequential, compression exploits regularity, and retention is a file unlink.

> **Interview tip:** When an interviewer asks "why not just use MySQL/Postgres for metrics?", lead with the delete problem and per-point overhead, not just "it's slow." Deleting a day of data from a B-tree is billions of row deletes plus vacuum; deleting a day from a time-partitioned store is dropping one directory. That asymmetry is the pattern in one sentence.

## How It Works

### The data model: series, labels, points

The near-universal model (Prometheus, InfluxDB, M3, VictoriaMetrics) is:

```
series  = metric name + label set   e.g. http_requests_total{service="api", region="us-east", status="500"}
point   = (timestamp, float64 value)
storage = series_id → append-only stream of points
```

Every unique label combination is a distinct series. This is the single most important fact in the chapter, because it makes **cardinality — the count of active series — the scaling axis**. Points per second stress ingest bandwidth, which compresses and shards easily. Series count stresses the index, in-memory state per series (write buffers, compression state), and query fan-out — and it does not compress.

### Time-partitioned chunks and blocks

```mermaid
flowchart LR
  W[Writes] --> H["Head block (in-memory, mutable)<br/>last ~2h, WAL-backed"]
  H -- "flush + compact" --> B1["Block: 2h<br/>immutable, compressed"]
  B1 --> B2["Block: 8h"]
  B2 --> B3["Block: 2d"]
  B3 -- "retention: unlink dir" --> X[Deleted]
  Q[Queries] --> H
  Q --> B1
  Q --> B2
  Q --> B3
```

Prometheus TSDB is the cleanest reference implementation of the layout most engines share:

1. **Head block.** Incoming samples append to in-memory per-series chunks, durably logged to a write-ahead log for crash recovery. Appends never touch disk indexes.
2. **Immutable blocks.** Every ~2 hours the head is flushed as an immutable block: compressed chunk files plus an index. Background compaction merges small blocks into larger ones (2h → 8h → 2d...), amortizing index overhead and dropping tombstoned data.
3. **Drop, don't delete.** Retention is enforced by unlinking whole block directories whose time range has expired. No row-level deletes, no vacuum, no write amplification — this is the payoff of partitioning by time. TimescaleDB gets the same effect with `drop_chunks` on hypertable partitions; ClickHouse with `TTL ... DELETE` on monthly/daily partitions.

### Compression

Within a chunk, points are stored columnar-ish: timestamps together, values together, each encoded to exploit regularity. Timestamps from a fixed-interval scraper are nearly arithmetic sequences, so **delta-of-delta** encoding (store the change in the change) reduces most timestamps to 1 bit. Values change slowly, so **XOR-based float compression** stores only the differing bits between consecutive values. Facebook's Gorilla paper reported **~1.37 bytes per point** versus 16 raw — a ~12× reduction that turns the 138 GB/day example into ~12 GB/day.

The full encoding walk-through (bit layouts, worked examples) lives in the metrics-system chapter — see [Design a Metrics Monitoring System](/courses/system-design/infrastructure-problems/design-a-metrics-monitoring-system/) — so here the takeaway is architectural: compression this aggressive only works because chunks are per-series, time-ordered, and immutable. It's a downstream benefit of the layout, not an independent trick.

### The inverted label index

Queries select series by label matchers (`service="api", status=~"5.."`), so every engine keeps an inverted index: `label=value → posting list of series IDs`, with set intersection across matchers. This index is exactly where cardinality bites — it's proportional to series count, must be largely memory-resident for query latency, and a cardinality explosion (say, a deploy that adds a `user_id` label) can grow it 1000× in minutes. Prometheus operators cap ingestion with limits like `max_series_per_metric` for precisely this reason.

### Downsampling and rollups as first-class schema

Long retention at raw resolution is neither affordable nor useful — nobody reads 10s-resolution CPU from 8 months ago. Mature systems make resolution tiers part of the schema:

| Tier | Resolution | Retention | Stored aggregates |
|---|---|---|---|
| Raw | 10s | 7–14 days | samples |
| Rollup 1 | 5m | 90 days | min, max, sum, count |
| Rollup 2 | 1h | 1–2 years | min, max, sum, count |

Two rules make rollups correct:

- **Store decomposable aggregates** — `sum` + `count` (from which `avg` derives), `min`, `max`. Never store `avg` alone: averages of averages over unequal windows are wrong, and you can't recover the pieces.
- **Percentiles don't downsample.** You cannot compute a p99 from stored p99s. Systems that need long-horizon percentiles store mergeable sketches (t-digest, DDSketch — Datadog's approach) or histogram buckets (Prometheus native histograms) instead of quantile values.

Rollups are computed either at ingest (streaming aggregation, M3's approach) or by batch jobs over closed blocks (Thanos compactor, Timescale continuous aggregates).

### Out-of-order ingestion

Append-optimized encodings assume monotonically increasing timestamps per series, so late data is the classic awkward case. The standard toolkit:

- **Reject beyond a tolerance.** Classic Prometheus refused any sample older than the newest in its series — fine for pull-based scraping, unusable for event pipelines.
- **Bounded lateness window.** Keep a secondary in-memory buffer for samples within, say, 30 minutes of now; merge it into chunks at flush. Prometheus's out-of-order support (since v2.39, `out_of_order_time_window`) and InfluxDB both work this way. Queries must merge the OOO buffer with in-order chunks.
- **Rewrite-on-arrival.** TimescaleDB decompresses the target chunk, inserts, recompresses — correct but expensive, so backfill is treated as a batch operation.

> **Pitfall:** "Support out-of-order writes" is not free — every relaxation of the ordering assumption costs memory (buffers), compression ratio (chunks written before stragglers arrive), and query complexity (multi-source merges). In an interview, ask *how* out of order (seconds of clock skew vs. days of backfill) before designing; the answers are completely different.

## Variations & Alternatives

| System | Architecture | Sweet spot | Watch out for |
|---|---|---|---|
| **Prometheus TSDB** | Single-node, pull-based scrape, local blocks; scale-out via Thanos/Cortex/Mimir | Infra monitoring, Kubernetes-native alerting | Single node = capped cardinality; long-term storage needs an add-on layer |
| **InfluxDB** | Push ingest, TSM (LSM-style) engine; 3.x rebuilt on object storage + Parquet/Arrow | App metrics + events, IoT push workloads | Historic cardinality ceilings drove the 3.x rewrite; major-version churn |
| **TimescaleDB** | Postgres extension: hypertables auto-partition by time, native columnar compression, continuous aggregates | Time-series joined with relational data; teams that want full SQL and one database | It's still Postgres — per-row ingest cost is higher than purpose-built engines; compression tuning is on you |
| **ClickHouse (for TS)** | General columnar OLAP store partitioned/ordered by time | High-cardinality **events** (logs, traces, per-request records), ad-hoc analytics | No metrics-native model — you build rollups (materialized views), retention (TTLs), and scrape integration yourself |

**Selection guidance in one pass:** Kubernetes/infra monitoring with alerting → Prometheus, plus Mimir/Thanos/VictoriaMetrics when you outgrow one node. Metrics that must join against relational/business data, or a team that lives in SQL → TimescaleDB. Push-heavy sensor/IoT ingestion → InfluxDB. And if the data is really **events, not metrics** — wide rows, unbounded label values like `user_id` or `trace_id`, ad-hoc slicing — a TSDB is the wrong tool entirely: that's a columnar store, and ClickHouse is the default answer. The tell is cardinality: metrics engines want bounded label sets; columnar stores treat high-cardinality columns as just another column.

> **Deep dive:** The metrics-vs-events split is the most senior-sounding distinction in this space. A metric is a pre-aggregated series you commit to at instrumentation time; an event is a raw record you aggregate at query time. TSDBs buy cheap storage and fast dashboards by forcing the aggregation decision early; columnar stores buy flexibility by deferring it and paying with query-time compute. Observability vendors (Honeycomb most vocally) argue the events side; the Prometheus ecosystem holds the metrics side. Naming both cost models — and that the fork in the road is *when you aggregate* — is a staff-level answer.

## Where It Shows Up in Interviews

- **"Design a metrics/monitoring system"** — a top-10 HLD question where this pattern *is* the storage deep-dive. The full problem walkthrough (collection, alerting, querying) is at [Design a Metrics Monitoring System](/courses/system-design/infrastructure-problems/design-a-metrics-monitoring-system/).
- **IoT / sensor platforms** — millions of devices pushing readings; same chunk/rollup/retention design plus device-side batching and out-of-order tolerance for flaky connectivity.
- **Capacity estimation showcases.** This domain rewards arithmetic: *1M series × 0.1 Hz = 100K points/s; at 1.4 B/point ≈ 12 GB/day raw; 14-day raw + 5m rollups for 90 days ≈ 170 GB + 25 GB.* Doing bytes-per-point math aloud signals real familiarity.
- **Observability adjacents** — log search and distributed tracing designs, where the right move is often to *contrast* with TSDBs and reach for columnar/inverted-index stores.
- **"Why not a generic database?" probes** — interviewers use this pattern to test whether you reason from workload shape to storage structure rather than name-dropping products.

## Trade-offs & Failure Modes

- **Cardinality explosions are the canonical outage.** One instrumented label with unbounded values (`user_id`, `pod_name` across churning pods, raw URLs) multiplies series count by the value count. The index balloons, per-series write buffers exhaust memory, and ingestion OOMs — the classic "someone added a label and Prometheus fell over" incident. Defenses: label linting in code review, per-tenant series limits, relabeling rules that drop offenders at scrape time, and cardinality dashboards (`prometheus_tsdb_head_series`) so growth is visible before it's fatal.
- **Downsampling loses fidelity irreversibly.** Averages hide spikes; a 30s outage disappears into a 5m rollup. And as above, percentiles can't be re-aggregated — decide sketches vs. quantile loss *before* raw data expires, because there's no recomputing later.
- **Out-of-order data vs. append-optimized encodings.** Every lateness allowance trades memory and compression for correctness. Unlimited backfill effectively requires rewrite paths that purpose-built encodings resist.
- **Retention granularity is block granularity.** Drop-not-delete means you expire whole time ranges, not "delete this one series' history." Fine-grained deletion (GDPR requests against metrics with user-derived labels) forces tombstones plus compaction rewrites — slow and easy to get wrong. Best answer: keep PII out of labels entirely.
- **Compression assumes regularity.** Irregular scrape intervals, jittery timestamps, or high-entropy values (e.g., IDs shoved into a gauge) collapse delta-of-delta and XOR ratios, and your capacity plan with them.
- **Query-time fan-out.** A dashboard regex matching 200K series forces 200K chunk-stream reads and merges. Recording rules / pre-aggregations exist to turn frequent expensive queries into cheap pre-computed series — they're the query-side twin of rollups.

> **Pitfall:** Don't claim "TSDBs handle high cardinality" as a blanket statement. Purpose-built engines handle high *point throughput*; unbounded *series* cardinality degrades all of them, just at different ceilings (VictoriaMetrics and Mimir push the ceiling; ClickHouse sidesteps it by not being series-indexed). Precision here separates users from designers.

## Interview Follow-up Questions

**1. Size storage for 10M series scraped every 15s with 30-day raw retention.**
10M / 15s ≈ 667K points/s ≈ 57.6B points/day; at ~1.4 bytes/point that's ~80 GB/day, ~2.4 TB for 30 days per replica before index (~10–20% extra) and replication factor. Then flag the real risk: 10M *series* is index and memory pressure, so I'd shard by tenant/label-hash across nodes and cap per-tenant cardinality.

**2. How do you handle out-of-order writes?**
Bound the disorder: accept samples within a lateness window (minutes) via a secondary in-memory buffer merged at chunk flush and at query time; route older backfill through a batch path that writes directly into historical blocks and triggers recompaction. Rejecting disorder entirely is only viable for pull-based scraping where the scraper controls timestamps.

**3. Why not store metrics in MySQL?**
Three structural mismatches: per-row overhead of tens of bytes against a 16-byte payload that TSDBs compress to ~1.4 bytes; B-tree random index I/O on a purely sequential append workload; and retention as billions of row deletes with purge/vacuum debt instead of a partition drop. It works to ~thousands of points/s, then every axis fails together.

**4. A deploy added a `user_id` label and series count went 50×. What happens and what do you do?**
Head memory and the inverted index grow with active series, so the node OOMs or hits ingest limits within minutes. Immediate: drop the label at ingestion (relabel/aggregation rule) so new samples collapse back to bounded series. Durable fix: per-tenant series quotas that reject at the door, plus instrumentation linting. The bad series already written age out with retention.

**5. How do you serve a 1-year dashboard query without reading a year of raw data?**
Downsampling tiers with a query layer that picks resolution by range — raw for 6h, 5m rollups for 90d, 1h beyond — storing sum/count/min/max so averages recompute correctly across tiers. Thanos and M3 do exactly this resolution routing.

**6. What about p99 latency over 6 months if raw data only lives 14 days?**
Stored p99 values can't be merged, so persist mergeable structures instead: histogram buckets or quantile sketches (t-digest/DDSketch) in the rollups, and compute the quantile at query time. Accuracy is bounded by bucket layout or sketch error (~1% relative), which I'd state as an explicit SLO of the observability system.

**7. When would you pick ClickHouse over a TSDB?**
When the workload is events, not metrics: unbounded-cardinality dimensions (user, request, trace IDs), ad-hoc analytical slicing, wide records. A columnar store treats those as ordinary columns and aggregates at query time; a TSDB would melt its series index. The trade is paying query-time compute and losing metrics-native ergonomics (scrape integration, PromQL, alerting) that you rebuild with materialized views and TTLs.

**8. How does replication interact with this design?**
Two common shapes: dual-write ingestion (two Prometheus replicas scrape the same targets; the query layer deduplicates — Thanos/Mimir style) or replicated ingest with WAL shipping and object-storage blocks as the durable tier. Immutable blocks make the second shape clean: replicas need only agree on the head, since blocks are content-addressable artifacts any replica can serve.

## Resources

- [Gorilla: A Fast, Scalable, In-Memory Time Series Database (VLDB 2015)](https://www.vldb.org/pvldb/vol8/p1816-teller.pdf) — Facebook's paper that defined delta-of-delta and XOR compression; short, readable, and the citation interviewers recognize.
- [Writing a Time Series Database from Scratch — Fabian Reinartz](https://fabxc.org/tsdb/) — the Prometheus TSDB author explaining head/block/compaction design and the inverted index; the single best engineering write-up of this pattern.
- [Prometheus TSDB format documentation](https://github.com/prometheus/prometheus/tree/main/tsdb/docs/format) — the actual on-disk block, chunk, and index formats, for grounding the architecture in real bytes.
- [Time-series compression algorithms, explained — Timescale](https://www.timescale.com/blog/time-series-compression-algorithms-explained/) — clear worked examples of delta-of-delta, XOR, and Simple-8b, plus how they land inside a Postgres-based engine.
- [Timescale hypertable and chunk architecture docs](https://docs.timescale.com/use-timescale/latest/hypertables/) — how time partitioning, chunk exclusion, and `drop_chunks` retention work when the substrate is Postgres.
- [VictoriaMetrics: understanding active time series and churn](https://valyala.medium.com/high-cardinality-tsdb-benchmarks-victoriametrics-vs-timescaledb-vs-influxdb-13e6ee64dd6b) — a cardinality-focused benchmark and war story that makes the series-count scaling axis concrete.
- [Robust Perception: Cardinality is key](https://www.robustperception.io/cardinality-is-key/) — short, practical piece from a Prometheus core contributor on why label choice is the whole ballgame.
- [Uber M3: metrics platform engineering blog](https://www.uber.com/blog/m3/) — a real planet-scale deployment covering ingest-time rollups, tiered retention, and the operational costs at billions of series.
