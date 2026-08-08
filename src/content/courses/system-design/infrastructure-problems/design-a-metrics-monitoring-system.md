---
title: "Design a Metrics Monitoring System"
description: "Prometheus/Datadog-scale telemetry: label cardinality control, Gorilla compression, downsampling tiers, and a continuous alert-evaluation loop."
order: 4
status: complete
chapterType: problem
difficulty: advanced
tags: [time-series, observability, cardinality, alerting, compression]
companies: [Datadog, Google, Uber, Netflix, Atlassian, Grafana Labs]
---

## Problem Statement

Design a metrics monitoring system in the shape of Prometheus, Datadog, or Uber's M3: collect numeric telemetry (CPU, request rate, latency histograms) from 100K+ hosts and services, store it so dashboards and ad-hoc queries over months of history are fast, and continuously evaluate alert rules so a human is paged within a minute of something breaking.

Two properties make this problem distinctive. First, the data model — a metric name plus a set of key/value labels — makes the write volume a *product* of label values, so the core scaling problem is **cardinality**, not raw bytes. Second, this system is the thing you use to debug every other system, so it must be *more* available than everything it watches: minimal dependencies, degraded-but-alive behavior during the exact outages it exists to observe.

## Functional Requirements

- **Ingest** counters, gauges, and histograms, each identified by a metric name plus labels (`http_requests_total{service="checkout", region="ap-south-1", code="500"}`).
- **Query** with aggregation over time ranges, PromQL-shape: `sum by (region) (rate(http_requests_total{code=~"5.."}[5m]))`, powering dashboards and ad-hoc exploration.
- **Alert rules** evaluated continuously (e.g. "error ratio > 1% for 5 minutes"), with grouping, silencing, and routing to pager/Slack/email.
- **Retention with downsampling**: raw resolution for recent data, rollups for long history (13+ months for capacity planning).

Out of scope: logs and traces as primary data (but we link metrics to traces via exemplars in Deep Dives).

## Non-Functional Requirements

- **Ingest scale**: tens of millions of samples/sec, sustained.
- **Alert freshness**: rule fires within 1 minute of the condition becoming true; the alerting path is the availability-critical path.
- **Query latency**: dashboard queries over recent data < 1 s p99; month-long queries < 10 s.
- **Durability**: recent data can tolerate seconds of loss on a crash (metrics are resampled continuously); sealed historical blocks must be durable (object storage, 11 nines).
- **Dependency discipline**: the alerting path must not depend on the systems being monitored — no "metrics store queries the primary DB."

## Capacity Estimation

Work forward from series count, because everything scales with it.

**Series count.** 100K hosts × ~2K series/host (node metrics, per-service request/latency/error series with their label combinations) = **200M active series**.

**Ingest rate.** Scrape/report interval 10 s → 200M / 10 = **20M samples/sec**.

