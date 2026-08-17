---
title: "Distributed Tracing"
description: "Spans, traces, W3C context propagation, OpenTelemetry SDK and Collector, head vs tail sampling, exemplars, and Jaeger/Tempo — answering 'which service made it slow?'"
order: 3
status: complete
chapterType: concept
difficulty: advanced
tags: [tracing, opentelemetry, jaeger, tempo, sampling]
companies: [Google, Uber, Lightstep, Meta, Netflix]
---

## What & Why

Metrics tell you *that* p99 latency spiked. Logs tell you *what* an individual service said. Neither tells you *where* in a chain of ten microservices the 800ms actually went. Distributed tracing is the only signal that follows a **single request** across every service, queue, and database it touches, and reconstructs the causal tree of what called what and how long each leg took.

This is the answer to the canonical microservices interview question: *"A request crosses six services and it's slow — how do you find the culprit?"* Without tracing, the honest answer is "grep six services' logs by timestamp and guess." With tracing, it's "open the trace, read the waterfall, the slow span is right there."

Two facts frame every modern tracing discussion:

1. **OpenTelemetry (OTel) has won the instrumentation war.** Merged from OpenTracing and OpenCensus in 2019, it is now a CNCF project and the second-most-active after Kubernetes. Interviews expect its vocabulary — spans, context, SDK, Collector, exporters, OTLP — and vendor-neutral instrumentation is now the default assumption.
2. **Tracing is the third pillar** alongside [metrics](/courses/tech-deep-dives/observability/prometheus-architecture/) and [logs](/courses/system-design/infrastructure-problems/design-distributed-logging/). The senior skill is wiring the three together, not treating them as silos.

## How It Works

### The data model: traces and spans

- A **span** is one unit of work — an HTTP handler, a DB query, a function call. It carries a `name`, a start and end timestamp (hence duration), a `status` (ok/error), and:
  - **Attributes** — key/value metadata (`http.method=GET`, `db.statement=...`, `user.tier=premium`).
  - **Events** — timestamped points within the span (`exception thrown`, `cache miss`).
  - **Links** — references to related spans in other traces (e.g. a batch job processing many source requests).
- A **trace** is a tree of spans sharing one **`trace_id`**. Each span has a unique **`span_id`** and a **`parent_span_id`**; the root span (the entry request) has no parent. Rendered, it's a **waterfall**: nested horizontal bars where width is duration and nesting is causality.

```mermaid
flowchart TD
  Root["API Gateway span<br/>trace_id=abc | span_id=1 | 800ms"]
  Root --> Auth["Auth service<br/>parent=1 | span=2 | 20ms"]
  Root --> Order["Order service<br/>parent=1 | span=3 | 750ms"]
  Order --> DB["Postgres query<br/>parent=3 | span=4 | 700ms ⟵ culprit"]
  Order --> Cache["Redis GET<br/>parent=3 | span=5 | 5ms"]
```

The waterfall makes the culprit visually obvious: the Order service is slow, and *within* it the Postgres query is eating 700ms. No log-grepping required.

### Context propagation: the hard part

For spans emitted by different services to join the same trace, the `trace_id` and current `span_id` must **travel with the request**. This is **context propagation**, and it's where tracing breaks in practice.

- **In-process:** the active span context lives in thread-local / async-context storage (Go `context.Context`, JS async hooks, Python `contextvars`), so child spans automatically find their parent.
- **Across the network (HTTP/gRPC):** the context is serialized into headers. The standard is **W3C Trace Context**, a header named **`traceparent`**:

  ```
  traceparent: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01
               ^^ ^-------- trace_id (16 bytes) -------^ ^-parent-id-^ ^^
               version                                    span_id      flags(sampled)
  ```

  A companion `tracestate` header carries vendor-specific data. The caller **injects** `traceparent` into outgoing request headers; the callee **extracts** it and makes the extracted span the parent of its own root span. That's the entire mechanism.

> **Deep dive:** **Async and queue boundaries are where propagation dies.** HTTP auto-instrumentation injects `traceparent` for you, but a message pushed to Kafka/SQS/RabbitMQ won't carry it unless you explicitly stuff the context into **message headers** on produce and extract it on consume. Miss this and the consumer starts a brand-new trace — the producer and consumer halves become two disconnected traces (orphans). The same happens across thread-pool handoffs that lose the async context. Interviewers love probing "how does the trace survive a queue?" precisely because it's the part people forget.

### The OpenTelemetry pipeline

```mermaid
flowchart LR
  subgraph App
    SDK["OTel SDK<br/>auto + manual instrumentation"]
  end
  SDK -- OTLP --> COL["OTel Collector<br/>receive → process → export"]
  COL -- batch/sample/enrich --> J[(Jaeger)]
  COL --> T[(Tempo)]
  COL --> V[Vendor APM]
  COL --> M[(Prometheus<br/>span metrics)]
```

