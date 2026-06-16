---
title: "B-Trees vs LSM-Trees"
description: "The two dominant storage engine designs: page-oriented B-trees vs log-structured merge trees, and the amplification triangle."
order: 1
status: stub
chapterType: pattern
difficulty: advanced
tags: [b-tree, lsm-tree, storage-engines, write-amplification, rocksdb]
companies: [Meta, PostgreSQL, RocksDB, ScyllaDB]
---

## What & Why

- Why engine choice matters: read/write/space amplification determine what workloads a database is good at
- B-trees (Postgres, MySQL/InnoDB) as the in-place, page-oriented lineage; LSM-trees (RocksDB, Cassandra, LevelDB) as the append-and-merge lineage
- The interview frame: given a workload (write-heavy ingest vs point-read OLTP), justify the engine

## How It Works

- B-tree mechanics: fixed-size pages, splits, the buffer pool, and why every write eventually becomes a random page write (plus WAL for crash safety)
- LSM mechanics: memtable → immutable flush to sorted SSTables → background compaction; reads consult memtable, bloom filters, then levels
- The amplification triangle: quantify write amp, read amp, and space amp for each design

## Variations & Alternatives

- Compaction strategies: leveled vs size-tiered vs FIFO — latency vs space trade-offs per strategy
- B-tree refinements: copy-on-write B-trees (LMDB), Bε-trees (fractal trees) buffering writes in internal nodes
- Hybrid and modern takes: WiscKey key-value separation, partitioned indexes over object storage

## Where It Shows Up in Interviews

- "Why is Cassandra fast for writes?" / "why did RocksDB win embedded storage?" — direct mechanism questions
- Choosing a store for time-series ingest, message storage, or a metrics pipeline
- Follow-up chains into bloom filters, compaction stalls, and tombstones

## Trade-offs & Failure Modes

- LSM pain: compaction backlog stalls, tombstone accumulation, read amp on levels without bloom-filter hits
- B-tree pain: random write I/O, page splits under sequential-ish keys, fragmentation
- Space amp during compaction spikes; write stalls when memtables outpace flushes

## Interview Follow-up Questions

- 6-8 pushes: explain a read path miss cost in LSM, why bloom filters per SSTable, when a B-tree beats LSM decisively
- Each with a 1-3 sentence model answer

## Resources

- DDIA chapter 3, the RocksDB tuning wiki's compaction pages, the original LSM-tree paper (skim)
- "The Log-Structured Merge-Tree" explainers from ScyllaDB and a B-tree internals visualization
