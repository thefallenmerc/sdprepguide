---
title: "Cassandra on macOS: Modeling Lab"
description: "Run Cassandra in a container on Apple Silicon, model a chat inbox query-first in CQL, and watch consistency levels and tombstones behave."
order: 4
status: complete
chapterType: hands-on
difficulty: intermediate
tags: [cassandra, macos, cql, lab, data-modeling]
companies: [Discord, Netflix, Uber, Apple]
---

## What & Why

Modeling rules stick when you break them on purpose and watch the failure. This lab builds the **right** table and the **wrong** table for the same chat-inbox query, loads both, and measures them side by side with `nodetool` so the difference in partition size is a number you saw, not a claim you memorized. Then it stands up a 3-node ring so consistency levels stop being abstract: you stop a node and watch a `QUORUM` read succeed or fail depending on the math from the [ring architecture chapter](/courses/tech-deep-dives/cassandra/ring-architecture-and-tunable-consistency/).

Doing this locally gives you something no amount of reading provides: in an interview you can say "I traced an `ALLOW FILTERING` query and watched it scan every node while the keyed query hit one" — narrated behavior, not recited theory.

## How It Works

The lab has two acts.

**Act 1 — modeling (single node):** create a keyspace, build `messages_by_conversation` (query-first, time-bucketed) and a deliberately wrong `messages_by_user` (unbounded partition), bulk-load both, and compare partitions with `nodetool tablestats` and `tablehistograms`. Then delete a slice of messages, flush, and read back to see tombstone-scan warnings and the `ALLOW FILTERING` cost — using `TRACING ON` inside `cqlsh` to see the coordinator's work.

**Act 2 — consistency (3-node ring):** a Docker Compose ring makes `QUORUM` meaningful. Write at `ONE`, stop a node, and compare reads at `ONE` vs `QUORUM` to observe the `R + W > N` rule live.

```mermaid
flowchart LR
  You["cqlsh / nodetool"] --> C1["cassandra-1<br/>(seed)"]
  C1 <-->|gossip| C2["cassandra-2"]
  C2 <-->|gossip| C3["cassandra-3"]
  C3 <-->|gossip| C1
  subgraph Ring["3-node ring, RF=3"]
    C1
    C2
    C3
  end
```

## Mac Setup (Apple Silicon / Homebrew)

Cassandra is a JVM app with an arm64 image, so it runs natively on Apple Silicon. You need a container runtime. Use **Colima** (lightweight, CLI-only) or Docker Desktop.

```bash
# 1. Install Colima + Docker CLI (skip if you use Docker Desktop)
brew install colima docker docker-compose

# 2. Start Colima with enough RAM — Cassandra's JVM is hungry
colima start --cpu 4 --memory 6

# 3. Verify the runtime is up
docker info | grep -i "server version"
# Server Version: 26.x.x
```

For **Act 1** a single container is enough:

```bash
docker run -d --name cass1 -p 9042:9042 \
  -e CASSANDRA_CLUSTER_NAME=LabCluster \
  -e MAX_HEAP_SIZE=1G -e HEAP_NEWSIZE=256M \
  cassandra:5.0

# Wait ~60-90s for CQL to come up, then watch for readiness:
docker exec cass1 cqlsh -e "SELECT release_version FROM system.local;"
```

Expected once ready:

```
 release_version
-----------------
           5.0.x

(1 rows)
```

> **Note:** The `cassandra:5.0` image is multi-arch and pulls the `linux/arm64` variant automatically on M-series Macs — no `--platform` flag or emulation needed. The `MAX_HEAP_SIZE`/`HEAP_NEWSIZE` overrides stop the JVM from grabbing a quarter of your laptop's RAM.

Connect with the bundled client (no separate install needed):

```bash
docker exec -it cass1 cqlsh
```

If you prefer a host-side client, `brew install cassandra` provides `cqlsh`, or `pip install cqlsh`.

## Step-by-Step Lab

### Step 1 — Create a keyspace

Inside `cqlsh`:

```sql
CREATE KEYSPACE chat
WITH replication = {'class': 'NetworkTopologyStrategy', 'datacenter1': 1};

USE chat;
```

