---
title: "Build a Producer-Consumer Pipeline"
description: "Write a real Python producer and consumer-group service against local Kafka with confluent-kafka: keyed partitioning, acks=all + idempotence, manual commit-after-process for at-least-once, an idempotent dedup sink, cooperative-sticky rebalances, and a dead-letter topic for poison pills — run it and read the output."
order: 5
status: complete
chapterType: hands-on
difficulty: intermediate
tags: [kafka, lab, consumer-groups, offsets, at-least-once, python]
companies: [Uber, Netflix, DoorDash, Stripe, Shopify]
---

## What & Why

The CLI proves the concepts exist; **client code forces you to make the decisions that actually cause incidents.** Which partitioner? Commit before or after processing? What happens to a message you can't parse? This lab builds a small but real pipeline — a producer emitting keyed order events and a scalable consumer group writing to an idempotent store — and deliberately walks it through the failure modes from the [client](/courses/tech-deep-dives/kafka/producers-consumers-and-consumer-groups/) and [delivery-guarantees](/courses/tech-deep-dives/kafka/delivery-guarantees-and-transactions/) chapters so you can *see* at-least-once redelivery and prove your dedup makes it safe.

The finished pipeline doubles as a portfolio artifact: "walk me through a pipeline you built" becomes a concrete, defensible answer with real error handling instead of a hypothetical.

We use **Python + `confluent-kafka`** (a thin wrapper over the battle-tested C `librdkafka`) because it ships prebuilt arm64 wheels — no compiler, no Kafka JVM client needed on your Mac.

> **Interview tip:** The single most impressive thing you can demonstrate here is *at-least-once + idempotent sink*: "I kill the consumer mid-batch, it reprocesses on restart, and because the sink upserts on `order_id`, the duplicate is a no-op." That sentence covers commit ordering, redelivery, and dedup in one breath.

## How It Works

The pipeline shape:

```mermaid
flowchart LR
  Prod[producer.py<br/>keyed by user_id<br/>acks=all + idempotence] --> T((topic: orders<br/>3 partitions))
  T --> C1[consumer.py #1]
  T --> C2[consumer.py #2]
  C1 --> DB[(sink.db<br/>SQLite, PK order_id)]
  C2 --> DB
  C1 -.poison pill.-> DLQ((topic: orders.DLQ))
```

The load-bearing decision is **commit ordering**. We process a record, write it to the sink, and *only then* commit its offset (`enable.auto.commit=false` + manual `commit`). That ordering is **at-least-once**: a crash between processing and commit means the record is redelivered on restart. We make that safe with an **idempotent sink** — the SQLite table has `order_id` as its primary key, so a replayed record is an `INSERT OR IGNORE` no-op.

## Mac Setup (Apple Silicon / Homebrew)

Reuse the running KRaft broker from the [CLI lab](/courses/tech-deep-dives/kafka/kafka-on-macos-setup-and-cli-lab/) (Homebrew or Docker). Then:

```bash
# Python client (ships arm64 wheel bundling librdkafka — no build step)
python3 -m venv kafka-lab && source kafka-lab/bin/activate
pip install confluent-kafka

# create the topics: 3 partitions for parallelism, a single-partition DLQ
kafka-topics --bootstrap-server localhost:9092 \
  --create --topic orders --partitions 3 --replication-factor 1
kafka-topics --bootstrap-server localhost:9092 \
  --create --topic orders.DLQ --partitions 1 --replication-factor 1
```

Verify the client can import and see its version:

```bash
python3 -c "import confluent_kafka; print(confluent_kafka.version(), confluent_kafka.libversion())"
```

Expected (versions will vary):

```
('2.6.1', 0) ('2.6.1', 33629951)
```

## Step-by-Step Lab

### Step 1 — The producer (keyed, `acks=all`, idempotent)

Create `producer.py`:

```python
import json, time
from confluent_kafka import Producer

conf = {
    "bootstrap.servers": "localhost:9092",
    "acks": "all",                 # wait for all in-sync replicas
    "enable.idempotence": True,    # no duplicate/reordered batches on retry
    "linger.ms": 10,               # small batching window
}
producer = Producer(conf)

def report(err, msg):
    if err:
        print(f"DELIVERY FAILED: {err}")
    else:
        print(f"delivered key={msg.key().decode()} -> partition {msg.partition()} @ offset {msg.offset()}")

orders = [
    ("user-1", {"order_id": "A1", "amount": 42}),
    ("user-2", {"order_id": "B1", "amount": 17}),
    ("user-1", {"order_id": "A2", "amount": 99}),
    ("user-3", {"order_id": "C1", "amount": 5}),
    ("user-1", {"order_id": "A3", "amount": 8}),
    ("user-2", {"order_id": "B2", "amount": 63}),
]

for key, value in orders:
    producer.produce(
        "orders",
        key=key,                          # key => partition = murmur2(key) % 3
        value=json.dumps(value),
        callback=report,
    )
    producer.poll(0)                      # serve delivery callbacks
    time.sleep(0.1)

producer.flush()                          # block until all acked
print("all messages flushed")
```

