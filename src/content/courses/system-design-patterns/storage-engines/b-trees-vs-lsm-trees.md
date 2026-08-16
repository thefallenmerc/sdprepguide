---
title: "B-Trees vs LSM-Trees"
description: "The storage-engine fork in the road: page-oriented B-trees vs log-structured merge trees, compaction strategies, and the read/write/space amplification triangle with worked numbers."
order: 1
status: complete
chapterType: pattern
difficulty: advanced
tags: [b-tree, lsm-tree, storage-engines, write-amplification, compaction, rocksdb, bloom-filters]
companies: [Meta, Google, Uber, Netflix, ScyllaDB, Stripe]
---

## What & Why

Every database you will ever name in an interview sits on one of two storage-engine lineages. **B-trees** (PostgreSQL, MySQL/InnoDB, Oracle, SQL Server, LMDB) keep data in fixed-size pages and update it **in place**. **LSM-trees** (RocksDB, LevelDB, Cassandra, ScyllaDB, HBase, Badger) never overwrite anything — they buffer writes in memory, flush sorted immutable files, and **merge in the background**.

The choice matters because it fixes the engine's position in the **amplification triangle**:

- **Write amplification (WA)** — bytes physically written to disk per byte of logical write.
- **Read amplification (RA)** — number of distinct structures/pages consulted per logical read.
- **Space amplification (SA)** — bytes on disk per byte of live data.

No engine wins all three; the design picks which two to favor. B-trees favor reads and space at the cost of random write I/O; LSM-trees favor sequential write throughput at the cost of read and (transiently) space amplification.

The interview frame is always workload fit: given a write-heavy ingest pipeline, a point-read OLTP service, or a scan-heavy analytics store, justify the engine — and name the operational pain you just signed up for. This chapter gives you the mechanics and the numbers to do that credibly.

## How It Works

### B-tree mechanics: pages, splits, write-in-place

A B-tree (in practice a B+tree) is a balanced tree of **fixed-size pages** — 8 KB in Postgres, 16 KB in InnoDB. Internal pages hold separator keys and child pointers; leaf pages hold the actual keys and values (or row pointers), chained left-to-right so range scans are a linked-list walk. Branching factors of several hundred keep the tree shallow: a 4-level B-tree with a branching factor of 500 addresses 500⁴ ≈ 62 billion keys, so a point read is 3-4 page fetches — and the top levels are almost always cached in the buffer pool, so it's typically **one disk I/O**.

Writes find the target leaf and modify it **in place** in the buffer pool. When a leaf is full it **splits** into two half-full pages and the parent gains a separator key; splits can cascade to the root. Because the page must be internally consistent on disk, every engine pairs the B-tree with a [write-ahead log](/courses/system-design-patterns/storage-engines/write-ahead-log/): log the change, fsync, then flush the dirty page lazily. The key consequence: however sequential your inserts *look*, sustained updates eventually become **random page writes** scattered across the file.

### LSM mechanics: memtable → SSTables → compaction

```mermaid
flowchart LR
  W[Write] --> WAL[WAL append]
  WAL --> MT[Memtable<br/>sorted, in-memory]
  MT -- full: flush --> L0[L0 SSTables<br/>overlapping]
  L0 -- compaction --> L1[L1 sorted run]
  L1 -- compaction --> L2[L2 sorted run<br/>~10x larger]
  R[Read] --> MT
  R -.bloom filter check per SSTable.-> L0
  R -.-> L1
  R -.-> L2
```

An LSM-tree write appends to a WAL (crash safety) and inserts into a **memtable** — a sorted in-memory structure, usually a skip list. When the memtable hits a threshold (say 64 MB) it becomes immutable and is flushed to disk as a **Sorted String Table (SSTable)**: an immutable file of sorted key-value pairs with a sparse index and a [bloom filter](/courses/system-design-patterns/probabilistic-structures/bloom-filters/). All disk writes are **sequential** — that is the entire point.

Reads check the memtable, then SSTables newest-to-oldest. Deletes write **tombstones** — markers that shadow older versions until compaction physically drops them.

Left alone, SSTables pile up and reads degrade, so **compaction** continuously merge-sorts SSTables, drops shadowed versions and expired tombstones, and rewrites the result. Compaction is what converts "append-only" into "sorted and queryable" — and it is where all the operational pain lives.

> **Deep dive:** The bloom filter is what makes LSM point reads viable. Each SSTable carries a filter (~10 bits/key for ~1% false positives). A read on a key absent from an SSTable skips it with no I/O 99% of the time — without filters, a point read on a miss would pay one I/O per candidate SSTable across every level.

