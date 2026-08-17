---
title: "Storage Engine"
description: "Cassandra's LSM write path, the read path that avoids opening every SSTable, compaction strategies, and the tombstone trap."
order: 2
status: complete
chapterType: concept
difficulty: advanced
tags: [cassandra, lsm-tree, sstables, compaction, tombstones]
companies: [Netflix, Apple, Uber, Spotify, Meta]
---

## What & Why

The single best reason to study Cassandra's storage engine is that **it is not really Cassandra's** — it is the log-structured merge-tree (LSM), and the same design powers RocksDB, LevelDB, HBase, ScyllaDB, and the state stores behind stream processors. Learn it once and you can answer "how does RocksDB work?", "why is this write-optimized?", and "why did our deletes make the database slower?" in any interview, for any of these systems. It is one of the highest-leverage data-structure topics in system design, the direct counterpart to the [B-trees vs LSM-trees](/courses/system-design-patterns/storage-engines/b-trees-vs-lsm-trees/) comparison.

The LSM tree also explains Cassandra's entire *personality*. Why is it sequential-write-fast? Because every write is an append. Why is it read-amplified? Because one row can be scattered across many immutable files. Why is it delete-hostile? Because you cannot mutate an immutable file, so a delete is itself a write. Every quirk of operating Cassandra traces back to this one structure.

## How It Works

### The write path

A write never seeks to update data in place. It does two things:

1. **Append to the commit log** — a sequential, fsync-controlled durability journal on disk. This is the crash-recovery guarantee.
2. **Insert into the memtable** — a sorted, in-memory structure (per table) keyed by partition and clustering columns.

The write is acknowledged as soon as both are done. Because both are sequential (append to log) or in-memory (memtable), throughput is enormous and independent of how much data already exists.

When a memtable fills (size or time threshold), it is **flushed** to disk as an **SSTable** (Sorted String Table): an immutable, sorted file. Once flushed, the corresponding commit-log segment can be recycled. SSTables are never modified after creation — updates and deletes become *new* entries in *later* SSTables.

```mermaid
flowchart TB
  W[Write] --> CL[(Commit Log<br/>sequential append)]
  W --> MT[Memtable<br/>sorted, in-memory]
  MT -->|flush when full| S1[SSTable 1<br/>immutable]
  MT -->|flush| S2[SSTable 2<br/>immutable]
  MT -->|flush| S3[SSTable 3<br/>immutable]
  S1 & S2 & S3 -->|compaction| SM[Merged SSTable]
```

> **Deep dive:** The commit log is why an acknowledged write survives a crash even before the memtable is flushed. On restart, Cassandra replays un-flushed commit-log segments back into memtables. The `commitlog_sync` setting (`periodic` vs `batch`) trades a small durability window for throughput — `periodic` (default, ~10 s window) fsyncs in the background; `batch` fsyncs before acking each write.

### The read path

Because a single row's history can live in the memtable *and* several SSTables, a read must merge all of them and keep the newest cell for each column. Done naively this means opening every SSTable — catastrophic. A stack of structures exists to avoid exactly that:

| Structure | What it saves |
|---|---|
| **Memtable check** | Serves the newest data with zero disk I/O |
| **Bloom filter** (per SSTable) | Probabilistic "is this partition *definitely not* here?" — skips SSTables that can't contain the key. Tunable false-positive rate; never false negatives. |
| **Partition key cache** | Caches the on-disk index position for hot keys, skipping the index lookup |
| **Partition index + summary** | Maps partition key → byte offset in the SSTable; the summary is a sampled, in-memory subset of the index |
| **Row cache** (optional) | Caches full rows in memory; only for read-heavy, non-churning partitions |

So a read that "hits three SSTables" typically opens far fewer: bloom filters eliminate the SSTables that can't hold the key, the key cache or index jumps straight to the byte offset, and only the surviving SSTables plus the memtable are merged. This is **read amplification**, and keeping it low is what compaction is for.

### Compaction strategies

