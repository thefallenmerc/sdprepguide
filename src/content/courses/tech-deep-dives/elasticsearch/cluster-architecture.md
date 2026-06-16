---
title: "Cluster Architecture"
description: "Shards, replicas, master election, and the write/read paths — how Elasticsearch distributes Lucene across nodes."
order: 2
status: stub
chapterType: concept
difficulty: advanced
tags: [elasticsearch, sharding, replication, cluster]
---

## What & Why

- A shard is a whole Lucene index; the cluster layer is routing, replication, and recovery on top of that unit.
- Interviewers use ES sharding to probe general distributed-systems understanding — quorums, rebalancing, split-brain history.

## How It Works

- Node roles: master-eligible, data (hot/warm/cold tiers), coordinating, ingest; the cluster state and who owns it.
- Master election: the post-7.x quorum-based coordination (Raft-like), voting configurations, why the old `minimum_master_nodes` split-brain footgun died.
- Write path: doc → routing hash → primary shard → replicate to in-sync copies → refresh; read path: scatter to one copy of each shard, gather, rank (query-then-fetch).
- Shard allocation, rebalancing, and recovery; primary shard count fixed at creation → reindex/split to change.

## Variations & Alternatives

- Rollover + ILM for time-series indexes vs one giant index; searchable snapshots for cold data.
- Cross-cluster search and replication for geo-distribution.

## Where It Shows Up in Interviews

- Shard-sizing math: target 10-50 GB per shard, why 1,000 tiny shards melt the master.
- "What happens when a data node dies?" — promotion, re-replication, yellow→green.

## Trade-offs & Failure Modes

- Oversharding (cluster-state bloat, per-shard overhead) vs undersharding (no parallelism, hot shards).
- Hot-spotting via custom routing; deep pagination's scatter-gather amplification.
- Split-brain history as a cautionary quorum lesson.

## Interview Follow-up Questions

- Why can't you change primary shard count after index creation, and what are the two escape hatches?
- How does query-then-fetch work, and why is `from: 100000` catastrophic?
- Design the index layout for 1 TB/day of logs with 30-day retention.

## Resources

- Curated links: ES docs on cluster coordination and shard sizing, Elastic blog on the 7.x election redesign, ILM guides.
