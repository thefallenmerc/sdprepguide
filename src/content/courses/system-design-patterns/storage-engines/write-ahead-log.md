---
title: "Write-Ahead Log"
description: "Durability's workhorse: log-before-data and fsync semantics, group commit math, ARIES-style recovery, WAL as the replication feed, and the tuning knobs that trade durability for latency."
order: 2
status: complete
chapterType: pattern
difficulty: intermediate
tags: [wal, durability, crash-recovery, fsync, group-commit, replication, aries]
companies: [PostgreSQL, Amazon, Confluent, Stripe, Uber]
---

## What & Why

The write-ahead log is the single mechanism behind an answer every interviewer eventually wants: *"how does your database not lose data when the power dies?"*

**The WAL contract:** before any change touches a data page, append a record describing that change to a sequential log and force it to stable storage (`fsync`). Only then acknowledge the commit. Data pages themselves can be flushed lazily, minutes later, in any order — because if the machine crashes, recovery **replays the log** and reconstructs every acknowledged change.

Why this is fast rather than a tax: the log turns durability into **sequential appends**. Flushing every dirty page at commit would mean random 8-16 KB page writes scattered across the file; appending a ~100-byte log record to the tail of one file is the cheapest durable write a disk can do. This "log first, sequential always" insight is the same one that powers [LSM-trees](/courses/system-design-patterns/storage-engines/b-trees-vs-lsm-trees/) and Kafka — the WAL is arguably the most reused idea in systems.

The WAL also has a second life: because it is a totally ordered record of every change, it doubles as the **replication feed** — physical standbys, logical replicas, and [CDC pipelines](/courses/system-design-patterns/messaging-and-eda/change-data-capture/) all just tail the log.

## How It Works

### The write path

```mermaid
sequenceDiagram
  participant C as Client
  participant B as Buffer pool (RAM)
  participant W as WAL (disk, sequential)
  participant D as Data files (disk, random)
  C->>B: UPDATE row (modify page in memory)
  B->>W: append WAL record (LSN 1042)
  Note over W: fsync — the only I/O<br/>on the commit path
  W-->>C: COMMIT acknowledged
  Note over B,D: minutes later…
  B->>D: background flush of dirty page<br/>(allowed only because pageLSN ≤ flushed WAL)
```

Every record gets a **log sequence number (LSN)** — its byte offset in the log, a monotonically increasing address that doubles as a logical clock. Each data page stores the LSN of the last record that modified it (`pageLSN`). The write-ahead invariant is enforced mechanically: *a dirty page may be flushed only after WAL up through its pageLSN is durable.*

The commit path is therefore: modify pages in memory → append log records → **one fsync of the log tail** → acknowledge. Note what is *not* on the path: no data-file I/O at all.

### fsync semantics — and drives that lie

`write()` puts bytes in the OS page cache; only `fsync()` (or `fdatasync`/`O_DSYNC`) forces them to the device. Two subtleties interviewers love:

- **Volatile drive caches:** consumer drives ack writes from on-board RAM; a power cut loses them unless the drive honors flush/FUA commands. Enterprise setups use power-loss-protected caches or disable the volatile cache.
- **fsyncgate:** on some Linux kernels, a *failed* fsync could clear the error flag, so a retry "succeeded" while data was lost. Postgres 12+ now panics on fsync failure rather than retrying — a great example of "durability is only as strong as your weakest assumption."

### Group commit: the batching math

fsync dominates commit latency — call it 1 ms on a decent SSD (much worse on HDDs, better on NVMe). Naively that caps a single log at ~1,000 commits/sec:

- **No batching:** 1 commit per fsync → 1,000 txn/s, each with ~1 ms commit latency.
- **Group commit:** while one fsync is in flight, other committing transactions queue; the next fsync flushes *all* of their records in one call. If 50 transactions arrive per millisecond, one fsync durably commits 50 of them → **50,000 txn/s through the same 1,000-fsync/s device**, with worst-case added latency of one fsync interval (~1 ms).

Throughput scales with concurrency at nearly constant latency — the reason a single Postgres or MySQL node can push tens of thousands of durable commits per second through one log file. Every serious engine does this (Postgres automatically, plus optional `commit_delay` to widen batches; MySQL binlog group commit; Kafka batches producer records identically).

