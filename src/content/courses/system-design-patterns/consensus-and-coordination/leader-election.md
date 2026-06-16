---
title: "Leader Election"
description: "Why systems elect leaders, how elections work (bully, ring, lease-based, consensus-backed), and split-brain defenses."
order: 1
status: stub
chapterType: pattern
difficulty: intermediate
tags: [leader-election, split-brain, leases, coordination]
companies: [Google, Amazon, Kubernetes, Kafka]
---

## What & Why

- Why a single leader simplifies everything: one serialization point for writes, one coordinator for work
- The core hazard: two nodes both believing they're leader (split-brain) corrupts data faster than no leader at all
- Where elections run: Raft/ZooKeeper-backed primaries, Kubernetes controller leases, Kafka's KRaft controller

## How It Works

- Classic algorithms for intuition: bully and ring election — and why production systems don't use them raw
- Lease-based election on a coordination service: acquire an ephemeral node/lease, renew on heartbeat, watch for expiry (ZooKeeper recipe, etcd election API, K8s Lease objects)
- Consensus-native election: Raft's randomized timeouts and term numbers as the modern default

## Variations & Alternatives

- Sharded leadership: many small leaders (one per partition/Raft group) instead of one global leader
- Leaderless designs that avoid the problem entirely and what they give up
- External arbiters (STONITH, quorum witness nodes) in classic HA database setups

## Where It Shows Up in Interviews

- "The leader crashed — walk me through what happens and how long writes are blocked"
- Designing a singleton scheduler/cron service without duplicate execution
- The follow-up chain into fencing tokens when the old leader comes back

## Trade-offs & Failure Modes

- Lease durations: short leases mean fast failover but flapping under GC pauses and jitter
- The paused-leader problem: a leader that stalls past its lease and resumes acting — why leases alone are insufficient without fencing
- Election storms and herd effects when many candidates race

## Interview Follow-up Questions

- 6-8 pushes: choose lease TTLs, prevent double cron execution, election during a network partition
- Each with a 1-3 sentence model answer

## Resources

- The Raft paper's election section, ZooKeeper recipes doc, Kubernetes leader-election library docs
- Kleppmann's "How to do distributed locking" for the fencing tie-in