- **SDK.** Lives in the app. **Auto-instrumentation** wraps popular libraries (HTTP servers/clients, gRPC, DB drivers) to emit spans with zero code changes; **manual instrumentation** adds business-meaningful spans and attributes (`span.set_attribute("order.value", 249.99)`). Emits data in **OTLP** (OpenTelemetry Protocol, gRPC or HTTP).
- **Collector.** A standalone agent/gateway that **receives** OTLP, **processes** (batch, filter, redact PII, add resource attributes, sample), and **exports** to one or more backends. Decoupling apps from backends here is the key architectural win: apps only ever speak OTLP to the collector; swapping Jaeger for Tempo is a collector config change, not a redeploy of every service. It also does **tail sampling** (below), which requires a central buffering point apps can't provide.
- **Backend.** Stores and queries traces: **Jaeger**, **Grafana Tempo**, Zipkin, or a vendor (Datadog, Honeycomb, Lightstep).

### Sampling: head vs tail

Storing every trace at 100K+ RPS is prohibitively expensive and mostly useless — 99.9% of traces are boring successful requests. Sampling keeps the interesting ones.

| | Head-based sampling | Tail-based sampling |
|--|--|--|
| **Decision point** | At the root, *before* the request runs | At the collector, *after* the whole trace completes |
| **Basis** | Random probability (e.g. keep 1%) | Trace outcome — keep if it errored or was slow |
| **State needed** | None — a coin flip propagated via the `sampled` flag | Collector must buffer **all spans of a trace** until it's complete |
| **Cost** | Cheap, trivially scalable | Expensive: memory to buffer, and spans of one trace must reach the *same* collector |
| **Weakness** | Misses the rare error you actually wanted | Complex; buffering window and routing are real ops problems |

Head sampling decides once at the entry point and propagates the yes/no in the `traceparent` sampled flag, so every service agrees and a trace is never half-sampled. Its flaw: it's blind to outcome, so at 1% you keep 99% boring traces and drop 99% of the rare failures. **Tail sampling** waits until the trace finishes, then keeps it *because* it errored or exceeded a latency threshold — exactly the traces you want — at the cost of the collector holding every span in memory until the trace is done and routing all spans of a trace to the same collector instance (usually via a load-balancing exporter keyed on `trace_id`).

### Exemplars: linking metrics ↔ traces

An **exemplar** is a `trace_id` attached to a specific metric sample — e.g. one of the requests that landed in the `le="1.0"` latency-histogram bucket carries the trace ID of an actual slow request. In Grafana you see a p99 spike on a metrics panel, click the exemplar dot on the graph, and jump straight into the trace of a request that caused it. This is the concrete mechanism that turns "three pillars" from a slogan into a workflow: **metric spike → exemplar → trace → root cause**, with logs correlated by shared `trace_id`.

## Variations & Alternatives

**Backends.** **Jaeger** (CNCF, Uber origin) is the classic self-hosted choice; its all-in-one image is perfect for labs but stores traces in memory by default (they vanish on restart — production uses Cassandra/Elasticsearch/OpenSearch, or increasingly a Jaeger-v2 collector built on OTel). **Grafana Tempo** is cheaper at scale by design: it indexes only by `trace_id` and stores span data in object storage (S3/GCS), betting that you'll pivot into traces *from* a metric exemplar or a log's trace ID rather than searching span attributes. **Zipkin** is the older, simpler predecessor. Vendor APMs (Datadog, Honeycomb, Lightstep) add high-cardinality querying and automated analysis on top.

**eBPF auto-instrumentation.** Tools like Grafana Beyla and Pixie use **eBPF** to capture spans at the kernel/syscall level with *zero code changes and no redeploy* — invaluable for legacy services you can't or won't modify. The trade-off: eBPF sees network calls but not in-process business context, and can't stitch context across async boundaries the way SDK instrumentation can. It's a floor of coverage, not a replacement for SDK spans on the paths that matter.

**Correlation via IDs.** Even without exemplars, writing the `trace_id` into every structured log line lets you jump from a log to its trace and back. This log↔trace correlation is the cheapest, highest-value integration to demand in any design.

## Where It Shows Up in Interviews

- **"A request crosses six services and is slow — find the culprit."** — the canonical answer is a trace waterfall; describe how you'd read it and what a wide span means.
- **Design reviews of an observability stack.** Where does the collector sit (agent-per-host vs gateway)? What sampling rate survives 100K RPS? How do traces survive a Kafka hop?
- **"Metrics, logs, and traces — how do they fit together?"** — the three-pillars question; land on exemplars and shared `trace_id` as the glue, not three separate tools.
- **Cost/scale rounds.** "You can't store every trace — what do you keep and how?" is a direct prompt for tail sampling.

## Trade-offs & Failure Modes

> **Pitfall:** **Broken propagation shatters traces silently.** One service that drops the `traceparent` header — an old proxy, a hand-rolled HTTP client, a queue without header propagation — splits every trace into orphaned fragments. Nothing errors; you just get many short traces instead of one long one, and the "which service is slow" question becomes unanswerable across that boundary. Propagation is only as strong as its weakest hop.

