---
title: "Sidecar & Service Mesh"
description: "Moving networking concerns out of app code: sidecar proxies, Envoy, and the Istio control plane model."
order: 2
status: stub
chapterType: pattern
difficulty: advanced
tags: [service-mesh, sidecar, envoy, istio]
companies: [Google, Lyft, Airbnb, Salesforce]
---

## What & Why

- Sidecar: a helper process per service instance handling cross-cutting concerns (TLS, retries, metrics) language-agnostically.
- Mesh: every service's traffic flows through sidecar proxies, centrally configured — mTLS, routing, and observability without touching app code.

## How It Works

- Data plane (Envoy proxies intercepting via iptables) vs control plane (Istio/Linkerd pushing config).
- What the mesh gives: automatic mTLS, retries/timeouts/circuit breaking, traffic splitting for canaries, uniform golden metrics.
- Request path: app → local sidecar → remote sidecar → app, and the latency it adds.

## Variations & Alternatives

- Sidecar-less: eBPF-based (Cilium), Istio ambient mode, gRPC proxyless mesh.
- Alternatives: fat client libraries (Finagle/Hystrix model), API gateway only at the edge.

## Where It Shows Up in Interviews

- "Zero-trust internal traffic" and "uniform observability across 200 polyglot services."
- Platform-engineering rounds: mesh vs library trade-off is a classic.

## Trade-offs & Failure Modes

- Per-hop latency and sidecar resource overhead ×N instances; control-plane outage blast radius.
- Operational complexity: mesh upgrades are risky, debugging adds a layer.

## Interview Follow-up Questions

- 5-8 pushes: mesh vs client library, when a small org should skip the mesh, canary routing mechanics, sidecar failure behavior (fail open/closed).

## Resources

- Envoy announcement post (Lyft), Istio architecture docs, "Service mesh data plane vs control plane" (Matt Klein), Cilium ambient/eBPF comparisons.