Compaction merges SSTables, discards overwritten cells, and evicts expired tombstones — trading background I/O for lower read amplification. Choosing the strategy is a real interview question:

| Strategy | Optimizes | Cost | Use for |
|---|---|---|---|
| **STCS** (Size-Tiered) | Write throughput | High read amplification, high space amplification (needs ~50% free disk in the worst case) | Write-heavy, few reads; the general default |
| **LCS** (Leveled) | Read latency, bounded overlap (a key lives in ≤1 SSTable per level, so reads touch few files) | Much higher write amplification (constant re-leveling) | Read-heavy, update-heavy tables |
| **TWCS** (Time-Window) | Time-series with TTL | Assumes append-only, time-ordered data; dropping a whole expired window is cheap | Metrics, events, logs with a TTL |

> **Interview tip:** "Append-only metrics with a TTL" almost always wants **TWCS**. It groups SSTables by time window and drops an entire expired window as one file delete — no tombstone scanning, no compaction churn. Saying "TWCS" here signals you've actually run time-series on Cassandra.

### Deletes, tombstones, and gc_grace

You cannot erase a cell from an immutable SSTable, so a delete writes a **tombstone** — a marker with a timestamp saying "this is deleted as of now." On read, a tombstone with a higher timestamp masks any older live value. The tombstone must survive long enough to propagate to every replica; otherwise a replica that missed the delete would resurrect the old value during repair.

That survival window is **`gc_grace_seconds`** (default 864000 = 10 days). A tombstone is only physically removed by compaction *after* gc_grace has passed. The operational contract: **you must run `nodetool repair` on every table at least once per `gc_grace_seconds`.** Skip it and deleted data comes back — the infamous **zombie resurrection**.

```mermaid
sequenceDiagram
  participant C as Client
  participant R1 as Replica 1 (got delete)
  participant R2 as Replica 2 (missed delete)
  C->>R1: DELETE row (tombstone written)
  Note over R1: tombstone purged after gc_grace
  Note over R2: still holds live row
  R2->>R1: repair AFTER gc_grace
  Note over R1,R2: tombstone gone, R2's live row wins → zombie
```

## Variations & Alternatives

- **LSM vs B-tree** is the framing to master: B-trees (Postgres, InnoDB) optimize reads and update in place, paying with random writes and write amplification from page splits; LSM optimizes writes with sequential appends, paying with read and space amplification. It is a three-way trade-off between read, write, and space amplification — you pick two. See [B-trees vs LSM-trees](/courses/system-design-patterns/storage-engines/b-trees-vs-lsm-trees/).
- **RocksDB / LevelDB** default to leveled compaction, which is why they're read-friendlier out of the box; Cassandra defaults to size-tiered for write throughput.
- **ScyllaDB** adds incremental compaction to cap the space amplification of STCS, addressing the "need 50% free disk" problem.

## Where It Shows Up in Interviews

- "**Why is Cassandra fast for writes?**" — the full commit-log-append plus in-memory-memtable answer, ending with "every write is sequential I/O, independent of dataset size." Not "because it's NoSQL."
- "**How does RocksDB / LevelDB / an embedded KV store work?**" — the same LSM answer, transferable verbatim.
- "**Why did deleting a bunch of rows make our reads slower?**" — tombstone scans, the queue anti-pattern below.
- **Compaction strategy selection** for a given workload — the TWCS-for-time-series reflex.

## Trade-offs & Failure Modes

> **Pitfall — the queue-in-Cassandra anti-pattern:** modeling a work queue as a partition you constantly insert-then-delete from creates a partition full of tombstones. A range read over it (`SELECT ... LIMIT 100`) must scan *past* every tombstone to find live rows; Cassandra warns at `tombstone_warn_threshold` (1000) and aborts the query at `tombstone_failure_threshold` (100000). The query gets slower the more you delete — the exact opposite of intuition. Never build a queue on Cassandra.

