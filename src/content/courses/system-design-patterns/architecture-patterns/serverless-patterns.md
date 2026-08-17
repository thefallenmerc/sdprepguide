---
title: "Serverless Patterns"
description: "FaaS beyond hello-world: the event-triggered execution model, cold starts, statelessness discipline, event-driven composition, the cost crossover, and the anti-patterns."
order: 4
status: complete
chapterType: pattern
difficulty: intermediate
tags: [serverless, lambda, faas, event-driven, cold-starts, cost]
companies: [Amazon, Cloudflare, Vercel, Capital One, Netflix]
---

## What & Why

Serverless is a deployment and billing model, not an absence of servers. You hand the platform a **function** — a unit of code with a declared trigger — and it runs a fresh instance per event, scales the instance count up and down with load (including down to **zero**), and bills you per invocation and per GB-second of execution. The servers exist; the operational responsibility for them does not sit with you.

The trade is sharp and worth saying out loud: you give up long-lived process state, unbounded execution time, and control over the runtime, and in exchange you get **elastic scale-to-zero and no idle cost**. That trade is a bargain for spiky, event-shaped, or intermittent work, and a bad deal for steady high-throughput services — the exact crossover is a numbers question interviewers love.

"Serverless" in practice means **FaaS (AWS Lambda, Cloudflare Workers, Google Cloud Functions) composed with managed backing services** — a hosted queue (SQS), object store (S3), NoSQL table (DynamoDB), and orchestrator (Step Functions). The functions are the glue; the managed services hold the state and do the heavy lifting. A serverless design is mostly an exercise in wiring managed primitives together and keeping the functions thin.

> **Interview tip:** Lead with "serverless trades runtime control and steady-state cost efficiency for zero-ops elasticity and scale-to-zero." Naming the trade first signals you've run these systems, not just deployed a hello-world Lambda.

## How It Works

### The execution model

Every serverless function follows the same lifecycle: an **event source** delivers an event, the platform routes it to a **function instance** (reusing a warm one if available, else initializing a new one), the handler runs to completion or timeout, and the response returns to the caller (for synchronous invokes) or the platform acknowledges the source (for async/stream invokes). Concurrency is simply the number of instances running simultaneously — the platform adds instances as concurrent events arrive.

```mermaid
flowchart LR
  A[API Gateway] --> D{Platform<br/>dispatcher}
  B[SQS / stream] --> D
  C[S3 / cron] --> D
  D -->|warm| W[Reused instance]
  D -->|no warm instance| I[Init new instance]
  I --> H[Handler runs]
  W --> H
  H --> R[Return / ack]
  H -. idle timeout .-> Z[Frozen, then reclaimed]
```

Four properties define the model:

- **Event-triggered:** functions do not run on a schedule you own; they run when an event arrives (HTTP request, queue message, object upload, cron tick, DB stream record).
- **Stateless per invocation:** each event may hit a different instance. You cannot rely on in-process state surviving between events.
- **Scale-to-zero:** with no traffic, instance count drops to zero and you pay nothing for compute.
- **Per-invocation billing:** cost = invocations × (duration rounded to the ms × memory). Idle time is free; this is the whole economic pitch.

### Cold starts

When no warm instance exists, the platform must create one: allocate a sandbox, load your deployment package, start the runtime (JVM, Node, Python interpreter), and run your initialization code before the handler executes. That setup is the **cold start**, and it lands on the request that triggered it — a user-visible latency spike on the p99 tail, precisely when a burst of new traffic forces many simultaneous cold starts.

Cold-start cost has anatomy, and each layer has a lever:

| Contributor | Typical magnitude | Mitigation | The cost of the mitigation |
|---|---|---|---|
| Sandbox provisioning | 10s–100s of ms | Platform-controlled; edge isolates (Workers) make it ~sub-ms | Tighter runtime limits, no arbitrary native code |
| Runtime startup | JVM/.NET 100s of ms; Node/Python/Go 10s of ms | Pick a lighter runtime for latency-critical paths | Language lock-in, ecosystem trade |
| Package/dependency load | Grows with artifact size | Trim dependencies, tree-shake, lazy-import | Engineering effort, refactoring |
| Your init code (DB pools, SDK clients) | Whatever you make it | Move heavy setup out of the hot path; snapshot | Complexity |
| Keeping instances warm | — | **Provisioned concurrency** / SnapStart | You pay for idle capacity — you gave up scale-to-zero |

