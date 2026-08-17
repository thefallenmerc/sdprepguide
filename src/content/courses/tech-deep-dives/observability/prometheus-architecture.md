---
title: "Prometheus Architecture"
description: "Pull-based scraping, the TSDB's head block, WAL and compaction, label cardinality, PromQL, and remote-write to Thanos/Mimir — how metrics actually work."
order: 1
status: complete
chapterType: concept
difficulty: intermediate
tags: [prometheus, metrics, tsdb, promql, alertmanager]
companies: [Google, Uber, SoundCloud, Cloudflare, DoorDash]
---

## What & Why

Prometheus is the metrics vocabulary interviews are conducted in. When you say "we'd scrape a counter and alert on the `rate()`," an interviewer knows you have run this in anger. When you say "we'd log the request count somewhere," they know you have not. Learn the mechanics and the words come free.

Prometheus, open-sourced by SoundCloud in 2012 and the second project to graduate from the CNCF (after Kubernetes), made two design bets that are still the interesting part of any discussion:

1. **Pull, not push.** Prometheus reaches out and scrapes an HTTP `/metrics` endpoint on each target on a fixed interval. Targets are dumb — they expose their current numbers and forget about them.
2. **A multi-dimensional data model.** Every time series is a metric name plus a set of key/value **labels**. `http_requests_total{method="GET", route="/checkout", status="500"}` is a different series from the same metric with `status="200"`. This is what makes PromQL slicing possible — and what makes cardinality the number-one way to melt a Prometheus.

Both bets are defensible and attackable, which is exactly why they show up in interviews. This chapter gives you the internals to do both.

> **Note:** Prometheus is a *metrics* system — numeric time series sampled at intervals. It is not for logs (see [distributed logging](/courses/system-design/infrastructure-problems/design-distributed-logging/)) or traces ([distributed tracing](/courses/tech-deep-dives/observability/distributed-tracing/)). Knowing what it is *not* for is half the battle.

## How It Works

### The pull model and scraping

A Prometheus server holds a list of **targets** (host:port endpoints). On each `scrape_interval` (15s is the canonical default) it issues an HTTP GET to each target's `/metrics` path and parses the text-exposition response:

```
# HELP http_requests_total Total HTTP requests.
# TYPE http_requests_total counter
http_requests_total{method="GET",route="/checkout",status="200"} 40213
http_requests_total{method="GET",route="/checkout",status="500"} 17
```

Each line becomes a **sample**: `(series identity, timestamp, float64 value)`. The timestamp is when Prometheus scraped, not when the app computed the number — this is why clock skew on targets barely matters.

Every scrape yields a synthetic `up{job="...", instance="..."}` metric: `1` if the scrape succeeded, `0` if it failed. Free liveness monitoring falls out of the architecture — `up == 0` is your "the process is unreachable" alert.

```mermaid
flowchart LR
  subgraph Targets
    A[api /metrics]
    B[worker /metrics]
    N[node_exporter /metrics]
  end
  SD[Service Discovery<br/>K8s / DNS / static] --> P
  P[Prometheus Server] -- HTTP GET /metrics --> A
  P --> B
  P --> N
  P --> TSDB[(Local TSDB)]
  P -- eval rules --> AM[Alertmanager]
  AM --> Slack & PagerDuty
  P -- remote_write --> LTS[(Thanos / Mimir)]
  G[Grafana] -- PromQL --> P
```

**Why pull?** The server controls the scrape rate, so a misbehaving app cannot flood the monitoring system. `up` gives you health for free. Targets need no monitoring config — just an endpoint. And you can run a second identical Prometheus for HA simply by pointing it at the same targets.

**The escape hatch — Pushgateway.** Pull assumes the target lives long enough to be scraped. A batch job that runs for 8 seconds every hour will never be caught by a 15s scrape. Such jobs *push* their final metrics to a **Pushgateway**, which Prometheus then scrapes. Use it only for service-level batch jobs; abusing it as a general push sink breaks the `up` semantics and turns the gateway into a stale-metric graveyard.

### The four metric types

| Type | Semantics | Example | Query pattern |
|------|-----------|---------|---------------|
| **Counter** | Monotonically increasing; resets to 0 on restart | `http_requests_total` | `rate(...[5m])` |
| **Gauge** | Goes up and down | `queue_depth`, `memory_bytes` | value directly, `avg_over_time` |
| **Histogram** | Cumulative buckets + `_sum` + `_count` | `http_request_duration_seconds_bucket{le="0.1"}` | `histogram_quantile(...)` |
| **Summary** | Client-computed quantiles + `_sum` + `_count` | `rpc_latency{quantile="0.99"}` | read quantile directly |