Run it:

```bash
python3 producer.py
```

Expected (exact partitions depend on the hash, but **every `user-1` record shares one partition**, in order):

```
delivered key=user-1 -> partition 2 @ offset 0
delivered key=user-2 -> partition 0 @ offset 0
delivered key=user-1 -> partition 2 @ offset 1
delivered key=user-3 -> partition 1 @ offset 0
delivered key=user-1 -> partition 2 @ offset 2
delivered key=user-2 -> partition 0 @ offset 1
all messages flushed
```

Note the three `user-1` orders (A1, A2, A3) all land on partition 2 at consecutive offsets 0,1,2 — deterministic keyed partitioning giving per-user ordering. `acks=all` + `enable.idempotence` mean these are durably written and retry-safe.

### Step 2 — The consumer (manual commit-after-process, idempotent sink)

Create `consumer.py`:

```python
import json, sqlite3, sys, signal
from confluent_kafka import Consumer, Producer

conf = {
    "bootstrap.servers": "localhost:9092",
    "group.id": "orders-pipeline",
    "enable.auto.commit": False,               # WE commit, after processing
    "auto.offset.reset": "earliest",
    "partition.assignment.strategy": "cooperative-sticky",  # incremental rebalances
}
consumer = Consumer(conf)
dlq = Producer({"bootstrap.servers": "localhost:9092"})

db = sqlite3.connect("sink.db")
db.execute("CREATE TABLE IF NOT EXISTS orders (order_id TEXT PRIMARY KEY, amount INT)")
db.commit()

running = True
signal.signal(signal.SIGINT, lambda *_: globals().__setitem__("running", False))

consumer.subscribe(["orders"])
label = sys.argv[1] if len(sys.argv) > 1 else "c1"
print(f"[{label}] started")

try:
    while running:
        msg = consumer.poll(1.0)
        if msg is None:
            continue
        if msg.error():
            print(f"[{label}] consume error: {msg.error()}")
            continue
        try:
            order = json.loads(msg.value())            # poison pill if this throws
            # idempotent sink: replayed order_id is a no-op
            cur = db.execute(
                "INSERT OR IGNORE INTO orders VALUES (?, ?)",
                (order["order_id"], order["amount"]),
            )
            db.commit()
            state = "written" if cur.rowcount else "DUPLICATE-ignored"
            print(f"[{label}] p{msg.partition()}@{msg.offset()} {order['order_id']} {state}")
        except (json.JSONDecodeError, KeyError) as e:
            # route poison pill to DLQ instead of stalling the partition
            print(f"[{label}] POISON @ p{msg.partition()}@{msg.offset()}: {e} -> DLQ")
            dlq.produce("orders.DLQ", value=msg.value())
            dlq.flush()
        # commit AFTER processing => at-least-once
        consumer.commit(msg, asynchronous=False)
finally:
    print(f"[{label}] closing")
    consumer.close()
```

Run one consumer:

```bash
python3 consumer.py c1
```

Expected (reads all 6 records across the 3 partitions, writes each once):

```
[c1] started
[c1] p2@0 A1 written
[c1] p2@1 A2 written
[c1] p2@2 A3 written
[c1] p0@0 B1 written
[c1] p0@1 B2 written
[c1] p1@0 C1 written
```

### Step 3 — Prove at-least-once redelivery is safe (the money demo)

Reset the group so it replays, then re-run the consumer:

```bash
kafka-consumer-groups --bootstrap-server localhost:9092 \
  --group orders-pipeline --topic orders --reset-offsets --to-earliest --execute
python3 consumer.py c1
```

Expected — every record is redelivered, but the sink recognizes each `order_id` and **ignores the duplicate** (rowcount 0):

```
[c1] started
[c1] p2@0 A1 DUPLICATE-ignored
[c1] p2@1 A2 DUPLICATE-ignored
[c1] p2@2 A3 DUPLICATE-ignored
[c1] p0@0 B1 DUPLICATE-ignored
[c1] p0@1 B2 DUPLICATE-ignored
[c1] p1@0 C1 DUPLICATE-ignored
```

