---
title: "Rebalancing & Hot Partitions"
description: "Moving data without downtime, and surviving the celebrity problem: detection, splitting, salting, and caches."
order: 7
status: stub
chapterType: pattern
difficulty: advanced
tags: [rebalancing, hot-partitions, hotspots, resharding, celebrity-problem]
companies: [Amazon, Discord, Instagram, Shopify]
---

## What & Why

- Two related operational realities: clusters change size (rebalancing) and load is never uniform (hot partitions)
- Why naive answers fail: mod-N remaps everything; "just shard more" doesn't help when one key is hot
- Interview weight: hot-partition handling is a staple staff-level probe in feed, chat, and flash-sale designs

## How It Works

- Rebalancing mechanics: fixed partition counts (pre-split into many partitions, move whole partitions), dynamic splitting (HBase/CockroachDB), consistent-hashing token moves
- Live migration choreography: copy, dual-write or log-tail catch-up, cutover, verify — without violating consistency
- Hotspot detection: per-partition metrics, top-k key sampling (heavy hitters), request heatmaps

## Variations & Alternatives

- Key salting/splitting for hot writes (celebrity fan-out, monotonic timestamps) and the read-side scatter-gather cost
- Request-level fixes: caching hot keys at the edge/app tier, read replicas for hot ranges, bounded-load consistent hashing
- Adaptive schemes: DynamoDB adaptive capacity and partition auto-splitting

## Where It Shows Up in Interviews

- The celebrity problem in social feeds; flash-sale item in e-commerce; hot chat channel in messaging
- "You add 5 nodes — walk me through the data movement" as an operational-depth probe
- Choosing pre-split partition counts for a new system (Kafka partitions, Cassandra vnodes)

## Trade-offs & Failure Modes

- Rebalancing consumes the same I/O and network as serving traffic — throttling vs time-to-balance
- Salting spreads writes but multiplies read cost and breaks per-key ordering
- Split thresholds that lag traffic spikes; oscillating splits/merges under bursty load

## Interview Follow-up Questions

- 6-8 pushes: handle 10M readers of one tweet, migrate a hot shard live, why more partitions than nodes
- Each with a 1-3 sentence model answer

## Resources

- DDIA rebalancing section, DynamoDB adaptive-capacity deep dive, Discord's hot-partition Cassandra post
- A Kafka partition-count guidance article and CockroachDB range-split docs