`nodetool status` shows the datacenter name (`datacenter1` on the default snitch); RF=1 is fine for the single-node act.

### Step 2 — Build the query-first table (the right one)

Query: *messages in a conversation, newest first, paged by 50.* Bucket by day to bound partition growth.

```sql
CREATE TABLE messages_by_conversation (
  conversation_id uuid,
  day             date,
  sent_at         timestamp,
  message_id      timeuuid,
  sender_id       uuid,
  body            text,
  PRIMARY KEY ((conversation_id, day), sent_at, message_id)
) WITH CLUSTERING ORDER BY (sent_at DESC, message_id DESC);
```

Insert a few rows and page:

```sql
INSERT INTO messages_by_conversation (conversation_id, day, sent_at, message_id, sender_id, body)
VALUES (11111111-1111-1111-1111-111111111111, '2026-08-17', '2026-08-17 09:00:00', now(),
        22222222-2222-2222-2222-222222222222, 'hey');

SELECT sent_at, body FROM messages_by_conversation
WHERE conversation_id = 11111111-1111-1111-1111-111111111111 AND day = '2026-08-17'
LIMIT 50;
```

Expected:

```
 sent_at                         | body
---------------------------------+------
 2026-08-17 09:00:00.000000+0000 |  hey

(1 rows)
```

This read supplies the full partition key `(conversation_id, day)` and returns newest-first in one partition read — exactly what you designed for.

### Step 3 — Build the anti-pattern table (the wrong one)

Same data, partitioned by `user_id` with no bound — a single partition per user that grows forever.

```sql
CREATE TABLE messages_by_user (
  user_id    uuid,
  sent_at    timestamp,
  message_id timeuuid,
  body       text,
  PRIMARY KEY ((user_id), sent_at, message_id)
) WITH CLUSTERING ORDER BY (sent_at DESC, message_id DESC);
```

### Step 4 — Bulk-load both and compare partition sizes

Load a few thousand rows into each. A quick way from the shell:

```bash
docker exec cass1 bash -c 'for i in $(seq 1 5000); do
  cqlsh -e "INSERT INTO chat.messages_by_user (user_id, sent_at, message_id, body)
  VALUES (33333333-3333-3333-3333-333333333333, toTimestamp(now()), now(), '"'"'msg'"'"');";
done'
```

(All 5000 rows share one `user_id`, so they land in one partition — the deliberate mistake.) Now flush to disk and inspect:

```bash
docker exec cass1 nodetool flush chat
docker exec cass1 nodetool tablehistograms chat messages_by_user
```

Expected (abridged) — note the large **Partition Size** and high **Cell Count** for the single fat partition:

```
chat/messages_by_user histograms
Percentile  ...  Partition Size    Cell Count
                     (bytes)
50%         ...          454826          5000
99%         ...          454826          5000
Max         ...          454826          5000
```

Compare with the bucketed table, whose partitions stay small because each `(conversation_id, day)` holds at most one day of one conversation:

```bash
docker exec cass1 nodetool tablestats chat.messages_by_conversation | grep -E "partition|Compacted"
```

The bucketed table shows small, bounded partitions; the by-user table shows one growing without limit. **That number is the whole lesson.**

### Step 5 — Tombstones and the delete trap

Delete a slice, flush, and read it back with tracing on:

```sql
USE chat;
DELETE FROM messages_by_user
WHERE user_id = 33333333-3333-3333-3333-333333333333
  AND sent_at < '2026-08-17 12:00:00';
```

```bash
docker exec cass1 nodetool flush chat
```

Back in `cqlsh`:

```sql
TRACING ON;
SELECT * FROM messages_by_user
WHERE user_id = 33333333-3333-3333-3333-333333333333 LIMIT 100;
```

The trace shows tombstone activity; with enough deletes you'll see:

```
Read 100 live rows and 4901 tombstone cells ...
```

and, past `tombstone_warn_threshold` (1000), a warning in the logs (`docker logs cass1 | grep -i tombstone`). This is the queue-anti-pattern made visible: reads scan *past* deleted data.

### Step 6 — ALLOW FILTERING vs a keyed query

