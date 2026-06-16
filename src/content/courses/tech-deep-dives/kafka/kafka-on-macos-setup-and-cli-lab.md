---
title: "Kafka on macOS: Setup & CLI Lab"
description: "Run a KRaft single-node cluster on Apple Silicon and drive it entirely from the CLI: topics, produce/consume, consumer groups, offsets."
order: 4
status: stub
chapterType: hands-on
difficulty: beginner
tags: [kafka, macos, cli, lab]
---

## What & Why

- Muscle memory with the Kafka CLI tools makes internals concrete: you can *see* partitions, offsets, and lag instead of imagining them.
- A local single-node KRaft cluster is enough to demonstrate 90% of interview talking points.

## How It Works

- What a single-node KRaft setup collapses: broker + controller in one process, no ZooKeeper.
- Where the log lives on disk and how to inspect segment files after producing.

## Mac Setup (Apple Silicon / Homebrew)

- `brew install kafka` (pulls OpenJDK as a dependency) — or the container route: `docker run apache/kafka:latest` under Docker Desktop or colima.
- Format storage and start the KRaft broker; verify with `kafka-broker-api-versions` against `localhost:9092`.
- Note on brew services vs foreground start for easy log inspection.

## Step-by-Step Lab

- Create a 3-partition topic; produce keyed messages with `kafka-console-producer` and observe key→partition stickiness.
- Run two `kafka-console-consumer` instances in one group; watch partition assignment and trigger a rebalance by killing one.
- Use `kafka-consumer-groups --describe` to read lag, then reset offsets and replay the topic from the beginning.
- Peek at `/opt/homebrew/var/lib/kraft-combined-logs` (or the container volume) with `kafka-dump-log` to see segments and indexes.

## Variations & Alternatives

- docker-compose multi-broker cluster to demonstrate replication and broker failure.
- Redpanda via `rpk` as a faster-to-start alternative with a compatible API.

## Where It Shows Up in Interviews

- Being able to narrate exact CLI-level behavior (lag, rebalance, replay) signals real operational experience.

## Trade-offs & Failure Modes

- Single-node caveats: replication factor 1 means every durability claim is theoretical — call this out.
- JVM memory defaults vs laptop RAM; port conflicts with prior installs.

## Interview Follow-up Questions

- How would you replay yesterday's events for one consumer group without affecting others?
- What does consumer lag actually measure, and when is nonzero lag fine?

## Resources

- Curated links: Kafka quickstart (KRaft), CLI cheatsheets, Confluent local-dev guides, kcat (kafkacat) intro.
