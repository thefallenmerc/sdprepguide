---
title: "Indexes in Depth"
description: "Primary, secondary, covering, composite, geo, and inverted indexes — how each works and what each costs on writes."
order: 3
status: stub
chapterType: pattern
difficulty: intermediate
tags: [indexes, covering-index, composite-index, geospatial, inverted-index]
companies: [PostgreSQL, MongoDB, Elasticsearch, Uber]
---

## What & Why

- The core trade: every index is a redundant sorted structure that speeds reads and taxes every write
- The taxonomy this chapter covers: primary (clustered vs heap), secondary, composite, covering, partial, geo, inverted, hash
- Interview relevance: index reasoning shows up in LLD/schema rounds and in "why is this query slow" probes

## How It Works

- Clustered vs non-clustered: what the leaf actually stores (row vs pointer/PK) — InnoDB vs Postgres heap contrast
- Composite index mechanics: the leftmost-prefix rule, sort order exploitation, index-only scans via covering columns
- Specialized structures: geohash/quadtree/R-tree for spatial (Uber's H3), inverted indexes with posting lists for text search

## Variations & Alternatives

- Partial and expression indexes for skewed predicates
- Secondary indexes in distributed stores: local (scatter-gather reads) vs global (indexed writes cross partitions) — the DynamoDB GSI/LSI framing
- Bloom filters and zone maps as "negative indexes" in analytical formats

## Where It Shows Up in Interviews

- Schema-design rounds: propose indexes for given query patterns and defend the write cost
- Geo queries in ride-hailing/delivery designs (find drivers within 2km)
- Search-adjacent designs: why you add Elasticsearch instead of LIKE '%…%'

## Trade-offs & Failure Modes

- Write amplification per index; index bloat and maintenance (REINDEX, merges)
- Low-cardinality and leading-wildcard misuse: indexes that never get picked
- Distributed global indexes: consistency lag between base table and index

## Interview Follow-up Questions

- 6-8 pushes: column order in a composite index, why SELECT * defeats covering indexes, local vs global secondary index choice
- Each with a 1-3 sentence model answer

## Resources

- Use The Index, Luke (the definitive practical guide), Postgres index-types docs
- Uber's H3 blog post and an Elasticsearch inverted-index internals explainer
