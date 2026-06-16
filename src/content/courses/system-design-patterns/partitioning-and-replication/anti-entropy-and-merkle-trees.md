---
title: "Anti-Entropy & Merkle Trees"
description: "Full replica repair without full data transfer: hash trees that localize divergence in O(log n) comparisons."
order: 6
status: stub
chapterType: pattern
difficulty: advanced
tags: [merkle-trees, anti-entropy, repair, hash-trees]
companies: [Amazon, DataStax, Git, Ethereum]
---

## What & Why

- The gap the lighter mechanisms leave: cold keys missed by hints and read repair still diverge — anti-entropy is the scheduled full reconciliation
- The naive cost: comparing terabytes key-by-key across a WAN is infeasible — Merkle trees make comparison proportional to the difference
- Merkle trees beyond repair: Git objects, blockchain blocks, certificate transparency — one structure, many interviews

## How It Works

- Tree construction: leaf hashes over key ranges, internal nodes hash their children; root equality proves range equality
- The repair protocol: exchange roots, descend only into unequal subtrees, stream just the divergent ranges
- Cassandra specifics: per-range trees built on demand, repair scheduling, incremental repair

## Variations & Alternatives

- Incremental vs full repair; sub-range repair to bound work
- Prolly trees / content-defined chunking for structurally stable trees under edits (Dolt, Noms)
- Set-reconciliation alternatives: invertible Bloom lookup tables (IBLTs), range digests

## Where It Shows Up in Interviews

- "How do two replicas find what differs without sending everything?" — the canonical answer
- Cross-domain: explaining Git internals or blockchain integrity uses the same structure
- Capacity angle: comparisons and bandwidth as functions of divergence, not dataset size

## Trade-offs & Failure Modes

- Tree building costs I/O and CPU — repair storms can degrade serving traffic (why repairs are throttled and scheduled)
- Granularity trade-off: big leaf ranges over-transfer, small ones inflate the tree
- Writes during repair create false diffs; snapshot or generation tricks needed

## Interview Follow-up Questions

- 5-7 pushes: comparison count for one divergent key in a billion, leaf-size choice, repair scheduling under load
- Each with a 1-3 sentence model answer

## Resources

- Dynamo paper section 4.7, Cassandra repair docs, a visual Merkle-tree explainer
- The Prolly-tree write-up from Dolt for the modern variant