> **Deep dive:** Group commit is the same batching amortization you should reach for anywhere in system design: batch expensive fixed-cost operations (fsync, network round trip, lock acquisition) across concurrent requests. Naming "this is group commit applied to X" is a strong signal in HLD rounds.

### Checkpointing and recovery (ARIES intuition)

If the log grew forever, recovery would replay history from the beginning. A **checkpoint** bounds this: periodically flush dirty pages to the data files and record "everything before LSN X is on disk" — then log before X can be recycled and recovery starts near X.

Crash recovery, in the ARIES shape (Postgres/InnoDB implement variations of this):

1. **Analysis** — scan forward from the last checkpoint to learn which transactions were in flight and which pages might be dirty.
2. **Redo** — replay *all* logged changes since the checkpoint, using `pageLSN` to skip pages already containing an update (idempotent replay). This repeats history exactly, including changes of uncommitted transactions.
3. **Undo** — roll back transactions that never committed, using undo information in the log; undo actions are themselves logged (compensation records) so recovery survives crashes *during* recovery.

The tension: frequent checkpoints ⇒ fast recovery but constant page-flush I/O; rare checkpoints ⇒ cheap steady state but long recovery and big bursts. Engines spread checkpoint I/O over time (Postgres `checkpoint_completion_target`) to avoid latency cliffs.

### Torn writes and full-page images

A crash mid-way through writing an 8 KB page can leave a **torn page** — half old, half new — and a WAL record that says "change bytes 100-120 of this page" can't repair a page that is internally garbage. Postgres's fix: the *first* modification of each page after a checkpoint logs a **full-page image (FPI)** — the entire page — so redo can restore it wholesale. Cost: WAL volume spikes right after each checkpoint (a classic "why does my WAL throughput oscillate?" incident). InnoDB solves the same problem differently with its doublewrite buffer; SQLite's rollback-journal mode sidesteps it by copying pre-images.

### WAL as the replication feed

Since the log is a totally ordered description of every change, replication is just shipping it:

| | Physical (Postgres streaming) | Logical (Postgres logical decoding, MySQL row-based binlog) |
|---|---|---|
| Ships | Exact block-level page changes | Decoded row changes (INSERT/UPDATE/DELETE) |
| Replica must be | Same major version, same architecture — byte-identical | Anything: different version, different schema, Kafka, a cache |
| Cost | Cheapest; replica just applies redo | Decoding CPU; more bookkeeping (replication slots) |
| Use | HA standbys, read replicas | CDC, selective replication, zero-downtime upgrades |

This is exactly the mechanism behind [change data capture](/courses/system-design-patterns/messaging-and-eda/change-data-capture/) (Debezium tails the WAL/binlog) and behind replicated state machines generally.

### WAL beyond databases

- **Kafka IS a log:** a Kafka partition is a WAL promoted to being the whole database — ordered, append-only, replayable by consumers tracking offsets (their own "LSNs"). Jay Kreps's essay "The Log" makes this identity explicit.
- **Filesystem journals:** ext4/XFS/NTFS journal metadata changes before applying them — WAL for the filesystem itself. (Amusingly, your database's WAL often sits on a journaled filesystem: a log on a log.)
- **Raft/Paxos replicated logs:** [Raft](/courses/system-design-patterns/consensus-and-coordination/raft-in-depth/) is the WAL idea distributed — entries are durable and ordered *and replicated to a quorum* before being applied to the state machine. "Commit = durable in the log before applied to state" is the shared invariant.
- **Event sourcing** treats the log of domain events as the source of truth and derives state from it — [the same pattern at application level](/courses/system-design-patterns/messaging-and-eda/event-sourcing/).

## Variations & Alternatives

- **Durability knobs:** Postgres `synchronous_commit = off` acks before fsync — a crash loses the last few hundred milliseconds of *acknowledged* transactions but never corrupts the database (the log is still ordered; you just lose the tail). It's settable **per transaction**, so a payments write can be sync while an analytics event is async — a superb interview detail.
- **Undo/redo splits:** Postgres logs redo only (old row versions live in the heap via [MVCC](/courses/system-design-patterns/storage-engines/transaction-isolation-and-mvcc/)); InnoDB has a redo log plus undo tablespaces; SQLite offers rollback-journal (undo-only) vs WAL mode (redo-only) — same contract, different factoring.
- **Shadow paging / copy-on-write** (LMDB, older System R): write new page versions and atomically flip a root pointer — crash safety with no log at all, at the cost of write amplification and harder concurrency. This is the main *alternative* to WAL, and knowing it exists shows depth.
- **The log as the database:** LSM engines blur the line — the WAL, memtable flushes, and SSTables are all append-only structures; see the [B-tree vs LSM chapter](/courses/system-design-patterns/storage-engines/b-trees-vs-lsm-trees/).

## Where It Shows Up in Interviews

- **The direct question:** "How does a database survive power failure?" The expected walkthrough is precisely: WAL append → fsync → ack → lazy page flush → redo/undo replay from checkpoint. Bonus points for LSNs, pageLSN gating, and torn-page handling.
- **Designing anything durable in HLD:** a durable message queue, a distributed KV store's write path ([the KV-store chapter's](/courses/system-design/foundational-problems/design-a-distributed-key-value-store/) commit log is literally a WAL), an idempotent payment ledger. When asked "how do you make this durable?", *the* answer is: sequential log + fsync policy + replay on restart.
- **Justifying durability trade-offs:** "would you fsync every message?" invites the group-commit math and per-transaction `synchronous_commit` story.
- **Replication and CDC questions:** "how do read replicas stay in sync?" and "how would you stream DB changes to a cache/search index?" are both WAL-tailing answers.

