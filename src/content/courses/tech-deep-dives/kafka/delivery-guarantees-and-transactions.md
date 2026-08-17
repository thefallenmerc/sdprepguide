---
title: "Delivery Guarantees & Transactions"
description: "At-most-once, at-least-once, exactly-once: the idempotent producer (PID + sequence numbers), Kafka transactions (transaction coordinator, LSO, read_committed), the consume-transform-produce loop, and why end-to-end EOS to external systems needs the outbox pattern."
order: 3
status: complete
chapterType: concept
difficulty: advanced
tags: [kafka, exactly-once, idempotence, transactions, delivery-semantics]
companies: [Stripe, Confluent, Uber, Coinbase, PayPal, LinkedIn]
---

## What & Why

Delivery semantics is the most common deep-probe in a Kafka interview and the most consistently mangled. The trap is conflating **delivery** with **processing**. The precise framing that wins the question:

- **Exactly-once *delivery* over a network is impossible.** The classic two-generals result: the sender can never know whether a lost acknowledgment means "not received" or "received but the ack was dropped," so it must either retry (risking a duplicate) or not (risking a loss).
- **Exactly-once *processing* is achievable** when the system can deduplicate on the read side and commit effects atomically. Kafka delivers this **within Kafka** (Kafka-to-Kafka) via idempotent producers and transactions.

This chapter is the mechanics of how Kafka gets there. The formal treatment of why "exactly-once processing" is the honest goal — and what it costs — lives in [Exactly-Once Semantics](/courses/system-design-patterns/consensus-and-coordination/exactly-once-semantics/); the taxonomy of delivery and ordering guarantees is in [Delivery Semantics & Ordering](/courses/system-design-patterns/messaging-and-eda/delivery-semantics-and-ordering/). Read those for the theory; this chapter is Kafka-specific.

The three guarantees, and what produces each:

| Guarantee | Producer/consumer behavior | Outcome on failure |
|---|---|---|
| **At-most-once** | commit offset *before* processing; `acks=0/1`, no retries | may lose, never duplicates |
| **At-least-once** | process, *then* commit; retries on | may duplicate, never loses |
| **Exactly-once (processing)** | idempotent producer + transactions, or at-least-once + idempotent sink | no loss, no duplicate effect |

> **Interview tip:** Say out loud "exactly-once *delivery* is impossible; Kafka gives exactly-once *processing* within Kafka." Naming the distinction unprompted is the single highest-signal thing you can do on this question.

## How It Works

### The idempotent producer (PID + sequence numbers)

At-least-once producers duplicate because of retries: the producer sends a batch, the broker writes it, the ack is lost, the producer resends, the broker writes it again. The **idempotent producer** (`enable.idempotence=true`, default since Kafka 3.0) removes this:

1. On init, the broker assigns the producer a **Producer ID (PID)**.
2. Every record batch carries `(PID, partition, sequence number)`, where the sequence increments per partition.
3. The broker tracks the last sequence it committed per `(PID, partition)`. A batch whose sequence it has already seen is a **retry** and is silently dropped; a gap means records were lost, and the broker raises `OutOfOrderSequenceException`.

This gives **exactly-once, in-order delivery to a single partition** despite retries — even with `max.in.flight.requests.per.connection=5`. It is cheap (a counter comparison) and should basically always be on. But it only dedupes producer→broker retries on one partition; it does **not** span multiple partitions or tie in consumer offsets.

```mermaid
sequenceDiagram
  participant P as Idempotent Producer (PID=7)
  participant B as Broker (partition 0)
  P->>B: batch seq=41
  B-->>P: ack (committed 41)
  P->>B: batch seq=42
  Note over B: network drops the ack
  P->>B: retry batch seq=42
  Note over B: 42 already committed → drop duplicate
  B-->>P: ack (committed 42)
```

### Transactions: atomic writes across partitions

**Transactions** (KIP-98) extend idempotence so that a set of writes across *multiple partitions* — including the consumer-offset commit — either all become visible or none do. The pieces:

- **`transactional.id`** — a stable, application-assigned ID that survives restarts and enables **zombie fencing** (below).
- **Transaction coordinator** — a broker-side module that manages the transaction log (an internal topic, `__transaction_state`) and drives a two-phase commit.
- **Control records** — special `COMMIT`/`ABORT` markers the coordinator writes into each participating partition to mark the transaction's outcome.

