---
title: "Sharding Strategies: Range, Hash, Directory"
description: "How to split data across nodes — range vs hash vs directory-based sharding, key choice, and resharding pain."
order: 1
status: stub
chapterType: pattern
difficulty: intermediate
tags: [sharding, partitioning, shard-key, scalability]
companies: [Meta, MongoDB, Vitess, Shopify]
---

## What & Why

- Why single-node limits (storage, write throughput, working set) force horizontal partitioning
- The three families: range, hash, and directory/lookup-based — one mental model for all of them
- The shard key as the most consequential schema decision: it fixes your query patterns and your hotspots

## How It Works

- Range sharding: ordered key space, split/merge mechanics, why HBase and CockroachDB choose it for scans
- Hash sharding: uniform spread, mod-N vs consistent hashing, loss of range queries
- Directory-based: a lookup service maps keys to shards (Vitess, YouTube-era MySQL) — flexibility bought with an extra hop and a metadata SPOF to harden

## Variations & Alternatives

- Compound and hierarchical keys (tenant_id + entity_id); entity groups to keep transactions local
- Geo/zone sharding for data-residency and latency
- Vertical partitioning and functional decomposition as the step before (or instead of) sharding

## Where It Shows Up in Interviews

- "How would you shard this?" in nearly every HLD — the answer structure: key choice, distribution argument, resharding story
- Celebrity/hot-tenant problems in social and multi-tenant SaaS designs
- Cross-shard queries and transactions as the standard follow-up trap

## Trade-offs & Failure Modes

- Range: hot tails from monotonic keys (timestamps, auto-increment IDs)
- Hash: scatter-gather for range queries, painful mod-N resharding without consistent hashing
- Cross-shard joins, secondary indexes, and transactions — what you give up and the workarounds (scatter-gather, global index tables, sagas)

## Interview Follow-up Questions

- 6-8 pushes: pick a shard key for a chat app, handle a 100x hot tenant, reshard live without downtime
- Each with a 1-3 sentence model answer

## Resources

- Vitess and MongoDB sharding docs, Notion's and Figma's sharding blog posts
- DDIA chapter 6 and a talk on Instagram/Pinterest ID + shard design
