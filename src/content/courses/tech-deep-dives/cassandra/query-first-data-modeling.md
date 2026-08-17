---
title: "Query-First Data Modeling"
description: "Modeling Cassandra tables from access patterns: partition keys, clustering columns, denormalization, bucketing, and the wide-partition trap."
order: 3
status: complete
chapterType: concept
difficulty: intermediate
tags: [cassandra, data-modeling, partition-keys, denormalization, time-series]
companies: [Discord, Netflix, Instagram, Uber, Spotify]
---

## What & Why

Cassandra inverts everything a relational background taught you. In Postgres you normalize entities into third normal form and let the query planner join them at read time. In Cassandra there are no joins, the query planner is dumb by design, and **you model tables from the queries you will run, not from the entities you have.** Duplicating the same data across five tables is not a modeling failure — it *is* the plan.

This matters because **most Cassandra production pain is modeling pain.** A bad partition key can't be fixed with more nodes, a bigger heap, or a config flag; it requires a full data migration. Key choice decides scalability more decisively than any operational setting. Get it right and Cassandra scales linearly to trillions of rows (Discord stores every message this way); get it wrong and a single hot partition takes down three nodes while the rest of a 100-node cluster sits idle. This chapter builds directly on the [ring architecture](/courses/tech-deep-dives/cassandra/ring-architecture-and-tunable-consistency/) and [storage engine](/courses/tech-deep-dives/cassandra/storage-engine/) chapters — you model *for* how the ring places data and how the LSM engine stores it.

## How It Works

### Primary key anatomy

A CQL primary key has two parts, and the distinction is the whole game:

```sql
PRIMARY KEY ((conversation_id), sent_at, message_id)
--            ^^^^^^^^^^^^^^^    ^^^^^^^^^^^^^^^^^^^^
--            partition key      clustering columns
```

- **Partition key** — hashed to a token, decides *which node(s)* store the row. It is the **only cheap lookup**: give Cassandra the full partition key and it goes straight to the right replicas. All rows sharing a partition key live together on the same nodes.
- **Clustering columns** — define the **sort order on disk** *within* a partition. They make range scans (`WHERE sent_at > ?`, `ORDER BY sent_at DESC`) fast because the data is already physically ordered.

The mental model: the partition key is the shard, the clustering columns are the sorted index inside that shard. A query is efficient if and only if it provides the full partition key and then filters/sorts on a clustering-column prefix.

### The method

1. **Enumerate access patterns first.** Write down every query the application will make — "messages in a conversation, newest first, paged by 50"; "conversations for a user, most recent activity first." Queries are the input; tables are the output.
2. **One table per query.** Each distinct read pattern usually gets its own table shaped to answer it in a single partition read.
3. **Choose keys that spread load *and* bound partition size.** The partition key must have high enough cardinality that no single partition gets too hot or too big — target **under ~100 MB and low millions of cells per partition**.

```mermaid
flowchart LR
  Q1["Query: messages by<br/>conversation, newest first"] --> T1["Table:<br/>messages_by_conversation"]
  Q2["Query: conversations<br/>for a user"] --> T2["Table:<br/>conversations_by_user"]
  Q3["Query: message<br/>by id"] --> T3["Table:<br/>messages_by_id"]
  Write["Single app write"] -.duplicated to.-> T1 & T2 & T3
```

### Denormalization mechanics

Since there are no joins, the same fact is written to every table that needs to answer a query about it. A new message might be inserted into `messages_by_conversation`, `messages_by_id`, and a per-user `unread_counts` update. This **write fan-out** is deliberate: writes are cheap (LSM append), reads are the thing you optimize.

`BATCH` groups these writes, but with a caveat: a *logged* batch across multiple partitions guarantees atomicity (all-or-nothing) but is expensive and can hurt throughput. Batches are for keeping denormalized copies in sync, **not** for bulk-loading unrelated rows — that misuse is a classic anti-pattern.

### Bucketing patterns

When a natural partition key would grow unbounded, you **bucket** it — add a component that caps partition size:

- **Time bucketing:** `((sensor_id, day), reading_time)` splits an infinite sensor stream into one partition per day. Each partition is bounded; a "last 24h" query reads one or two partitions.
- **Hash/shard suffix:** for a hot key (a celebrity, a viral conversation), append a bucket number — `((conversation_id, bucket), sent_at)` with `bucket` in `0..N` — spreading one logical partition across N physical ones. Reads fan out to all N buckets and merge, trading a little read cost for bounded, spread partitions.

## Variations & Alternatives

The relational escape hatches all exist and are all usually traps at scale:

| Feature | What it does | Why it's usually a trap |
|---|---|---|
| **Secondary index** | Index on a non-key column | Query fans out to *every* node (no partition key to route on); fine for low-cardinality within one partition, disastrous cluster-wide |
| **SASI** | Older text/range index | Largely deprecated; heavy, buggy at scale |
| **Materialized view** | Server-maintained denormalized copy | Known consistency edge cases; many shops forbid them and denormalize by hand |
| **SAI (Storage-Attached Index)** | Modern secondary index (Cassandra 5) | The best of the bunch — lower overhead, multi-column — but still node-fan-out; use for genuinely secondary, low-selectivity queries, not primary access paths |

> **Pitfall:** `ALLOW FILTERING` is Cassandra telling you your query doesn't match your table. It reads and discards rows across partitions and degrades as data grows. In an interview, typing `ALLOW FILTERING` on the whiteboard is a red flag; the correct move is to add a table shaped for that query.

