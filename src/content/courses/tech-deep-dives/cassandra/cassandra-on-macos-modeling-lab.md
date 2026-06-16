---
title: "Cassandra on macOS: Modeling Lab"
description: "Run Cassandra in a container on Apple Silicon, model a chat inbox query-first in CQL, and watch consistency levels and tombstones behave."
order: 4
status: stub
chapterType: hands-on
difficulty: intermediate
tags: [cassandra, macos, cql, lab, data-modeling]
---

## What & Why

- Modeling rules stick when you violate them on purpose and watch the failure: this lab builds both the right and the wrong table.
- cqlsh plus `nodetool` gives direct visibility into partitions, SSTables, and consistency behavior.

## How It Works

- Lab storyline: a messaging inbox modeled twice — entity-style (wrong) vs query-first with time buckets (right) — measured side by side.
- Tools used for introspection: `nodetool tablestats`/`tablehistograms`, `TRACING ON` in cqlsh, sstable utilities.

## Mac Setup (Apple Silicon / Homebrew)

- `colima start --memory 4` (or Docker Desktop), then run the official `cassandra:5` arm64 image; wait for CQL on 9042 and connect with bundled `cqlsh` (or `brew install cqlsh`).
- Optional 3-node ring via docker compose to make consistency levels meaningful; heap flags for laptop RAM.

## Step-by-Step Lab

- Create the keyspace with NetworkTopologyStrategy; build `messages_by_conversation ((conversation_id, day), sent_at DESC, message_id)` and page through with cqlsh.
- Build the anti-pattern table (partition = user_id, unbounded) alongside; bulk-load both and compare partition sizes in `nodetool tablestats`.
- With the 3-node compose ring: write at ONE, stop a node, read at QUORUM vs ONE with `CONSISTENCY` + `TRACING ON` and observe coordinator behavior.
- Delete a slice of messages, flush, and inspect tombstones; query the deleted range and read the tombstone-scan warnings.
- Run an `ALLOW FILTERING` query and compare its trace against the keyed query.

## Variations & Alternatives

- Repeat on ScyllaDB's arm64 image for a startup-time and throughput comparison.
- Model a second domain (sensor readings with TTL + TWCS) to practice bucketing.

## Where It Shows Up in Interviews

- You can narrate real observed behavior — partition-size stats, trace outputs — when defending a wide-column choice.

## Trade-offs & Failure Modes

- Single-node labs hide replication realities — which lab observations generalize and which don't.
- Cassandra's JVM footprint on a laptop; container restart wiping unflushed data expectations.

## Interview Follow-up Questions

- What did the trace show differently between a partition-key query and ALLOW FILTERING?
- How did the day-bucket bound partition growth, and what query cost did it add?

## Resources

- Curated links: Cassandra docker docs, CQL reference, nodetool guides, DataStax modeling exercises, Discord/Netflix wide-column posts.