The critical design idea: **expose counters, compute rates at query time.** An app that exposes a pre-computed "requests per second" gauge loses information on every scrape gap and cannot be re-aggregated. A raw counter plus `rate()` survives missed scrapes, restarts (Prometheus detects the reset), and lets you choose the window at query time.

> **Deep dive:** Histograms vs summaries. A **histogram** ships bucket counts and Prometheus computes quantiles server-side via `histogram_quantile` — so you can aggregate across instances (`sum by (le)`) before computing p99. A **summary** computes the quantile inside each process, which is cheaper to query but *cannot be aggregated* — you can't average two p99s and get a meaningful p99. In distributed systems you almost always want histograms. Native (sparse) histograms, GA since Prometheus 2.40+, cut the storage cost dramatically by using exponential bucket schemas.

### The TSDB: head, WAL, blocks, compaction

Prometheus's local storage is a purpose-built time-series database. Understanding its lifecycle is the internals question interviewers love.

- **Head block (in-memory).** The most recent ~2 hours of samples live in memory, organized as per-series **chunks**. Each chunk holds up to 120 samples and is compressed with **Gorilla-style** encoding: delta-of-delta timestamps and XOR'd float values, which crushes regular-interval metrics to ~1.3 bytes per sample. (The [time-series storage](/courses/system-design-patterns/storage-engines/time-series-storage/) chapter covers Gorilla in depth — it's the same Facebook paper.)
- **WAL (write-ahead log).** Every sample is appended to an on-disk write-ahead log *before* it is acknowledged in the head. If Prometheus crashes, it replays the WAL to reconstruct the in-memory head. This is the durability story for the hot 2 hours.
- **Blocks (on-disk).** Every 2 hours the head is flushed to an immutable **block** on disk: a directory containing the compressed chunks, an **index** (an inverted index from label pairs to series), and metadata. Blocks are self-contained and time-bounded.
- **Compaction.** A background process merges adjacent small blocks into larger ones (2h → 2h → ... eventually up to ~31-day blocks), deleting samples past the `--storage.tsdb.retention.time` horizon. Fewer, larger blocks mean fewer files to open and a faster index for range queries.

```mermaid
flowchart LR
  S[Scrape samples] --> WAL[WAL append]
  WAL --> Head[Head block<br/>in-memory chunks]
  Head -- every 2h --> B1[Block 2h]
  B1 --> C[Compaction]
  B2[Block 2h] --> C
  C --> Big[Merged block up to 31d]
  Big -- past retention --> X[Deleted]
```

The takeaway for design rounds: **Prometheus is deliberately not long-term storage.** Default retention is 15 days, storage is local disk on a single node, and there is no built-in replication. That is a feature — it keeps the hot path fast and simple — and it is why the scale-out story is a separate layer (below).

### PromQL essentials

PromQL operates on two shapes. An **instant vector** is one sample per series at a single instant; a **range vector** is a window of samples per series (written with `[5m]`) and is only useful as input to a function like `rate`.

```promql
# Per-second request rate over the last 5 minutes, summed by route
sum by (route) (rate(http_requests_total[5m]))

# Error ratio (a classic SLI)
sum(rate(http_requests_total{status=~"5.."}[5m]))
  / sum(rate(http_requests_total[5m]))

# p99 latency from a histogram, aggregated across instances first
histogram_quantile(0.99,
  sum by (le, route) (rate(http_request_duration_seconds_bucket[5m])))
```

- `rate()` computes the per-second average increase and handles counter resets. `irate()` uses only the last two samples — jumpy, for fast-moving graphs only.
- `histogram_quantile(0.99, ...)` interpolates linearly *within* the bucket that crosses the 99th percentile. Your accuracy is bounded by bucket boundaries: if your buckets jump `0.5s → 1s`, a true p99 of 0.9s reports somewhere in that gap.
- **Recording rules** pre-compute expensive expressions on a schedule and store the result as a new series (e.g. `job:http_requests:rate5m`). Dashboards then read the cheap pre-aggregated series instead of re-scanning raw data on every load.

