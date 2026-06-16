---
title: "AMQP Model"
description: "Exchanges, bindings, queues, acks, and dead-lettering — the smart-broker routing model that Kafka deliberately doesn't have."
order: 1
status: stub
chapterType: concept
difficulty: intermediate
tags: [rabbitmq, amqp, routing, queues]
---

## What & Why

- RabbitMQ is the reference "smart broker": routing logic lives server-side, consumers stay dumb — the exact inverse of Kafka's design bet.
- Task queues, RPC, and per-message routing are its home turf in interview designs.

## How It Works

- The AMQP triangle: producers publish to exchanges, bindings route to queues, consumers subscribe to queues; connections vs channels.
- Exchange types with routing examples: direct (exact key), topic (wildcard patterns), fanout (broadcast), headers.
- Delivery mechanics: ack/nack/requeue, prefetch (QoS) as the backpressure knob, publisher confirms for producer-side safety.
- Reliability plumbing: durable queues + persistent messages, dead-letter exchanges, TTLs, delayed retry topologies (DLX + TTL loops), priority queues.

## Variations & Alternatives

- RabbitMQ Streams (log semantics inside RabbitMQ); MQTT/STOMP plugins.
- Cloud substitutes: SQS+SNS mapping roughly onto queue+fanout.

## Where It Shows Up in Interviews

- Background-job architectures (email, image processing, webhooks) with retry/DLQ design.
- "How do you route this event type to these three services?" — bindings answer it declaratively.

## Trade-offs & Failure Modes

- Unbounded queue growth when consumers lag: memory alarms, flow control, back-pressuring publishers.
- Redelivery duplicates → consumers must be idempotent; poison messages cycling without a DLX.
- Prefetch mis-tuning: 1 (slow) vs unlimited (one consumer hoards everything).

## Interview Follow-up Questions

- Design a retry topology with exponential backoff using only exchanges, TTLs, and DLXs.
- What do publisher confirms guarantee that a successful `basic.publish` doesn't?
- When does a message get lost even with durable queues and persistent messages?

## Resources

- Curated links: RabbitMQ tutorials 1-6, reliability guide, CloudAMQP best-practice series, AMQP 0-9-1 model explainer.
