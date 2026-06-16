---
title: "Service Discovery"
description: "How services find each other in a world of ephemeral instances: registries, health integration, and DNS vs API discovery."
order: 4
status: stub
chapterType: pattern
difficulty: intermediate
tags: [service-discovery, consul, eureka, kubernetes, registry]
companies: [Netflix, HashiCorp, Kubernetes, Uber]
---

## What & Why

- The problem autoscaling created: instances appear and die by the minute — static configs and long-TTL DNS can't track them
- The registry pattern: services register (or are registered) with address + health; consumers query or subscribe
- The landscape: Consul, Eureka, ZooKeeper-based, Kubernetes Services/EndpointSlices, cloud-native (Cloud Map)

## How It Works

- Registration flows: self-registration with heartbeats/TTLs vs third-party registration (orchestrator-driven, the K8s model)
- Discovery flows: client-side (fetch endpoints, balance in-process — Eureka/gRPC resolvers) vs server-side (VIP/kube-proxy/mesh sidecar does it)
- Health integration: registry-side checks (Consul agent), readiness probes feeding EndpointSlices, and propagation-delay windows during deploys

## Variations & Alternatives

- DNS-based discovery (SRV records, headless services) and its TTL/propagation caveats
- Service mesh (Envoy + xDS control plane) as discovery + L7 policy unified
- The AP-vs-CP registry debate: Eureka's availability-first stance vs Consul/ZooKeeper consistency

## Where It Shows Up in Interviews

- Microservice HLDs: "how does service A find service B?" — expected beyond "it calls the URL"
- Deploy-safety follow-ups: traffic to terminating pods, registration lag causing 503 bursts
- Multi-region service discovery and failover routing

## Trade-offs & Failure Modes

- Registry as critical infrastructure: its outage can take down inter-service calls (client-side caching as the mitigation)
- Stale-endpoint windows: connection errors during scale-in — retries + outlier ejection as the complement
- Client-side discovery couples every client to registry logic; server-side adds a hop

## Interview Follow-up Questions

- 5-7 pushes: client vs server-side choice, registry down — what happens, zero-503 deploys, AP vs CP registry defense
- Each with a 1-3 sentence model answer

## Resources

- microservices.io discovery patterns, Consul architecture docs, Kubernetes Service/EndpointSlice docs
- Netflix's Eureka design notes and an Envoy xDS overview
