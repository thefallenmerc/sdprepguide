---
title: "Ring Architecture & Tunable Consistency"
description: "Consistent hashing, vnodes, replication strategies, and the QUORUM math — Cassandra as the living Dynamo paper."
order: 1
status: stub
chapterType: concept
difficulty: advanced
tags: [cassandra, consistent-hashing, quorum, availability]
---

## What & Why

- Cassandra is the interview shorthand for "AP wide-column store" — knowing its ring mechanics lets you use (or challenge) that shorthand precisely.
- It's the Dynamo paper made concrete: consistent hashing, hinted handoff, read repair, tunable consistency, gossip.

## How It Works

- The ring: partitioner hashing partition keys to tokens, vnodes spreading token ranges, NetworkTopologyStrategy placing replicas across racks/DCs.
- Masterless coordination: any node as coordinator, gossip for membership, no leader to fail over.
- Tunable consistency: ONE/QUORUM/ALL/LOCAL_QUORUM per operation; R + W > N as the strong-read condition; hinted handoff, read repair, and anti-entropy repair as the convergence trio.
- Last-write-wins with cell timestamps; lightweight transactions (Paxos) for the rare compare-and-set.

## Variations & Alternatives

- ScyllaDB (C++, shard-per-core) and DynamoDB as managed cousins; how each departs from the ring model.
- Multi-DC topologies and LOCAL_QUORUM as the latency-preserving default.

## Where It Shows Up in Interviews

- Any "billions of writes, always available" design: time-series, messaging inbox, activity feeds.
- The consistency-math pop quiz: N=3, W=QUORUM, R=ONE — can you read stale data?

## Trade-offs & Failure Modes

- LWW clock skew silently dropping writes; tombstone and repair hygiene as operational tax.
- Hot partitions from bad key choice; unbounded partition growth.
- LWTs being expensive — if you need them everywhere, you chose the wrong database.

## Interview Follow-up Questions

- Walk through a write at QUORUM when one of three replicas is down. What reconciles it later?
- Why does Cassandra have no failover story — and why is that a feature?
- When does R + W > N still not guarantee you read your write?

## Resources

- Curated links: Dynamo paper, Cassandra architecture docs, ScyllaDB university ring/consistency lessons, Jepsen commentary on LWW.
