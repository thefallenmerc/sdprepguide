---
title: "Inverted Indexes & Lucene Internals"
description: "Terms, postings lists, analyzers, immutable segments, and merges — the Lucene machinery under every Elasticsearch query."
order: 1
status: stub
chapterType: concept
difficulty: intermediate
tags: [elasticsearch, lucene, inverted-index, segments]
---

## What & Why

- Why B-trees can't do "find documents containing these words" and the inverted index can — the core data-structure pivot.
- Elasticsearch = distributed orchestration over Lucene; most behavior (near-real-time, immutability, merges) is Lucene leaking through.

## How It Works

- Inverted index anatomy: term dictionary (FST), postings lists, positions and offsets for phrase queries; doc values as the column-store sibling for sorting/aggs.
- Analysis pipeline: character filters → tokenizer → token filters (lowercase, stemming, synonyms); index-time vs query-time analysis and why they must agree.
- Segments: immutable write-once files, the in-memory buffer → refresh (searchable, default 1s) → flush/translog (durable) lifecycle; segment merging and deletes as tombstones.

## Variations & Alternatives

- OpenSearch fork; Tantivy/Meilisearch/Typesense for lighter needs; Postgres full-text as the "do we even need ES?" baseline.
- Vector search (kNN/HNSW) living alongside inverted indexes for hybrid retrieval.

## Where It Shows Up in Interviews

- "Design search for X" — explaining tokenization, index-time analysis choices, and why updates are delete+reinsert.
- The near-real-time question: why a just-indexed document isn't instantly searchable.

## Trade-offs & Failure Modes

- Refresh interval vs indexing throughput; merge storms under heavy updates.
- Mapping explosions from dynamic fields; analyzer changes requiring full reindex.
- High-cardinality aggregations blowing heap via fielddata/global ordinals.

## Interview Follow-up Questions

- Walk through what happens between `PUT /doc` and that doc appearing in results.
- Why are segments immutable, and what does that make cheap vs expensive?
- How would you make "iPhone" match "iphones" and "IPHONE 15 Pro"?

## Resources

- Curated links: Elasticsearch definitive-guide internals chapters, Lucene segment/FST write-ups, "Elasticsearch from the bottom up" (Alex Brasetvik).
