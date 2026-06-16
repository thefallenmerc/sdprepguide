---
title: "Latency Numbers Every Engineer Should Know"
description: "The Dean/Norvig numbers updated for modern hardware, and how to wield them in capacity estimation and design defense."
order: 3
status: stub
chapterType: pattern
difficulty: beginner
tags: [latency, back-of-envelope, capacity-estimation, performance]
companies: [Google, Amazon, Netflix, Zomato]
---

## What & Why

- The canonical table: L1 cache to cross-continent RTT, updated for NVMe and modern networks
- Why interviewers care: latency intuition is what makes capacity estimates and architecture choices credible
- Orders of magnitude beat exact figures — the ratios to memorize (memory vs SSD vs disk vs network)

## How It Works

- Build the table from first principles: speed of light, seek mechanics, syscall and serialization overhead
- Composing numbers: what a "simple" request costs once you add a TLS handshake, two service hops, and a DB query
- Throughput vs latency: converting these numbers into QPS ceilings per node

## Variations & Alternatives

- 2026-era updates: NVMe (~10-100µs), same-AZ RTT (~0.5ms), cross-region RTT (~60-150ms)
- Percentiles over averages: why p99 dominates user experience at fan-out
- Little's Law as the companion tool for sizing pools and queues

## Where It Shows Up in Interviews

- Capacity estimation: defending "the working set fits in RAM" or "we need a cache here" with numbers
- Spotting infeasible designs fast (N+1 cross-region calls, synchronous fan-out to 50 services)
- The classic warm-up: "roughly how long does a read from SSD vs memory take?"

## Trade-offs & Failure Modes

- Averages hide tail amplification: one slow dependency in a 100-way fan-out dominates p99
- Numbers drift with hardware generations — cite ranges and reasoning, not stale exact values
- Ignoring serialization/deserialization and queueing, which often dwarf raw I/O

## Interview Follow-up Questions

- 5-7 pushes: size a cache for 100M DAU, estimate feed-load latency budget, why is cross-region sync replication slow
- Each with the arithmetic sketched in 1-3 sentences

## Resources

- Jeff Dean's original numbers, the interactive "latency numbers every programmer should know" visualization
- "The Tail at Scale" (Dean & Barroso) and a modern hardware-latency refresher post
