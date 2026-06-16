---
title: "Delivery Semantics & Ordering Guarantees"
description: "At-most-once, at-least-once, exactly-once — what brokers actually promise, and how ordering survives partitioning."
order: 3
status: stub
chapterType: pattern
difficulty: advanced
tags: [exactly-once, idempotency, ordering, kafka]
companies: [Stripe, PhonePe, Netflix, Uber]
---

## What & Why

- The three delivery contracts and why "exactly-once delivery" is impossible but "exactly-once processing" is achievable.
- Ordering is a per-key property, not a global one — the single most misquoted guarantee in interviews.

## How It Works

- Where duplicates come from: producer retries, consumer redelivery after crash-before-ack, rebalances.
- Building effectively-once: idempotent producers, transactional writes, dedupe keys, idempotency at the consumer.
- Ordering mechanics: partition-key routing in Kafka, FIFO queues (SQS FIFO message groups), sequence numbers.

## Variations & Alternatives

- Kafka transactions (read-process-write), outbox + idempotent consumer, dedupe tables with TTL.
- Ordering alternatives: version vectors / last-write-wins when strict order is too expensive.

## Where It Shows Up in Interviews

- Payment processing ("can we double-charge?"), inventory decrements, ledger writes.
- Any design where the interviewer asks "what happens if the consumer crashes mid-message?"

## Trade-offs & Failure Modes

- Exactly-once machinery costs throughput and latency; at-least-once + idempotency is the pragmatic default.
- Hot keys from ordering requirements; head-of-line blocking when one message in a group is stuck.

## Interview Follow-up Questions

- 5-8 pushes: designing an idempotency key, dedupe window sizing, ordering across two topics, retries vs ordering conflict.

## Resources

- Kafka exactly-once semantics blog (Confluent), "You Cannot Have Exactly-Once Delivery" (Treat), Stripe idempotency post, SQS FIFO docs.