### Service discovery and Alertmanager

Static target lists don't survive autoscaling. Prometheus ships **service discovery** integrations — Kubernetes (discover pods/services/endpoints by annotation), Consul, EC2, DNS SRV records, file-based — that continuously refresh the target list and attach discovered metadata as labels via `relabel_configs`.

Alerting is split in two by design:

- **Prometheus** evaluates alerting rules (PromQL expressions that must hold `for` a duration) and, when one fires, sends the alert to **Alertmanager**.
- **Alertmanager** handles the routing and human-facing logic: **grouping** (collapse 200 firing pods into one notification), **inhibition** (if the whole cluster is down, suppress the per-service alerts), **silences** (mute during a deploy), and **receivers** (Slack, PagerDuty, email, webhook). It also deduplicates alerts from an HA pair of Prometheus servers.

## Variations & Alternatives

**Scaling past one node.** A single Prometheus tops out at what one machine's memory and disk can hold (millions of active series, but cardinality-bound). The scale-out ecosystem uses **remote-write**: Prometheus streams samples to a remote endpoint in addition to local storage.

| System | Model | Best for |
|--------|-------|----------|
| **Thanos** | Sidecar uploads blocks to object storage (S3/GCS); Querier fans out over many Prometheis + a Store Gateway | Global query view, cheap long-term retention, keep existing Prometheus servers |
| **Cortex / Mimir** | Push-based: Prometheus remote-writes into a horizontally sharded, multi-tenant cluster backed by object storage | Managed/multi-tenant metrics-as-a-service at massive scale |
| **VictoriaMetrics** | Drop-in remote-write target, more storage-efficient, simpler ops than Cortex | Cost-sensitive long-term storage with fewer moving parts |

All three decouple **retention** (now years, in object storage) from the **query/ingest** hot path and give a **global view** across many Prometheis. This is the standard answer to "how do you keep two years of metrics?" — see [design a metrics monitoring system](/courses/system-design/infrastructure-problems/design-a-metrics-monitoring-system/) for the full build.

**Push-based worlds.** StatsD (UDP push, aggregation in a daemon) and the Datadog agent are push-native. **OpenTelemetry metrics** are the convergence point — an app instruments once with the OTel SDK and can export to Prometheus (pull, via an endpoint) *or* push OTLP to a collector. Prometheus can even ingest OTLP directly now. In interviews, note that pull-vs-push is increasingly an export detail, not a religion.

## Where It Shows Up in Interviews

- **"How would you monitor this system?"** — the answer is the **four golden signals** (latency, traffic, errors, saturation) or **RED** (Rate, Errors, Duration), each backed by a concrete Prometheus metric and a `rate()`/`histogram_quantile` query. Vocabulary plus mechanics signals seniority.
- **The pull-vs-push set piece.** Be ready to argue both sides (below) rather than parroting "pull good."
- **Design-a-metrics-system rounds.** Interviewers want the ingest → TSDB → query → long-term-storage pipeline, and remote-write to Thanos/Mimir is the scale-out punchline.
- **Debugging rounds.** "Metrics stopped showing up" → `up == 0`, scrape timeout, cardinality OOM, or a `rate()` window shorter than 2× scrape interval.

## Trade-offs & Failure Modes

> **Pitfall:** **Cardinality explosions are the #1 Prometheus incident.** Each unique combination of label values is a separate series, each with its own in-memory chunk and index entries. Put a user ID, email, full URL with query string, or trace ID in a label and cardinality goes unbounded — memory climbs until the server OOMs and dies mid-incident, exactly when you need it. Rule: **labels must be bounded, low-cardinality dimensions** (route *template* not raw path, status code not request ID). This is the single most common thing interviewers probe.

