---
title: "Design Distributed Logging"
description: "Centralized log search at 100 TB/day: agent pipelines with backpressure, index-everything vs index-labels economics, and hot/warm/cold tiering."
order: 5
status: complete
chapterType: problem
difficulty: intermediate
tags: [logging, observability, elasticsearch, loki, ingestion, storage-tiering]
companies: [Datadog, Amazon, Uber, Atlassian, Walmart, Grafana Labs]
---

## Problem Statement

Design a centralized logging platform in the shape of the ELK stack, Grafana Loki, or Datadog Logs: every service and host in the company ships its logs to one place, engineers search them in seconds during incidents, and retention/compliance policies are enforced — at **100 TB/day** of raw log volume.

Underneath the search UX, this is an **economics problem in disguise**. Logs are written constantly and read almost never — the overwhelming majority of lines are never read by anyone — yet the rare reads are urgent, because they happen mid-incident. Every architectural decision is really a decision about how much to pay at write time (indexing CPU, SSD, replication) to make the occasional read fast. The second defining constraint: log volume *spikes exactly when the system is least healthy* — a crash-looping service can log 50x normal at the moment the pipeline can least afford it.

## Functional Requirements

- **Collect** logs from every host and container automatically (agent-based; stdout capture with no app code changes).
- **Search**: full-text and structured-field queries (`service=checkout level=error "timeout" trace_id=abc`) with time-range filters, across services in one view.
- **Live tail**: stream matching logs in near-real-time.
- **Retention policies** per source (7–90 days typical), plus **compliance deletion** (GDPR erasure, legal hold) and export.

## Non-Functional Requirements

- **Freshness**: ingest-to-searchable < 30 s.
- **No log loss** during downstream outages — buffer rather than drop, bounded by buffer capacity (the drop-vs-backpressure choice is a named trade-off below).
- **Query latency**: last-24 h searches < 3 s; 30-day searches may take tens of seconds.
- **Cost per GB is a first-class requirement**: at 100 TB/day, a 2x storage multiplier is millions of dollars a year, so the design must state its cost model explicitly.
- **Multi-tenant isolation**: one team's log flood or pathological query cannot starve others.

## Capacity Estimation

**Raw volume.** 50K hosts × ~2 GB/day/host average (chatty services balanced against quiet ones) = **100 TB/day**, ≈ **1.2 GB/s** sustained, with 3–5x peaks during incidents.

**Buffer sizing (Kafka).** Requirement: survive a 2-hour indexer outage with zero loss. 1.2 GB/s × 7,200 s ≈ **8.6 TB** of backlog; with 3x replication and 2x headroom ≈ **50 TB** of Kafka disk. Cheap insurance against losing exactly the logs an incident review needs. This is the shock-absorber role from [Design a Distributed Message Queue](/courses/system-design/infrastructure-problems/design-a-distributed-message-queue/).

**Index-vs-scan storage math** — the numbers that decide the architecture:

- *Index-everything (Elasticsearch-style)*: inverted index + doc values + stored source typically add ~1x on top of raw data (**~2x total**), living on SSD with 2 replicas → 100 TB/day × 2 × 2 = **400 TB of SSD per retained day**.
- *Index-labels-only (Loki-style)*: log text compresses ~**10:1** (it is extremely repetitive) → **10 TB/day** in object storage plus a label index measured in megabytes.
- 30-day retention: **~12 PB of SSD** vs **~300 TB of object storage**. Stack the ~10x SSD-vs-S3 unit-price gap on the ~40x size gap and index-light is **1–2 orders of magnitude cheaper** — the trade being that rare needle-in-haystack queries become parallel scans instead of index lookups.

**Tier sizing from query-age distribution.** Measured reality in most orgs: ~95% of queries touch the last 24 h, ~99% the last 7 days. So: **hot** (0–7 d, SSD, fully indexed for the fastest incident response), **warm** (7–30 d, cheap disk, force-merged/read-only), **cold** (30 d+, compressed chunks in object storage, scan-on-query). You pay the expensive representation only for the slice of time people actually query.

**Indexing compute.** At ~1 KB/line, 1.2 GB/s ≈ **1.2M lines/s**. Elasticsearch-style ingest sustains roughly 20–50K docs/s per node → a **30–60 node** indexing fleet just for writes; the Loki-style path (compress + append, no tokenizing) needs a small fraction of that CPU. Indexing cost is CPU as well as storage.

> **Interview tip:** Anchor the whole design on "write-heavy, read-rarely, reads-are-urgent." Buffering, light indexing, and tiering all fall out of that one sentence — deriving architecture from workload shape reads as staff-level; naming products does not.

## API Design

**Agent → collector** (batched, compressed, backpressure-aware):

