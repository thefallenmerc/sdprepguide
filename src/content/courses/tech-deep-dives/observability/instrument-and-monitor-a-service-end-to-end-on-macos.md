---
title: "Instrument & Monitor a Service End-to-End on macOS"
description: "Wire a local service with OTel metrics and traces, scrape it with Prometheus, graph it in Grafana, and page yourself on a real alert."
order: 4
status: stub
chapterType: hands-on
difficulty: intermediate
tags: [observability, prometheus, grafana, opentelemetry, macos, lab]
---

## What & Why

- One lab, the whole pipeline: instrument → collect → store → visualize → alert → trace the slow request. After this, observability questions are autobiographical.
- Deliberately induced latency and errors make the dashboards and alerts mean something.

## How It Works

- Lab architecture: a small two-service app (API → worker/db call) instrumented with OTel SDK, exporting metrics to Prometheus and traces via the OTel Collector to Jaeger, Grafana on top.
- The signals built: RED metrics per endpoint (request counter, error counter, latency histogram) plus a trace per request with spans across both services.

## Mac Setup (Apple Silicon / Homebrew)

- Compose stack under colima/Docker Desktop: prom/prometheus, grafana/grafana, jaegertracing/all-in-one, otel/opentelemetry-collector-contrib — all publish arm64 images.
- App-side: OTel SDK for your language (`pip install opentelemetry-sdk` / npm `@opentelemetry/sdk-node` / Go otel modules); `brew install oha` for load.
- Prometheus scrape config pointing at the app's `/metrics`; Grafana provisioned with the Prometheus + Jaeger data sources.

## Step-by-Step Lab

- Instrument the API: auto-instrumentation first, then one manual span with attributes around the worker call; expose a latency histogram with route/status labels.
- Verify raw plumbing: curl `/metrics`, run PromQL rate/histogram_quantile in the Prometheus UI, find your first trace in Jaeger.
- Build the RED dashboard in Grafana: request rate, error percentage, p50/p95/p99 latency panels with a service template variable.
- Inject failure: add an endpoint that's slow 10% of the time and erroring 5%; drive load with oha and watch the panels move.
- Create an alert rule (error rate > 2% for 2m) routed to a webhook/Slack; trigger it, then use trace search (slow + error spans) to "diagnose" the culprit endpoint.

## Variations & Alternatives

- Swap Jaeger for Grafana Tempo and link metrics-to-traces via exemplars; add Loki for the logs leg.
- Tail-based sampling in the collector once volume is real.

## Where It Shows Up in Interviews

- "How would you monitor it?" answered with a stack you have actually run, including the alert that fired.

## Trade-offs & Failure Modes

- Label cardinality temptation (per-user labels) even in a toy app; histogram bucket choices distorting p99.
- All-in-one Jaeger's in-memory storage vanishing on restart — fine for labs, wrong for prod.

## Interview Follow-up Questions

- Your p99 panel spiked but error rate didn't — what trace query do you run first?
- Which parts of this lab stack change at production scale, and what replaces them?

## Resources

- Curated links: OTel demo app, Prometheus getting-started, Grafana provisioning docs, RED-dashboard examples, oha.