**Provisioned concurrency** keeps N instances initialized and warm so requests skip the cold start — but you now pay for those instances whether or not traffic arrives, which directly forfeits the scale-to-zero benefit that justified serverless. **SnapStart** (Lambda for Java) takes a snapshot of the initialized instance and restores from it, cutting JVM cold starts dramatically without a standing idle bill. **Edge runtimes** like Cloudflare Workers sidestep most of the problem: V8 isolates start in roughly a millisecond because there is no per-request container, at the price of a constrained runtime (no arbitrary binaries, tight CPU-time limits).

> **Pitfall:** "Keep-warm" pinging — a cron that invokes the function every few minutes to hold an instance warm — only keeps *one* instance warm. A traffic burst still cold-starts every additional concurrent instance. It papers over idle-timeout eviction, not concurrency-driven cold starts.

### The statelessness discipline

Because any event may land on a fresh instance and instances are reclaimed without warning, **you must externalize all state**. Session data goes to a cache or token, uploads go to object storage, coordination goes to a queue or a DB, and configuration comes from a parameter store — never a local file or a module-level variable you expect to persist.

The one thing you *can* cache in the instance is per-instance setup that is safe to recompute: an initialized SDK client, a compiled regex, a config fetched at init. Anything shared or authoritative must live outside. The mental model: **the function is a pure-ish transform over external state**, not a process that owns anything.

A concrete hazard is **database connections**. A relational DB tolerates a few hundred connections; a Lambda that scales to 5,000 concurrent instances, each opening its own connection, exhausts the DB's connection pool instantly. The fix is a connection proxy (RDS Proxy) that multiplexes many function instances onto a small server-side pool, or a data store designed for massive connectionless concurrency (DynamoDB, an HTTP-based DB). Say "connection exhaustion + RDS Proxy" the moment relational DB and Lambda appear together.

### Event-driven composition

Real serverless systems are graphs of small functions wired through managed services. Two composition styles dominate:

**Choreography (queues + fan-out):** a producer drops an event, a queue buffers it, and one or more consumer functions react. The queue absorbs bursts (decoupling arrival rate from processing rate), provides retries and a dead-letter path, and lets each consumer scale independently. This is the natural shape for event processing — see [fan-out patterns](/courses/system-design-patterns/messaging-and-eda/fan-out-patterns/) for push/pull mechanics and [dead-letter queues](/courses/system-design-patterns/messaging-and-eda/dead-letter-queues-and-poison-pills/) for poison-message handling.

**Orchestration (Step Functions / state machines):** when a workflow has ordered steps, branching, retries with backoff, and human-timescale waits, an orchestrator holds the state of the workflow so the functions stay stateless. It handles the "wait 3 days then send a reminder" step without a function sitting idle for three days.

```mermaid
flowchart LR
  S3[S3 upload] --> Q[(SQS)]
  Q --> F1[Thumbnail fn]
  Q --> F2[Metadata fn]
  F1 --> DDB[(DynamoDB)]
  F2 --> DDB
  DDB -->|stream| SF[Step Functions<br/>publish workflow]
  SF --> N[Notify fn]
```

The rule of thumb: **choreography for decoupled reactive fan-out, orchestration for a workflow you need to observe and resume as a unit.** Choreography scales and decouples but the end-to-end flow is implicit (hard to see "where is order #123 now?"); orchestration makes the flow explicit and resumable at the cost of a central state machine.

### The cost crossover

Per-invocation billing is cheap when utilization is low and punishing when utilization is high. Sketch the crossover: a container/VM that costs, say, ~$50/month runs 24×7 whether it serves 1 request or 100M. A function billed per invocation costs ~nothing at 1 request and scales linearly with volume. Below the crossover — spiky, low-average, or bursty traffic — serverless wins because you skip the idle bill. Above it — steady, high, predictable throughput — the always-on container is cheaper per request because it amortizes a fixed cost across constant load, while the function keeps paying its per-invocation premium on every one.

The crossover is roughly **where sustained utilization of an equivalent always-on box would be high (say 40–60%+)**. At that point a reserved container amortizes better than per-request pricing. Below it, serverless is cheaper *and* zero-ops. The full framework for reasoning about this — reserved vs on-demand, utilization math, the cost of idle — is in [cost-aware architecture](/courses/system-design/staff-level-dimensions/cost-aware-architecture/).