### The amplification triangle, with worked numbers

**B-tree write amp:** updating one 100-byte row dirties an 8 KB page, plus a WAL record (with a full-page image after checkpoints — see the [WAL chapter](/courses/system-design-patterns/storage-engines/write-ahead-log/)). Worst case that's ~16 KB written for 100 logical bytes: **WA ≈ 160**. In practice buffer-pool absorption of repeated updates to hot pages brings it well down, but it stays significant and — worse — **random**.

**LSM write amp:** each byte is written once to the WAL, once at flush, then rewritten once per compaction into each level it descends through. With leveled compaction, a fanout of 10, and 6 levels, moving into each level costs ~fanout rewrites: WA ≈ 1 + 1 + 10×5 ≈ **50** — but every one of those bytes is written **sequentially**, at 10-100× the effective throughput of random I/O on SSDs, and sequential writes are also far kinder to SSD flash-translation-layer erase cycles.

**Read amp:** B-tree point read ≈ 1 cached-tree descent ≈ 1 I/O. LSM point read = memtable + all L0 files + one file per deeper level; with 4 L0 files and 5 levels that is ~9 candidate structures, cut to ~1-2 real I/Os by bloom filters. Range scans are worse for LSM: filters don't help ranges, so a scan must merge iterators across every level.

**Space amp:** a B-tree averages ~67% page fill after splits ⇒ SA ≈ 1.5, stable. Leveled LSM achieves SA ≈ 1.1 (only ~10% of data sits above the bottom level), but size-tiered LSM can transiently hit **SA ≈ 2** during large compactions because inputs and outputs coexist on disk.

| Metric | B-tree | LSM (leveled) | LSM (tiered) |
|---|---|---|---|
| Write amplification | High (page-granularity, **random**) | Moderate-high (~30-50, sequential) | Low (~5-15, sequential) |
| Point-read amplification | ~1 | Low (bloom-filter assisted) | Higher (more overlapping runs) |
| Range-scan cost | Excellent (linked leaves) | Moderate (merge across levels) | Poor (merge across many runs) |
| Space amplification | ~1.3-1.5 steady | ~1.1 | Up to ~2 transient |
| Write throughput ceiling | Random-I/O bound | High | Highest |

### Workload fit

| Workload | Pick | Why |
|---|---|---|
| Write-heavy ingest (metrics, events, IoT) | LSM (tiered → leveled) | Sequential writes; ingest rate ≫ read rate |
| Point-read OLTP (payments, user profiles) | B-tree | 1-I/O reads, predictable latency, mature MVCC |
| Scan-heavy / range queries | B-tree (or leveled LSM) | Linked leaves beat multi-level merges |
| Read-mostly with strict tail latency | B-tree | No compaction interference in p99 |
| Embedded, space-constrained, flash-friendly | LSM (RocksDB) | Sequential writes extend SSD life; tunable |

**Real engines mapped:** Postgres (heap + B-tree indexes — see the [Postgres internals deep dive](/courses/tech-deep-dives/postgresql/postgres-internals/)) and InnoDB (clustered B+tree) anchor the B-tree side. RocksDB (embedded, leveled by default), Cassandra/ScyllaDB (size-tiered by default, leveled optional), HBase, and LevelDB anchor the LSM side. Notably, Meta migrated MySQL's storage engine to MyRocks (RocksDB under MySQL) for its user database, cutting storage roughly in half versus InnoDB — space amp, not write speed, was the headline motive.

## Variations & Alternatives

### Compaction strategies: leveled vs tiered

| | Leveled (RocksDB default) | Size-tiered (Cassandra default) | FIFO |
|---|---|---|---|
| Structure | One sorted run per level, each ~10× bigger | Merge similar-sized runs when N accumulate | Drop oldest files, never merge |
| Write amp | High (~fanout per level) | Low | ~1 |
| Read amp | Low (≤1 file per level) | High (many overlapping runs) | High |
| Space amp | ~1.1 | Up to 2× transient | ~1 |
| Best for | Read-heavy, space-sensitive | Write-heavy ingest | TTL'd data (caches, logs) |

Cassandra also offers time-window compaction (TWCS) for [time-series data](/courses/system-design-patterns/storage-engines/time-series-storage/): SSTables bucketed by time window, so expired windows are deleted whole — near-zero compaction cost for append-mostly, TTL'd telemetry.

### B-tree refinements

