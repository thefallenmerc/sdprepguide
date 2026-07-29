---
title: "Design an Ad Click Aggregator"
description: "Billing-grade stream aggregation: windowed counts with watermarks, exactly-once accounting, click dedup and fraud filtering, and lambda vs kappa for reconciliation."
order: 8
status: complete
chapterType: problem
difficulty: advanced
tags: [stream-processing, exactly-once, aggregation, kafka, flink, olap]
companies: [Google, Meta, Amazon, Criteo, Uber, Flipkart]
---

## Problem Statement

Design the system that counts ad clicks: billions of click events per day, aggregated into per-ad, per-minute counts that power two very different consumers — **advertiser dashboards** that must be fresh within a minute, and **billing** that turns those counts directly into invoices.

This is the rigorous sibling of "trending topics." There, approximation (count-min sketch, sampled streams) is a feature. Here, money is attached to every count: overcounting means refunding advertisers and regulatory exposure; undercounting means revenue loss. The interview probes whether you can hold two contradictory requirements — **billing-grade correctness** and **near-real-time freshness** — and split the architecture cleanly along that line instead of pretending one pipeline gives you both for free.

## Functional Requirements

1. **Ingest** click events from ad SDKs and web beacons: `{click_id, ad_id, campaign_id, user_id/device_id, timestamp, ip, user_agent, ...}`.
2. **Aggregate** counts per `(ad_id, minute)` — and roll up to campaign/advertiser, hour/day granularities.
3. **Query**: dashboards read `GET /metrics?ad_id&from&to&granularity` with second-to-minute freshness; billing reads finalized daily totals.
4. **Deduplicate**: the same click (same `click_id`) delivered more than once counts once.
5. **Fraud filtering**: exclude bot/click-farm traffic from billable counts; keep raw events for audit.
6. **Replay/backfill**: recompute any time range from raw events after a bug, with a defined restatement path for billing.

