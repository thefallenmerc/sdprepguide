---
title: "Raft in Depth"
description: "The understandable consensus algorithm: elections, log replication, commit rules, and the safety argument."
order: 2
status: stub
chapterType: pattern
difficulty: advanced
tags: [raft, consensus, log-replication, etcd]
companies: [CockroachDB, etcd, HashiCorp, MongoDB]
---

## What & Why

- What consensus buys you: a replicated log that all nodes apply in the same order — the substrate for replicated state machines
- Raft's design goal: Paxos-equivalent guarantees, decomposed into understandable pieces (election, replication, safety)
- Who runs it: etcd, Consul, CockroachDB (per-range), TiKV, Kafka KRaft, MongoDB's Raft-like protocol

## How It Works

- Terms and elections: randomized timeouts, RequestVote, the up-to-date log check that guards safety
- Log replication: AppendEntries, the matching property, commit index advancement — with a sequence diagram of one write
- The subtle rule: a leader only commits entries from its own term (the Figure-8 scenario) and why that matters

## Variations & Alternatives

- Practical extensions: pre-vote, leadership transfer, learner/non-voting members, joint-consensus membership change
- Read paths: read-index and lease reads to serve linearizable reads without log writes
- Multi-Raft: thousands of small groups per cluster and the batching/heartbeat coalescing it forces

## Where It Shows Up in Interviews

- "Explain how Raft elects a leader / replicates a write" as a direct staff-level knowledge probe
- Sizing questions: why 3 or 5 voters, what a 2-node cluster can't do
- Applying it: metadata stores, configuration services, and lock services in your HLD

## Trade-offs & Failure Modes

- Every write crosses a majority: write latency is bounded by the median replica RTT — geo-placement math
- Availability: majority loss halts writes; the cluster does not "degrade gracefully"
- Slow-follower and disk-stall pathologies; snapshotting and log truncation operational burden

## Interview Follow-up Questions

- 6-8 pushes: split vote handling, why odd cluster sizes, serving reads from followers safely, Figure-8 walkthrough
- Each with a 1-3 sentence model answer

## Resources

- The Raft paper (Ongaro & Ousterhout) and the Secret Lives of Data visualization
- etcd's Raft implementation notes and CockroachDB's multi-Raft blog post
