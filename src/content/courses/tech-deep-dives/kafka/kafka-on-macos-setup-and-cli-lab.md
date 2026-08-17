---
title: "Kafka on macOS: Setup & CLI Lab"
description: "Run a single-node KRaft cluster on Apple Silicon with Homebrew (Kafka 4.x, no ZooKeeper) and drive it entirely from the CLI: create partitioned topics, produce/consume keyed messages, watch a consumer-group rebalance, read lag, reset offsets to replay, and inspect on-disk log segments."
order: 4
status: complete
chapterType: hands-on
difficulty: beginner
tags: [kafka, macos, cli, lab, kraft, apple-silicon]
companies: [Confluent, LinkedIn, Uber, Shopify]
---

## What & Why

Reading about partitions, offsets, and lag is one thing; *seeing* a message hash to partition 2, watching a partition reassign when you kill a consumer, and reading a lag number tick down is what makes the concepts stick. This lab builds that muscle memory on a local single-node KRaft cluster — enough to demonstrate 90% of the talking points from the [architecture](/courses/tech-deep-dives/kafka/kafka-architecture-internals/) and [client](/courses/tech-deep-dives/kafka/producers-consumers-and-consumer-groups/) chapters, and enough that you can narrate exact CLI behavior in an interview instead of hand-waving.

Every command below is verified for **Apple Silicon (M-series) macOS with Homebrew Kafka 4.3.x**, which is KRaft-only (Kafka 4.x removed ZooKeeper entirely).

> **Interview tip:** "I ran a local KRaft cluster and reset a consumer group's offsets to replay a day of events" is a concrete, checkable claim. Candidates who can describe the exact `kafka-consumer-groups --reset-offsets` flow read as people who've actually operated Kafka.

## How It Works

A single-node KRaft setup collapses everything into one JVM process that is **both broker and controller** — no ZooKeeper, no separate controller node. Storage must be **formatted** with a cluster ID before first start (KRaft stores its metadata in an internal log that needs initializing). On Homebrew the broker's data lives at `/opt/homebrew/var/lib/kraft-combined-logs`, and each partition is a subdirectory of `.log` / `.index` / `.timeindex` segment files you can inspect directly.

```mermaid
flowchart TB
  subgraph Proc["Single JVM process (localhost:9092)"]
    Ctrl[Controller role<br/>KRaft metadata log]
    Brk[Broker role<br/>data partitions]
  end
  CLI[kafka-* CLI tools] -->|--bootstrap-server localhost:9092| Brk
  Brk --> Disk[(/opt/homebrew/var/lib/<br/>kraft-combined-logs)]
  Ctrl -.metadata.-> Brk
```

The trade-off to state up front: single node means **replication factor 1**, so every durability guarantee is theoretical here. That's fine for learning mechanics — just call it out.

## Mac Setup (Apple Silicon / Homebrew)

### Option A — Homebrew (recommended for the CLI lab)

```bash
# 1. Install Kafka 4.x (pulls OpenJDK as a dependency)
brew install kafka
```

Homebrew symlinks all the CLI tools onto your `PATH` **without** the `.sh` extension (e.g. `kafka-topics`, not `kafka-topics.sh`). Verify:

```bash
which kafka-topics kafka-storage kafka-server-start
```

Expected:

```
/opt/homebrew/bin/kafka-topics
/opt/homebrew/bin/kafka-storage
/opt/homebrew/bin/kafka-server-start
```

Format the KRaft storage directory (once), then start the broker in the **foreground** so you can watch its logs:

```bash
# 2. Generate a cluster ID and format storage (KRaft, single combined node)
KAFKA_CLUSTER_ID="$(kafka-storage random-uuid)"
echo "$KAFKA_CLUSTER_ID"        # e.g. MkU3OEVBNTcwNTJENDM2Qk

kafka-storage format --standalone -t "$KAFKA_CLUSTER_ID" \
  -c /opt/homebrew/etc/kafka/server.properties
```

Expected:

```
Formatting metadata directory /opt/homebrew/var/lib/kraft-combined-logs with metadata.version 4.3-IV0.
```

```bash
# 3. Start the broker+controller (leave this terminal running)
kafka-server-start /opt/homebrew/etc/kafka/server.properties
```

