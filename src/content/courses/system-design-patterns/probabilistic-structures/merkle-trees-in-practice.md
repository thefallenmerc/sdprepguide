---
title: "Merkle Trees in Practice (git, Dynamo)"
description: "Hash trees for cheap diffing: how git, Dynamo/Cassandra anti-entropy, and certificate transparency use them."
order: 6
status: stub
chapterType: pattern
difficulty: intermediate
tags: [merkle-tree, anti-entropy, git, dynamo]
companies: [Amazon, Cassandra, GitHub, Ethereum]
---

## What & Why

- A tree of hashes where each parent hashes its children: compare roots to know if two datasets differ, descend to find where.
- Turns "sync two replicas holding millions of keys" from O(n) transfer into O(log n) comparisons.

## How It Works

- Construction: leaf hashes over data blocks/key ranges, internal nodes hash concatenated children.
- Diff protocol: exchange root, recurse into mismatched subtrees only — the Dynamo/Cassandra anti-entropy repair flow.
- Git's object model: content-addressed blobs/trees/commits — why identical subtrees are stored once and diffs are fast.

## Variations & Alternatives

- Merkle Patricia tries (Ethereum state), certificate transparency append-only logs with inclusion proofs.
- Alternatives for sync: full checksum comparison, version vectors + read repair, CRDT state exchange.

## Where It Shows Up in Interviews

- Replica repair in Dynamo-style KV store designs; "how does Cassandra repair work?"
- Content-addressed storage, file-sync (Dropbox-style block dedup), blockchain inclusion proofs.

## Trade-offs & Failure Modes

- Tree maintenance cost on write-heavy ranges; snapshot consistency while hashing a live dataset.
- Hash granularity trade-off: big leaves = cheap tree, coarse diffs; small leaves = the reverse.

## Interview Follow-up Questions

- 5-8 pushes: leaf granularity choice, repairing while writes continue, Merkle vs version vectors, proving a record is in a log.

## Resources

- Dynamo paper §4.7, Cassandra repair docs, "Git internals" chapter of Pro Git, Certificate Transparency RFC overview, Ethereum MPT explainer.
