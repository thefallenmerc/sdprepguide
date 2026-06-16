---
title: "Dead Letter Queues & Poison Pills"
description: "Isolating unprocessable messages so one bad payload doesn't stall the pipeline."
order: 4
status: stub
chapterType: pattern
difficulty: intermediate
tags: [dlq, error-handling, message-queue, retries]
companies: [Amazon, Swiggy, Shopify, Atlassian]
---

## What & Why

- A poison pill is a message that fails every retry; without a DLQ it blocks the queue or burns retries forever.
- DLQs turn processing failures into an observable, replayable backlog instead of silent loss.

## How It Works

- Max-receive-count / retry-limit routing to a DLQ; retry topics with escalating delays (Uber's Kafka retry-topic pattern).
- Redrive: inspecting, fixing, and replaying dead letters back to the source queue.
- Distinguishing transient failures (retry) from permanent ones (dead-letter immediately).

## Variations & Alternatives

- Broker-native DLQs (SQS, RabbitMQ DLX) vs application-managed retry/parking topics in Kafka.
- Quarantine tables in DB-backed job queues; skip-and-log for low-value events.

## Where It Shows Up in Interviews

- Every consumer-worker design: "what happens when message processing throws?"
- Webhook delivery systems and payment reconciliation pipelines.

## Trade-offs & Failure Modes

- DLQ as a black hole: alerts and redrive tooling are mandatory or dead letters rot.
- Retry topics preserve throughput but sacrifice ordering for the retried key.

## Interview Follow-up Questions

- 5-8 pushes: DLQ alarm thresholds, replaying with ordering intact, poison pill detection heuristics, retention on DLQs.

## Resources

- Uber engineering retry-topic post, AWS SQS DLQ + redrive docs, RabbitMQ dead-letter-exchange docs, Confluent error-handling patterns.
