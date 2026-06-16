---
title: "Kafka Architecture Internals"
description: "Brokers, topics, partitions, ISR, log segments, and the KRaft controller — what actually happens inside a Kafka cluster."
order: 1
status: stub
chapterType: concept
difficulty: intermediate
tags: [kafka, messaging, partitioning, replication]
---

## What & Why

- Kafka as a distributed, partitioned, replicated commit log — why "log, not queue" is the key mental model.
- The problems it solves: decoupling producers/consumers, replayable history, throughput at millions of msgs/sec.
- Where Kafka sits in interview answers: event sourcing, CDC pipelines, async fan-out, stream processing backbones.

## How It Works

- Brokers, topics, and partitions: partition as the unit of parallelism and ordering; partition leadership and follower replication.
- ISR (in-sync replicas), high watermark, and leader election — how `acks=all` + `min.insync.replicas` interact.
- On-disk layout: log segments, sparse index files, sequential I/O + zero-copy sendfile; retention vs log compaction.
- KRaft: the controller quorum replacing ZooKeeper, metadata as an internal log, and what changed operationally.

## Variations & Alternatives

- Tiered storage and infinite retention; Kafka vs Redpanda (thread-per-core, no JVM) and Apache Pulsar (segmented storage via BookKeeper).
- Kafka vs classic brokers (RabbitMQ/SQS): dumb broker + smart consumer vs smart broker.

## Where It Shows Up in Interviews

- "How does Kafka scale?" — partitioning strategy, key-based ordering guarantees, consumer group parallelism ceiling.
- Justifying Kafka in designs: activity feeds, order pipelines, metrics ingestion, WAL-style decoupling between services.

## Trade-offs & Failure Modes

- Ordering only within a partition; hot partitions from skewed keys; repartitioning pain when key cardinality changes.
- Unclean leader election and data loss windows; ISR shrink under broker GC pauses or network partitions.
- Too many partitions: controller metadata pressure, leader failover storms, open file handles.

## Interview Follow-up Questions

- What happens when a leader broker dies mid-produce? Walk through the failover path.
- Why did Kafka move off ZooKeeper, and what does KRaft change about scalability limits?
- How does Kafka get away with fsync-less durability claims? (Replication as durability, flush semantics.)

## Resources

- Curated links: Kafka docs (design section), Jack Vanlightly on replication, Confluent KRaft deep-dive posts, "I Heart Logs" summary.