> **Interview tip:** When you draw any stateful component in an HLD, annotate its write path "WAL + fsync-on-commit, group commit for throughput" unprompted. It's one sentence, and it preempts the durability probe entirely.

## Trade-offs & Failure Modes

| Knob | Setting | Durability window | Cost |
|---|---|---|---|
| `synchronous_commit` (PG) | `on` | Zero acknowledged-txn loss | fsync on every commit group |
| | `off` | Lose ≤ ~3× `wal_writer_delay` (~600 ms default) of acked txns | None — big throughput win |
| `commit_delay` (PG) | > 0 | Zero loss | Adds µs of latency to widen group-commit batches |
| `innodb_flush_log_at_trx_commit` | `1` | Zero loss | fsync per commit |
| | `2` | Lose on OS crash only (writes to page cache each commit) | Cheap |
| | `0` | Lose ≤ ~1 s on any crash | Cheapest |
| Kafka producer `acks` | `all` + `flush` semantics | Quorum-durable | Latency |
| Redis `appendfsync` | `always` / `everysec` / `no` | 0 / ≤1 s / OS-dependent | Same spectrum, same idea |

The recurring failure modes:

- **fsync cost dominates commit latency.** On network-attached storage (EBS), fsync can be several ms — group commit and log/data disk separation are the mitigations; per-commit fsync on HDDs is a design error.
- **Checkpoint storms:** a checkpoint kicking off a burst of page flushes + the post-checkpoint FPI surge ⇒ periodic p99 latency cliffs. Mitigate by spreading (`checkpoint_completion_target ≈ 0.9`) and sizing `max_wal_size` so checkpoints are timed, not size-triggered.
- **WAL retention filling the disk:** a physical replication slot pins WAL until its consumer confirms receipt. A dead standby or stalled Debezium connector ⇒ WAL grows unboundedly ⇒ **disk full ⇒ database down**. This is one of the most common real Postgres outages; the guard is `max_slot_wal_keep_size` plus slot-lag monitoring.
- **Trusting the stack:** volatile drive caches, fsyncgate, and misconfigured VM storage can silently void the contract. Durability claims are only as good as the fsync path you verified.

> **Pitfall:** "Async commit" does not risk corruption — recovery still replays a prefix of the log, so the database is always consistent; you only lose the *tail* of acknowledged transactions. Candidates who conflate "may lose recent commits" with "may corrupt data" get corrected; candidates who distinguish them get hired.

## Interview Follow-up Questions

**Q: Exactly what is lost if the machine dies with `synchronous_commit = off`?**
A: Up to a few hundred milliseconds of transactions that were acknowledged but whose WAL wasn't yet fsynced (Postgres bounds it at ~3× `wal_writer_delay`). The database recovers to a consistent prefix of history — no corruption, no partial transactions — just a truncated tail.

