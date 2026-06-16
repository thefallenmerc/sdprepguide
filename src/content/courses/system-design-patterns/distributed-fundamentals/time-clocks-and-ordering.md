---
title: "Time, Clocks & Ordering"
description: "Why wall clocks lie, and how Lamport clocks, vector clocks, and hybrid logical clocks impose order without them."
order: 5
status: stub
chapterType: pattern
difficulty: advanced
tags: [lamport-clocks, vector-clocks, hlc, ordering, clock-skew]
companies: [Google, Amazon, CockroachDB, Meta]
---

## What & Why

- Physical clocks skew and jump (NTP steps, leap seconds, VM pauses) — why "timestamp ordering" silently corrupts data
- The real question distributed systems answer: not "when" but "before or after" — happened-before as the foundation
- Where this bites: last-write-wins data loss, out-of-order event processing, expired locks that aren't

## How It Works

- Lamport clocks: the increment/merge rules, what total order they give, and what they cannot tell you (concurrency)
- Vector clocks: detecting concurrent writes, sibling creation in Dynamo-style stores, pruning strategies
- Hybrid logical clocks: bounded divergence from wall time plus causal consistency — why CockroachDB and MongoDB use them; TrueTime as the hardware alternative

## Variations & Alternatives

- Version vectors vs vector clocks (per-replica vs per-event) — the distinction interviewers rarely expect you to know
- Google TrueTime and commit-wait: buying external consistency with GPS/atomic clocks
- Sequencers and epoch/term numbers as pragmatic ordering in Raft, Kafka, and fencing tokens

## Where It Shows Up in Interviews

- Conflict resolution in collaborative editors, shopping carts, and multi-leader replication
- "How would you order events across services?" in event-driven designs
- The fencing-token follow-up in any distributed-lock discussion

## Trade-offs & Failure Modes

- LWW with wall clocks: silent write loss under skew — the canonical Cassandra caveat
- Vector clocks grow with actor count; pruning risks false concurrency
- HLC bounds depend on NTP behaving; TrueTime requires special hardware most companies lack

## Interview Follow-up Questions

- 6-8 pushes: detect concurrent cart updates, why Spanner waits out uncertainty, order chat messages across regions
- Each with a 1-3 sentence answer naming the clock type and its guarantee

## Resources

- Lamport's "Time, Clocks, and the Ordering of Events", the HLC paper, Spanner/TrueTime paper
- Kleppmann DDIA chapter 8 and a practical post on clock skew incidents (e.g. Cloudflare leap-second outage)
