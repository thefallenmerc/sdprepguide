---
title: "Consistent Hashing"
description: "The ring, virtual nodes, and why adding a server moves only 1/N of the keys — the single most-asked pattern."
order: 2
status: stub
chapterType: pattern
difficulty: intermediate
tags: [consistent-hashing, ring, virtual-nodes, partitioning]
companies: [Amazon, Discord, Akamai, DataStax]
---

## What & Why

- The problem with hash mod N: adding one node remaps nearly every key — cache annihilation and data reshuffles
- Consistent hashing's guarantee: topology change moves only ~K/N keys
- Where it runs: Dynamo/Cassandra placement, memcached client sharding, CDN request routing, Discord's ring

## How It Works

- The ring construction: hashing nodes and keys onto a circle, clockwise successor assignment — with a mermaid diagram
- Virtual nodes: why raw rings load-imbalance (variance math intuition) and how 100-256 vnodes per server smooth it
- Replication on the ring: preference lists, walking successors, skipping same-rack nodes

## Variations & Alternatives

- Jump consistent hash and Maglev hashing: no ring storage, near-perfect balance — where Google uses each
- Rendezvous (HRW) hashing as the simpler alternative for small node counts
- Bounded-load consistent hashing (the c-parameter) to cap hot-node overload

## Where It Shows Up in Interviews

- The direct question: "explain consistent hashing" — expected to include vnodes unprompted
- Sharding discussions in cache, KV-store, and rate-limiter designs
- Follow-up: heterogeneous node capacities → weighted vnode counts

## Trade-offs & Failure Modes

- Vnode count trade-off: balance and repair parallelism vs metadata size and coordination overhead
- Cascading overload when a node fails and its successor absorbs the full range (vnodes spread this)
- Hash-space hotspots from skewed key popularity — consistent hashing balances keys, not load

## Interview Follow-up Questions

- 6-8 pushes: how many keys move when a node joins, implement ring lookup (sorted array + binary search), compare with Maglev
- Each with a 1-3 sentence model answer

## Resources

- Karger et al. original paper (skim), Dynamo paper section 4, Discord's "scaling to millions" ring post
- Google's Maglev paper and the bounded-load consistent hashing blog from Vimeo/Google Research
