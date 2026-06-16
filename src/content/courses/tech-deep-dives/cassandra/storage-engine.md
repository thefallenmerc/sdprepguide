---
title: "Storage Engine"
description: "Commit log, memtables, SSTables, and compaction strategies — the LSM-tree write path that makes Cassandra ingest-fast."
order: 2
status: stub
chapterType: concept
difficulty: advanced
tags: [cassandra, lsm-tree, sstables, compaction]
---

## What & Why

- The LSM tree is a transferable interview asset: the same design powers RocksDB, LevelDB, HBase, and Kafka-adjacent stores.
- Explains Cassandra's personality: sequential-write-fast, read-amplified, delete-hostile.

## How It Works

- Write path: commit log append → memtable insert → flush to immutable SSTable; why every write is sequential I/O.
- Read path: memtable + multiple SSTables merged, bloom filters, partition index/summary, key cache — each structure cutting one cost.
- Compaction strategies: STCS (write-heavy default), LCS (read-optimized, bounded overlap), TWCS (time-series); what each optimizes and costs.
- Deletes as tombstones: gc_grace_seconds, why deleted data must linger, and zombie resurrection if repair is skipped.

## Variations & Alternatives

- LSM vs B-tree engines: write vs read amplification, space amplification triangle.
- RocksDB-style leveled defaults elsewhere; ScyllaDB's incremental compaction.

## Where It Shows Up in Interviews

- "Why is Cassandra fast for writes?" — the full commit-log/memtable answer, not "it's NoSQL."
- LSM knowledge doubles as the answer to "how does RocksDB/LevelDB work?"

## Trade-offs & Failure Modes

- Read amplification when compaction lags; compaction I/O competing with live traffic.
- Tombstone scans killing queries (the queue-in-Cassandra anti-pattern).
- Wide partitions inflating index and repair costs.

## Interview Follow-up Questions

- Trace a read that hits three SSTables — what structures avoid opening all of them?
- Why can a heavy-delete workload get slower after deleting data?
- Which compaction strategy for an append-only metrics table with TTLs, and why?

## Resources

- Curated links: Cassandra storage-engine docs, LSM-tree paper summaries, DataStax compaction-strategy guides, ScyllaDB compaction posts.
