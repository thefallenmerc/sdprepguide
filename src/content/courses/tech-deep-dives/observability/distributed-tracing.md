---
title: "Distributed Tracing"
description: "Traces, spans, context propagation, and sampling — OpenTelemetry and Jaeger as the answer to 'which service made it slow?'"
order: 3
status: stub
chapterType: concept
difficulty: intermediate
tags: [tracing, opentelemetry, jaeger, sampling]
---

## What & Why

- Metrics say *that* p99 spiked; traces say *where* — the only tool that follows one request across ten microservices.
- OpenTelemetry has won the instrumentation war; interviews now expect its vocabulary (spans, context, collector, exporters).

## How It Works

- The data model: trace = tree of spans; span attributes, events, status; trace_id/span_id/parent relationships.
- Context propagation: W3C `traceparent` headers over HTTP/gRPC, in-process context, and the hard part — carrying context through queues (Kafka headers) and async boundaries.
- The OTel pipeline: SDK (auto + manual instrumentation) → OTLP → Collector (receive, batch, transform, sample) → backend (Jaeger, Tempo, vendor).
- Sampling strategies: head-based probabilistic vs tail-based (keep the errors and slow ones) — and why tail sampling needs the collector to buffer whole traces.

## Variations & Alternatives

- Jaeger vs Grafana Tempo vs Zipkin vs vendor APMs; trace-metrics-logs correlation via exemplars and trace IDs in logs.
- eBPF-based auto-instrumentation when you can't touch the code.

## Where It Shows Up in Interviews

- "A request crosses six services and is slow — how do you find the culprit?" — the canonical microservices debugging question.
- Design reviews: where the collector sits, what sampling rate survives 100K RPS.

## Trade-offs & Failure Modes

- 100% sampling cost at scale vs missing the one interesting trace with 1% head sampling.
- Broken propagation (one service dropping headers) shattering traces into orphans.
- Instrumentation drift: spans that exist but carry no useful attributes.

## Interview Follow-up Questions

- How does the trace context physically travel between two services, and what breaks it?
- Why does tail-based sampling require architectural support that head-based doesn't?
- How would you propagate a trace through a Kafka-based async workflow?

## Resources

- Curated links: OpenTelemetry docs (concepts, collector), Jaeger architecture docs, Google Dapper paper, tail-sampling design posts.