You'll see a burst of startup logs ending in a line like:

```
[KafkaRaftServer nodeId=1] Kafka Server started (kafka.server.KafkaRaftServer)
```

Open a **second terminal** for the lab commands. Sanity-check the broker is reachable:

```bash
kafka-broker-api-versions --bootstrap-server localhost:9092 | head -1
```

Expected (host may differ):

```
localhost:9092 (id: 1 rack: null) -> (
```

> **Note:** Prefer `brew services start kafka` if you want Kafka to run in the background and survive reboots — the Homebrew service auto-formats storage on first start. But for this lab the foreground start is better because you can watch rebalances and errors scroll by live. Don't run both; pick one.

### Option B — Docker via colima (no JVM on your host)

```bash
brew install colima docker
colima start
docker run -d --name broker -p 9092:9092 apache/kafka:latest
```

The `apache/kafka` image boots a single-node KRaft broker automatically (no formatting step needed). Its CLI scripts live at `/opt/kafka/bin/` **with** the `.sh` extension, run via `docker exec`:

```bash
docker exec -it broker /opt/kafka/bin/kafka-topics.sh \
  --bootstrap-server localhost:9092 --list
```

The rest of the lab is identical — just prefix each `kafka-*` command with `docker exec -it broker /opt/kafka/bin/` and add `.sh`.

## Step-by-Step Lab

All commands below assume the Homebrew broker is running and you're in the second terminal.

### Step 1 — Create a 3-partition topic

```bash
kafka-topics --bootstrap-server localhost:9092 \
  --create --topic orders --partitions 3 --replication-factor 1
```

Expected:

```
Created topic orders.
```

Describe it to see the partition/leader layout:

```bash
kafka-topics --bootstrap-server localhost:9092 --describe --topic orders
```

Expected (all leaders are broker 1 — single node):

```
Topic: orders	TopicId: 7Qx...	PartitionCount: 3	ReplicationFactor: 1	Configs:
	Topic: orders	Partition: 0	Leader: 1	Replicas: 1	Isr: 1
	Topic: orders	Partition: 1	Leader: 1	Replicas: 1	Isr: 1
	Topic: orders	Partition: 2	Leader: 1	Replicas: 1	Isr: 1
```

### Step 2 — Produce keyed messages and observe key → partition stickiness

Start a console producer that parses a `key:value` format:

```bash
kafka-console-producer --bootstrap-server localhost:9092 \
  --topic orders \
  --property parse.key=true --property key.separator=:
```

At the `>` prompt, type these lines (press Enter after each), then Ctrl-D to exit:

```
user-1:placed order A
user-2:placed order B
user-1:placed order C
user-3:placed order D
```

Now consume from the beginning, printing the partition each record landed on:

```bash
kafka-console-consumer --bootstrap-server localhost:9092 \
  --topic orders --from-beginning \
  --property print.key=true --property print.partition=true \
  --timeout-ms 5000
```

Expected (order across partitions is not guaranteed, but **every `user-1` record shares one partition**):

```
Partition:2	user-1	placed order A
Partition:2	user-1	placed order C
Partition:0	user-2	placed order B
Partition:1	user-3	placed order D
Processed a total of 4 messages
```

The two `user-1` messages are on the same partition (here 2) and in order — that's `hash(key) % 3` giving per-key ordering. (The `--timeout-ms` makes the consumer exit after 5s of no new data instead of blocking forever.)

### Step 3 — Run a two-consumer group and trigger a rebalance

In **terminal 3**, start a consumer in group `demo`:

```bash
kafka-console-consumer --bootstrap-server localhost:9092 \
  --topic orders --group demo --from-beginning \
  --property print.partition=true
```

In **terminal 4**, start a second consumer in the *same* group:

```bash
kafka-console-consumer --bootstrap-server localhost:9092 \
  --topic orders --group demo --property print.partition=true
```

Check the assignment — the 3 partitions are split across the 2 consumers:

```bash
kafka-consumer-groups --bootstrap-server localhost:9092 \
  --describe --group demo
```

Expected (2 distinct CONSUMER-IDs owning the 3 partitions, e.g. 2 + 1):

