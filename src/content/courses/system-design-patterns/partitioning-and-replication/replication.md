---
title: "Replication: Leader-Follower, Multi-Leader, Leaderless"
description: "The three replication topologies, sync vs async trade-offs, and how failover actually goes wrong."
order: 3
status: stub
chapterType: pattern
difficulty: intermediate
tags: [replication, leader-follower, multi-leader, leaderless, failover]
companies: [Amazon, Google, GitHub, PostgreSQL]
---

## What & Why

- Why replicate: durability, read scaling, geographic latency, and availability — and which topology serves which goal
- The taxonomy: single-leader, multi-leader, leaderless — one diagram comparing write paths
- Sync vs async vs semi-sync replication as the orthogonal knob across all three

## How It Works

- Leader-follower: replication log shipping (statement vs WAL vs logical), follower catch-up, failover choreography
- Multi-leader: cross-region write acceptance, conflict emergence, topology choices (all-to-all, star, circular)
- Leaderless (Dynamo-style): coordinator-less writes to N replicas, sloppy quorums, read-time reconciliation

## Variations & Alternatives

- Chain replication and CRAQ for strong consistency with high read throughput
- Semi-sync commit (wait for 1 of K followers) as the practical durability/latency compromise
- Consensus-replicated logs (Raft groups) as the modern convergence of replication and consensus

## Where It Shows Up in Interviews

- Read-replica scaling in almost every read-heavy HLD; replication lag as the immediate follow-up
- Multi-region active-active vs active-passive debates
- "What happens when the leader dies?" — the failover-timeline answer interviewers want step by step

## Trade-offs & Failure Modes

- Async replication: lost writes on failover, split-brain from premature promotion (GitHub's 2018 incident)
- Replication lag anomalies: read-your-writes violations, moving-backwards reads
- Multi-leader conflicts: why write conflicts are inevitable and must be designed for, not hoped away

## Interview Follow-up Questions

- 6-8 pushes: design failover without losing acknowledged writes, route reads under lag constraints, choose topology for a global app
- Each with a 1-3 sentence model answer

## Resources

- DDIA chapter 5, GitHub's MySQL failover incident post-mortem, PostgreSQL streaming replication docs
- The chain replication paper and a comparison post on Aurora's replication design