- **Pull's genuine weaknesses.** Short-lived batch jobs (need Pushgateway), targets behind NAT/firewalls the server can't reach, and event-driven "one metric per event" cases (that's arguably logs/traces, not metrics). The honest answer to "when is push better?" is: ephemeral jobs and network topologies where the scraper can't initiate the connection.
- **Resolution vs cost.** A 15s scrape interval on 1M series is a lot of samples; dropping to 60s cuts storage 4× but blurs short spikes. `rate(...[1m])` on a 60s scrape sees only ~1 sample and returns nothing useful.
- **The `rate()` window rule.** A range window must span **at least 2× the scrape interval** (≥4× is safer) or `rate()` sees too few samples and returns empty — a classic "why is my graph blank?" bug.
- **Single-node ceiling & HA.** No built-in clustering. The HA pattern is two identical Prometheis scraping the same targets; Alertmanager dedupes their alerts, and Thanos/Mimir dedupes on query. Two servers means two copies of the data — that duplication is the cost of availability.
- **Staleness.** When a target disappears, its series go stale after a few missed scrapes and stop returning in instant queries — good for autoscaling, but a source of confusing "my metric vanished" moments.

## Interview Follow-up Questions

**Q: Why must you never put an unbounded value (user ID, request ID) in a label, and what breaks first?**
Every distinct label combination is a new time series held in the in-memory head with its own chunk and index postings. Unbounded labels make series count grow without limit; memory is the first thing to break — the head block balloons until the process OOMs. Ingestion and query latency degrade well before that as the inverted index bloats.

**Q: How does `histogram_quantile` compute p99 from buckets, and what accuracy do you sacrifice?**
Histograms expose cumulative bucket counts (`le="0.1"`, `le="0.5"`, ...). `histogram_quantile` finds the bucket where the 99th percentile falls and interpolates linearly within it. Accuracy is bounded by bucket width — wide buckets around your real latency give coarse estimates — and it assumes uniform distribution inside a bucket, which is rarely true at the tail. Native histograms with exponential buckets fix most of this.

**Q: When is pull genuinely worse than push, and what's Prometheus's answer?**
Short-lived batch jobs (die before being scraped), targets unreachable from the server (NAT/firewall), and true event streams. Prometheus's answers are the Pushgateway for batch jobs and remote-write/OTLP ingestion for push-oriented pipelines — but for genuine per-event data, the right tool is logs or traces, not metrics.

**Q: Walk me through what happens to a sample from scrape to two-year retention.**
Scraped over HTTP → appended to the WAL for durability → added to the in-memory head chunk (Gorilla-compressed) → flushed to a 2h on-disk block after ~2h → compacted into larger blocks → simultaneously remote-written to Thanos/Mimir, which persists to object storage for long-term retention while local retention expires it after ~15 days.

**Q: Your `rate()` query returns no data but the counter is clearly incrementing. Why?**
The range window is probably shorter than 2× the scrape interval, so the window contains fewer than two samples and `rate()` can't compute a slope. Widen the window (e.g. `[5m]` on a 15s scrape) or check whether the target is being scraped at all (`up`).

**Q: How do you keep 1M series but only 15 days locally and 2 years total?**
Local Prometheus keeps 15 days for fast queries; remote-write streams every sample to Thanos/Mimir/VictoriaMetrics backed by object storage for the 2-year tail. Queries transparently fan out across the local server and the long-term store.

**Q: Why split alerting between Prometheus and Alertmanager?**
Separation of concerns and availability. Prometheus decides *what is wrong* (rule evaluation); Alertmanager decides *who to tell and how* (grouping, inhibition, silencing, routing, dedup across an HA pair). Keeping routing stateful and separate means you can run redundant Prometheis without sending duplicate pages.

## Resources

- [Prometheus docs — Data model & metric types](https://prometheus.io/docs/concepts/data_model/) — the authoritative reference for series, labels, and the four metric types; short and worth reading in full.
- [Prometheus docs — Storage / TSDB](https://prometheus.io/docs/prometheus/latest/storage/) — head block, WAL, blocks, compaction, and retention flags straight from the source.
- [Fabian Reinartz — "Writing a Time Series Database from Scratch"](https://fabxc.org/tsdb/) — the design essay behind the v2 TSDB; the clearest explanation of chunks, the inverted index, and mmap.
- [Robust Perception blog (Brian Brazil)](https://www.robustperception.io/blog) — hundreds of short, deep posts; the cardinality and `rate()`-gotcha articles are essential reading.
- [Facebook "Gorilla" paper (VLDB 2015)](https://www.vldb.org/pvldb/vol8/p1816-teller.pdf) — the delta-of-delta + XOR compression Prometheus chunks are based on.
- [Thanos documentation](https://thanos.io/tip/thanos/getting-started.md/) — the sidecar + object-storage global-view architecture, the canonical Prometheus scale-out story.
- [Grafana Mimir docs](https://grafana.com/docs/mimir/latest/) — push-based, horizontally sharded long-term metrics; good contrast to Thanos's sidecar model.
