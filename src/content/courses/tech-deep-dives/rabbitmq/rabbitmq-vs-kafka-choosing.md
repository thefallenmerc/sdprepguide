---
title: "RabbitMQ vs Kafka: Choosing"
description: "Smart broker vs distributed log: a decision framework for the most common messaging trade-off question in interviews."
order: 3
status: stub
chapterType: concept
difficulty: intermediate
tags: [rabbitmq, kafka, messaging, trade-offs]
---

## What & Why

- "RabbitMQ or Kafka?" is asked in some form in most senior interviews; the strong answer is a framework, not a favorite.
- The technologies embody opposite bets: server-side routing + per-message delivery vs dumb replicated log + consumer-side state.

## How It Works

- The decision axes, one by one: message lifetime (deleted on ack vs retained/replayable), routing (broker-side vs consumer-side), ordering scope, fan-out cost, throughput ceilings, per-message vs offset acknowledgment.
- Workload mapping: task/job queues, RPC, per-message priority and delay → RabbitMQ; event streaming, replay, multiple independent readers, stream processing → Kafka.
- A comparison table capturing: delivery model, ordering, retention, consumer scaling, backpressure, typical latency/throughput.

## Variations & Alternatives

- The field converging: RabbitMQ Streams vs Kafka share-groups (queues on Kafka) — the distinction narrowing from both sides.
- Third options interviewers accept: NATS JetStream, Pulsar, SQS — when "neither" is the answer.

## Where It Shows Up in Interviews

- Directly, or disguised: "how would your services communicate asynchronously?" — justify the pick against the workload, name the loser's cost.
- Follow-up trap: using Kafka as a job queue (no per-message ack/retry) or RabbitMQ as an event store (no replay).

## Trade-offs & Failure Modes

- Choosing Kafka for 50 msg/s of background jobs: operational overkill, awkward retry semantics.
- Choosing RabbitMQ for clickstream analytics: no replay, fan-out duplicates data per consumer.
- Organizational reality: the one already running in prod usually wins — say so.

## Interview Follow-up Questions

- New consumer needs last week's events — how does each system handle it?
- How does each implement "retry this failed message in 5 minutes"?
- Both claim ordering — precisely which scope does each guarantee?

## Resources

- Curated links: Jack Vanlightly's RabbitMQ-vs-Kafka series, Confluent and CloudAMQP comparison posts, KIP-932, RabbitMQ Streams docs.
