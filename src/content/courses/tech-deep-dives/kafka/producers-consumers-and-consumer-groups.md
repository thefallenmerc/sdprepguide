---
title: "Producers, Consumers & Consumer Groups"
description: "Partitioners, batching, offsets, consumer group rebalancing — the client-side machinery that determines your pipeline's behavior."
order: 2
status: stub
chapterType: concept
difficulty: intermediate
tags: [kafka, consumer-groups, offsets, batching]
---

## What & Why

- The client side is where most production incidents happen: partition assignment, offset management, rebalances.
- Consumer groups as Kafka's unit of horizontal scale — and its hard ceiling (consumers ≤ partitions).

## How It Works

- Producer path: partitioner (key hash vs sticky), record batching, `linger.ms`/`batch.size`, compression, in-flight requests.
- Consumer path: fetch requests, offset commits (auto vs manual, sync vs async), `__consumer_offsets` topic.
- Rebalancing protocols: eager vs cooperative (incremental) rebalancing, static membership, `session.timeout.ms` vs `max.poll.interval.ms`.

## Variations & Alternatives

- Assignor strategies: range, round-robin, sticky, cooperative-sticky — when assignment skew matters.
- Kafka Streams / consumer-per-partition frameworks vs hand-rolled consumers; share groups (queues for Kafka, KIP-932).

## Where It Shows Up in Interviews

- "How do you scale consumers?" — partitions as the ceiling, and what to do when one slow consumer stalls a partition.
- Designing ordered processing per entity (user/order ID as key) while keeping throughput.

## Trade-offs & Failure Modes

- Rebalance storms from slow `poll()` loops; duplicate processing after commit-before-crash vs process-before-commit.
- Head-of-line blocking within a partition; poison-pill messages and dead-letter strategies.

## Interview Follow-up Questions

- Exactly when can you lose vs duplicate a message with auto-commit enabled?
- How does cooperative rebalancing reduce stop-the-world pauses vs the eager protocol?
- A consumer group with 12 consumers reads a 6-partition topic — what happens?

## Resources

- Curated links: Confluent docs on consumer group protocol, KIP-429 (cooperative rebalancing), KIP-932 (share groups), client tuning guides.
