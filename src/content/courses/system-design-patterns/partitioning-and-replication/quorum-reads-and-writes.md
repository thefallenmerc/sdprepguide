---
title: "Quorum Reads & Writes"
description: "R + W > N: what quorum overlap actually guarantees, what it doesn't, and how Cassandra/Dynamo tune it."
order: 4
status: stub
chapterType: pattern
difficulty: advanced
tags: [quorum, r-w-n, tunable-consistency, dynamo]
companies: [Amazon, DataStax, ScyllaDB, Riak]
---

## What & Why

- The core inequality: with N replicas, R + W > N makes read and write sets overlap — recency without a leader
- Why it exists: tunable consistency per operation instead of a cluster-wide choice
- The interviewer's favorite: what R+W>N does NOT give you (it is not linearizability)

## How It Works

- Walk N=3, W=2, R=2: write path, read path, version comparison at the coordinator with timestamps/vector clocks
- Tuning table: W=N,R=1 (read-optimized), W=1,R=N (write-optimized), QUORUM/QUORUM — latency and durability per row
- Local vs each-quorum in multi-DC deployments (Cassandra consistency levels)

## Variations & Alternatives

- Sloppy quorum: writing to fallback nodes for availability, and why it breaks the overlap guarantee
- Read-one-write-all (ROWA) and its failover-time cost
- Flexible/heterogeneous quorums and leader-based reads (Raft read-index) as contrasts

## Where It Shows Up in Interviews

- Choosing consistency levels per feature in a Dynamo-style store design
- Follow-up trap: "does QUORUM/QUORUM give linearizability?" — edge cases with concurrent and failed writes
- Availability math: how many node failures each configuration survives

## Trade-offs & Failure Modes

- Higher R/W: latency set by the slowest of the quorum, availability drops during failures
- Partial write success below W: the write is neither committed nor rolled back — repair must reconcile it
- Timestamp-based conflict pick (LWW) inside quorums can still lose writes under clock skew

## Interview Follow-up Questions

- 6-8 pushes: pick R/W for a shopping cart vs a like counter, what happens when only W-1 replicas ack, quorums across regions
- Each with a 1-3 sentence model answer

## Resources

- Dynamo paper sections on quorum and sloppy quorum, Cassandra consistency-level docs
- "Probabilistically Bounded Staleness" (PBS) paper and a Jepsen analysis of a quorum store
