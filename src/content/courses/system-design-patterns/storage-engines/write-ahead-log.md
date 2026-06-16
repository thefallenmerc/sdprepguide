---
title: "Write-Ahead Log"
description: "The durability primitive under every database: log-before-data, fsync semantics, checkpoints, and WAL as replication feed."
order: 2
status: stub
chapterType: pattern
difficulty: intermediate
tags: [wal, durability, crash-recovery, fsync, replication]
companies: [PostgreSQL, SQLite, Kafka, Amazon]
---

## What & Why

- The rule: append the intent to a sequential log and fsync it before touching data pages — crash recovery replays the log
- Why it's fast: sequential appends vs random page writes — the same insight that powers LSM-trees and Kafka
- WAL's second life: physical/logical replication streams and CDC all tail the log

## How It Works

- The write path: log record (LSN) → fsync → acknowledge → dirty page flushed lazily later
- Crash recovery sketch: ARIES-style redo from the last checkpoint, undo for uncommitted transactions
- Checkpointing: bounding recovery time by flushing pages and truncating the log — the tension with write latency spikes

## Variations & Alternatives

- fsync realities: group commit, commit_delay, what "durable" means with drive write caches lying
- Logical vs physical log records; Postgres WAL levels and replication slots
- The log AS the database: Kafka, event sourcing, and log-structured storage as WAL generalized

## Where It Shows Up in Interviews

- "How does a database not lose data on power failure?" — the precise expected walkthrough
- Justifying async vs sync commit and per-transaction durability knobs
- Designing your own durable queue/store in an HLD — WAL is the primitive you reach for

## Trade-offs & Failure Modes

- fsync cost dominates commit latency; group commit trades latency for throughput
- Checkpoint storms causing periodic latency cliffs (and how tuning spreads them)
- Replication-slot/WAL retention filling disks when a consumer stalls — a classic production incident

## Interview Follow-up Questions

- 5-7 pushes: what's lost with async commit, why sequential I/O wins, recovery-time vs checkpoint-frequency math
- Each with a 1-3 sentence model answer

## Resources

- Postgres WAL internals docs, the ARIES paper (intuition sections), SQLite's WAL-mode write-up
- "The Log" by Jay Kreps — the essay connecting WALs, replication, and streaming
