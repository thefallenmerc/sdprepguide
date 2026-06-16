---
title: "Paxos Intuition"
description: "Single-decree Paxos without the pain: proposal numbers, two phases, majority overlap — and how it relates to Raft."
order: 3
status: stub
chapterType: pattern
difficulty: advanced
tags: [paxos, consensus, multi-paxos, quorum-overlap]
companies: [Google, Microsoft, Amazon, Oracle]
---

## What & Why

- Why Paxos still matters when Raft exists: it underpins Chubby/Spanner, Azure storage, and it's the theory interviewers reach for
- The problem statement: many proposers, agree on exactly one value, despite crashes and message loss
- FLP impossibility as context: no deterministic consensus in a fully asynchronous system — Paxos sidesteps with partial synchrony assumptions

## How It Works

- The two phases with intuition, not notation: prepare/promise (claim a proposal number, learn any accepted value) and accept/accepted
- The key invariant: majority overlap means any two quorums share a node — an accepted value can never be forgotten
- Why a proposer must adopt the highest accepted value it hears — the scenario where ignoring it violates safety

## Variations & Alternatives

- Multi-Paxos: electing a stable leader to skip phase 1 per slot — at which point it converges toward Raft's shape
- Flexible Paxos: relaxing quorum intersection requirements; EPaxos and leaderless variants (mention-level)
- Raft vs Multi-Paxos: same guarantees, different decomposition — the comparison interviewers love

## Where It Shows Up in Interviews

- "Explain Paxos at an intuitive level" at infra-heavy companies (Google especially)
- Justifying why consensus needs majorities and why 2f+1 nodes tolerate f failures
- Anchoring discussions of Chubby, Spanner, and ZooKeeper lineage

## Trade-offs & Failure Modes

- Dueling proposers livelock and the randomized backoff fix
- The gap between the elegant single-decree core and the engineering swamp of production Multi-Paxos ("Paxos Made Live")
- Same fundamental costs as Raft: majority RTT per decision, unavailability below quorum

## Interview Follow-up Questions

- 5-7 pushes: why two phases, what majority overlap buys, can Paxos lose a chosen value, Paxos vs Raft in one minute
- Each with a 1-3 sentence model answer

## Resources

- "Paxos Made Simple" (Lamport), "Paxos Made Live" (Google's war stories)
- A good visual explainer video and the Raft-vs-Paxos comparison paper (Howard & Mortier)