- **Read amplification balloons when compaction lags.** If writes outrun compaction, SSTable count climbs, bloom-filter misses rise, and reads touch more files. Watch pending compactions.
- **Compaction competes with live traffic** for disk and CPU; a poorly throttled compaction can spike p99 latency. This is why `compaction_throughput_mb_per_sec` exists.
- **Wide partitions** inflate everything: the partition index, repair Merkle-tree granularity, and the memory needed to compact a single partition. Keep partitions bounded (covered in the data-modeling chapter).
- **Space amplification under STCS** can require up to ~50% free disk to compact the largest tier — an operational surprise if you run disks near full.

## Interview Follow-up Questions

**Trace a read that hits three SSTables — what structures avoid opening all of them?**
The coordinator first checks the memtable (newest data). For each SSTable, the bloom filter answers "definitely not here" and eliminates the ones that can't contain the key. For the survivors, the partition key cache or the partition index/summary jumps directly to the byte offset — no full scan. Only the surviving SSTables plus the memtable are merged by cell timestamp. So "three SSTables" on disk usually means merging one or two, not opening three.

**Why can a heavy-delete workload get slower after deleting data?**
Deletes are tombstones, not erasures. They persist for `gc_grace_seconds` and accumulate in the same partition. Range reads must scan over tombstones to find live rows, so read latency rises with delete volume until compaction eventually purges them post-gc_grace. This is the queue anti-pattern.

**Which compaction strategy for an append-only metrics table with TTLs, and why?**
TWCS. Data is time-ordered and append-only, and TTLs expire whole time windows at once. TWCS buckets SSTables by time window so an expired window is dropped as a single file deletion — no tombstone scanning, minimal compaction overhead. STCS would repeatedly re-compact old data; LCS would waste write amplification on data that's never updated.

**What is gc_grace_seconds and what breaks if you set it to zero?**
It's how long a tombstone lives before compaction can purge it, sized to guarantee the delete reaches every replica. Set it to zero and a replica that was down during the delete never learns about it; a later repair sees that replica's live row as "newer" and resurrects the deleted data cluster-wide.

**Bloom filters can be wrong — how does that affect correctness vs performance?**
Bloom filters have false positives but never false negatives. A false positive means Cassandra reads an SSTable that turns out not to contain the key — wasted I/O, a performance cost only. It can never cause a missed read, so correctness is untouched. You tune the false-positive rate to trade memory for fewer wasted reads.

**How does the memtable stay sorted and why does that matter?**
The memtable is an ordered structure (a concurrent skip-list-like map) keyed by partition then clustering columns, so a flush produces an already-sorted SSTable with no sort step, and range scans within a partition are sequential reads. The sort order is exactly the on-disk clustering order — which is why clustering columns define both in-memory and on-disk ordering.

## Resources

- **[The Log-Structured Merge-Tree — O'Neil et al. (1996)](https://www.cs.umb.edu/~poneil/lsmtree.pdf)** — the original paper; skim for the read/write amplification intuition.
- **[Apache Cassandra: Storage Engine docs](https://cassandra.apache.org/doc/latest/cassandra/architecture/storage-engine.html)** — authoritative on commit log, memtables, SSTables, and the read path.
- **[DataStax: How compaction works & choosing a strategy](https://docs.datastax.com/en/cassandra-oss/3.x/cassandra/dml/dmlHowDataMaintain.html)** — the practical STCS/LCS/TWCS decision guide.
- **[Designing Data-Intensive Applications, Ch. 3 (Kleppmann)](https://dataintensive.net/)** — the definitive LSM-vs-B-tree treatment; the single best read on amplification trade-offs.
- **[ScyllaDB: Compaction strategies deep dive](https://www.scylladb.com/2018/01/17/compaction-series-space-amplification/)** — clear posts on space amplification and why incremental compaction exists.
- **[The Last Pickle: Understanding Deletes & Tombstones](https://thelastpickle.com/blog/2016/07/27/about-deletes-and-tombstones.html)** — the canonical explainer on tombstones, gc_grace, and zombies.
