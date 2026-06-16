---
title: "Publish-Subscribe"
description: "Decoupling producers from consumers with topics: routing, subscriptions, and the pub-sub contract."
order: 2
status: stub
chapterType: pattern
difficulty: beginner
tags: [pub-sub, topics, decoupling, messaging]
companies: [Google, Amazon, Stripe, Razorpay]
---

## What & Why

- Producers publish to topics without knowing who consumes; subscribers register interest — decoupling in space, time, and rate.
- Enables adding new consumers (analytics, audit, search indexing) without touching the producer.

## How It Works

- Topic/subscription model: fan-out to every subscription vs competing consumers within one subscription.
- Routing options: topic hierarchies, RabbitMQ exchange types (direct/topic/fanout), filter policies (SNS/EventBridge).
- Push vs pull delivery to subscribers and flow control.

## Variations & Alternatives

- Broker-based (SNS+SQS, Google Pub/Sub, Kafka topics) vs brokerless (ZeroMQ) vs in-process event buses.
- Event notification vs event-carried state transfer — what goes in the message payload.

## Where It Shows Up in Interviews

- "Order placed" triggering email, inventory, loyalty, and analytics services independently.
- Notification systems, webhook dispatchers, and cache-invalidation broadcasts.

## Trade-offs & Failure Modes

- Loose coupling vs loss of visibility: who consumes what becomes tribal knowledge without a schema registry.
- Slow subscriber problems, missing-subscriber data loss windows, and duplicate delivery.

## Interview Follow-up Questions

- 5-8 pushes: schema evolution across teams, guaranteeing a new subscriber gets history, topic granularity, ordering per entity.

## Resources

- Enterprise Integration Patterns (Hohpe), Martin Fowler "What do you mean by Event-Driven?", SNS fan-out docs, Confluent schema registry guide.