**Q: Why is writing the log faster than just writing the data pages at commit?**
A: A commit touching 5 rows might dirty 5 random 8 KB pages (~40 KB of random I/O) but only appends ~a few hundred bytes to one sequential file, batched with other commits into a single fsync. Sequential appends are the cheapest durable operation a device offers, and group commit amortizes even that.

**Q: Derive the throughput gain from group commit.**
A: With fsync latency f and arrival rate λ, naive commit gives 1/f txn/s per log (1,000/s at f = 1 ms). Group commit flushes all λ·f transactions that arrived during the in-flight fsync in the next one, so throughput becomes min(λ, batch-size limit) — e.g., 50 arrivals/ms ⇒ 50,000 txn/s through the same device, with added latency bounded by ~f.

**Q: How do checkpoint frequency and recovery time trade off?**
A: Recovery replays WAL from the last checkpoint, so recovery time ≈ (WAL generated per checkpoint interval) ÷ replay rate. Halving the checkpoint interval halves worst-case recovery but doubles checkpoint I/O overhead and FPI volume; you pick an RTO and size `max_wal_size`/`checkpoint_timeout` backward from it.

**Q: Why does redo replay *uncommitted* transactions and then undo them, instead of skipping them?**
A: ARIES's "repeat history" principle: pages on disk may already contain uncommitted changes (they were legally flushed after their WAL was durable), so redo must reconstruct the exact crash-time state before undo can roll back losers cleanly. Skipping losers during redo would leave pages in states the undo records don't match.

**Q: What is a torn page and how does the WAL handle it?**
A: An 8 KB page write is not atomic on 4 KB-sector devices, so a crash can persist half a page — and a delta WAL record can't repair internally inconsistent garbage. Postgres logs a full-page image on each page's first post-checkpoint modification so redo restores the whole page; InnoDB writes pages to a doublewrite buffer first for the same reason.

**Q: How does the WAL become a replication mechanism?**
A: The WAL is already a totally ordered, durable stream of every change, so a standby that applies the same records in the same order is byte-identical (physical replication); decode records into row events and any heterogeneous consumer can follow (logical replication/CDC). Replication slots track each consumer's LSN — which is also why an abandoned slot pins WAL and fills the disk.

**Q: Your Postgres disk is filling with WAL. Top hypotheses?**
A: (1) A replication slot with a dead/lagging consumer pinning WAL — check `pg_replication_slots` for `restart_lsn` lag; (2) `archive_command` failing so segments can't be recycled; (3) a checkpoint-starved instance where `max_wal_size` was raised without adjusting checkpoints. Fix the consumer or drop the slot, and cap the blast radius with `max_slot_wal_keep_size`.

## Resources

- [PostgreSQL docs: WAL — Reliability and the Write-Ahead Log](https://www.postgresql.org/docs/current/wal-intro.html) — the clearest official statement of the contract, fsync realities, and async-commit semantics; read the whole short chapter.
- [Jay Kreps, "The Log: What every software engineer should know about real-time data's unifying abstraction"](https://engineering.linkedin.com/distributed-systems/log-what-every-software-engineer-should-know-about-real-time-datas-unifying) — the essay that connects WALs, replication, Kafka, and stream processing into one idea; the single highest-leverage read on this page.
- [ARIES paper (Mohan et al., 1992)](https://web.stanford.edu/class/cs345d-01/rl/aries.pdf) — skim sections 1-3 for the analysis/redo/undo structure and "repeat history"; the vocabulary alone upgrades your recovery answers.
- [SQLite: Write-Ahead Logging](https://www.sqlite.org/wal.html) — a complete, readable WAL design in a few pages, including checkpointing and the rollback-journal contrast; the best "one engine end to end" study.
- [How Postgres writes data — full-page writes (Hironobu Suzuki, "The Internals of PostgreSQL", ch. 9)](https://www.interdb.jp/pg/pgsql09.html) — diagrams of LSNs, checkpoints, and FPIs that match production Postgres exactly.
- [fsyncgate summary (LWN: "PostgreSQL's fsync() surprise")](https://lwn.net/Articles/752063/) — the kernel/database fsync-error saga; a memorable story that proves you understand durability's real-world edges.
- [Kafka docs: persistence and the log](https://kafka.apache.org/documentation/#persistence) — how Kafka applies sequential-log economics (page cache, zero-copy, batching) to make the log the entire system.
