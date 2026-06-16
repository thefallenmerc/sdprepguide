---
title: "Consistency Models: Linearizability to Eventual"
description: "The full spectrum — linearizable, sequential, causal, read-your-writes, monotonic reads, eventual — and when each is enough."
order: 2
status: stub
chapterType: pattern
difficulty: advanced
tags: [linearizability, causal-consistency, eventual-consistency, session-guarantees]
companies: [Google, Amazon, Meta, Microsoft]
---

## What & Why

- A consistency model is a contract about what reads may observe — the ladder from linearizability down to eventual consistency
- Why weaker models exist at all: latency, availability, and cross-region cost of strong guarantees
- The vocabulary interviewers expect: stale read, anomaly, session guarantee, convergence

## How It Works

- Linearizability as "single copy, real-time order" — the canonical read-after-write diagram with overlapping operations
- Sequential vs causal: what ordering is preserved, illustrated with the classic comment-reply anomaly
- Session guarantees (read-your-writes, monotonic reads, writes-follow-reads) and how sticky routing or client tokens implement them

## Variations & Alternatives

- Snapshot isolation and serializability: how transactional isolation relates to (and differs from) replica consistency
- Bounded staleness and tunable consistency (Cosmos DB's five levels, Cassandra quorums)
- CRDT convergence as "strong eventual consistency"

## Where It Shows Up in Interviews

- Choosing the weakest acceptable model per feature: likes counter vs bank balance vs chat ordering
- "User posts then refreshes and their post is gone — what happened, how do you fix it?"
- Justifying quorum settings (R + W > N) in replication discussions

## Trade-offs & Failure Modes

- Strong models: leader bottlenecks, tail latency, availability loss during partitions
- Weak models: anomalies that surface as user-visible bugs and support tickets
- Cross-model composition bugs: a linearizable store fronted by an eventually consistent cache is eventually consistent

## Interview Follow-up Questions

- 6-8 pushes: implement read-your-writes over async replicas, why linearizability needs consensus, causal ordering in a chat app
- Each answered in 1-3 sentences with a named mechanism (version vectors, sticky sessions, leader reads)

## Resources

- Jepsen's consistency-models map, Kleppmann DDIA chapter 9, Viotti & Vukolic survey
- Azure Cosmos DB consistency-levels docs as a concrete tunable-spectrum example