The flow: `initTransactions()` → `beginTransaction()` → produce to partitions and/or `sendOffsetsToTransaction()` → `commitTransaction()` (or `abortTransaction()`). The coordinator writes a prepare record, then commit markers to every touched partition, then finalizes in the transaction log — a 2PC where the coordinator's log is the source of truth.

**Zombie fencing via epochs.** If a transactional producer hangs (long GC, network partition) and a new instance starts with the same `transactional.id`, the coordinator bumps the **producer epoch**. The old "zombie" instance's writes carry the stale epoch and are rejected — preventing a split-brain where two instances both think they own the transaction. This is why the `transactional.id` must be stable and unique per logical producer.

### The read side: LSO and `read_committed`

Transactions are only exactly-once if consumers refuse to see uncommitted or aborted data. A consumer with **`isolation.level=read_committed`**:

- Only reads up to the **Last Stable Offset (LSO)** — the offset before the earliest still-open transaction. Records from in-flight transactions are invisible until that transaction commits.
- Filters out records from *aborted* transactions using the control records / abort index.

The default `read_uncommitted` sees everything immediately, including data that later aborts — so EOS requires `read_committed` downstream.

> **Deep dive:** `read_committed` couples consumer progress to producer commit latency. If a transaction stays open (a producer stalls before commit/abort), the **LSO stops advancing**, and every `read_committed` consumer on that partition stalls behind it — even though newer committed data may exist physically. This "LSO lag" is a real production failure mode: a stuck transactional producer can freeze an entire downstream pipeline. `transaction.timeout.ms` bounds it by force-aborting stale transactions.

### Consume-transform-produce (end-to-end EOS within Kafka)

The canonical EOS use case is a stream processor reading from topic A, transforming, and writing to topic B. The magic is committing the **input offsets inside the same transaction** as the output writes, via `sendOffsetsToTransaction()`:

```text
begin txn
  read records from A (offsets 100..149)
  produce transformed records to B
  sendOffsetsToTransaction(offsets 100..149, group)   // offset commit joins the txn
commit txn      // outputs to B AND offset-advance to 150 become visible atomically
```

If the process crashes mid-transaction, the coordinator aborts: the partial writes to B are marked aborted (invisible to `read_committed` readers) and the input offset is *not* advanced, so on restart it reprocesses from 100 with no duplicate visible effect. Kafka Streams turns this whole dance on with a single config: `processing.guarantee=exactly_once_v2`.

## Variations & Alternatives

- **EOS is Kafka-to-Kafka only.** The transaction spans Kafka partitions and Kafka offsets. It does **not** extend to an external database or HTTP API — Kafka can't roll back a `POST /charge`.
- **Transactional outbox pattern.** To get end-to-end correctness with an external DB, write the business row *and* an outbox row in one **database** transaction, then a relay (or [CDC](/courses/system-design-patterns/messaging-and-eda/change-data-capture/)) publishes the outbox to Kafka. The DB transaction is the atomic unit; Kafka delivery is at-least-once and consumers dedupe.
- **Idempotent sink (the pragmatic default).** Most teams run **at-least-once + an idempotent consumer**: attach a business key (event ID) and make the write a no-op on replay (`INSERT ... ON CONFLICT DO NOTHING`, upsert by key, or a dedup table). It's simpler and cheaper than transactions and handles the external-system case that EOS can't.

| Approach | Scope | Cost |
|---|---|---|
| Idempotent producer only | producer→broker, per partition | ~free, always enable |
| Full transactions (EOS v2) | Kafka-to-Kafka, multi-partition + offsets | coordinator load, latency, `read_committed` LSO lag |
| At-least-once + idempotent sink | end-to-end incl. external systems | dedup logic in the sink |
| Transactional outbox | app DB → Kafka → consumers | outbox table + relay/CDC |

## Where It Shows Up in Interviews

- **Payments/orders:** "how do you charge exactly once?" → the charge is an *external* effect, so Kafka EOS alone can't do it; use an idempotency key on the payment API + outbox. Naming this is the differentiator.
- **Broker vs. end-to-end guarantees:** interviewers probe whether you know EOS stops at Kafka's boundary the moment a DB or third-party API is involved.
- **Streaming ETL:** consume-transform-produce with `exactly_once_v2` when both ends are Kafka.

## Trade-offs & Failure Modes

