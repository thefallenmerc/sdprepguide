---
title: "Query-First Data Modeling"
description: "Partition keys, clustering columns, and denormalization by design — modeling for the queries, not the entities."
order: 3
status: stub
chapterType: concept
difficulty: intermediate
tags: [cassandra, data-modeling, partition-keys, denormalization]
---

## What & Why

- Cassandra inverts relational habits: you design tables from queries, and duplication is the plan, not a failure.
- Most Cassandra production pain is modeling pain — key choice decides scalability more than any config.

## How It Works

- Primary key anatomy: partition key (placement, the only cheap lookup) vs clustering columns (on-disk sort within the partition).
- The method: enumerate access patterns → one table per query → choose keys that spread load and bound partition size (<100 MB / low millions of cells).
- Denormalization mechanics: write fan-out to multiple tables, batch caveats; why there are no joins and only limited secondary indexes/materialized views.
- Bucketing patterns: time-bucketed partitions (`(sensor_id, day)`), bucket suffixes to shard hot keys.

## Variations & Alternatives

- Secondary indexes/SASI/materialized views — why each is usually a trap at scale.
- Pairing Cassandra with Elasticsearch or Spark for ad-hoc query needs.

## Where It Shows Up in Interviews

- Chat/inbox, sensor time-series, and activity-feed designs — all live on choosing `(partition, clustering)` well.
- The "how would you model this in Cassandra?" follow-up after you name-drop it in HLD.

## Trade-offs & Failure Modes

- Unbounded partitions (all events for one popular entity) as the classic death spiral.
- Write fan-out consistency when one of N table writes fails; ALLOW FILTERING as a red flag.
- Modeling for today's queries vs tomorrow's product pivot — the migration cost of getting keys wrong.

## Interview Follow-up Questions

- Model "messages by conversation, newest first, page by 50" — full PRIMARY KEY and why.
- A celebrity user's partition is hot and huge — two mitigation patterns?
- Why is "SELECT * WHERE non-key-column = ?" fine in Postgres and a disaster here?

## Resources

- Curated links: DataStax data-modeling course, Chebotko diagram method, time-series bucketing guides, Discord's messages-on-Cassandra/ScyllaDB posts.