Out of scope: ad serving/auction, impression attribution joins (mention Google's Photon as the reference for click↔query joining), budget pacing (we expose counts it would consume).

## Non-Functional Requirements

- **Correctness:** effectively-once counting end-to-end; every billed count auditable against the raw event log.
- **Scale:** billions of clicks/day, sustained ~1M events/sec at peak (superbowl-style bursts included).
- **Freshness:** dashboard counts within ~1 minute of the click; billing finality within hours (daily close).
- **Durability:** raw click log retained (e.g., 90 days hot, years cold) — it is the source of truth.
- **Availability:** ingestion must not drop events even if downstream aggregation is degraded — buffer, never shed.

## Capacity Estimation

**Event rate.**
- 10B impressions/day × ~1% CTR ≈ 100M clicks/day is a mid-size network; take **10B clicks/day** for a Google/Meta-scale exercise.
- Average: 10^10 / 86,400 ≈ **116K clicks/sec**; peak at 3–5× ≈ **500K–1M events/sec** (and plan a 10× burst for a superbowl moment).

**Kafka sizing.**
- Event ≈ 200B raw (IDs, timestamp, IP, UA hash). 1M events/sec × 200B = **200MB/s ingress**.
- A partition comfortably handles ~10MB/s with headroom → **~60–100 partitions** for the clicks topic (keyed by `ad_id`); ×3 replication = 600MB/s cluster write bandwidth — a modest Kafka cluster.

**Storage.**
- Raw log: 10^10 × 200B = **2TB/day** → 180TB for 90 days hot (S3/HDFS, compressed columnar ≈ 3–5× smaller).
- Aggregates: 10M active ads × 1,440 minutes/day = **14.4B rows/day worst case**; in practice most ads are sparse — assume 10% minute-occupancy → 1.4B rows/day × ~50B ≈ **70GB/day** in the OLAP store. Rollups (hour/day) add <10%.

**Dedup state (the number candidates forget).**
- Dedup window = 24h (late duplicates beyond that hit reconciliation instead).
- 10B click_ids/day × (16B id + ~24B hash-set overhead) ≈ **400GB of dedup state per day** — too big for one box, fine sharded across the stream processors' keyed state (RocksDB) or a Redis/Bloom tier. This is why dedup key TTL is a *design decision*, not a config knob.

## API Design

**Ingest** (SDK/beacon → collectors at the edge):

```text
POST /v1/click
{ "click_id": "uuid-v7 generated at the SDK",
  "ad_id": "...", "campaign_id": "...", "device_id": "...",
  "event_ts": "client click time", ... }
→ 202 Accepted (after write to Kafka is acked)
```

Design notes to say out loud: `click_id` is generated **client-side at click time**, so retries at every layer (SDK resend, collector retry, Kafka producer retry) are collapsible duplicates rather than new events. Collectors add `ingest_ts` — the client's `event_ts` is used for windowing but never trusted alone (clock skew, spoofing).

**Query** (dashboards, internal tools):

```text
GET /v1/metrics?ad_id=A&from=T1&to=T2&granularity=minute
→ { "points": [ {"minute": "...", "clicks": 1234, "final": false}, ... ],
    "watermark": "2026-08-16T10:41:00Z" }
```

The `final` flag and `watermark` are the API expressing the freshness/finality split: dashboards render provisional points; billing only consumes `final: true` (post-reconciliation) data.

## Data Model

**Raw click log (source of truth):** Kafka topic (days of retention) continuously archived to object storage as hourly-partitioned Parquet: `clicks/dt=2026-08-16/hr=10/*.parquet`. Immutable, replayable, and what auditors and backfills read.

**Aggregate store (serving):**

```sql
-- Pre-aggregated serving table (e.g., ClickHouse/Druid/Pinot)
ad_minute_counts (
  ad_id        UInt64,
  minute       DateTime,          -- window start, event-time
  clicks       UInt64,
  version      UInt32,            -- bumped on backfill/restatement
  final        Bool               -- true once reconciled for billing
) ORDER BY (ad_id, minute)
```

Writes are **idempotent upserts keyed by `(ad_id, minute)`** — re-emitting a window replaces, never adds. That single property is what lets replays and recoveries be safe.

**Dedup state:** keyed state in the stream processor: `click_id → seen` with 24h TTL, sharded by the same key partitioning as the topic. **Billing ledger:** daily finalized totals per advertiser, append-only with explicit `restatement_of` links — billing rows are never updated in place.

## High-Level Design

```mermaid
flowchart LR
  SDK[Ad SDKs / web beacons] --> COL[Edge collectors<br/>validate, stamp ingest_ts]
  COL --> K[(Kafka: clicks<br/>keyed by ad_id, 3x repl)]
  K --> FR[Fraud filter stage<br/>rules + model score]
  FR -->|billable| AGG[Flink: dedup by click_id +<br/>1-min tumbling windows, watermarks]
  FR -->|flagged| QK[(Kafka: quarantined)]
  AGG -->|idempotent upserts| OLAP[(OLAP store<br/>ClickHouse/Druid)]
  OLAP --> API[Query API] --> DASH[Dashboards]
  K --> ARC[Archiver] --> S3[(Object store<br/>Parquet, source of truth)]
  S3 --> BATCH[Nightly Spark<br/>recount + reconcile]
  BATCH --> BILL[(Billing ledger<br/>final daily totals)]
  BATCH -.corrections, final=true.-> OLAP
```

Walk the two planes explicitly:

- **Speed plane (top):** collectors → Kafka → fraud filter → Flink keyed windows → OLAP. Optimized for freshness; correct to "effectively once," but provisional.
- **Truth plane (bottom):** raw archive → nightly batch recount → billing ledger + corrections back into the OLAP store with `final=true`. Optimized for auditability; hours behind by design.

Inside the streaming job: events are keyed by `ad_id`, deduped against keyed `click_id` state, then counted in **1-minute tumbling windows on event time**. A **watermark** (e.g., `max event_ts seen − 30s`) tracks stream completeness; when the watermark passes a window's end, the window emits its count. **Allowed lateness** (say 15 min) keeps window state around so late events re-emit a corrected count — which the idempotent upsert simply overwrites. Later than that, the event is dead-lettered and only the nightly recount sees it.

```mermaid
sequenceDiagram
  participant E as Events (event-time)
  participant W as Window [10:00, 10:01)
  participant WM as Watermark
  participant S as OLAP sink
  E->>W: clicks at 10:00:12, 10:00:47 → count=2
  WM->>W: watermark passes 10:01 (+30s delay)
  W->>S: upsert (ad, 10:00) = 2   [provisional]
  E->>W: late click, event_ts 10:00:55 arrives 10:04
  W->>S: upsert (ad, 10:00) = 3   [same key — overwrites]
  Note over S: nightly batch recount marks final=true
```

> **Interview tip:** Anchor the design on one sentence early: "Streams make it fast, the raw log makes it true." Every later question — crash recovery, disputes, backfills — resolves by pointing at one of those two planes.

## Deep Dives & Bottlenecks

### Exactly-once is really at-least-once + idempotence — say so

"Exactly-once delivery" over a network is impossible (an ack can always be lost); what systems actually offer is **exactly-once *processing effects***. Trace the chain and name the mechanism at each hop:

1. **SDK → collector:** retries ⇒ duplicates ⇒ collapsed later by `click_id` dedup.
2. **Collector → Kafka:** idempotent producer (`enable.idempotence`, per-partition sequence numbers) removes broker-retry dupes.
3. **Inside Flink:** checkpointed state (dedup sets, window counts) + replayable Kafka offsets. On crash, restore checkpoint N, rewind offsets to N, reprocess — state and input rewind *together*, so nothing double-counts.
4. **Flink → sink:** either Kafka transactions/two-phase commit (output visible only when the checkpoint commits) or — simpler and what most real billing pipelines choose — an **idempotent sink**: upsert by `(ad_id, minute)`, so replayed emissions overwrite themselves.

> **Pitfall:** Claiming "we use Kafka transactions, so the whole system is exactly-once." Transactions cover Kafka-to-Kafka topology only; the moment you write to an external OLAP store or an advertiser-visible API, your guarantee is whatever that sink's idempotence gives you. The honest senior answer: *at-least-once everywhere + deterministic keys + idempotent writes = effectively-once*, and the nightly recount is the backstop for whatever slips through.

### Hot keys: the celebrity superbowl ad

Keying by `ad_id` means one viral ad can pin a single Flink subtask: 200K clicks/sec into one key while 99 tasks idle. Fixes, in the order you'd present them:

- **Two-stage aggregation with key salting:** stage 1 keys by `(ad_id, salt ∈ 0..15)` producing 16 partial counts per window; stage 2 keys by `ad_id` and sums 16 numbers per minute — trivially cheap. Skew is diluted 16× at the cost of one extra shuffle.
- **Local pre-aggregation** in the collector/producer (micro-batch counts per ad per second) shrinks event volume before Kafka — but do this only for the counting path; raw events must still land in the archive or you've destroyed your audit trail.
- Detect skew dynamically (per-key rate metrics) and salt only hot keys to keep the common case single-stage.

### Replay and backfill after a bug

The fraud model shipped Tuesday was too aggressive; three days of counts are wrong. The recovery story:

1. Fix the logic; run the **batch recount** over the archived Parquet for the affected range — same aggregation code compiled for batch (or same job in Flink batch mode) to avoid logic drift.
2. Write recomputed windows with a **bumped `version`** and `final=true`; the query layer always serves the max version, so the swap is atomic per row — no "half old, half new" dashboards.
3. Billing: never mutate issued invoices. Emit **restatement entries** (credit/debit line items linked to the original) in the append-only ledger; notify affected advertisers.
4. Keep the streaming job running throughout — backfill is a parallel path, not a stop-the-world event.

This is why the raw log's retention is a business decision: your restatement horizon equals your archive horizon.

### Dedup key design and the TTL memory bill

- `click_id` should be **UUIDv7/KSUID** (time-prefixed): dedup state and storage sort by time, expiry becomes range deletion instead of random tombstones.
- TTL choice is a cost/correctness dial: 24h TTL ≈ 400GB of sharded state (computed above); 7 days would be ~2.8TB. Pick 24h for the stream and let the nightly batch — which sees the whole day at once and dedups exactly for free via `GROUP BY click_id` — catch the tail.
- A **Bloom filter front** (10B keys at 1% FPR ≈ 12GB) can shield the exact store — but note the asymmetry: a false positive *drops a real click*. For billing, undercounting is the safer error direction than overcounting, which is exactly why ad systems tolerate it; say that trade-off out loud rather than hand-waving Bloom filters as free.

### Fraud filtering placement

Filter **after** the raw log write, **before** aggregation. Rules (IP rate limits, datacenter-IP lists, impossible click-through times < 100ms after impression) run inline in the stream; heavier ML scoring runs async and contributes to the nightly recount. Flagged clicks go to a quarantined topic — still stored, never billed, reviewable. Two counts exist deliberately: *observed* clicks (ops/debugging) and *billable* clicks (post-filter); dashboards show billable with observed available on drill-down.

> **Deep dive:** Watermark tuning is a latency/correctness dial with real money on it. Watermark delay 30s → windows close ~90s after wall-clock minute end; mobile SDKs that batch-upload on Wi-Fi reconnect can deliver events *hours* late. Chasing them with huge allowed-lateness keeps enormous window state alive; instead, bound streaming lateness (15 min), measure the late-event tail (it should be <0.1%), and let the daily batch — which has no lateness concept because the day is complete — capture the rest. Freshness handled by streams, completeness by batch: the split, again.

## Trade-offs

**Lambda vs kappa — the central table:**

| Dimension | Lambda (stream + batch recount) | Kappa (stream-only, replay from Kafka) |
| --- | --- | --- |
| Code paths | Two (drift risk between stream & batch logic) | One job, one codebase |
| Billing auditability | Strong: independent recount over immutable files | Recount = replay of the same job — a bug replays too |
| Late events (hours) | Absorbed naturally by daily batch | Needs huge retention/state or accepted loss |
| Backfill ergonomics | Spark over Parquet, cheap and parallel | Re-run stream from offset; slower, ops-heavy |
| Infra cost | Streaming + nightly batch cluster | Streaming only (plus long Kafka retention) |
| Freshness | Same as kappa (stream serves reads) | Same |
| **Verdict for billing** | **Chosen — the batch layer is the auditor** | Fine for dashboards-only products |

Kreps' kappa critique is right when the batch layer merely recomputes the same logic; here the batch layer exists to be an *independent check* with different failure modes — that's a feature for money, not duplication. Mitigate code drift by sharing the aggregation core (e.g., one Flink job run in streaming and batch execution modes, or Beam).

Other trade-offs to name:

| Decision | Chosen | Alternative | Why |
| --- | --- | --- | --- |
| Serving store | Pre-aggregated OLAP (ClickHouse/Druid) | Query raw events ad hoc | Dashboards need <100ms reads at high QPS; raw scans are for analysts and audits |
| Window emission | Emit provisional + overwrite on lateness | Hold until final | Advertisers demand live numbers; `final` flag makes provisionality explicit instead of lying |
| Dedup guarantee | 24h streaming TTL + exact daily batch | 7-day exact streaming state | 7× state cost for a <0.1% tail the batch catches anyway |
| Windowing | Tumbling 1-min, event time | Processing time | Processing time misattributes delayed batches (Wi-Fi reconnect floods) into the wrong billing minute |
| Bloom pre-filter | Optional, undercount-biased | Exact-only | 30× memory savings; acceptable because the safe error direction for billing is undercount |

## Interview Follow-up Questions

**1. "The stream processor crashes mid-window — prove the counts are still exact after recovery."**
Flink restores the last checkpoint — window counts, dedup state, and Kafka offsets captured atomically — and rewinds input to those offsets. Everything after the checkpoint is reprocessed from Kafka; emissions to the sink are upserts keyed by `(ad_id, minute)`, so re-emitted windows overwrite rather than add. State and input move as one unit; the sink is idempotent — no path double-counts.

**2. "An advertiser disputes yesterday's count — walk the audit path."**
Pull the immutable Parquet partitions for their ads and the day, run the recount query (`COUNT(DISTINCT click_id)` post-fraud-filter), and diff against the billing ledger row — which links to the recount job version that produced it. If a discrepancy is real, issue a restatement entry (never edit the invoice). The audit is possible *because* raw events, not aggregates, are the system of record.

**3. "The same click arrives twice, 40 minutes apart — how is it counted once?"**
Both copies carry the same client-generated `click_id`. The second hits the streaming dedup state (24h TTL ≫ 40 min) and is dropped. Had it arrived 3 days later, the stream might recount it, but the nightly batch's exact `GROUP BY click_id` over the full day produces the final billed number — the stream's error was provisional by contract.

**4. "Why not count with Redis INCR per (ad, minute) and skip all this?"**
INCR is not idempotent — every retry anywhere (SDK, collector, consumer) double-bills, and after a consumer crash you cannot know which increments applied. No replayable source of truth means no audits, no backfills, no fraud re-scoring. Fine for a like-counter; disqualifying for billing.

**5. "Superbowl: one ad does 500K clicks/sec. What breaks first and what's the fix?"**
The keyed subtask owning that `ad_id` saturates first (Kafka partitions are keyed too, so one partition also runs hot). Fix: two-stage aggregation with salted keys `(ad_id, salt)` for partials, second stage sums 16 small numbers per minute; collectors can additionally pre-aggregate per-second partials. Ingestion itself is fine — Kafka absorbs bursts; the archive path is untouched.

**6. "Where do impression-click joins fit (billing needs valid impressions)?"**
A join stage before aggregation, keyed by impression_id, with impression state kept for the attribution window — this is Google's Photon problem. At scale, keep the streaming join best-effort for dashboards and make the batch join authoritative for billing, mirroring the freshness/finality split.

**7. "How fresh is 'near-real-time' here, end to end?"**
SDK batching (0–10s) + collector→Kafka (<1s) + watermark delay (30s) + window close at minute boundary (0–60s) + sink/query (<5s) ≈ **1.5–2 minutes p50** for a closed window; in-progress windows can be served live if you accept visibly-growing numbers. State that budget, then note billing finality is a separate SLA (daily close).

**8. "Kafka is down for 10 minutes — what do users and billing see?"**
Collectors buffer locally (disk-backed queue, minutes of headroom) and shed nothing; SDKs also retry. Dashboards go stale (watermark stalls — surface it in the API rather than showing wrong numbers). On recovery the backlog drains, windows close late, counts converge; billing is unaffected because the day's batch runs after everything lands. The design principle: buffer at the edge, never drop.

## Resources

- [The Dataflow Model — Google (VLDB 2015)](https://research.google/pubs/pub43864/) — the paper that defined event time vs processing time, windows, watermarks, and lateness; this chapter's windowing section is its vocabulary.
- [Streaming 101 — Tyler Akidau](https://www.oreilly.com/radar/the-world-beyond-batch-streaming-101/) — the approachable version of the Dataflow ideas; read before the paper if watermarks still feel abstract.
- [Photon: Fault-tolerant and Scalable Joining of Continuous Data Streams — Google](https://research.google/pubs/pub41318/) — how Google actually joins clicks to queries exactly-once for ads billing; the production ancestor of this whole problem.
- [An Overview of End-to-End Exactly-Once Processing in Apache Flink — Flink blog](https://flink.apache.org/2018/02/28/an-overview-of-end-to-end-exactly-once-processing-in-apache-flink-with-apache-kafka-too/) — checkpointing + two-phase-commit sinks explained by the implementers; the source for follow-up #1.
- [Transactions in Apache Kafka — Confluent](https://www.confluent.io/blog/transactions-apache-kafka/) — what Kafka transactions do and, crucially, the boundary of what they cover.
- [Questioning the Lambda Architecture — Jay Kreps](https://www.oreilly.com/radar/questioning-the-lambda-architecture/) — the kappa argument; read it to argue *against* it convincingly for the billing case.
- [Real-Time Exactly-Once Ad Event Processing — Uber Engineering](https://www.uber.com/blog/real-time-exactly-once-ad-event-processing/) — a production ad-events pipeline (Flink + Kafka + Pinot) making the same dedup and idempotent-sink choices this chapter recommends.
