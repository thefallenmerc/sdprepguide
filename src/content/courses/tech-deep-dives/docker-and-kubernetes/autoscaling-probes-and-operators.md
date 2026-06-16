---
title: "Autoscaling, Probes & Operators"
description: "HPA math, requests vs limits, probe semantics, and the operator pattern — running Kubernetes workloads like you mean it."
order: 7
status: stub
chapterType: concept
difficulty: advanced
tags: [kubernetes, autoscaling, hpa, probes, operators]
---

## What & Why

- Scaling and health management is where Kubernetes designs earn their keep in interviews — "it autoscales" must survive follow-up questions.
- The operator pattern is Kubernetes's own control-loop idea handed to you for domain logic.

## How It Works

- HPA: the desired-replicas formula (current/target metric ratio), stabilization windows, scaling on CPU vs custom/external metrics (Prometheus adapter, KEDA for event-driven/scale-to-zero).
- VPA and Cluster Autoscaler/Karpenter: right-sizing pods vs adding nodes; how the three autoscalers interact (and fight).
- Requests vs limits mechanics: scheduling on requests, throttling/OOM on limits, QoS classes deciding eviction order.
- Probes precisely: startup vs readiness vs liveness, what each failure triggers; operators: CRD + custom controller reconciling domain state (databases, Kafka via Strimzi).

## Variations & Alternatives

- KEDA vs HPA-with-custom-metrics for queue-depth scaling; serverless layers (Knative) on top.
- Writing operators (kubebuilder/controller-runtime) vs consuming community ones.

## Where It Shows Up in Interviews

- Capacity questions: "traffic doubles at 9am — walk me through what scales, in what order, and how fast."
- Reliability rounds: probe misconfiguration as a classic incident cause (liveness restart storms).

## Trade-offs & Failure Modes

- HPA on CPU for latency-bound services scaling too late; metric lag + stabilization = oscillation or slow response.
- CPU limits causing throttling-induced tail latency — the "remove CPU limits" debate.
- Aggressive liveness probes turning slow starts into crash loops; scale-to-zero cold starts.

## Interview Follow-up Questions

- HPA target 70% CPU, current 90% across 4 pods — how many replicas next, and what dampens it?
- Why might you set memory limit = request but leave CPU unlimited?
- When does queue-depth-based scaling beat CPU-based, and what runs the metric pipeline?

## Resources

- Curated links: HPA algorithm docs, KEDA docs, Karpenter posts, "CPU limits considered harmful" debates, operator-pattern guides (kubebuilder book).