```
POST /v1/ingest
  Content-Encoding: zstd
  { "stream": {"service":"checkout","host":"i-0abc","env":"prod"},
    "entries": [ {"ts": 1723800000123, "line": "{...json...}"}, ... ] }
→ 200 (acked; agent advances its checkpoint)
→ 429 + Retry-After (backpressure; agent spools to local disk, retries with jitter)
```

The ack contract matters: agents keep a bounded on-disk spool and only advance their file-read checkpoint after the collector acks — at-least-once delivery, with duplicates suppressed by (stream, ts, sequence) idempotency at the indexer.

**Query API**:

```
GET /v1/query?q=service%3Dcheckout+level%3Derror+%22timeout%22
    &start=...&end=...&limit=1000&direction=backward
GET /v1/tail?q=service%3Dcheckout          (WebSocket/SSE stream)
```

**Admin**: per-stream retention CRUD; compliance deletion (`POST /v1/delete {stream, time_range, field_match}`) executed asynchronously with an auditable completion record.

## Data Model

Structured envelope + raw message:

```json
{ "ts": "2026-08-16T10:22:31.123Z", "service": "checkout", "host": "i-0abc",
  "env": "prod", "level": "error", "trace_id": "4bf92f35",
  "msg": "payment gateway timeout after 3 retries", "attrs": {"order_id": "…"} }
```

- **Structured (JSON) logging is a prerequisite, not a nice-to-have**: it turns grep-and-pray into field queries, and `trace_id` in the envelope is what makes cross-service incident debugging possible at all.
- **Partitioning** is by time and by stream labels (service, env). Time partitioning makes retention an O(1) partition drop and lets queries prune ranges before touching data.
- **The central schema decision — what do you index?**
  - *Index-everything*: every token of every line enters an inverted index (term → posting list). Any word is findable in milliseconds; you pay ~2x storage and heavy tokenizing CPU on every line, whether or not it is ever read.
  - *Index-labels-only*: index only low-cardinality stream labels (service, env, level); store lines as compressed chunks in object storage; at query time use labels + time to select chunks and **grep them in parallel**. ClickHouse-style columnar with skip/bloom indexes is the middle path — cheap structured-field filters without full-text posting lists.

> **Pitfall:** Never put high-cardinality values (user_id, trace_id, URL path) into the *label/stream* set of a Loki-style system — each unique label combination becomes its own stream and chunk series, recreating the metrics-cardinality explosion (see [the metrics chapter](/courses/system-design/infrastructure-problems/design-a-metrics-monitoring-system/)). High-cardinality fields belong *inside* the line, found by scan or bloom filter.

## High-Level Design

```mermaid
flowchart LR
  subgraph Hosts
    A[Fluent Bit agent\ntail · enrich · spool]
  end
  A -->|batched, zstd| C[Collectors\nauth · rate limit · PII scrub]
  C --> K[(Kafka\npartitioned by stream\n2h+ shock absorber)]
  K --> IX[Indexer fleet\nchunks + indexes]
  IX --> HOT[(Hot tier\nSSD · 0–7d · indexed)]
  HOT -->|age out| WARM[(Warm tier\nHDD · 7–30d)]
  WARM -->|compact| COLD[(Cold tier\nobject storage · 30d+)]
  Q[Query service\nplan · fan out · merge] --> HOT
  Q --> WARM
  Q --> COLD
  T[Live tail service] -.subscribes.-> K
  U[Engineer] --> Q
  U --> T
```

Component notes:

- **Agent (Fluent Bit shape)**: tails container stdout and files, attaches metadata (pod, service, env), batches and compresses, spools to local disk under backpressure. The spool is the first line of loss protection.
- **Kafka as the shock absorber**: decouples ingest rate from indexing rate. Indexers can deploy, crash, or lag without loss; **consumer lag becomes the single most important pipeline health metric**. Partition by stream hash so per-stream order is preserved.
- **Indexers** consume, build the per-tier representation, and commit offsets only after a durable write — at-least-once end to end.
- **Live tail bypasses the index entirely**: the tail service subscribes to Kafka and pushes matching lines to the client in ~1 s. Freshness without paying indexing latency.
- **Query service** plans across tiers: recent ranges hit hot indexes; old ranges trigger the cold-scan path.

The cold-query path is its own mechanism worth drawing:

```mermaid
sequenceDiagram
  participant E as Engineer
  participant Q as Query frontend
  participant IDX as Label index
  participant W as Scan workers (N-way)
  participant OS as Object storage
  E->>Q: service=checkout "timeout", last 60d
  Q->>IDX: labels + time → chunk list (e.g. 4,000 chunks)
  Q->>W: shard chunk list across workers
  par parallel grep
    W->>OS: fetch chunks
    W->>W: decompress · bloom-skip · regex match
  end
  W-->>Q: matching lines (streamed)
  Q-->>E: merged, time-ordered, first page early
```