```
GROUP  TOPIC   PARTITION  CURRENT-OFFSET  LOG-END-OFFSET  LAG  CONSUMER-ID       HOST         CLIENT-ID
demo   orders  0          1               1               0    console-...-a1b2  /127.0.0.1   console-consumer
demo   orders  1          1               1               0    console-...-a1b2  /127.0.0.1   console-consumer
demo   orders  2          2               2               0    console-...-c3d4  /127.0.0.1   console-consumer
```

Now **kill terminal 4** (Ctrl-C). Within `session.timeout.ms` the group rebalances and the surviving consumer takes over all 3 partitions. Re-run the `--describe` and you'll see a single CONSUMER-ID owning all three:

```
demo   orders  0   1   1   0   console-...-a1b2  /127.0.0.1  console-consumer
demo   orders  1   1   1   0   console-...-a1b2  /127.0.0.1  console-consumer
demo   orders  2   2   2   0   console-...-a1b2  /127.0.0.1  console-consumer
```

That reassignment is a live consumer-group rebalance — exactly the event that causes stop-the-world pauses under the eager protocol.

### Step 4 — Read lag, then reset offsets to replay

Produce a few more records (repeat Step 2's producer, add 3 lines) while **no consumer in `demo` is running**. Then check lag — CURRENT-OFFSET lags LOG-END-OFFSET:

```bash
kafka-consumer-groups --bootstrap-server localhost:9092 --describe --group demo
```

Expected (LAG now nonzero because new records arrived un-consumed):

```
GROUP  TOPIC   PARTITION  CURRENT-OFFSET  LOG-END-OFFSET  LAG  ...
demo   orders  0          1               2               1
demo   orders  1          1               2               1
demo   orders  2          2               3               1
```

Reset the group to the earliest offset to replay the whole topic (the group must have no active members):

```bash
kafka-consumer-groups --bootstrap-server localhost:9092 \
  --group demo --topic orders \
  --reset-offsets --to-earliest --execute
```

Expected:

```
GROUP  TOPIC   PARTITION  NEW-OFFSET
demo   orders  0          0
demo   orders  1          0
demo   orders  2          0
```

Restart a consumer in group `demo` and it re-reads from offset 0 — a full replay, affecting only this group (other groups keep their own offsets). Use `--to-datetime 2026-08-16T00:00:00.000` instead of `--to-earliest` to replay from a specific time.

### Step 5 — Inspect the on-disk log segments

Look at the raw partition directories:

```bash
ls /opt/homebrew/var/lib/kraft-combined-logs/orders-0/
```

Expected:

```
00000000000000000000.index
00000000000000000000.log
00000000000000000000.timeindex
leader-epoch-checkpoint
partition.metadata
```

Decode the segment with `kafka-dump-log` to see individual records, offsets, and keys:

```bash
kafka-dump-log --print-data-log \
  --files /opt/homebrew/var/lib/kraft-combined-logs/orders-0/00000000000000000000.log
```

Expected (abbreviated):

```
Dumping /opt/homebrew/var/lib/kraft-combined-logs/orders-0/00000000000000000000.log
Starting offset: 0
baseOffset: 0 lastOffset: 0 count: 1 ... isTransactional: false ...
| offset: 0 CreateTime: 1723852800000 keySize: 6 valueSize: 14 ... key: user-2 payload: placed order B
```

That's the commit log made concrete: offsets, keys, and payloads sitting in a sequential file exactly as the [architecture chapter](/courses/tech-deep-dives/kafka/kafka-architecture-internals/) described. You can also dump the `__consumer_offsets` topic the same way to see committed offsets stored as compacted records.

### Step 6 — Teardown

```bash
# delete the demo topic
kafka-topics --bootstrap-server localhost:9092 --delete --topic orders

# stop the broker: Ctrl-C in the terminal running kafka-server-start
# (or, if you used the service:)
brew services stop kafka

# OPTIONAL: wipe all local data to start fresh next time
rm -rf /opt/homebrew/var/lib/kraft-combined-logs

# Docker route instead:
docker rm -f broker && colima stop
```

## Variations & Alternatives

- **Multi-broker cluster** via `docker-compose` (three `apache/kafka` services with distinct node IDs) to demonstrate real replication (RF=3), ISR, and broker-failure leader election — the things a single node can't show.
- **Redpanda** via `brew install redpanda-data/tap/redpanda` and its `rpk` CLI: Kafka-wire-compatible, single binary, starts in ~1s, no JVM. `rpk topic create orders -p 3` and `rpk topic consume orders` mirror the flow above.
- **kcat** (`brew install kcat`, formerly kafkacat) is a lightweight non-JVM producer/consumer great for quick spot-checks: `kcat -b localhost:9092 -t orders -C`.

## Where It Shows Up in Interviews

- Narrating **exact CLI behavior** — "I killed one consumer and `--describe` showed the partitions reassign to the survivor" — signals hands-on operational experience, not just diagram literacy.
- The **offset-reset replay** flow directly answers "how do you reprocess yesterday's events for one consumer group without touching the others."

## Trade-offs & Failure Modes

- **RF=1 single node:** no durability, no ISR behavior, no failover — every replication claim is theoretical. Say so explicitly.
- **JVM memory:** the Homebrew broker defaults to ~1 GB heap; fine on a laptop, but multiple brokers plus your IDE can pressure RAM. The Docker route caps it more cleanly.
- **Port conflicts:** a prior Kafka install or another service on `9092` causes `BindException`. Check with `lsof -i :9092`.
- **Forgetting to format:** starting the broker before `kafka-storage format` fails with a metadata-directory error — the #1 first-time KRaft mistake.

## Interview Follow-up Questions

**Q: How would you replay yesterday's events for one consumer group without affecting others?**
Stop that group's consumers, run `kafka-consumer-groups --reset-offsets --to-datetime <yesterday> --topic T --group G --execute`, then restart them. Offsets are per-group in `__consumer_offsets`, so resetting one group leaves every other group's position untouched — that isolation is the whole point of consumer groups.

**Q: What does consumer lag actually measure, and when is nonzero lag fine?**
Lag = log-end-offset − committed-offset: how many records a group hasn't yet processed on a partition. Steady nonzero lag is perfectly healthy for a batch or bursty pipeline — what matters is that lag is *bounded and not growing*. Growing lag means consumption < production and needs intervention.

**Q: Why did you have to format storage before starting, and what would ZooKeeper-era Kafka have needed instead?**
KRaft keeps cluster metadata in an internal Raft log that must be initialized with a cluster ID via `kafka-storage format`. Pre-4.x Kafka stored that metadata in an external ZooKeeper ensemble, so you'd have run a separate `zookeeper-server-start` first and no storage formatting was needed.

**Q: On a single node, why is `--replication-factor 1` your only choice?**
Replication factor can't exceed the number of brokers, and there's only one. That's also why this setup can't demonstrate ISR, leader election, or `min.insync.replicas` — you need a multi-broker cluster (the docker-compose variation) for those.

**Q: How would you confirm a specific key always lands on the same partition?**
Produce several records with that key using `parse.key=true`, then consume with `print.key=true` and `print.partition=true`; every record for the key shows the same partition, because routing is `murmur2(key) % partitionCount`, which is deterministic for a fixed partition count.

## Resources

- [Apache Kafka Quickstart (KRaft)](https://kafka.apache.org/quickstart) — the official start-here guide; the CLI commands map directly to this lab.
- [Kafka CLI tools reference](https://docs.confluent.io/kafka/operations-tools/kafka-tools.html) — full flag list for `kafka-topics`, `kafka-consumer-groups`, `kafka-console-producer/consumer`, and `kafka-dump-log`.
- [Homebrew Kafka formula](https://formulae.brew.sh/formula/kafka) — confirms the installed version, the `server.properties` path, and the data directory on Apple Silicon.
- [apache/kafka Docker image](https://hub.docker.com/r/apache/kafka) — the official image used in the colima route, with its KRaft defaults.
- [Redpanda `rpk` quickstart](https://docs.redpanda.com/current/get-started/quick-start/) — the fast, JVM-free alternative for the same exercises.
- [kcat (kafkacat) README](https://github.com/edenhill/kcat) — the swiss-army CLI for poking at topics without the JVM tools.