> **Deep dive:** The crossover moves with more than request count. High memory per invocation, long durations, and heavy cross-service data transfer all push serverless above the line sooner. A 100ms glue function stays cheap far longer than a 3-second, 3GB video transcode that runs constantly — the latter is exactly the workload people are surprised to find costs more on Lambda than on Fargate.

## Variations & Alternatives

- **Container serverless (Cloud Run, Fargate, Lambda container images):** you ship a container instead of a function; the platform still scales it (often to zero) and bills per use, but you get longer execution, bigger images, and standard runtimes. The middle ground between FaaS and a managed cluster.
- **Edge functions (Cloudflare Workers, Vercel Edge, Lambda@Edge):** V8-isolate runtimes at PoPs worldwide, ~sub-ms cold start, tight CPU limits. Ideal for request rewriting, auth checks, and personalization close to the user; unsuitable for heavy compute. A natural home for a serverless [BFF](/courses/system-design-patterns/architecture-patterns/backend-for-frontend/).
- **Autoscaled containers / Kubernetes:** the alternative when you need long-lived connections (WebSockets, gRPC streams), predictable steady throughput, large memory, or a runtime FaaS won't host. You take on ops in exchange for control and steady-state cost efficiency.
- **Managed-service-only (no function):** sometimes the best "serverless" answer is *no code* — S3 static hosting, a direct API-Gateway-to-DynamoDB integration, an EventBridge rule — removing even the function.

## Where It Shows Up in Interviews

- **Image/video pipelines:** "upload to S3 → trigger a function → resize/transcode → write to DynamoDB." The canonical serverless answer; expected to mention the queue buffer and idempotency.
- **Webhook and event processors:** GitHub/Stripe webhooks, IoT ingestion, log processing — spiky, decoupled, per-event work that fits FaaS perfectly.
- **Cron and batch glue:** scheduled cleanups, report generation, ETL steps — no reason to run a box 24×7.
- **Cost-model questions:** "10 requests/day vs 10k requests/second — serverless or not?" The interviewer wants the crossover reasoning, not a memorized answer.
- **"Why not Lambda for your main API?"** — a probe for whether you know the cold-start tail, connection-exhaustion, and steady-state-cost limits.

## Trade-offs & Failure Modes

- **Cold-start tail latency:** p99 spikes under bursty new-concurrency, worst on heavy runtimes. Mitigate with provisioned concurrency (forfeits scale-to-zero), SnapStart, a lighter runtime, or edge isolates.
- **Execution limits:** hard timeout ceilings (Lambda caps at 15 minutes) and memory ceilings make FaaS wrong for long jobs — use containers or split the work across an orchestrated workflow.
- **Connection exhaustion:** thousands of concurrent instances overwhelm a relational DB's connection pool; needs RDS Proxy or a connectionless store.
- **The distributed-debugging tax:** a request that fans through six functions, two queues, and a state machine has no single stack trace. You *need* distributed tracing (X-Ray/OpenTelemetry) and correlation IDs from day one; without them, "why was this slow / where did it fail?" becomes archaeology.
- **Local testing friction:** the real behavior lives in the event-source wiring (IAM, triggers, queue semantics), which is hard to reproduce locally — you end up testing in a cloud dev account.
- **Vendor lock-in of the wiring:** the functions are portable; the glue (event sources, IAM, Step Functions definitions) is deeply provider-specific and is the expensive part to migrate.

### The anti-patterns

- **Chatty functions:** decomposing so finely that one logical operation becomes a chain of functions each calling the next synchronously — every hop adds a cold-start risk, a network round trip, and a failure point. Group cohesive logic into one function.
- **Function-as-monolith:** the opposite failure — one giant function with a switch on the event type doing everything. It loses independent scaling and per-path observability, and its cold start balloons with the union of all dependencies.
- **Synchronous fan-out chains:** function A calls B calls C synchronously, so A pays for B's and C's entire duration and A's timeout must cover the whole chain. Use a queue or orchestrator to break the synchronous dependency.

## Interview Follow-up Questions