**Bytes per sample.** Uncompressed, a sample is (timestamp int64 + value float64) = 16 bytes. Gorilla-style compression (delta-of-delta timestamps + XOR'd values, mechanics in Deep Dives) averages **~1.37 bytes/sample** on real data — a ~12x reduction. Call it 1.5 B.

**Raw storage.** 20M samples/s × 1.5 B × 86,400 s ≈ **2.6 TB/day**. At 15-day raw retention: **~39 TB** raw tier.

**Downsampled tiers.** 5-min rollups = 1/30th the samples of 10 s raw, but each rollup stores ~5 aggregates (count/sum/min/max/last) → net ~1/6th the bytes: ~0.43 TB/day × 13 months ≈ **~170 TB** rollup tier. Long retention dominates storage even after downsampling — this is why retention policy is a product decision, not a config knob.

**Cardinality explosion math** — the number to say out loud in the interview. Take one metric with labels region (20) × service (500) × endpoint (50) × status code (10) = **5M series** from a single metric name. Now one engineer adds `user_id` as a label with 1M active users: 5M × 1M = **5 × 10¹² series**. Each series costs ~4–8 KB of index + head-block overhead regardless of sample volume, so that's petabytes of *overhead* before a single sample compresses. One bad label ships in one deploy and the system dies in minutes. Cardinality, not throughput, is the failure mode to design guardrails for.

> **Interview tip:** Lead with the cardinality multiplication before the interviewer asks. "Storage is a solved problem at 1.5 bytes/sample; the thing that kills these systems is a label whose value set is unbounded" is a staff-level framing.

## API Design

**Ingestion — pull vs push.** Both exist in production ecosystems; know why each chose its side:

| Dimension | Pull (Prometheus scrapes `GET /metrics`) | Push (agent → gateway, Datadog/Graphite) |
|---|---|---|
| Liveness signal | Free — failed scrape = target down (`up == 0`) | Needs separate heartbeats; silence is ambiguous |
| NAT / firewalls / serverless | Painful; short-lived jobs need a pushgateway escape hatch | Works anywhere outbound HTTPS works |
| Load control | Server owns scrape interval; no client can overwhelm it | Clients can stampede; gateway needs rate limits + spike buffering |
| Spoofing / hygiene | Server knows every legitimate target via service discovery | Any client can push garbage series; needs auth + per-tenant quotas |
| Operational burden | Maintaining service discovery integrations | Maintaining agent fleet + gateway autoscaling |

Prometheus pulls because it grew up in Kubernetes where service discovery is free; SaaS vendors push because they can't reach into customer networks. A hybrid (local pull, remote-write push to central storage) is the common production answer.

**Query API** (PromQL-shape range query):

```
GET /api/v1/query_range?query=sum by (region)(rate(errors_total[5m]))
    &start=1723800000&end=1723886400&step=60s
```

**Alert rule CRUD**: rules stored as config (expr, `for:` duration, labels, annotations), versioned, evaluated by the rule engine — not a bespoke DSL; alert rules *are* queries.

## Data Model

- **Series identity**: hash(metric name + sorted label pairs) → immutable series ID. All samples for one series form one append-only timestamped stream.
- **Inverted index**: label pair → posting list of series IDs (`region="ap-south-1"` → [17, 942, …]). A query intersects posting lists to find matching series, then fetches their chunks — the same structure as a text search engine, which is why label cardinality behaves like vocabulary size.
- **Time-partitioned chunks**: each series' samples are cut into ~2-hour compressed chunks. Recent chunks live in an in-memory *head block* (plus a write-ahead log for crash recovery); sealed blocks are immutable files (chunks + index + tombstones) uploaded to object storage — the Thanos/Mimir/M3 shape. Immutability makes replication, caching, and compaction trivial.

## High-Level Design

```mermaid
flowchart LR
  subgraph Edge
    A[Agents / exporters on 100K hosts]
  end
  A -->|remote-write, batched| GW[Ingest gateways\nhash by series ID]
  GW --> I1[Ingester: head block in memory + WAL]
  GW --> I2[Ingester ...]
  I1 -->|sealed 2h blocks| OS[(Object storage\nimmutable blocks)]
  I2 --> OS
  Q[Query frontend\nsplit + cache] --> I1
  Q --> I2
  Q --> SG[Store gateway\nreads OS blocks]
  SG --> OS
  R[Rule evaluator] --> Q
  R --> AM[Alertmanager\ndedup · group · silence]
  AM --> N[Pager / Slack / email]
  C[Compactor + downsampler] --> OS
```

Key decisions in the diagram:

- **Shard by series ID at the gateway** so each ingester owns a disjoint set of series — appends stay local and Gorilla compression state stays per-series in one place. Replicate each series to 3 ingesters for write-path availability.
- **Query frontend** splits long range queries by time, fans out to ingesters (recent data) and store gateways (historical blocks), caches sub-results keyed on aligned time buckets.
- **Compactor** runs offline: merges small blocks, applies retention, and produces downsampled blocks — it can lag or fail without affecting ingest or alerting.

The **alert evaluation loop** deserves its own diagram because it's the availability-critical path:

```mermaid
sequenceDiagram
  loop every evaluation interval (15s–1m)
    Rule engine->>Query engine: eval expr (recent data only)
    Query engine-->>Rule engine: current value per series
    Rule engine->>Rule engine: pending → firing after "for: 5m" holds
    Rule engine->>Alertmanager: firing alerts (idempotent, re-sent each cycle)
    Alertmanager->>Alertmanager: dedup, group by labels, apply silences
    Alertmanager->>Pager: notify (throttled per group)
  end
```

The `for:` duration is the **flapping suppressor**: a condition must hold continuously across evaluations before the alert transitions pending → firing, so a single noisy scrape doesn't page anyone. Alertmanager then groups related alerts (e.g. by `cluster`) so 200 instance alerts become one page, and applies silences during known maintenance. Alerts are re-sent every cycle and Alertmanager dedups — this makes the pipeline stateless-ish and safe to restart.

For counting/ranking-style analytics over event streams (a cousin of this pipeline), see [Design Trending Topics](/courses/system-design/social-and-feeds/design-trending-topics/); for the buffering layer many push pipelines put in front of ingest, see [Design a Distributed Message Queue](/courses/system-design/infrastructure-problems/design-a-distributed-message-queue/).

## Deep Dives & Bottlenecks

### Gorilla compression: why TSDBs beat general stores 10x

Facebook's Gorilla paper (2015) is the scheme every modern TSDB copies:

- **Timestamps — delta-of-delta.** Scrapes arrive at nearly fixed intervals, so consecutive deltas are nearly identical and the delta-of-delta is almost always 0, encoded in **1 bit**. Small jitters take a few bits; only irregular gaps pay full width.
- **Values — XOR.** A gauge barely moves between samples, so `value XOR previous` has long runs of zeros. Store only the meaningful bits, with control bits saying whether the window of meaningful bits matches the previous one. Identical value = **1 bit**.

Result: 16 bytes → ~1.37 bytes average, ~12x. The catch: it's a *sequential* codec — you decompress a chunk from its start. That's fine because monitoring queries are range scans, and it's exactly why chunks are kept small (~120 samples / 2 h): bounded decompression per read.

> **Deep dive:** Compression is also why sharding is by series, not by time: the codec's state (previous timestamp, previous delta, previous value) must live on whichever node appends the next sample.

### High-cardinality label abuse

The failure sequence: a deploy adds `user_id` (or `request_id`, or a raw URL) as a label → millions of new series per minute → ingester head blocks and index balloon → OOM → monitoring dies during business hours. Defenses, in order:

1. **Per-tenant / per-metric series limits** enforced at the gateway — reject new series over quota with a clear error, never OOM. (Mimir and M3 both do this.)
2. **Relabeling rules** that drop or hash known-bad labels before storage.
3. **Cardinality observability**: a top-K "which metric grew series fastest in the last hour" view — this is a heavy-hitters problem; the machinery is exactly the sketch-plus-heap design in [Design a Top-K Service](/courses/system-design/infrastructure-problems/design-a-top-k-service/).
4. **Culture**: label values must come from *bounded* sets; unbounded identifiers belong in logs and traces.

> **Pitfall:** Rate-limiting *samples* doesn't help — the cost is per-*series* overhead in the index and head block. A cardinality bomb can be tiny in bytes/sec and still fatal. Limit series creation, not throughput.

### Downsampling correctness

"Average of averages" is wrong the moment bucket populations differ, and you cannot compute a p99 from stored p99s at all — percentiles don't compose. Rollups must store **composable aggregates**: count, sum, min, max (and for percentiles, the full histogram bucket counts, which are just counters and *do* sum). Query planning then picks resolution by range: raw for < 2 days, 5-min rollups for a month, 1-h for a year — and rewrites `avg` as `sum/count` over rollups.

### Federation and the global view

Regions must be monitorable in isolation (a region's alerting cannot depend on a WAN link), but operators want global dashboards. The Thanos-shape answer: each region runs full ingest + local alerting; a global query layer fans out to per-region stores and merges, deduplicating replicated series via replica labels. Global queries degrade to partial results when a region is unreachable — annotate the response rather than failing it. Alerting stays regional; only *dashboards* are global.

### Exemplars: metrics → traces

An aggregate says p99 latency spiked; it can't say *which request*. Exemplars attach a sampled trace ID to specific histogram observations ("this 2.3 s request in this bucket was trace `abc123`"), stored alongside chunks. Cheap (a few exemplars per series per minute), and it turns a dashboard spike into a one-click jump into the tracing system.

### Alert storms and correlation

A core switch dies and 5,000 alerts fire. Mitigations in layers: Alertmanager **grouping** (one notification per `cluster`/`alertname` group), **inhibition rules** ("if `DatacenterDown` fires, suppress everything else from that DC"), and dependency-aware correlation above that. The honest staff answer: automated root-cause correlation is unreliable; invest in inhibition hierarchies and runbook links, not magic.

## Trade-offs

| Decision | Option A | Option B | Take |
|---|---|---|---|
| Collection | Pull: free liveness, server-controlled load, needs service discovery | Push: works behind NAT/serverless, spoofable, herd risk | Pull inside your platform; push (remote-write) across network boundaries |
| Alert evaluation | On the query engine: one language for dashboards + alerts, adds query-path dependency | On raw ingest streams: fresher, isolated, second codepath | Query-engine eval with a *dedicated* query pool reserved for the rule engine |
| Long-term storage | Local SSD everywhere: simple, fast, expensive, resharding pain | Object storage for sealed blocks: cheap, elastic, higher cold-query latency | Object storage; hide latency with store-gateway caching of index headers |
| Histograms | Client-defined buckets: simple, wrong buckets ruin percentiles forever | Native/exponential histograms: auto bucketing, more complex codec | Exponential histograms for new systems — bucket-choice mistakes are unfixable retroactively |
| Accuracy | Exact raw data forever: petabytes | Downsampled tiers: cheap, loses sub-5-min spikes in old data | Downsample, but keep max in rollups so spikes remain *visible* even when their shape is gone |

## Interview Follow-up Questions

**"A team ships request-ID as a metric label — what breaks, how fast, and what's your guardrail?"**
Series count multiplies by active-request cardinality within minutes; ingester memory and index blow up long before disk does, and monitoring OOMs during peak traffic. Guardrail: per-tenant series-creation quotas enforced at the gateway (reject with error, never buffer), plus relabel-drop rules and a cardinality top-K dashboard to catch growth early.

**"Why is 'avg of avgs' wrong for downsampled data, and what do you store instead?"**
Averages of unequally-weighted buckets don't compose — a bucket with 10 samples counts the same as one with 10,000. Store sum and count separately and divide at query time; for percentiles store histogram bucket counts, which are counters and sum correctly across time and series.

**"Your metrics system is down during a major outage — what's the blast radius and your dependency rule?"**
Blast radius is total loss of situational awareness — the outage gets longer because responders are blind. Rule: the monitoring path depends on nothing it monitors — no shared DBs, no shared auth in the hot path, per-region self-sufficiency — plus a tiny independent meta-monitor (even a cross-region blackbox probe) answering "is monitoring itself up?"

**"Pull-based scraping, and a scrape times out. Is the target down or slow? What do you do?"**
You can't distinguish from one scrape — that's why alerts on `up == 0` use a `for:` duration spanning several scrape intervals, and why the scraper records `up`, scrape duration, and scrape errors as first-class series so slowness itself is alertable before it becomes downtime.

**"How do you evaluate 5,000 alert rules every 30 seconds without melting the query engine?"**
Shard rules across evaluator replicas (hash by rule group), restrict rules to recent in-memory data so they never touch object storage, give the rule engine a reserved query pool so dashboard load can't starve alerting, and precompute shared subexpressions as recording rules that alerts then read cheaply.

**"Counter resets: a process restarts and `requests_total` drops to zero. How do queries stay correct?"**
`rate()` detects any decrease as a reset and adds the pre-reset value back before differencing. Cost: a reset plus genuine traffic within one scrape interval undercounts slightly — acceptable, and another reason counters-plus-rate beats client-computed deltas.

**"Would you buy Datadog instead? Defend build-vs-buy at 200M series."**
At this scale SaaS per-series pricing typically reaches millions/year, which funds a platform team — but the honest answer weighs cardinality-control maturity, integrations, and opportunity cost. Staff-level move: name the crossover point (roughly, when SaaS spend exceeds ~2 loaded engineer-years and your cardinality is under your own control) rather than defaulting to build.

**"Push setup: an agent buffers during a gateway outage, then floods on recovery. Design the recovery."**
Agents apply jittered exponential backoff and cap replay throughput; gateways shed load by rejecting oldest-first backfill beyond a staleness horizon (old samples matter less — alerting only needs *recent* data); ingesters accept out-of-order samples within a bounded window so backfill doesn't corrupt compression state.

## Resources

- [Gorilla: A Fast, Scalable, In-Memory Time Series Database (VLDB 2015)](https://www.vldb.org/pvldb/vol8/p1816-teller.pdf) — the compression scheme (delta-of-delta + XOR) every modern TSDB copied; short and readable.
- [Prometheus TSDB from Head to Block (Ganesh Vernekar's series)](https://ganeshvernekar.com/blog/prometheus-tsdb-the-head-block/) — the best walkthrough of head blocks, WAL, chunks, and the inverted index by a TSDB maintainer.
- [Writing a Time Series Database from Scratch — Fabian Reinartz](https://web.archive.org/web/2023/https://fabxc.org/tsdb/) — the design rationale behind Prometheus' storage rewrite; explains *why* the block layout looks the way it does.
- [Thanos: Architecture Overview](https://thanos.io/tip/thanos/design.md/) — the canonical object-storage + global-query federation shape for multi-region metrics.
- [Grafana Mimir architecture docs](https://grafana.com/docs/mimir/latest/references/architecture/) — production treatment of gateway sharding, per-tenant limits, and the compactor; the cardinality-limits design is directly quotable in interviews.
- [Uber M3: Building a Metrics Platform](https://www.uber.com/blog/m3/) — cardinality and aggregation-at-ingest at genuinely extreme scale (billions of series).
- [Google SRE Book, Ch. 6: Monitoring Distributed Systems](https://sre.google/sre-book/monitoring-distributed-systems/) — the four golden signals and symptom-vs-cause alerting; the philosophy layer interviewers expect you to have.
- [Robust Perception blog (Brian Brazil)](https://www.robustperception.io/blog/) — dozens of short posts on rate(), counter resets, cardinality, and alerting mechanics; ideal for follow-up-question depth.
