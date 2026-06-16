---
title: "Delivery Guarantees & Transactions"
description: "At-most-once, at-least-once, exactly-once: idempotent producers, transactions, and what EOS really guarantees."
order: 3
status: stub
chapterType: concept
difficulty: advanced
tags: [kafka, exactly-once, idempotence, transactions]
---

## What & Why

- Delivery semantics as the most common Kafka interview probe — and the most misunderstood.
- Why "exactly-once delivery" is impossible but "exactly-once processing" within Kafka is achievable.

## How It Works

- Idempotent producer: producer ID + sequence numbers deduplicating broker-side retries.
- Transactions: transactional ID, transaction coordinator, two-phase commit across partitions, control records, `read_committed` consumers.
- The consume-transform-produce loop: committing offsets inside the transaction to get end-to-end EOS.

## Variations & Alternatives

- EOS confined to Kafka-to-Kafka vs external systems: the transactional outbox pattern and idempotent sinks.
- At-least-once + idempotent consumer as the pragmatic default most teams actually ship.

## Where It Shows Up in Interviews

- Payment/order pipelines: "how do you make sure the charge happens exactly once?"
- Distinguishing broker guarantees from end-to-end guarantees when a DB write is involved.

## Trade-offs & Failure Modes

- Transaction throughput cost and coordinator load; zombie producers and epoch fencing.
- `read_committed` latency (LSO lag) when transactions stall; aborted-transaction cleanup.

## Interview Follow-up Questions

- Why can't Kafka give exactly-once delivery to an external HTTP API, and what pattern fixes it?
- How does epoch fencing stop a zombie producer from corrupting a transaction?
- What does `acks=all` guarantee if `min.insync.replicas=1`?

## Resources

- Curated links: Confluent EOS blog series, KIP-98 (transactions), KIP-679 (idempotence by default), outbox pattern write-ups.