That's the whole at-least-once story made concrete: **redelivery happens, the idempotent sink makes it harmless.** If you'd instead committed *before* processing (at-most-once), a crash would have silently skipped records. Confirm the sink still has exactly 6 rows, no dupes:

```bash
sqlite3 sink.db "SELECT count(*) FROM orders;"
```

Expected:

```
6
```

### Step 4 — Scale to a consumer group and watch a cooperative rebalance

Start a fresh replay and run **two** consumers in two terminals:

```bash
# terminal A
python3 consumer.py A
# terminal B (start a few seconds later)
python3 consumer.py B
```

Expected — the 3 partitions split across the two members (e.g. A gets 2 partitions, B gets 1). With `cooperative-sticky`, when B joins, A only gives up the partition B needs rather than dropping everything:

```
[A] p2@0 A1 ...
[A] p0@0 B1 ...
[A] p1@0 C1 ...      <- A initially owns all 3
[B] started
[A] p1 revoked (cooperative)   <- only p1 moves
[B] p1@0 C1 ...      <- B now owns p1, A keeps p0 & p2
```

Check the live assignment:

```bash
kafka-consumer-groups --bootstrap-server localhost:9092 --describe --group orders-pipeline
```

Two distinct CONSUMER-IDs now own the 3 partitions. Kill terminal B — within `session.timeout.ms`, A reclaims p1 (another incremental rebalance). Try starting a **fourth** consumer while three run: it sits idle, because a 3-partition topic can feed at most 3 active consumers — the parallelism ceiling, live.

### Step 5 — Poison pill to a dead-letter topic

Inject an unparseable record straight onto the topic with the console producer:

```bash
echo 'this-is-not-json' | kafka-console-producer \
  --bootstrap-server localhost:9092 --topic orders
```

With a consumer running, expected:

```
[c1] POISON @ p0@6: Expecting value: line 1 column 1 (char 0) -> DLQ
```

The consumer routes the bad message to `orders.DLQ` and commits past it, so **one poison pill doesn't stall the partition** (head-of-line blocking avoided). Verify it landed in the DLQ:

```bash
kafka-console-consumer --bootstrap-server localhost:9092 \
  --topic orders.DLQ --from-beginning --timeout-ms 3000
```

Expected:

```
this-is-not-json
Processed a total of 1 messages
```

### Step 6 — Teardown

```bash
kafka-topics --bootstrap-server localhost:9092 --delete --topic orders
kafka-topics --bootstrap-server localhost:9092 --delete --topic orders.DLQ
rm -f sink.db
deactivate                      # leave the virtualenv
# stop the broker as in the CLI lab (Ctrl-C, brew services stop kafka, or docker rm -f broker)
```

## Variations & Alternatives

- **Exactly-once (Kafka-to-Kafka):** swap manual commit + dedup for a **transactional** consume-transform-produce loop — a transactional producer, `send_offsets_to_transaction()`, and `read_committed` consumers downstream. That removes the *visible* duplicate entirely (within Kafka), at the cost of coordinator overhead and LSO lag. See [delivery guarantees](/courses/tech-deep-dives/kafka/delivery-guarantees-and-transactions/).
- **kafkajs (Node) / franz-go (Go):** the same pipeline in `kafkajs` (`eachMessage` + `autoCommit: false` + manual `commitOffsets`) or `franz-go` — all ship arm64 binaries. Pick whichever matches your stack; the commit-ordering logic is identical.
- **Schema Registry + Avro/Protobuf:** replace raw JSON with a registered schema for contract enforcement and compact encoding — turns "poison pill" into a producer-side rejection instead of a consumer-side surprise.
- **Backpressure:** if the sink is slower than ingest, use `consumer.pause()`/`resume()` on the assigned partitions to bound in-memory work instead of buffering unboundedly.

## Where It Shows Up in Interviews

- **"Walk me through a pipeline you built"** — this is a ready answer with a real partitioner choice, commit strategy, dedup, rebalance handling, and a DLQ.
- **"Where can it duplicate, and how do you make it safe?"** — the Step 3 demo *is* the answer: at-least-once redelivery + idempotent sink keyed on a business ID.

## Trade-offs & Failure Modes