```sql
-- Keyed: routes straight to the partition
SELECT * FROM messages_by_conversation
WHERE conversation_id = 11111111-1111-1111-1111-111111111111 AND day = '2026-08-17';

-- Unkeyed: must scan and filter
SELECT * FROM messages_by_user WHERE body = 'msg' ALLOW FILTERING;
```

Compare the two traces. The keyed query shows a single-partition read; the `ALLOW FILTERING` trace shows the coordinator scanning ranges and filtering rows it then discards. `TRACING OFF;` when done.

> **Interview tip:** The trace line to remember and quote is the tombstone count and the "read N live rows and M tombstone cells" ratio. Being able to say "I watched the coordinator scan 4901 tombstones to return 100 rows" is exactly the concrete detail that lands in a design interview.

### Step 7 (optional) — 3-node ring for consistency levels

Tear down the single node first (`docker rm -f cass1`), then use Compose. Create `cassandra-ring.yml`:

```yaml
services:
  cassandra-1:
    image: cassandra:5.0
    environment: &env
      CASSANDRA_CLUSTER_NAME: LabCluster
      CASSANDRA_SEEDS: cassandra-1
      MAX_HEAP_SIZE: 1G
      HEAP_NEWSIZE: 256M
    ports: ["9042:9042"]
  cassandra-2:
    image: cassandra:5.0
    environment: *env
    depends_on: [cassandra-1]
  cassandra-3:
    image: cassandra:5.0
    environment: *env
    depends_on: [cassandra-1]
```

```bash
docker compose -f cassandra-ring.yml up -d
# nodes join one at a time; wait ~2-3 min, then:
docker exec cassandra-1 nodetool status
```

Expected — three nodes `UN` (Up/Normal):

```
Datacenter: datacenter1
=======================
--  Address     Load     Tokens  Owns  Host ID   Rack
UN  172.x.x.2   ...      16      ...   ...       rack1
UN  172.x.x.3   ...      16      ...   ...       rack1
UN  172.x.x.4   ...      16      ...   ...       rack1
```

Create an RF=3 keyspace and test the math:

```sql
CREATE KEYSPACE demo WITH replication =
  {'class': 'NetworkTopologyStrategy', 'datacenter1': 3};
CREATE TABLE demo.kv (k int PRIMARY KEY, v text);

CONSISTENCY ONE;
INSERT INTO demo.kv (k, v) VALUES (1, 'written-at-ONE');
```

Now stop one node and read at each level:

```bash
docker stop cassandra-3
```

```sql
CONSISTENCY ONE;     -- N=3, one node down: 2 replicas up, succeeds
SELECT * FROM demo.kv WHERE k = 1;

CONSISTENCY QUORUM;  -- needs 2 of 3: still succeeds (2 up)
SELECT * FROM demo.kv WHERE k = 1;

CONSISTENCY ALL;     -- needs 3 of 3: FAILS
SELECT * FROM demo.kv WHERE k = 1;
```

Expected for `ALL`:

```
NoHostAvailable / Unavailable: Cannot achieve consistency level ALL
```

Stop a second node and even `QUORUM` fails (only 1 of 3 up, quorum needs 2) — the `R + W > N` rule made tangible.

### Step 8 — Teardown

```bash
# single-node act
docker rm -f cass1

# ring act
docker compose -f cassandra-ring.yml down -v   # -v removes data volumes

# stop the runtime entirely
colima stop
```

## Variations & Alternatives

- **ScyllaDB drop-in:** re-run Act 1 with `scylladb/scylla` (arm64) and the same CQL. Note the dramatically faster startup and lower memory — a concrete feel for the shard-per-core rewrite.
- **Second domain:** model sensor readings as `((device_id, day), reading_time)` with a `default_time_to_live` and `compaction = {'class': 'TimeWindowCompactionStrategy'}` to practice bucketing plus TWCS from the [storage-engine chapter](/courses/tech-deep-dives/cassandra/storage-engine/).
- **Repair observation:** on the ring, write at `ONE` with a node down, restart it, and run `nodetool repair` to watch [hinted handoff and read repair](/courses/system-design-patterns/partitioning-and-replication/hinted-handoff-and-read-repair/) converge.

## Where It Shows Up in Interviews

