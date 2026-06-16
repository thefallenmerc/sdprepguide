---
title: "Hinted Handoff & Read Repair"
description: "How leaderless stores heal themselves: hints for temporarily dead replicas, and repairs piggybacked on reads."
order: 5
status: stub
chapterType: pattern
difficulty: advanced
tags: [hinted-handoff, read-repair, anti-entropy, dynamo]
companies: [Amazon, DataStax, ScyllaDB, Riak]
---

## What & Why

- The problem: in leaderless replication, replicas miss writes during downtime and drift apart
- Two lightweight repair mechanisms — hints (write-time) and read repair (read-time) — and where full anti-entropy picks up the rest
- Why interviewers ask: it tests whether you understand availability-first systems beyond the happy path

## How It Works

- Hinted handoff: a fallback node stores a "hint" for the down replica and replays it on recovery — TTLs, hint queues, sloppy-quorum interaction
- Read repair: coordinator compares replica versions on read, writes the newest back to stale replicas — blocking vs async variants
- What each covers: hints heal short outages for written keys; read repair heals hot keys; cold keys need Merkle-tree repair

## Variations & Alternatives

- Cassandra's evolution: read-repair chance tuning, hint windows, and why hints are capped
- Active anti-entropy as the scheduled complement (next chapter)
- Leader-based systems' equivalent: follower catch-up from the replication log

## Where It Shows Up in Interviews

- The follow-up after quorums: "a replica was down for an hour — how does it catch up?"
- Explaining why sloppy quorum + hinted handoff trades consistency for write availability
- Designing repair for a global KV store without saturating cross-region links

## Trade-offs & Failure Modes

- Hint buildup during long outages: storage pressure and replay storms on recovery
- Read repair only touches read keys — cold data stays stale indefinitely
- Hint TTL expiry silently drops writes; repair load can amplify tail latency on hot paths

## Interview Follow-up Questions

- 5-7 pushes: size hint storage, what happens after a multi-day outage, why cap hint windows
- Each with a 1-3 sentence model answer

## Resources

- Dynamo paper section 4.6, Cassandra hinted-handoff and read-repair docs
- A ScyllaDB or Riak post on repair mechanics in production