- **Commit interval vs. duplicate volume:** committing per-message (as here) minimizes duplicates on crash but adds commit round-trips; batching commits every N records is faster but replays more on crash. Tune to your sink's dedup cost.
- **DLQ growth:** a DLQ is a topic — it needs monitoring and a reprocessing/alerting story, or poison pills pile up silently.
- **Backpressure:** a sink slower than the topic will grow lag; pausing partitions bounds memory, while naive buffering risks OOM.
- **Non-idempotent sinks:** if the sink can't dedupe (e.g. an `INSERT` without a unique key, or a non-idempotent API call), at-least-once *will* double-apply effects. The idempotency key is doing all the safety work here.

> **Pitfall:** Committing offsets *before* processing to "avoid duplicates." That converts at-least-once into at-most-once — a crash now silently drops records, which is almost always worse than a harmless duplicate. Process, then commit, then dedupe.

## Interview Follow-up Questions

**Q: Where exactly can this pipeline duplicate work, and how do you make the sink idempotent?**
Between processing a record and committing its offset: a crash there replays the record on restart. We make it safe by keying the sink on `order_id` with a primary-key `INSERT OR IGNORE` (an upsert), so a replayed record is a no-op. Any idempotency key — a dedup table, an upsert, or an idempotency header on an external API — achieves the same.

**Q: How do you deploy a new consumer version without a stop-the-world rebalance?**
Use the `cooperative-sticky` assignor (as configured) plus static membership (`group.instance.id`), and roll instances one at a time. Cooperative-sticky revokes only the partitions that must move, so the rest of the group keeps processing; static membership means a quick restart keeps the same partitions and triggers no rebalance at all.

**Q: Why key by `user_id` instead of letting Kafka round-robin?**
Keying routes all of one user's orders to the same partition, giving per-user ordering (order A1 before A2 before A3) while different users spread across partitions for parallelism. Round-robin maximizes spread but loses per-entity ordering — the right choice only when ordering doesn't matter.

**Q: What does `acks=all` + `enable.idempotence` on the producer buy you here?**
`acks=all` ensures each record is durably replicated to all in-sync replicas before the callback fires; `enable.idempotence` makes producer retries safe — the broker dedupes retried batches via PID + sequence numbers, so a network blip doesn't create duplicate or reordered records on the topic. Together they give exactly-once, in-order delivery from producer to a partition.

**Q: A poison pill arrives — why route to a DLQ instead of retrying?**
A malformed record will fail parsing forever; retrying it in place blocks the partition (head-of-line blocking) and stalls every well-formed record behind it. Routing it to a dead-letter topic and committing past it keeps the pipeline flowing while preserving the bad record for offline inspection.

**Q: How would you turn this into true exactly-once?**
For Kafka-to-Kafka, switch to a transactional producer and commit the consumer offsets inside the transaction (`send_offsets_to_transaction`), with `read_committed` downstream — the output writes and offset advance become atomic, so aborts leave no visible duplicate. For an external sink, EOS can't cross the boundary, so at-least-once + an idempotency key (what we built) remains the correct pattern.

**Q: The sink is slower than the topic and lag is growing — what do you do?**
First confirm it's the sink (consumer processing latency high, brokers healthy). Then bound memory with `pause()`/`resume()` on assigned partitions, scale consumers up to the partition count, batch writes to the sink, and if that's still not enough, add partitions (planning for the keyed-topic rehash) or make the sink faster. Don't buffer unboundedly in the consumer.

## Resources

- [confluent-kafka-python docs](https://docs.confluent.io/kafka-clients/python/current/overview.html) — API reference for `Producer`, `Consumer`, delivery callbacks, and manual commits used above.
- [librdkafka configuration reference](https://github.com/confluentinc/librdkafka/blob/master/CONFIGURATION.md) — every client tunable (`acks`, `enable.idempotence`, `partition.assignment.strategy`, `linger.ms`) with defaults.
- [Confluent: Building a dead letter queue in Kafka](https://www.confluent.io/blog/error-handling-patterns-in-kafka/) — patterns for DLQ routing, retry topics, and reprocessing that this lab sketches.
- [Uber: Reliable reprocessing and dead-letter queues at scale](https://www.uber.com/blog/reliable-reprocessing/) — how a large shop structures retry/DLQ tiers; excellent for the "how would you productionize this" follow-up.
- [kafkajs docs](https://kafka.js.org/docs/consuming) — the Node equivalent (`eachMessage`, `autoCommit: false`) if you'd rather build the pipeline in JavaScript.
- [Confluent: Consumer offset management & commit strategies](https://www.confluent.io/blog/apache-kafka-consumer-offsets/) — the definitive treatment of manual vs. auto commit and where duplicates/loss come from.
