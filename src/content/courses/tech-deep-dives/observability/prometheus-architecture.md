---
title: "Prometheus Architecture"
description: "Pull-based scraping, the TSDB's chunks and blocks, label cardinality, and PromQL — how metrics actually work."
order: 1
status: stub
chapterType: concept
difficulty: intermediate
tags: [prometheus, metrics, tsdb, promql]
---

## What & Why

- Prometheus is the de-facto metrics vocabulary of interviews: scrape, series, label, alert — you're expected to speak it natively.
- The pull model and label-based data model are deliberate design bets worth being able to defend and attack.

## How It Works

- The pull model: scrape targets exposing `/metrics`, service discovery (static, DNS, Kubernetes), the up metric for free liveness; Pushgateway as the batch-job escape hatch.
- Metric types and their semantics: counter (rate/increase over), gauge, histogram (buckets, `histogram_quantile`), summary — and why counters+rate beat pre-computed rates.
- TSDB internals: in-memory head with WAL, 2-hour blocks, compaction, chunk encoding (Gorilla-style compression); retention and why Prometheus is not long-term storage.
- PromQL essentials: instant vs range vectors, rate/irate, aggregation by labels, the recording-rule pattern.

## Variations & Alternatives

- Long-term/scale-out layers: Thanos, Mimir, VictoriaMetrics — remote-write federation.
- Push-based worlds (StatsD/Datadog agent) and OpenTelemetry metrics converging on both.

## Where It Shows Up in Interviews

- "How would you monitor this system?" — naming the four golden signals / RED metrics with Prometheus mechanics behind them.
- The pull-vs-push debate as a design-discussion set piece.

## Trade-offs & Failure Modes

- Cardinality explosions (user IDs in labels) melting memory — the #1 Prometheus incident.
- Scrape-interval resolution vs storage cost; single-node ceiling and the HA-pair duplication trick.
- rate() windows shorter than 2x scrape interval returning nothing.

## Interview Follow-up Questions

- Why must you never put an unbounded value in a label, and what breaks first when you do?
- How does `histogram_quantile` compute p99 from buckets, and what accuracy do you give up?
- When is pull genuinely worse than push, and what's the Prometheus answer for those cases?

## Resources

- Curated links: Prometheus docs (data model, TSDB), Fabian Reinartz TSDB talk/post, "Robust Perception" blog, cardinality war stories.
