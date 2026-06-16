---
title: "Exactly-Once Semantics"
description: "What 'exactly-once' really means: at-least-once delivery plus idempotent/transactional processing — Kafka and Flink dissected."
order: 10
status: stub
chapterType: pattern
difficulty: advanced
tags: [exactly-once, kafka, flink, delivery-semantics, stream-processing]
companies: [Confluent, Apache-Flink, Uber, LinkedIn]
---

## What & Why

- The delivery-semantics ladder: at-most-once, at-least-once, exactly-once — and why pure exactly-once delivery is impossible over an unreliable network
- The honest reframing: exactly-once processing (effects applied once) built from at-least-once delivery + dedup or transactions
- Why interviewers ask: it filters candidates who repeat marketing terms from those who can decompose them

## How It Works

- Kafka's machinery: idempotent producer (sequence numbers per partition), transactions spanning produce + offset commit, read_committed consumers
- Flink's machinery: distributed snapshots (Chandy-Lamport-style barriers), replay from checkpoint, transactional/two-phase sinks
- The end-to-end argument: guarantees are only as strong as the weakest hop — the external-sink problem (email sent twice)

## Variations & Alternatives

- Effectively-once via idempotent sinks (upserts keyed by event ID) as the pragmatic default
- Exactly-once state updates vs exactly-once side effects — why the second is the hard one
- Outbox + consumer dedup as the microservices equivalent of stream-processor transactions

## Where It Shows Up in Interviews

- Stream-pipeline designs: counting, billing, and metering where double-count is money
- The direct challenge: "Kafka says exactly-once — is that real?" — expected nuanced answer
- Cross-links: idempotency, outbox, and event-sourcing chapters

## Trade-offs & Failure Modes

- Kafka transactions add latency (transaction markers, coordinator round trips) and operational complexity
- Checkpoint-replay windows re-execute side effects unless sinks are transactional or idempotent
- Dedup state growth over unbounded streams; watermark/TTL compromises reopen duplicate windows

## Interview Follow-up Questions

- 6-8 pushes: design exactly-once billing aggregation, what Kafka's transactional id does, non-idempotent sink handling
- Each with a 1-3 sentence model answer

## Resources

- Confluent's exactly-once blog series (KIP-98 explained), Flink's end-to-end exactly-once post
- "You Cannot Have Exactly-Once Delivery" (Tyler Treat) as the counterpoint framing
