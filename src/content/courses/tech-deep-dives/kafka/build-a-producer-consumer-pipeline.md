---
title: "Build a Producer-Consumer Pipeline"
description: "Write a real producer and consumer-group service against local Kafka: keyed ordering, batching, manual commits, and graceful rebalances."
order: 5
status: stub
chapterType: hands-on
difficulty: intermediate
tags: [kafka, lab, consumer-groups, offsets]
---

## What & Why

- Moving from CLI to client code exposes the decisions that matter: partitioner choice, commit strategy, error handling.
- The finished pipeline doubles as a portfolio artifact you can discuss in interviews.

## How It Works

- Pipeline shape: an event producer (simulated orders/clicks) → topic → consumer group writing to a local store.
- The commit/processing ordering decision and where duplicates or loss creep in.

## Mac Setup (Apple Silicon / Homebrew)

- Reuse the brew/colima Kafka broker from the setup lab; `brew install kcat` for spot-checking topics.
- Client library install for your language of choice (e.g. `confluent-kafka` via pip, `kafkajs` via npm, `franz-go` via go get) — all ship arm64 wheels/binaries.

## Step-by-Step Lab

- Produce keyed JSON events with explicit `acks=all` and observe batching via producer metrics; verify per-key ordering downstream.
- Implement a consumer with manual commit-after-process; kill it mid-batch and prove at-least-once redelivery.
- Scale to three consumer instances; log partition assignment changes during cooperative rebalance.
- Add a poison-pill message and route it to a dead-letter topic instead of stalling the partition.

## Variations & Alternatives

- Swap manual commits for transactional consume-transform-produce to demonstrate EOS.
- Schema Registry + Avro/Protobuf instead of raw JSON for contract enforcement.

## Where It Shows Up in Interviews

- "Walk me through a pipeline you've built" — this lab is a ready-made, defensible answer with concrete failure handling.

## Trade-offs & Failure Modes

- Commit-interval tuning vs duplicate volume on crash; DLQ growth monitoring.
- Backpressure when the sink is slower than the topic: pause/resume vs unbounded memory.

## Interview Follow-up Questions

- Where exactly can this pipeline duplicate work, and how would you make the sink idempotent?
- How do you deploy a new consumer version without a stop-the-world rebalance?

## Resources

- Curated links: client library docs (confluent-kafka / kafkajs / franz-go), DLQ pattern posts, Uber/Netflix consumer reliability blogs.
