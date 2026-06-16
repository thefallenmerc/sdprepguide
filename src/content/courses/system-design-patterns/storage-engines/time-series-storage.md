---
title: "Time-Series Storage"
description: "Metrics and events at millions of points per second: delta-of-delta compression, downsampling, retention, and cardinality."
order: 7
status: stub
chapterType: pattern
difficulty: intermediate
tags: [time-series, metrics, prometheus, downsampling, cardinality]
companies: [InfluxData, Prometheus, Timescale, Datadog]
---

## What & Why

- The workload signature: append-only in time order, recent-data reads, range aggregations, age-based expiry — regular databases waste this structure
- The scale math: 1M series × 1 point/10s = 8.6B points/day — why compression and retention are existential
- The players: Prometheus TSDB, InfluxDB, TimescaleDB, Gorilla/M3/VictoriaMetrics lineage

## How It Works

- The Gorilla encodings: delta-of-delta timestamps and XOR float compression — ~1.4 bytes per point from 16
- Storage layout: series = label-set → chunks of compressed points; time-partitioned blocks enabling drop-by-retention
- The inverted index over labels for series lookup, and why label cardinality is the scaling axis that kills clusters

## Variations & Alternatives

- Downsampling and rollups: raw → 5m → 1h resolutions with tiered retention
- TimescaleDB's hypertables: time-series inside Postgres vs purpose-built engines
- Events vs metrics: when the answer is a columnar store (ClickHouse) instead of a TSDB

## Where It Shows Up in Interviews

- "Design a metrics/monitoring system" — a top-10 HLD question where this chapter is the core
- IoT and sensor-data ingestion designs
- Capacity estimation showcases: bytes/point, retention, and cardinality arithmetic

## Trade-offs & Failure Modes

- High-cardinality labels (user IDs in labels) exploding the series index — the canonical Prometheus incident
- Late/out-of-order data vs append-optimized encodings
- Downsampling loses fidelity: percentiles cannot be re-aggregated from averages

## Interview Follow-up Questions

- 5-7 pushes: size storage for 10M series, handle out-of-order writes, why not store metrics in MySQL
- Each with a 1-3 sentence model answer

## Resources

- Facebook's Gorilla paper, Prometheus TSDB internals posts (Fabian Reinartz)
- TimescaleDB architecture blog and a cardinality war-story from Datadog/VictoriaMetrics