- **Copy-on-write B-trees** (LMDB, btrfs): never overwrite pages; write a new version and flip the root pointer atomically. Crash-safe without a WAL, great read concurrency, but write-amplifies whole root-to-leaf paths.
- **Bε-trees / fractal trees** (TokuDB, PerconaFT): buffer pending messages inside internal nodes and push them down in batches — B-tree reads with LSM-ish write costs, at the price of implementation complexity.

### Hybrid and modern takes

- **WiscKey / key-value separation** (RocksDB BlobDB, Badger): store large values in a separate value log and keep only keys+pointers in the LSM — compaction rewrites tiny entries, slashing write amp for big values, but range scans lose locality and the value log needs its own garbage collection.
- **LSM over object storage** (modern data lakehouse metadata, disaggregated engines like Neon's page server): immutable SSTables map naturally onto S3; compaction becomes a distributed batch job.

## Where It Shows Up in Interviews

- **Direct mechanism probes:** "Why is Cassandra fast for writes?" — you must say *memtable + sequential SSTable flush + no read-before-write*, not just "it's optimized for writes." "Why did RocksDB win embedded storage?" — tunable compaction, sequential-write SSD friendliness, small space footprint.
- **Engine selection in HLD:** choosing storage for a metrics pipeline, message inbox, or event-ingest system. Saying "Cassandra, because LSM-trees turn random writes into sequential I/O, and I'll take the read-amplification tax because reads are recent-time-window queries" is a staff-level answer.
- **The distributed KV-store design** leans directly on this chapter: the write path of [Design a Distributed Key-Value Store](/courses/system-design/foundational-problems/design-a-distributed-key-value-store/) *is* the LSM write path (commit log → memtable → SSTable), so master the single-node story before layering partitioning and replication on top.
- **Follow-up chains:** interviewers escalate into bloom filters, tombstone problems, compaction stalls, and "when would a B-tree decisively win?" — the follow-ups section below covers each.

> **Interview tip:** Volunteer the amplification triangle by name and put rough numbers on it ("leveled LSM write amp is ~30-50 but sequential; a B-tree page write is ~80× the row size and random"). Quantified trade-offs are what separate senior answers from a memorized "LSM = fast writes."

## Trade-offs & Failure Modes

**LSM operational pain — compaction is a background debt collector:**

- **Write stalls:** if memtables fill faster than flushes, or L0 accumulates beyond a threshold, the engine throttles and then **stops** foreground writes (RocksDB's stall/stop triggers). Symptom: p99 write latency spikes from microseconds to seconds while throughput graphs look "fine" on average.
- **Compaction backlog:** a burst of writes creates a merge debt that consumes disk bandwidth for hours; reads degrade the whole time because more overlapping runs exist. Compaction I/O also competes with foreground reads for the same disks.
- **Tombstone accumulation:** deletes are writes. Queue-like workloads (write, read, delete) build tombstone ranges that scans must step over; Cassandra aborts queries past `tombstone_failure_threshold`. Tombstones can only be purged after `gc_grace_seconds` and only when compaction happens to merge all shadowed versions.
- **Space spikes:** big compactions temporarily double the space of participating runs — you must run with disk headroom or compaction itself fails, which is a death spiral.

**B-tree pain:**

- **Random write I/O** bounds sustained update throughput; on spinning disks this was catastrophic, on SSDs it still costs IOPS and flash endurance.
- **Page splits and fragmentation:** near-sequential keys (UUIDs are the villain; time-ordered IDs help) cause split storms; deletes leave half-empty pages that only `VACUUM`/`OPTIMIZE`/rebuilds reclaim.
- **Checkpoint/full-page-image bursts** create periodic latency cliffs — covered in depth in the [WAL chapter](/courses/system-design-patterns/storage-engines/write-ahead-log/).

> **Pitfall:** Don't claim "LSM reads are slow" unqualified. With bloom filters and a warm block cache, RocksDB point reads are competitive with B-trees; the real, unavoidable LSM read costs are **range scans** (filters can't help) and **read tail latency during compaction**. Precision here is the difference between a pass and a strong-pass.

## Interview Follow-up Questions

**Q: Walk me through the cost of a point-read miss in an LSM-tree.**
A: Check memtable, then every L0 file, then one file per level; each SSTable's bloom filter answers "definitely absent" with no I/O ~99% of the time, so a miss costs ~N filter probes (in-memory) plus roughly `N × false-positive-rate` actual I/Os. Without filters it would be one index+block read per candidate SSTable — this is why misses, not hits, motivated bloom filters.

**Q: Why one bloom filter per SSTable instead of one global filter?**
A: SSTables are immutable, so per-file filters are built once at flush/compaction and never updated — a global filter would need to support deletes (standard blooms can't) and be rebuilt as files churn. Per-file filters also die with their file at compaction, keeping memory proportional to live data.

**Q: When does a B-tree decisively beat an LSM-tree?**
A: Read-mostly workloads with strict p99 targets and lots of range scans: the B-tree gives ~1-I/O point reads, linked-leaf scans, and — critically — no background compaction stealing I/O from foreground reads. Transactional engines with mature MVCC (Postgres, InnoDB) are B-tree-based for this reason.

**Q: Leveled vs tiered compaction — how do you choose?**
A: Tiered minimizes write amp (merge only similar-sized runs) so it wins for pure ingest; leveled minimizes read and space amp (one run per level, SA ≈ 1.1) so it wins for read-heavy or space-constrained deployments. A common pattern is tiered for upper levels and leveled at the bottom — RocksDB's default is effectively this hybrid.

**Q: Why are deletes expensive in LSM-trees?**
A: A delete can't remove anything — older versions may live in lower levels — so it writes a tombstone that every read must observe and every scan must skip until compaction merges the tombstone with *all* shadowed versions and its grace period expires. Queue-like access patterns are the classic anti-pattern: scans crawl over miles of tombstones (the Cassandra "queue anti-pattern").

**Q: Your RocksDB p99 write latency spikes every few minutes. Diagnose it.**
A: Almost certainly write stalls: memtable flush or L0→L1 compaction can't keep pace, so RocksDB hits its slowdown/stop triggers. Confirm via stall counters, then fix by increasing flush/compaction parallelism, raising L0 trigger thresholds, rate-limiting compaction I/O, or moving WAL and SSTs to separate disks; if ingest is fundamentally beyond disk bandwidth, shard.

**Q: Why did Meta move its MySQL fleet to MyRocks if InnoDB reads are faster?**
A: Space and write amplification, not read speed: MyRocks roughly halved storage footprint (leveled LSM SA ≈ 1.1 vs InnoDB's fragmented B-tree pages plus compression working better on SSTables) and cut SSD write wear. At fleet scale, halving the number of database servers dominates a modest read-CPU penalty.

**Q: How would sorted, monotonically increasing keys (like timestamps) change your engine choice?**
A: They're the best case for both, but especially interesting for B-trees: appends hit only the rightmost leaf, so writes become effectively sequential and split behavior is predictable (engines optimize rightmost splits to ~100% fill). For LSM, time-ordered keys make SSTables non-overlapping in key ranges, so compaction approaches zero work — this is exactly what time-window compaction exploits.

## Resources

- [Designing Data-Intensive Applications, ch. 3 (Kleppmann)](https://dataintensive.net/) — the canonical treatment of B-trees vs LSM-trees; internalize its framing and you can survive any storage-engine interview.
- [RocksDB wiki: Compaction](https://github.com/facebook/rocksdb/wiki/Compaction) — the practitioner's reference for leveled vs universal (tiered) compaction and stall conditions, straight from the engine most interviewers name.
- [The Log-Structured Merge-Tree paper (O'Neil et al., 1996)](https://www.cs.umb.edu/~poneil/lsmtree.pdf) — skim sections 1-3 to see the original cost model; the amplification arithmetic in interviews descends directly from it.
- [ScyllaDB: Compaction strategies series](https://www.scylladb.com/2018/01/17/compaction-series-space-amplification/) — worked space/write-amp numbers for size-tiered vs leveled compaction with real graphs; the best free source of concrete amplification figures.
- [Mark Callaghan, "Read, write & space amplification"](https://smalldatum.blogspot.com/2015/11/read-write-space-amplification-pick-2.html) — the "pick 2 of 3" framing from the engineer behind MyRocks; short and quotable in interviews.
- [MyRocks: migrating Meta's user database (Meta engineering)](https://engineering.fb.com/2017/09/25/core-infra/migrating-a-database-from-innodb-to-myrocks/) — the definitive real-world case study for "when does LSM beat B-tree at scale and why."
- [B-tree visualization (USF)](https://www.cs.usfca.edu/~galles/visualization/BTree.html) — interactive split/merge animation; five minutes here makes page-split questions trivial.
- [WiscKey paper (FAST '16)](https://www.usenix.org/system/files/conference/fast16/fast16-papers-lu.pdf) — key-value separation; read the intro to have one "modern LSM refinement" ready when interviewers push past the basics.