For genuinely ad-hoc or full-text needs, **pair Cassandra with a search/analytics engine**: stream changes to Elasticsearch for search, or run Spark over Cassandra for batch analytics. Cassandra is the write-optimized source of truth; the secondary system serves the queries Cassandra can't model.

## Where It Shows Up in Interviews

- **Chat / messaging inbox** (Discord, WhatsApp-style): the canonical "model this in Cassandra" prompt. `messages_by_conversation` with time bucketing is the expected answer.
- **Sensor / IoT time-series**: `((device_id, day), ts)` — the bucketing reflex.
- **Activity feeds / timelines**: fan-out-on-write into per-user feed tables.
- The **follow-up after you name-drop Cassandra in an HLD**: interviewers immediately ask "okay, what's the primary key?" You must produce a concrete `PRIMARY KEY ((...), ...)` and justify partition size and sort order.

## Trade-offs & Failure Modes

> **Pitfall — the unbounded partition death spiral:** partitioning "all messages" by `user_id` seems clean until a power user accumulates millions of messages in one partition. That partition outgrows 100 MB, compaction of it needs the whole thing in memory, repair granularity collapses, and reads slow down — all on the 3 replicas that own that one token. The fix is bucketing, and it must be designed in *before* launch because changing the partition key means rewriting every row.

- **Hot partitions ≠ big partitions.** A partition can be *hot* (a viral conversation getting thousands of writes/sec) even while bounded in size; bucket-suffix sharding fixes hot, time-bucketing fixes big.
- **Write fan-out consistency:** if you denormalize into 4 tables and one write fails, the copies diverge. Logged batches give atomicity at a throughput cost; many teams accept eventual reconciliation via re-writes or a repair job instead.
- **Modeling for today vs tomorrow's product:** query-first modeling bakes today's access patterns into the schema. A product pivot that adds a new query often means a new table backfilled from history — plan for backfill tooling.

## Interview Follow-up Questions

**Model "messages by conversation, newest first, page by 50" — full PRIMARY KEY and why.**
`PRIMARY KEY ((conversation_id, bucket), sent_at, message_id)` with clustering `WITH CLUSTERING ORDER BY (sent_at DESC)`. The partition key `(conversation_id, bucket)` co-locates a conversation's messages and buckets to bound size; `sent_at DESC` stores newest-first so a `LIMIT 50` reads the top of the partition sequentially; `message_id` disambiguates same-timestamp messages and makes the key unique. Paging uses the clustering values of the last row as the next page's `WHERE sent_at < ?` cursor.

**A celebrity user's partition is hot and huge — two mitigation patterns?**
(1) **Bucketing** — add a time or hash component to the partition key so one logical entity spreads across many physical partitions; reads fan out and merge. (2) **Fan-out-on-read for the tail** — keep the hot entity's data split and, for the rare full scan, query buckets in parallel; optionally cache the hot partition's recent slice in Redis to shield the replicas. Both bound size and spread load off the three owning replicas.

**Why is "SELECT * WHERE non-key-column = ?" fine in Postgres and a disaster here?**
Postgres has a global secondary index and a planner that uses it, so it locates matching rows without scanning everything. Cassandra has no global index; the partition key is the only routing information. A filter on a non-key column has nothing to route on, so the coordinator must query *every* node and filter locally (`ALLOW FILTERING`) — O(cluster) work that degrades as data grows. You model a dedicated table keyed on that column instead.

**When is a secondary index actually acceptable?**
When the query already includes the partition key and the index just filters *within* that partition (so it doesn't fan out cluster-wide), and the indexed column is low-to-moderate cardinality. Example: within a known `user_id` partition, index `status` to fetch that user's active items. Global, high-cardinality secondary indexes are the trap.

**How do you bound a time-series partition and what does it cost you?**
Add a time bucket to the partition key, e.g. `((sensor_id, day), reading_time)`. It caps each partition at one day of readings. The cost: a query spanning multiple days must read multiple partitions (one per bucket) and merge them client-side or with multiple queries, and choosing the bucket width is a trade-off between partition size and how many partitions a typical range query must touch.

**Why is a logged BATCH across many partitions an anti-pattern for bulk loading?**
A logged batch writes a batch log to guarantee atomicity across partitions, and the coordinator must track all participants. For unrelated rows that don't need atomicity, this adds coordination overhead and pressure on the batch-log nodes, reducing throughput versus independent async writes. Batches are for keeping a handful of denormalized copies of the *same* fact consistent, not for loading volume.

## Resources

- **[DataStax: Cassandra Data Modeling course (DS220)](https://www.datastax.com/learn/data-modeling-by-example)** — the structured, example-driven path from access patterns to tables.
- **[Chebotko diagrams: A Big Data Modeling Methodology for Apache Cassandra (paper)](https://www.researchgate.net/publication/305083941_A_Big_Data_Modeling_Methodology_for_Apache_Cassandra)** — the formal query-first method with the notation many teams use on whiteboards.
- **[Discord: How Discord stores billions of messages](https://discord.com/blog/how-discord-stores-billions-of-messages)** — the definitive real-world messaging model, including bucketing by time.
- **[Basic Rules of Cassandra Data Modeling (DataStax blog)](https://www.datastax.com/blog/basic-rules-cassandra-data-modeling)** — the "spread evenly, minimize partition reads" rules distilled.
- **[Apache Cassandra: Data modeling docs](https://cassandra.apache.org/doc/latest/cassandra/data_modeling/index.html)** — official conceptual and logical modeling guide, including partition-size guidance.
- **[The Last Pickle: Wide partitions and how to avoid them](https://thelastpickle.com/blog/2019/01/11/wide-partitions-cassandra-3-11.html)** — practical treatment of the wide-partition failure mode.