Because chunk selection cut the search space by labels and time first, the "brute force" scan touches gigabytes, not petabytes — and workers scale horizontally, so cold-query latency is a knob you buy with temporary compute rather than permanent SSD. Bloom filters per chunk (over tokens or trace IDs) let workers skip most chunks without decompressing them.

## Deep Dives & Bottlenecks

### Burst absorption: logging 10x's exactly when you need it

An incident begins; error paths are verbose; retries multiply log lines; a crash loop prints stack traces at 50x the normal rate. The pipeline's worst load and its highest-value moment are the same moment. Layered defense:

1. **Kafka absorbs first** — that is what the 2-hour buffer is for. Searchability lags (consumer lag grows); nothing is lost.
2. **Per-source rate limits at the collector**, with *fair-share* semantics: the crash-looping service gets throttled to a multiple of its historical baseline; innocent tenants keep their capacity.
3. **Degrade selectively, not globally**: under sustained overload, sample DEBUG/INFO from the offending source (keep 1-in-N with a `sampled=N` marker so counts can be re-scaled) while keeping *all* WARN/ERROR. Never uniformly random-drop — you'd drop the errors too.
4. **Agent spool as the last resort**: if collectors shed load, agents buffer on host disk and replay; oldest lines are dropped first when the spool cap is hit, and the drop itself is logged and counted.

> **Deep dive:** Make loss *observable*: agents and collectors emit dropped-line counters per stream into the metrics system. "We lost 0.3% of INFO lines from service X between 10:02–10:14" is an acceptable incident answer; "we don't know what we lost" is not.

### Sampling strategies

At 100 TB/day, not every line earns its storage. Practical levers, ordered by safety: drop known-noise patterns at the agent (health-check access logs are often 30%+ of volume); per-level sampling (keep all ERROR/WARN, sample INFO at 1:10 for chatty services); trace-coherent sampling — sample *per trace_id*, not per line, so a kept request keeps *all* its lines across services (a half-sampled request is useless for debugging). Always record the sample rate in the envelope so analytics can re-weight.

### Multi-tenancy isolation

Three planes need isolation: **ingest** (per-tenant quotas at the collector; per-tenant Kafka partitions or topics so one tenant's backlog doesn't delay others), **query** (per-tenant concurrency caps and scan-byte budgets — one `.*` regex over 30 days must not monopolize scan workers; kill queries exceeding budget with a "narrow your time range" error), and **storage** (per-tenant prefixes/buckets, enabling per-tenant retention and clean offboarding). Datadog and Grafana Cloud both bill and throttle on exactly these axes — quota design *is* product design.

### PII scrubbing pipeline

Logs attract PII (emails, tokens, card numbers in URLs) and copying it into a 30-day searchable store multiplies compliance scope. Scrub **at the collector, before Kafka**: pattern-based redaction (card/token/email regexes with allowlists per field), field-level policies from a schema registry (`attrs.email → hash`), and tokenization where joins are still needed (HMAC with a rotating key so the same user correlates within a window without exposing identity). Scrubbing at the agent is tamper-prone and version-skewed; scrubbing after storage is too late — the collector is the enforcement chokepoint. GDPR erasure then has two tools: fast-path key deletion for tokenized fields, and the async delete job that rewrites affected cold chunks (which is why chunks carry a stream + time manifest — deletion must be *findable*).

### Timestamp skew and late arrival

Agents replaying a spool, mobile/edge sources, and clock-skewed hosts all deliver lines whose event time is minutes-to-hours behind arrival time. Index by *event* time but accept writes into recent partitions within a bounded lateness window (e.g. 2 h); route older stragglers to a catch-up writer that patches sealed chunks. Queries near "now" must widen their partition scan by the lateness window or silently miss data — the same watermark discipline as any streaming system.

## Trade-offs

| Decision | Option A | Option B | Take |
|---|---|---|---|
| Index strategy | Index-everything: any-token search in ms; ~2x storage on SSD, heavy ingest CPU | Labels-only + parallel scan: 40–100x cheaper; rare queries take seconds-to-minutes | Hot tier indexed for incident speed; everything older, labels-only in object storage |
| Saturation policy | Backpressure to apps (never lose a line; logging can now stall production) | Bounded buffering, then shed lowest-severity first, observably | Shed observably — a logging pipeline must never take production down; blocking stdout has caused real outages |
| Delivery semantics | At-least-once + idempotent dedup (duplicates possible) | Exactly-once end-to-end (heavy coordination across agent restarts) | At-least-once; duplicate log lines are benign, lost ones are not |
| Retention | Long uniform retention (simple, huge cost) | Per-stream tiered retention (cheap, policy sprawl) | Tiered per stream; default 30 d, compliance streams pinned longer, DEBUG shortest |
| Search semantics | Schema-on-write (parse fields at ingest; fast, brittle to format drift) | Schema-on-read (store raw, parse at query; flexible, slower) | Envelope fields on-write, everything else on-read |

