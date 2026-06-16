---
title: "Clustering & Quorum Queues"
description: "RabbitMQ clusters, Raft-based quorum queues, and why classic mirrored queues died — HA for a smart broker."
order: 2
status: stub
chapterType: concept
difficulty: advanced
tags: [rabbitmq, clustering, quorum-queues, raft, high-availability]
---

## What & Why

- Queue availability is where RabbitMQ historically hurt people; quorum queues are the modern, Raft-backed fix.
- The mirrored-queue → quorum-queue story is a great interview case study in fixing replication semantics.

## How It Works

- Cluster basics: nodes sharing metadata (exchanges, bindings, users) via internal Raft (Khepri in 4.x); queues live on a home node.
- Quorum queues: Raft log per queue, leader + followers, majority-ack before confirm; poison-message handling via delivery-count.
- Why classic mirroring failed: unsynchronized mirrors on restart, promotion data loss, throughput collapse during resync.
- Network partition posture: pause_minority as the sane default; streams as the replicated-log alternative inside RabbitMQ.

## Variations & Alternatives

- Federation and Shovel for WAN-linked brokers vs true clustering.
- Managed RabbitMQ (CloudAMQP/Amazon MQ) and what HA decisions remain yours.

## Where It Shows Up in Interviews

- "How do you make the queue survive a broker failure?" — quorum-queue mechanics plus what a majority loss means.
- Comparing Raft-per-queue with Kafka's ISR model as a replication-design discussion.

## Trade-offs & Failure Modes

- Quorum queues cost throughput and memory vs classic queues; 3 or 5 replicas, never 2.
- Losing the majority halts the queue (CP behavior) — availability math the design must absorb.
- Long queues on disk: quorum queues want to stay short; use streams for retention.

## Interview Follow-up Questions

- A 3-node cluster loses one node — what still works? Loses two?
- Why did majority-ack fix the exact loss window mirrored queues had?
- When would you pick a RabbitMQ stream over a quorum queue?

## Resources

- Curated links: quorum-queue docs and design posts (Jack Vanlightly), Khepri announcement, partition-handling docs, CloudAMQP HA guides.
