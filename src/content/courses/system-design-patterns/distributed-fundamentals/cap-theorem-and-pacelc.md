---
title: "CAP Theorem & PACELC"
description: "What CAP actually says (and doesn't), why PACELC is the better interview framework, and how to classify real systems."
order: 1
status: stub
chapterType: pattern
difficulty: intermediate
tags: [cap, pacelc, consistency, availability, partition-tolerance]
companies: [Google, Amazon, Uber, Flipkart]
---

## What & Why

- The formal claim: during a network partition you must choose consistency or availability — and why "pick 2 of 3" is a misleading framing
- Why PACELC matters more in practice: even without partitions you trade latency against consistency
- Common interview mistake: calling a system "CP" or "AP" without naming the partition behavior

## How It Works

- Walk a partition scenario: two replicas, a split, a write on each side — what each choice (refuse writes vs accept and diverge) costs
- PACELC decomposition: if Partition then A-vs-C, Else L-vs-C, with a worked example per quadrant
- Classify real systems: Spanner (PC/EC), DynamoDB (PA/EL), Cassandra tunable, ZooKeeper (PC/EC)

## Variations & Alternatives

- Tunable consistency (Cassandra/Dynamo quorum knobs) as a spectrum rather than a binary
- Harvest/yield and BASE as alternative vocabularies for the same trade-off
- CRDTs as a way to be AP while still converging deterministically

## Where It Shows Up in Interviews

- "Would you choose consistency or availability for this design?" — the expected structure of a strong answer
- Justifying datastore choice in HLD rounds (payments vs feeds vs presence)
- Follow-up trap: "Is a single-node RDBMS CA?" and why the question is malformed

## Trade-offs & Failure Modes

- The cost of choosing C: unavailability windows, leader failover stalls, cross-region write latency
- The cost of choosing A: stale reads, sibling versions, conflict resolution burden pushed to the application
- Split-brain when partition handling is misconfigured — fencing and quorum as guards

## Interview Follow-up Questions

- 6-8 realistic pushes: PACELC classification of a named store, designing a PA/EL shopping cart, why banks still run PC systems
- Each with a 1-3 sentence model answer emphasizing the partition scenario, not slogans

## Resources

- Brewer's "CAP Twelve Years Later", Abadi's PACELC paper, Kleppmann's "Please stop calling databases CP or AP"
- One video walkthrough and one engineering-blog case study (e.g. DynamoDB or Spanner consistency docs)
