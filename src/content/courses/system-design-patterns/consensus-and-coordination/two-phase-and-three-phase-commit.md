---
title: "Two-Phase & Three-Phase Commit"
description: "Atomic commit across services: the 2PC protocol, its blocking flaw, 3PC's attempt, and why sagas won."
order: 6
status: stub
chapterType: pattern
difficulty: advanced
tags: [2pc, 3pc, atomic-commit, distributed-transactions]
companies: [Oracle, Google, PayPal, Amazon]
---

## What & Why

- The atomic commitment problem: N participants must all commit or all abort — different from consensus, and in ways interviewers probe
- Where 2PC genuinely runs: XA transactions, Spanner's commit across Paxos groups, Kafka's transactional producer
- Why this chapter matters: 2PC's blocking flaw is the standard justification for sagas and outbox patterns

## How It Works

- The protocol: coordinator sends prepare, participants vote and hold locks, coordinator logs the decision and broadcasts commit/abort — sequence diagram
- The blocking scenario: coordinator crashes after participants voted yes — they hold locks and cannot decide unilaterally
- Recovery mechanics: coordinator write-ahead logging, participant uncertainty windows, heuristic outcomes

## Variations & Alternatives

- 3PC: adding a pre-commit phase to remove blocking — and why network partitions defeat it in practice
- 2PC over Paxos/Raft (Spanner-style): making the coordinator's decision durable via consensus — the modern production answer
- Percolator-style commit (primary lock + timestamps) used by TiDB

## Where It Shows Up in Interviews

- "Why not just use a distributed transaction?" — you need the blocking argument precisely
- Payment and order systems spanning services: 2PC vs saga discussion
- Explaining how Spanner commits across shards without classic 2PC fragility

## Trade-offs & Failure Modes

- Latency: two round trips plus forced log flushes on every participant
- Throughput collapse under lock holding during coordinator stalls
- Heuristic mixed outcomes when operators break ties manually — the reconciliation burden

## Interview Follow-up Questions

- 5-7 pushes: what blocks in 2PC and when, why 3PC isn't used, how Spanner fixes the coordinator SPOF
- Each with a 1-3 sentence model answer

## Resources

- Gray & Lampson's transaction commit treatments, the Spanner paper's commit section
- "Consensus on Transaction Commit" (Gray & Lamport) and a practical XA war-stories post
