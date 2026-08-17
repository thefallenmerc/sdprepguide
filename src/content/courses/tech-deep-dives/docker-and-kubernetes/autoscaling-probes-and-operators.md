---
title: "Autoscaling, Probes & Operators"
description: "HPA math, requests vs limits, probe semantics, and the operator pattern — running Kubernetes workloads like you mean it."
order: 7
status: complete
chapterType: concept
difficulty: advanced
tags: [kubernetes, autoscaling, hpa, probes, operators, qos]
companies: [Google, Amazon, Netflix, Datadog, Uber]
---

## What & Why

Anyone can write "it autoscales" on a whiteboard. Senior interviews start *after* that sentence: which metric, how fast, in what order, and what happens when the metric lies? This chapter covers the four things that separate "I've deployed to Kubernetes" from "I've operated Kubernetes in production": **probes** (how the platform knows a Pod is healthy), **autoscaling** (HPA, VPA, Cluster Autoscaler and how they interact), **resources and QoS** (requests, limits, and who gets killed under pressure), and the **operator pattern** (the reconciliation loop from the [architecture chapter](/courses/tech-deep-dives/docker-and-kubernetes/kubernetes-architecture/), handed to you for your own domain).

The through-line: autoscaling is a control loop reacting to signals, and probes are the signals. Get the signals wrong and the loops fight you — restart storms, oscillation, or scaling that arrives ten minutes after the traffic did. This is the Kubernetes-native face of the [backpressure and load-shedding](/courses/system-design-patterns/load-balancing-and-traffic/backpressure-and-load-shedding/) trade-offs.

> **Interview tip:** When someone says "add an HPA," immediately ask "on what metric, and is the metric a leading or lagging indicator of the bottleneck?" CPU is a lagging, often-wrong signal for latency-bound or I/O-bound services. Naming that distinction is a senior tell.

## How It Works

### Probes: three questions, three answers

kubelet runs three probe types, and each failure triggers something *different*. Confusing them causes real outages.

| Probe | Question | On failure |
| --- | --- | --- |
| **startup** | "Has the app finished booting?" | Holds off liveness/readiness until it passes; on timeout, kills the container |
| **readiness** | "Can it serve traffic *right now*?" | Removes Pod from Service endpoints — **no restart** |
| **liveness** | "Is it wedged and unrecoverable?" | **Restarts** the container |

The mental model: **readiness gates traffic, liveness gates the container's life, startup protects slow boots.** A Pod can be alive but not ready (warming a cache, dependency down) — you want it *out of rotation but not restarted*. That is exactly what readiness does and liveness must not. The startup probe exists so a slow-booting app (JVM, large model load) isn't killed by an impatient liveness probe before it ever comes up.

```mermaid
flowchart TB
  START[Container starts] --> SU{startup probe passes?}
  SU -->|no, within budget| SU
  SU -->|timeout| KILL[restart container]
  SU -->|yes| BOTH[liveness + readiness active]
  BOTH --> R{readiness ok?}
  R -->|no| OUT[removed from endpoints, keeps running]
  R -->|yes| SERVE[receives traffic]
  BOTH --> L{liveness ok?}
  L -->|no| KILL
```

### HPA: the scaling formula

The **Horizontal Pod Autoscaler** adds or removes Pod replicas to hold a metric near a target. The core formula is worth memorizing:

```
desiredReplicas = ceil( currentReplicas × (currentMetric / targetMetric) )
```

Example: target 70% CPU, currently 90% across 4 Pods → `ceil(4 × 90/70) = ceil(5.14) = 6` replicas. To dampen thrashing, the HPA applies a **stabilization window** (default 300s on scale-down, 0s up) and configurable behavior policies (max % or Pods per interval). It only scales up promptly; it scales down cautiously, because flapping down then back up is worse than holding a few extra Pods.

HPA can scale on CPU/memory (resource metrics), **custom metrics** (e.g., requests-per-second via the Prometheus adapter), or **external metrics** (queue depth in SQS/Kafka). **KEDA** extends this to event-driven scaling and, crucially, **scale-to-zero** — idle a Deployment to 0 Pods and wake it on the first message.

### VPA, Cluster Autoscaler, and how they interact

Three autoscalers operate on different axes:

| Autoscaler | Adjusts | Axis |
| --- | --- | --- |
| **HPA** | Number of Pods | Horizontal |
| **VPA** | CPU/memory requests of Pods | Vertical (right-sizing) |
| **Cluster Autoscaler / Karpenter** | Number of nodes | Infrastructure |

They compose but can also fight: HPA and VPA on the *same* resource metric conflict (HPA wants more Pods at high CPU; VPA wants bigger Pods) — so run VPA on memory and HPA on CPU, or use VPA in recommendation-only mode. When HPA adds Pods that don't fit, the **Cluster Autoscaler** notices `Pending` Pods and provisions nodes; **Karpenter** does this faster and picks right-sized instance types just-in-time. Ordering under a traffic spike: HPA reacts (seconds–minutes) → Pods go Pending if no room → Cluster Autoscaler/Karpenter adds nodes (minutes, bounded by cloud provisioning + image pull) → Pods schedule.

