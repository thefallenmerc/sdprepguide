---
title: "Operating Kafka"
description: "Rebalancing, consumer lag, partition sizing, and the monitoring signals that tell you a Kafka cluster is in trouble."
order: 6
status: stub
chapterType: concept
difficulty: advanced
tags: [kafka, operations, monitoring, capacity]
---

## What & Why

- Staff-level interviews probe operations: lag response, partition counts, broker failure playbooks — not just architecture boxes.
- The metrics vocabulary (lag, ISR shrink, under-replicated partitions) you're expected to use fluently.

## How It Works

- Key health signals: consumer lag and lag velocity, under-replicated/offline partitions, request handler idle ratio, controller failovers.
- Partition sizing math: target throughput per partition, retention × ingest = disk, consumer parallelism needs.
- Cluster changes: broker addition, partition reassignment (`kafka-reassign-partitions`), throttled replication, cruise-control-style balancing.

## Variations & Alternatives

- Self-managed vs MSK/Confluent Cloud: what the managed tier actually takes off your plate (and what it doesn't — partitions, keys, lag).
- Tiered storage changing retention economics and rebalance data volumes.

## Where It Shows Up in Interviews

- "Lag is growing — walk me through your response" (scale consumers? faster processing? more partitions? drop work?).
- Capacity questions: how many partitions for X MB/s with Y consumers and Z retention days.

## Trade-offs & Failure Modes

- Adding partitions breaks key→partition mapping for existing data; over-partitioning up front vs resharding later.
- Rebalance/reassignment I/O storms saturating disks; retention misconfiguration filling volumes.
- Slow consumer vs broker problem: telling them apart from metrics alone.

## Interview Follow-up Questions

- Consumer lag doubles every 10 minutes — what are the first three graphs you look at?
- Why is increasing partition count not a quick fix for a keyed topic?
- How do you replace a failed broker without dropping below min ISR?

## Resources

- Curated links: Confluent monitoring docs, Datadog/Grafana Kafka dashboards, LinkedIn Cruise Control, ops runbook posts.
