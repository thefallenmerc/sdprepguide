---
title: "Bloom Filters (Counting, Cuckoo)"
description: "Set membership in bits: false-positive math, counting and cuckoo variants, and real deployments."
order: 1
status: stub
chapterType: pattern
difficulty: intermediate
tags: [bloom-filter, probabilistic, membership, cassandra]
companies: [Google, Cassandra, Akamai, Medium]
---

## What & Why

- "Definitely not present, or probably present" in a few bits per key — no false negatives, tunable false positives.
- Avoids expensive lookups: skip SSTables (Cassandra/LevelDB), skip cache misses, dedupe crawled URLs.

## How It Works

- k hash functions set k bits; query checks all k; the false-positive formula and the ~9.6 bits/key for 1% FP rule of thumb.
- Sizing: choosing m and k from n and target FP rate.
- Why deletion is impossible in the vanilla filter.

## Variations & Alternatives

- Counting Bloom filters (4-bit counters enable delete, 4× space), scalable/partitioned filters for unknown n.
- Cuckoo filters: deletion + better space at low FP rates via fingerprints in a cuckoo hash table.

## Where It Shows Up in Interviews

- "Check if username is taken across 1B users", one-hit-wonder CDN caching (Akamai), "has user seen this post?"
- LSM-tree read-path discussions almost always earn a Bloom filter mention.

## Trade-offs & Failure Modes

- False positives cost a wasted lookup — fine for reads, dangerous for security decisions.
- Saturation as n grows past design capacity; no resize without rebuild.

## Interview Follow-up Questions

- 5-8 pushes: sizing math live, handling deletes, distributing a filter across nodes, FP-rate impact on p99, cuckoo vs counting choice.

## Resources

- Bloom's 1970 paper (skim), Cassandra bloom-filter docs, Akamai one-hit-wonder paper, "Cuckoo Filter: Practically Better Than Bloom" (Fan et al.), interactive FP calculators.