## Interview Follow-up Questions

**"Your indexers fall behind by 2 hours — what do users experience and where did the logs go?"**
Searches return complete results only up to the indexers' high-water mark, so recent-incident searches look mysteriously empty; the logs are safe in Kafka, not lost. Mitigations: surface the freshness watermark in the search UI ("results complete to 10:42"), alert on consumer lag, autoscale indexers, and point users at live tail, which bypasses the index.

**"Compare storing 100 TB/day in Elasticsearch vs Loki-style — rough cost ratio and query trade-off."**
Elasticsearch: ~2x raw on replicated SSD → ~400 TB of SSD per retained day; Loki-style: ~10:1-compressed chunks in object storage → ~10 TB/day plus a tiny label index — roughly 40–100x cheaper once SSD-vs-S3 unit pricing stacks on the size gap. The trade: arbitrary-token searches go from milliseconds to a parallel scan taking seconds-to-minutes, which is acceptable for old data given the query-age distribution.

**"How does an engineer find all logs for one request across 40 services?"**
Trace-ID discipline: middleware injects a trace/correlation ID at the edge, every service logs it in the structured envelope, and the query is `trace_id=X` across all streams. The platform's job is making propagation automatic (tracing SDK + log-injection library); without it no amount of search infrastructure reassembles a request.

**"A service logs a customer's card number. Walk through containment."**
Stop the bleed (hotfix the log line; add a collector redaction rule immediately — the chokepoint means no redeploy of agents), then purge: identify affected streams/time ranges, run targeted deletion over hot indexes and rewrite affected cold chunks, verify by re-querying, and record the purge for compliance. This is why deletion-by-stream-and-time must be a designed-in capability, not an afterthought.

**"Why Kafka in the middle instead of agents writing straight to the indexers?"**
Three reasons: loss absorption (indexer restarts/deploys/outages don't drop lines — replay from the log), rate decoupling (ingest spikes 5x while indexing scales gradually), and fan-out (the same stream feeds indexers, live tail, metrics-from-logs, and archival without agents knowing). Direct-write couples every producer to indexer availability — precisely the fragility a logging system cannot have.

**"How do you stop one team's bad regex over 90 days from taking down search for everyone?"**
Query admission control: per-tenant concurrency caps, a scan-byte budget per query enforced by the planner (estimate from chunk manifests before executing), mandatory time-range bounds, and cooperative cancellation so an over-budget query dies with a "narrow your search" error instead of finishing. Isolation on the read path matters as much as on ingest.

**"Would you build metrics from logs, or keep separate pipelines?"**
Derive cheap aggregates (error counts per service) from the log stream via a Kafka consumer — great for coverage without instrumentation — but keep the dedicated metrics pipeline for alerting: logs-to-metrics inherits logging's lag and burst behavior, and alert freshness can't depend on indexer backlog. Related counting-over-streams machinery appears in [Design Trending Topics](/courses/system-design/social-and-feeds/design-trending-topics/).

## Resources

- [Grafana Loki design document](https://grafana.com/docs/loki/latest/get-started/architecture/) — the index-labels-only argument in full: why *not* indexing content is the cost-defining decision.
- [Elasticsearch: Inverted index and analysis docs](https://www.elastic.co/guide/en/elasticsearch/reference/current/analysis.html) — understand exactly what "index everything" buys and costs at the token level.
- [Uber: Fast and Reliable Schema-Agnostic Log Analytics Platform (CLP)](https://www.uber.com/blog/reducing-logging-cost-by-two-orders-of-magnitude-using-clp/) — real 100x-class cost reduction via compressed-log search; the strongest published version of the scan-don't-index argument.
- [Cloudflare: log pipeline architecture posts](https://blog.cloudflare.com/log-analytics-using-clickhouse/) — ClickHouse-for-logs as the columnar middle path, with production numbers.
- [Fluent Bit documentation: buffering & backpressure](https://docs.fluentbit.io/manual/administration/buffering-and-storage) — the agent-side spool/backpressure mechanics most designs hand-wave.
- [Datadog: Logging Without Limits](https://www.datadoghq.com/blog/logging-without-limits/) — the ingest-everything/index-selectively product framing; useful vocabulary for the cost-lever discussion.
- [Honeycomb: "Why Observability Requires a Distributed Column Store"](https://www.honeycomb.io/blog/why-observability-requires-distributed-column-store) — a sharp counterpoint on schema-on-read and high-cardinality event querying.
- [Google SRE Workbook: Alerting on SLOs](https://sre.google/workbook/alerting-on-slos/) — where logs end and metrics begin; grounds the "don't alert off the logging pipeline" position.