- **100% sampling doesn't scale; 1% head sampling misses the interesting trace.** This is the core tension tail sampling exists to resolve — keep everything that errored or was slow, sample the rest.
- **Tail sampling's operational cost.** The collector must buffer entire traces in memory (spend on RAM proportional to in-flight traces × span size) and route all spans of a trace to one instance. A too-short buffer window prematurely evicts long-running traces, dropping exactly the slow ones you wanted.
- **Cardinality and cost of traces.** Traces are the most expensive pillar per event — many spans per request, each with attributes. High-cardinality attributes (user IDs, full URLs) are *fine and useful* on spans (unlike metric labels) but explode storage and ingest cost; redact and cap them in the collector.
- **Instrumentation drift.** Spans that exist but carry no useful attributes ("handler" with no route, no status) are decoration. Auto-instrumentation gives coverage; manual attributes give answers. Budget for the manual layer on critical paths.
- **Clock skew.** Span timestamps come from each host's clock; skew across machines can make a child span appear to start before its parent. Backends compensate somewhat, but it muddies precise timing.

## Interview Follow-up Questions

**Q: How does trace context physically travel between two services, and what breaks it?**
The caller injects a W3C `traceparent` header (version, trace_id, parent span_id, sampled flag) into the outgoing HTTP/gRPC request; the callee extracts it and parents its root span to that span_id, so both emit spans under the same trace_id. It breaks whenever a hop fails to forward the header — a legacy proxy, a custom client that doesn't propagate, or a queue that doesn't copy context into message headers.

**Q: Why does tail-based sampling require architectural support that head-based doesn't?**
Head sampling is a stateless coin flip at the root, propagated via the sampled flag — no coordination needed. Tail sampling decides *after* the trace completes based on its outcome, so something must buffer every span of a trace until it finishes and evaluate the whole thing. That forces a stateful collector with memory to hold in-flight traces and a routing scheme (load-balancing exporter keyed on trace_id) so all of a trace's spans land on the same collector instance.

**Q: How would you propagate a trace through a Kafka-based async workflow?**
On produce, inject the current span context into the Kafka **message headers** (the OTel Kafka instrumentation does this). On consume, extract those headers and start the consumer span as a child — or, if the consumer processes a batch, use span **links** to relate one consumer span to many source spans. Without this, the consumer starts a fresh trace and the async half is orphaned.

**Q: What's the difference between an attribute, an event, and a link on a span?**
An attribute is key/value metadata describing the span (`http.status_code=500`). An event is a timestamped occurrence *within* the span's lifetime (`"retry attempted"` at t+30ms). A link references a span in a *different* trace — used when one operation is causally related to many others, like a batch job triggered by many requests.

**Q: How do exemplars connect metrics to traces, and why is that better than eyeballing timestamps?**
An exemplar attaches a real trace_id to a metric sample (e.g. a specific request in a latency-histogram bucket). Clicking it in Grafana jumps directly to that exact slow request's trace — no guessing which of thousands of requests in that 5-minute window was the one. It turns "p99 is high somewhere" into "here is one request that was slow, and here's its waterfall."

**Q: Jaeger vs Tempo — when would you pick each?**
Jaeger if you need to search traces by span attributes/service/operation and are comfortable running Cassandra/Elasticsearch for storage. Tempo if you want dramatically cheaper storage (object storage, index only by trace_id) and your workflow is pivoting into traces from a metric exemplar or a log's trace_id rather than free-text span search. Tempo trades search flexibility for cost.

**Q: Traces are expensive — what do you actually store at 100K RPS?**
Not everything. Use tail sampling in the collector to keep 100% of errored and slow traces plus a small probabilistic sample (1–5%) of successful ones for baseline. Cap and redact high-cardinality attributes to control per-span size. Optionally derive RED **span metrics** from 100% of spans (cheap aggregate counts/latencies) while sampling the full traces — you keep the statistics without keeping every trace.

## Resources

- [OpenTelemetry docs — Concepts](https://opentelemetry.io/docs/concepts/) — the authoritative definitions of traces, spans, context, signals, and the Collector; start here.
- [OpenTelemetry Collector docs](https://opentelemetry.io/docs/collector/) — receivers/processors/exporters and the tail-sampling processor configuration.
- [W3C Trace Context specification](https://www.w3.org/TR/trace-context/) — the `traceparent`/`tracestate` header format that makes cross-vendor propagation work.
- [Google Dapper paper (2010)](https://research.google/pubs/dapper-a-large-scale-distributed-systems-tracing-infrastructure/) — the original large-scale tracing system; the source of the spans/annotations/sampling ideas everything else copies.
- [Jaeger architecture docs](https://www.jaegertracing.io/docs/latest/architecture/) — agent/collector/query components and storage backends, with the sampling model.
- [Grafana Tempo docs](https://grafana.com/docs/tempo/latest/) — the trace_id-only-index, object-storage design and how exemplars link it to metrics.
- [OpenTelemetry sampling guide](https://opentelemetry.io/docs/concepts/sampling/) — head vs tail sampling explained with the trade-offs and when to use each.
