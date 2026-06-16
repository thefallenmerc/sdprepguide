---
title: "L4 vs L7 Load Balancing"
description: "Transport vs application layer balancing: what each can see, what each costs, and how real stacks layer both."
order: 1
status: stub
chapterType: pattern
difficulty: intermediate
tags: [load-balancing, l4, l7, nginx, envoy]
companies: [Google, AWS, Cloudflare, Netflix]
---

## What & Why

- The distinction in one line: L4 routes packets/connections on IP:port; L7 terminates the protocol and routes requests on their content
- Why both exist: L4 for raw throughput and protocol-agnosticism, L7 for path routing, retries, TLS, and observability
- Real deployments layer them: anycast/ECMP → L4 (Maglev/NLB/IPVS) → L7 (Envoy/ALB/nginx) → services

## How It Works

- L4 mechanics: NAT vs direct server return, connection tracking, consistent hashing of 5-tuples (Maglev), preserving client IP (proxy protocol)
- L7 mechanics: TLS termination, HTTP parsing, per-request routing/rewrites, connection pooling to backends, retries and outlier ejection
- The request path traced end-to-end through a modern stack with a mermaid diagram

## Variations & Alternatives

- Hardware appliances vs software LBs vs cloud-managed (NLB vs ALB decision table)
- Sidecar/service-mesh L7 (Envoy per pod) vs centralized L7 tiers
- DSR and XDP/eBPF datapaths (Katran) for extreme L4 throughput

## Where It Shows Up in Interviews

- The "load balancer" box in every HLD — interviewers probe whether you know which layer and why
- WebSocket/gRPC balancing: why L4 connection balancing fails long-lived HTTP/2 streams
- TLS termination placement and its security/latency implications

## Trade-offs & Failure Modes

- L7 costs: CPU for TLS+parsing, added latency, a stateful hop to scale and secure
- L4 blindness: cannot route by path/header, cannot retry requests, health checks are cruder
- LB tier as SPOF: ECMP+BGP or DNS spreading across LB instances; connection draining on LB deploys

## Interview Follow-up Questions

- 5-7 pushes: NLB vs ALB choice, gRPC balancing fix, where TLS terminates and why, how the LB itself scales
- Each with a 1-3 sentence model answer

## Resources

- Google's Maglev paper, Envoy architecture docs, Matt Klein's "Introduction to modern network load balancing"
- AWS ALB-vs-NLB docs and Cloudflare's unimog/Katran-style L4 posts
