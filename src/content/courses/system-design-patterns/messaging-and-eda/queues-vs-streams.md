---
title: "Queues vs Streams"
description: "The RabbitMQ vs Kafka mental model: destructive consumption vs replayable log, and when each wins."
order: 1
status: stub
chapterType: pattern
difficulty: intermediate
tags: [kafka, rabbitmq, message-queue, event-streaming]
companies: [LinkedIn, Uber, Zomato, Shopify]
---

## What & Why

- The core split: a queue is a task distributor (message deleted on ack), a stream is a replayable append-only log (consumers track offsets).
- Why "should I use Kafka or RabbitMQ/SQS here?" is one of the most common interviewer probes in any async design.

## How It Works

- Queue mechanics: broker-side delivery state, competing consumers, ack/nack, redelivery, visibility timeout (SQS model).
- Log mechanics: partitions, offsets, consumer groups, retention windows, compaction — the broker stays dumb, consumers hold the cursor.
- Throughput consequences: sequential disk writes and zero-copy reads let Kafka push millions of msgs/sec per broker.

## Variations & Alternatives

- RabbitMQ (AMQP routing, per-message ack), Kafka/Redpanda (log), SQS/Pub-Sub (managed), Redis Streams (lightweight middle ground).
- Kafka-as-queue (share groups / parallel consumer) and RabbitMQ Streams — the two models converging.

## Where It Shows Up in Interviews

- Choosing the backbone for order processing, notification fan-out, analytics pipelines, and activity feeds.
- Classic follow-up: "you picked Kafka — what breaks if you needed per-message retry and priority?"

## Trade-offs & Failure Modes

- Queues: simple work distribution but no replay; poison messages and unbounded queue growth.
- Streams: replay and multiple independent consumers, but head-of-line blocking within a partition and rebalancing pauses.

## Interview Follow-up Questions

- 5-8 pushes: replaying events after a consumer bug, ordering across partitions, backpressure handling, exactly-once claims, when SQS beats both.

## Resources

- Kafka design docs (log abstraction), Jack Vanlightly's queue-vs-stream posts, CloudAMQP comparison series, "Turning the database inside out" (Kleppmann).