- **Throughput and latency cost.** Transactions add coordinator round-trips and commit markers; small, frequent transactions amplify overhead, so batch work per transaction.
- **Coordinator load.** `__transaction_state` and the coordinator become a scaling dimension under many concurrent transactional producers.
- **LSO lag.** A stalled transaction freezes `read_committed` consumers on that partition until commit/abort or `transaction.timeout.ms` fires.
- **Zombie producers.** Without a stable `transactional.id`, epoch fencing can't protect you; with a duplicated one, you can fence your own healthy instance.
- **The external-system illusion.** The most expensive mistake is believing `exactly_once_v2` makes your DB write or API call exactly-once. It does not — that boundary always needs idempotency keys.

> **Pitfall:** "We turned on exactly-once, so the payment can't double-charge." Wrong scope. EOS guarantees the *Kafka records and offsets* are atomic; the actual charge is an external side effect Kafka cannot roll back. Idempotency key on the payment provider, every time.

## Interview Follow-up Questions

**Q: Why can't Kafka give exactly-once delivery to an external HTTP API, and what fixes it?**
Kafka's transaction can only atomically commit Kafka partition writes and offsets; it cannot roll back a side effect that already left the cluster, like a `POST`. The fix is idempotency at the sink: send an idempotency key with the request so the provider deduplicates retries, and/or use the outbox pattern so the DB transaction is the atomic boundary.

**Q: How does epoch fencing stop a zombie producer?**
Each `transactional.id` has a producer epoch. When a new producer instance initializes with that ID, the coordinator bumps the epoch and rejects any writes carrying an older epoch. A stalled "zombie" instance that wakes up later has the stale epoch, so its writes are fenced off — no split-brain, no corrupted transaction.

**Q: What does `acks=all` guarantee with `min.insync.replicas=1`?**
Effectively nothing beyond `acks=1`: "all in-sync replicas" is just the leader when the ISR has shrunk to one, so a single broker loss can drop acknowledged data. Real durability needs `min.insync.replicas=2` on an RF=3 topic. (Idempotence/transactions sit on top of this — they prevent duplicates, not replication loss.)

**Q: What is the LSO and how can it stall a consumer?**
The Last Stable Offset is the offset just before the earliest open transaction. `read_committed` consumers can't read past it, so a transactional producer that stalls before commit/abort freezes those consumers on that partition until it resolves or `transaction.timeout.ms` force-aborts it.

**Q: Idempotent producer vs. transactions — what's the difference?**
The idempotent producer dedupes retries to a *single partition* using PID + sequence numbers — cheap, always on. Transactions add multi-partition atomicity and let the consumer-offset commit join the write, enabling exactly-once *processing* across the consume-transform-produce loop.

**Q: What's the pragmatic default most teams actually ship?**
At-least-once (process-then-commit) with an idempotent sink keyed on a business/event ID. It's simpler than full transactions, and unlike EOS it also covers the external-system boundary. Reserve full transactions for Kafka-to-Kafka stream processing.

**Q: How does consume-transform-produce achieve EOS without duplicates on crash?**
The output writes and the input-offset commit go into one transaction (`sendOffsetsToTransaction`). On crash the coordinator aborts: outputs are marked aborted (invisible to `read_committed`) and the input offset isn't advanced, so reprocessing produces no visible duplicate.

## Resources

- [Confluent: Exactly-Once Semantics are Possible — here's how](https://www.confluent.io/blog/exactly-once-semantics-are-possible-heres-how-apache-kafka-does-it/) — the definitive explainer of idempotent producers, transactions, and control records.
- [KIP-98: Exactly Once Delivery and Transactional Messaging](https://cwiki.apache.org/confluence/display/KAFKA/KIP-98+-+Exactly+Once+Delivery+and+Transactional+Messaging) — the original transactions design doc; read it to speak precisely about the coordinator and epochs.
- [KIP-129 / KIP-447: EOS for stream processing (v2)](https://cwiki.apache.org/confluence/display/KAFKA/KIP-447%3A+Producer+scalability+for+exactly+once+semantics) — how `exactly_once_v2` scales offset-commit-in-transaction across many partitions.
- [Kafka docs: Semantics of message delivery](https://kafka.apache.org/documentation/#semantics) — the authoritative at-most/at-least/exactly-once definitions.
- [Microservices.io: Transactional Outbox](https://microservices.io/patterns/data/transactional-outbox.html) — the pattern that bridges Kafka to an external database correctly.
- [Jack Vanlightly: Kafka transactions deep dive](https://jack-vanlightly.com/blog/2023/10/16/kafka-kip-939-the-second-attempt-at-2pc) — rigorous analysis of the two-phase commit and its edge cases.
