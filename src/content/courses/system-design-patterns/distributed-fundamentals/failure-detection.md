---
title: "Failure Detection"
description: "Heartbeats, timeouts, and phi-accrual detectors — how systems decide a node is dead without being sure."
order: 6
status: stub
chapterType: pattern
difficulty: intermediate
tags: [heartbeats, phi-accrual, timeouts, membership]
companies: [Amazon, Netflix, DataStax, Uber]
---

## What & Why

- The impossibility at the core: in an asynchronous network you cannot distinguish a dead node from a slow one
- Why detection quality matters: false positives trigger needless failovers and rebalances; false negatives leave traffic routed to a corpse
- Failure detectors as the substrate for leader election, membership, and load balancer health

## How It Works

- Heartbeat schemes: push vs pull, direct vs indirect probing, timeout selection math
- Phi-accrual detection: modeling inter-arrival times and emitting suspicion as a continuous phi value instead of a binary — how Cassandra and Akka tune it
- SWIM-style membership: probe, indirect probe via k peers, and dissemination piggybacked on the protocol

## Variations & Alternatives

- Lease-based liveness (ZooKeeper sessions, etcd leases, Kubernetes node leases)
- Gossip-based dissemination of suspicion vs centralized health checkers
- Application-level health (deep checks) vs transport-level liveness — and why LBs need both

## Where It Shows Up in Interviews

- "How does the system know a server died?" — the follow-up in nearly every HLD with replication or LBs
- Designing health checks for a load balancer without causing flapping
- Explaining failover timelines: detection time dominates recovery time budgets

## Trade-offs & Failure Modes

- Aggressive timeouts vs GC pauses and network jitter: the flapping problem
- Correlated false positives during partial partitions can trigger mass eviction cascades
- Asymmetric failures (node can send but not receive) that simple heartbeats misclassify

## Interview Follow-up Questions

- 5-7 pushes: pick timeout values for a cross-AZ cluster, why phi-accrual beats fixed timeouts, handling a GC-paused leader
- Each with a 1-3 sentence model answer

## Resources

- The phi-accrual failure detector paper, SWIM paper, Chandra-Toueg unreliable failure detectors (intuition only)
- Cassandra failure-detection docs and an AWS Builders' Library health-check article