### Requests, limits, and QoS

- **Requests** are what the *scheduler* reserves — a Pod is placed only where its requested CPU/memory fits. Requests are the scheduling contract.
- **Limits** are enforced at *runtime* — exceeding a **memory** limit gets the container **OOMKilled**; exceeding a **CPU** limit gets it **throttled** (CFS quota), never killed.

Requests and limits together determine the **QoS class**, which decides eviction order when a node runs low on memory:

| QoS class | Condition | Eviction priority |
| --- | --- | --- |
| **Guaranteed** | requests == limits for every resource | Last to be evicted |
| **Burstable** | requests set, limits higher (or unset) | Middle |
| **BestEffort** | no requests or limits | First to be evicted |

> **Deep dive:** The "remove CPU limits" debate. CPU limits enforce a CFS quota per 100ms period; a bursty app that briefly needs more CPU gets *throttled* even when the node is idle, adding tail latency for no capacity reason. Many teams (famously at several large shops) drop CPU *limits* while keeping CPU *requests* — the request still guarantees a fair share under contention, but the app can burst into idle capacity. Memory is different: you generally *do* set memory limit == request so the Pod is Guaranteed and OOM behavior is predictable.

### The operator pattern

An **operator** is the [reconciliation loop](/courses/tech-deep-dives/docker-and-kubernetes/kubernetes-architecture/) applied to *your* domain. You define a **Custom Resource Definition (CRD)** that extends the API with a new kind (e.g., `PostgresCluster`), then run a **custom controller** that watches those objects and reconciles real infrastructure toward them — provisioning, failover, backups, version upgrades. It codifies an SRE's runbook as software.

```mermaid
flowchart LR
  U[kubectl apply PostgresCluster] --> API[apiserver]
  API --> CRD[(CRD stored in etcd)]
  OP[Postgres operator] -->|watch| API
  OP -->|reconcile| STS[StatefulSet + PVCs]
  OP -->|reconcile| SVC[Services + Secrets]
  OP -->|on primary failure| FO[promote replica, update endpoints]
```

Strimzi (Kafka), CloudNativePG, and cert-manager are production operators; you write your own with **kubebuilder** / **controller-runtime** when you have domain logic no generic controller captures.

### PodDisruptionBudgets

A **PDB** caps how many Pods of a set can be *voluntarily* disrupted at once (`minAvailable: 2` or `maxUnavailable: 1`). It makes `kubectl drain` (node upgrades, autoscaler scale-down) wait rather than take a whole service down. It guards voluntary disruptions only — not node crashes.

## Variations & Alternatives

- **KEDA vs HPA-with-custom-metrics** for queue-depth scaling. KEDA ships 60+ scalers (Kafka lag, SQS depth, Prometheus queries) and adds scale-to-zero; raw HPA + Prometheus adapter is more moving parts but no new operator. Choose KEDA when you want event-driven scaling or scale-to-zero out of the box.
- **Karpenter vs Cluster Autoscaler.** Karpenter provisions right-sized nodes directly from Pod requirements, faster and with better bin-packing and spot handling; Cluster Autoscaler works within pre-defined node groups. New AWS clusters increasingly default to Karpenter.
- **Knative / serverless layers** add request-driven autoscaling (including to zero) and revision management on top of Kubernetes for FaaS-style workloads.
- **Writing operators (kubebuilder) vs consuming community ones** — consume first; write only when your domain logic is genuinely custom.

## Where It Shows Up in Interviews

- **Capacity questions:** "Traffic doubles at 9am — walk me through what scales, in what order, and how fast." (HPA → Pending → node autoscaler, with the latency of each stage.)
- **Reliability rounds:** probe misconfiguration as a classic incident — aggressive liveness probes turning a slow dependency into a cluster-wide restart storm.
- **Cost/efficiency:** requests vs limits, QoS, and the bin-packing story; the CPU-limits debate.
- **Platform design:** the operator pattern as the way to encode stateful operational knowledge — the natural sequel to the control-loop architecture.

## Trade-offs & Failure Modes

**HPA on CPU for a latency-bound service scales too late.** If the bottleneck is a downstream database or lock, CPU stays low while latency climbs — the HPA never fires, or fires after users already suffered. Scale on the *actual* bottleneck signal (RPS, p99 latency, queue depth), not the convenient one.

**Metric lag plus stabilization = oscillation or sluggishness.** Metrics are scraped on an interval (often 15–60s) and the HPA loop runs every 15s; a spiky workload can oscillate, or a too-long scale-down window can leave you paying for idle Pods. Tuning the behavior policies is the fix, not removing them.

**Aggressive liveness probes turn slow starts into crash loops.** A liveness probe with a short `initialDelaySeconds`/`timeout` on an app that GCs or briefly stalls will restart a *healthy* Pod, and under load *every* replica restarts together — a self-inflicted outage. The rule: **liveness should fail only for truly unrecoverable states**; use readiness for "temporarily can't serve" and a startup probe for slow boots. Many production incidents are "our liveness probe was too aggressive."