**"How do you keep p99 acceptable when cold starts are the tail?"**
Attack each layer: provisioned concurrency (or SnapStart for JVM) for the baseline you can predict, a lighter runtime on latency-critical paths, and a trimmed deployment package with heavy init moved off the hot path. Accept that a pure scale-to-zero function will always have a cold-start tail; if the SLO can't tolerate it, that's a signal the workload wants an always-warm container instead.

**"A Lambda talks to Postgres and scales to thousands of instances — what breaks?"**
Connection exhaustion: each instance opens its own connection and the DB's few-hundred-connection pool is overwhelmed, causing errors and latency for everyone. Put RDS Proxy (or PgBouncer) in front to multiplex instances onto a small server-side pool, or move to DynamoDB/an HTTP-fronted store that doesn't hold per-client connections.

**"Choreography or orchestration for a multi-step order flow?"**
Orchestration (Step Functions) when you need to see and resume the flow as a unit — ordered steps, retries with backoff, long waits, "where is this order now?" Choreography (events + queues) when steps are independent reactions that scale separately and you don't need central visibility. Many systems use choreography between bounded contexts and orchestration within one.

**"At what point does serverless stop being cheaper?"**
When sustained utilization of an equivalent always-on box would be high — roughly the 40–60%+ range — the fixed cost of a reserved container amortizes below the per-invocation premium. Long durations, high memory, and heavy data transfer pull that crossover down. Below it, serverless wins on cost *and* ops; above it, a reserved container wins on cost.

**"Why not build your whole API on Lambda?"**
Cold-start p99, the 15-minute/memory ceilings, connection limits against relational stores, and steady-state cost if the API is high and constant. FaaS shines for spiky, event-shaped, glue work; a high-QPS core API with steady load and long-lived connections is usually better on autoscaled containers.

**"How do you debug a request that failed somewhere across six functions?"**
Distributed tracing with a correlation ID propagated through every event and header (X-Ray/OpenTelemetry), structured logs keyed on that ID, and a dead-letter queue capturing failed messages with their context. Without tracing wired in from the start, serverless debugging degrades into log archaeology — it's a design requirement, not an add-on.

**"How do you make an S3-triggered processing function safe to retry?"**
Idempotency: derive a deterministic key (object key + version/etag), check-and-set it before doing the work so a redelivery is a no-op, and make the output write idempotent (upsert by key). Async event sources are at-least-once, so duplicates are guaranteed, not hypothetical — design for them the same way any queue consumer must.

**"When is the best serverless design no function at all?"**
When a managed-service integration removes the code: S3 static hosting instead of a serving function, a direct API-Gateway-to-DynamoDB mapping instead of a passthrough Lambda, an EventBridge rule routing events without a broker function. Less code is less cold start, less to secure, and less to operate — reach for a primitive before a function.

## Resources

- [AWS — "Operating Lambda: Performance optimization" (cold starts)](https://aws.amazon.com/blogs/compute/operating-lambda-performance-optimization-part-1/) — the authoritative anatomy of cold starts and the levers (provisioned concurrency, package size, init) straight from the platform team.
- [Cloudflare — "Eliminating cold starts with Cloudflare Workers"](https://blog.cloudflare.com/eliminating-cold-starts-with-cloudflare-workers/) — how V8 isolates achieve near-zero cold start and the runtime constraints that buys, the clearest explanation of the edge-serverless model.
- [Mike Roberts — "Serverless Architectures" (martinfowler.com)](https://martinfowler.com/articles/serverless.html) — the canonical definition of FaaS + BaaS, the trade-offs, and when it fits; the reference everyone cites.
- [Hellerstein et al. — "Serverless Computing: One Step Forward, Two Steps Back" (CIDR 2019)](https://arxiv.org/abs/1812.03651) — the sharpest critique: statelessness, data-shipping, and the limits of FaaS for stateful/latency-critical work; excellent for the "when it doesn't fit" half of the answer.
- [AWS — "Lambda SnapStart" documentation](https://docs.aws.amazon.com/lambda/latest/dg/snapstart.html) — how snapshot-restore cuts JVM cold starts without a standing idle bill; the concrete alternative to provisioned concurrency for Java.
- [Yan Cui — "The Burning Monk" serverless blog](https://theburningmonk.com/) — deep, production-grounded posts on cold starts, connection management, and orchestration-vs-choreography trade-offs from a long-time practitioner.