- You can defend a wide-column choice with **observed numbers** — partition-size histograms, tombstone counts, trace outputs — instead of textbook claims.
- The 3-node consistency demo is the concrete backing for any "how does QUORUM behave when a node is down?" question in a design round.

## Trade-offs & Failure Modes

> **Pitfall:** A single-node lab hides replication reality — consistency levels, hinted handoff, and repair only *mean* something with RF > 1 and multiple nodes. Partition-size and tombstone observations from Act 1 generalize; anything about consistency or availability requires Act 2's ring. Don't over-read single-node results.

- **JVM footprint:** three Cassandra containers on a laptop is 3–6 GB of RAM; if nodes fail to join, they're likely OOM-killed — lower `MAX_HEAP_SIZE` or give Colima more memory.
- **Startup timing:** nodes join a ring one at a time; racing ahead with DDL before `nodetool status` shows all `UN` causes schema-disagreement errors.
- **Ephemeral data:** `docker rm` without a named volume wipes everything, including unflushed memtable data — expected, but surprising if you skip `nodetool flush`.

## Interview Follow-up Questions

**What did the trace show differently between a partition-key query and ALLOW FILTERING?**
The keyed query resolved the token from the full partition key and did a single-partition read on the owning replica — a handful of trace events. The `ALLOW FILTERING` query had no key to route on, so the coordinator scanned token ranges across nodes and filtered rows locally, discarding non-matches. The trace makes the O(1-partition) vs O(cluster-scan) difference visible.

**How did the day-bucket bound partition growth, and what query cost did it add?**
Bucketing by `day` capped each partition at one day of one conversation, so `tablehistograms` stayed small instead of growing with a user's lifetime message count. The cost: a query spanning several days must read one partition per day and merge results (multiple queries or an `IN` on the day component), versus a single read for an unbucketed — but unbounded — partition.

**Why did the ALL read fail with one node down but QUORUM succeed?**
`ALL` requires acknowledgements from every replica (3 of 3); with one stopped, it can never reach 3 and fails immediately with an Unavailable error. `QUORUM` on RF=3 needs `floor(3/2)+1 = 2`, which the two live replicas satisfy. This is the availability-vs-consistency dial: `ALL` trades all availability for maximum consistency.

**You wrote at ONE and one replica was down — is that write lost?**
No. `ONE` needs a single ack, which a live replica provided, so the write committed there. The down replica gets the data via hinted handoff on return, or via read repair / `nodetool repair` later. The write is durable on at least one node and converges to the rest.

**Why override MAX_HEAP_SIZE in the container?**
By default Cassandra sizes its heap from total machine RAM, which inside a container can mean grabbing far more than intended and OOM-killing peers on a laptop. Pinning `MAX_HEAP_SIZE=1G` keeps three nodes coexisting in a few GB.

**What would you change to make this lab represent a real production topology?**
Add a second datacenter in Compose, use `LOCAL_QUORUM` instead of `QUORUM`, set RF per DC (`{'dc1': 3, 'dc2': 3}`), and use a `GossipingPropertyFileSnitch` with rack awareness so `NetworkTopologyStrategy` spreads replicas across racks — mirroring how real clusters keep reads local and survive rack/DC failure.

## Resources

- **[Cassandra Docker Official Image docs](https://hub.docker.com/_/cassandra)** — env vars, clustering, and the exact image tags used here.
- **[Apache Cassandra: CQL reference](https://cassandra.apache.org/doc/latest/cassandra/cql/index.html)** — the authoritative CQL syntax for keyspaces, tables, and consistency.
- **[nodetool command reference (DataStax)](https://docs.datastax.com/en/cassandra-oss/3.x/cassandra/tools/toolsNodetool.html)** — `status`, `tablestats`, `tablehistograms`, `flush`, `repair`.
- **[Colima](https://github.com/abiosoft/colima)** — the lightweight Docker runtime for Apple Silicon used in setup.
- **[Cassandra: TRACING and query diagnostics](https://cassandra.apache.org/doc/latest/cassandra/tools/cqlsh.html)** — how `TRACING ON` works and how to read the output.
- **[Discord: How Discord stores trillions of messages](https://discord.com/blog/how-discord-stores-trillions-of-messages)** — the production wide-column model this lab miniaturizes.