**CPU limits cause throttling-induced tail latency**, as in the deep dive above.

**Scale-to-zero has cold starts.** KEDA/Knative idling to 0 saves money but the first request after idle waits for a Pod to schedule, pull, and boot — unacceptable for latency-critical paths, fine for async workers.

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| All replicas restart together under load | Too-aggressive liveness probe | Relax liveness; move "can't serve" logic to readiness |
| HPA never scales despite high latency | Scaling on CPU, bottleneck elsewhere | Scale on RPS / queue depth / p99 |
| Pods OOMKilled repeatedly | Memory limit < real usage | Raise limit or fix leak; set limit==request |
| Tail latency spikes at low CPU | CPU throttling from limits | Remove/raise CPU limit, keep request |
| Node full, Pods stuck Pending | No headroom, autoscaler slow/off | Enable Karpenter/CA; pre-provision headroom |

> **Pitfall:** Setting a liveness probe that checks a *dependency* (e.g., "can I reach the database?"). When the database blips, every Pod's liveness fails and Kubernetes restarts your entire fleet — turning a brief dependency hiccup into a full outage. Dependency health belongs in *readiness*, which removes traffic without restarting.

## Interview Follow-up Questions

**1. HPA target is 70% CPU, current is 90% across 4 Pods — how many replicas next, and what dampens it?**
`ceil(4 × 90/70) = ceil(5.14) = 6` replicas. Dampening comes from the metric sync interval (the HPA sees averaged, slightly stale CPU), the tolerance band (default 10% — it won't act on tiny deviations), and the scale-down stabilization window (default 300s) plus any behavior policies capping how fast it can add Pods.

**2. Why might you set memory limit == request but leave CPU unlimited?**
Memory is incompressible — you can't throttle it, so an over-limit container is OOMKilled; setting limit == request makes usage predictable and (with CPU also equal) yields Guaranteed QoS, evicted last. CPU is compressible: a CPU *limit* causes CFS throttling and tail latency even on an idle node, so many teams keep the CPU *request* (guaranteeing a fair share under contention) but drop the CPU limit so the app can burst into spare capacity.

**3. When does queue-depth-based scaling beat CPU-based, and what runs the metric pipeline?**
For async workers whose bottleneck is backlog, not CPU — an image-processing consumer might sit at 20% CPU with 100k messages queued; CPU-based HPA never reacts, but scaling on queue depth drains the backlog. KEDA (with a Kafka/SQS/RabbitMQ scaler) or an HPA fed by the Prometheus adapter runs the pipeline, translating external metrics into the HPA's scaling decision.

**4. Readiness fails vs liveness fails — what's the observable difference, and why does it matter?**
Readiness failure removes the Pod from Service endpoints (no more traffic) but leaves it running with a stable restart count; liveness failure restarts the container, incrementing `RESTARTS`. It matters because using liveness where you meant readiness restarts Pods that are merely busy or waiting on a dependency — converting graceful load-shedding into restart storms.

**5. Traffic doubles instantly — what scales, in what order, and what's the slowest link?**
HPA sees rising metric and computes more replicas (seconds to a minute, bounded by metric freshness). New Pods schedule onto existing nodes immediately if there's headroom; if not, they go Pending, and the Cluster Autoscaler/Karpenter provisions nodes. The slowest link is node provisioning — cloud instance boot plus image pull, often 1–5 minutes — which is why you keep headroom or pre-scale for known spikes.

**6. What does the operator pattern give you that a Helm chart doesn't?**
Helm is one-shot templating — it renders YAML at install/upgrade time and then does nothing. An operator is a *running controller* that continuously reconciles: it reacts to failures (promote a replica when the primary dies), runs day-2 operations (backups, minor-version upgrades, scaling with data movement), and encodes domain logic that has no static-YAML expression. Helm deploys; operators operate.

## Resources

- **Horizontal Pod Autoscaler (official docs) — algorithm details** — the exact formula, tolerance, sync period, and stabilization behavior; the authoritative source for HPA math.
- **"Configure Liveness, Readiness and Startup Probes" (official docs)** — the semantics of each probe and the failure each triggers, with concrete YAML.
- **KEDA documentation (keda.sh)** — event-driven autoscaling, the scaler catalog, and scale-to-zero mechanics.
- **Karpenter docs (karpenter.sh)** — just-in-time node provisioning and how it differs from Cluster Autoscaler.
- **"For the love of god, stop using CPU limits on Kubernetes" (Robusta / Natan Yellin) and the counterpoints** — the definitive framing of the CPU-throttling debate.
- **The Kubebuilder Book (book.kubebuilder.io)** — building operators with CRDs and controller-runtime; the canonical operator-writing reference.
- **"Resource Management for Pods and Containers" + "Node-pressure Eviction" (official docs)** — requests/limits, QoS classes, and eviction ordering in full.
