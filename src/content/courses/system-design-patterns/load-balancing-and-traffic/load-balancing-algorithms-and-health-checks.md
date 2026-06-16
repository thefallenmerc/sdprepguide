---
title: "Load Balancing Algorithms & Health Checks"
description: "Round-robin to least-request with power-of-two-choices, plus the health-check design that prevents flapping and cascades."
order: 2
status: stub
chapterType: pattern
difficulty: intermediate
tags: [load-balancing-algorithms, power-of-two-choices, health-checks, envoy]
companies: [Netflix, Envoy, AWS, Twitter]
---

## What & Why

- The algorithm decides tail latency: uniform spreading is not the goal, avoiding slow/overloaded backends is
- The lineup: round-robin, weighted RR, least-connections, least-request, latency-aware (EWMA), hash-based
- Health checking as the other half: an LB is only as good as its view of backend liveness

## How It Works

- Power of two choices: sample two backends, pick the less loaded — near-optimal balance with O(1) state; why it beats global least-connections in distributed LB fleets
- EWMA/latency-aware picking (Finagle/Envoy) and handling cold starts with slow-start warm-up weights
- Health checks: active (probe endpoints, thresholds for eject/readmit) vs passive (outlier detection from real traffic errors) — and panic thresholds when too many fail

## Variations & Alternatives

- Consistent-hash balancing (ring/Maglev) for cache-affinity workloads — the load-vs-affinity tension
- Weighted algorithms for canaries and heterogeneous instance sizes
- Client-side load balancing (gRPC pick-first/round-robin subsetting) vs proxy-side

## Where It Shows Up in Interviews

- "Which algorithm and why?" after you draw the LB — least-request P2C is the modern default answer
- Deep health-check design: shallow (port open) vs deep (dependency-aware) checks and the cascade risk of deep checks
- Explaining thundering-herd readmission and slow-start after recovery

## Trade-offs & Failure Modes

- Least-connections with stale/local state herding onto one backend (the reason P2C exists)
- Deep health checks failing on a shared dependency → the LB ejects ALL backends (panic-mode mitigation)
- Flapping from aggressive thresholds; zombie backends passing shallow checks while erroring on real traffic

## Interview Follow-up Questions

- 6-8 pushes: P2C explained with intuition, design health checks for a DB-backed service, warm-up for JIT-heavy backends
- Each with a 1-3 sentence model answer

## Resources

- The power-of-two-choices paper (intuition), Envoy load-balancing and outlier-detection docs
- AWS Builders' Library "Implementing health checks" — the definitive practical treatment
