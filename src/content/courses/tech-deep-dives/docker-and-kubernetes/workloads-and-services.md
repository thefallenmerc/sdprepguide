---
title: "Workloads & Services"
description: "Deployments, StatefulSets, DaemonSets, Services, and Ingress — the vocabulary for actually running apps on Kubernetes."
order: 4
status: stub
chapterType: concept
difficulty: intermediate
tags: [kubernetes, deployments, statefulsets, services, ingress]
---

## What & Why

- Workload and networking objects are the daily Kubernetes API surface — interviews expect you to pick the right object per workload without hesitation.
- Services are Kubernetes's answer to service discovery + load balancing; Ingress/Gateway is the edge.

## How It Works

- Workloads: Deployment (stateless, rolling updates, maxSurge/maxUnavailable), StatefulSet (stable identity, ordered rollout, per-pod PVCs), DaemonSet, Job/CronJob.
- Service types: ClusterIP (virtual IP via kube-proxy iptables/IPVS), NodePort, LoadBalancer; headless Services for direct pod DNS (StatefulSets).
- EndpointSlices tracking ready pods; readiness gates removing pods from rotation without killing them.
- Ingress controllers (nginx-ingress, Traefik) and the Gateway API succession; TLS termination and path routing.

## Variations & Alternatives

- Service meshes (Istio/Linkerd) taking over L7 routing/mTLS — when Ingress isn't enough.
- Operators/CRDs for stateful systems instead of raw StatefulSets (postgres-operator, Strimzi).

## Where It Shows Up in Interviews

- "How would you deploy this on Kubernetes?" — object choice, rollout strategy, and exposure path in one answer.
- Stateful-on-K8s scepticism: when a database belongs in a StatefulSet vs outside the cluster.

## Trade-offs & Failure Modes

- Rolling update + missing readiness probe = traffic to dead pods; PDBs during node drains.
- StatefulSet rigidity: PVC lifecycle, stuck terminating pods, no surge on updates.
- ClusterIP conntrack quirks and long-lived connection imbalance.

## Interview Follow-up Questions

- Why does Kafka need a StatefulSet + headless Service while your API server doesn't?
- Trace a request from external client through LoadBalancer, Service, and into a pod.
- How do you deploy with zero downtime, precisely — which fields and probes cooperate?

## Resources

- Curated links: workload/Service concept docs, Gateway API overview, kube-proxy modes deep dives, production-readiness checklists.
