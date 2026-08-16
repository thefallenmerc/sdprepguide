---
title: "Outbox Pattern & Transactional Messaging"
description: "The dual-write problem stated precisely, and the standard fix: commit events with state in one transaction, then relay them via polling or CDC."
order: 8
status: complete
chapterType: pattern
difficulty: intermediate
tags: [outbox, dual-write, cdc, debezium, transactional-messaging, kafka]
companies: [Debezium, Stripe, Shopify, Uber, Airbnb]
---

## What & Why

**The dual-write problem, stated precisely.** A service handling "place order" must do two things: commit the order row to its database, and publish `OrderPlaced` to Kafka so downstream services (inventory, search index, notifications) react. The database and the broker are **two independent systems with no shared transaction**. Whatever order you do the writes in, there is a crash window that diverges them:

- *Commit DB, then publish:* crash after the commit ⇒ the order exists but no event was ever sent. Downstream never learns. Silent, permanent divergence.
- *Publish, then commit DB:* crash after the publish ⇒ downstream reacts to an order that doesn't exist. Ghost side effects.
- *Publish inside the DB transaction:* the publish isn't governed by the transaction — if the commit subsequently fails you've published a lie; if the publish fails you must abort a transaction because a *different system* hiccuped, coupling your write availability to the broker's.

There is no ordering of two non-atomic writes that fixes this; distributed transactions across DB + broker (XA) are the theoretical fix nobody deploys, for the same reasons 2PC loses to sagas.

**The outbox fix.** Don't write to two systems. Write the event into an `outbox` table **in the same local ACID transaction** as the business change. Atomicity is now by construction: either both the order and its event exist, or neither does. A separate **relay** process then reads committed outbox rows and publishes them to the broker, retrying until acknowledged. The relay converts the atomicity problem into a much easier at-least-once delivery problem.

Interviewers love this pattern because it's small and it's a partial-failure litmus test — it's the correct answer to the pointed question "what if the service crashes between the DB commit and the publish?" that appears in nearly every event-driven HLD, including the [payment system](/courses/system-design/commerce-and-transactions/design-a-payment-system/) (publishing `PaymentCaptured` to the ledger and webhooks) and [Amazon checkout](/courses/system-design/commerce-and-transactions/design-amazon/) (order events feeding fulfillment) chapters. It's also the transport layer for [saga](/courses/system-design-patterns/consensus-and-coordination/saga-pattern/) events and commands.

## How It Works

```mermaid
flowchart LR
  subgraph svc[Order service]
    H[Handler] -->|"one ACID txn"| T[(orders table)]
    H -->|"same txn"| OB[(outbox table)]
  end
  R[Relay] -->|read committed rows| OB
  R -->|publish, retry until ack| K[(Kafka)]
  R -->|mark sent / delete| OB
  K --> C1[Inventory consumer]
  K --> C2[Search indexer]
  C1 --> IX[(inbox / dedupe table)]
```

**Outbox row shape:** `(id UUID, aggregate_type, aggregate_id, event_type, payload JSONB, created_at, published_at NULL)`. The `id` becomes the event ID downstream consumers dedupe on; `aggregate_id` becomes the Kafka partition key so all events for one order stay ordered.

### Relay implementations

**1. Polling publisher.** A loop every 50–500 ms: `SELECT … FROM outbox WHERE published_at IS NULL ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED`, publish, mark published (or delete). `SKIP LOCKED` lets multiple relay workers share the table without double-claiming — though per-partition ordering then requires care (one claimer per aggregate hash, or accept cross-batch reordering and rely on per-aggregate versioning).

**2. CDC tailing (log-based).** Debezium (or DynamoDB Streams, Mongo change streams) reads the database's replication log — Postgres WAL via a logical replication slot, MySQL binlog — and streams committed outbox inserts to Kafka. Debezium's *outbox event router* extracts payload, routes by `aggregate_type`, and keys by `aggregate_id`. No queries against the table at all.

| Dimension | Polling publisher | CDC tailing (Debezium) |
|---|---|---|
| Latency | Poll interval (100 ms – seconds) | Near-real-time (ms, tails the log) |
| DB load | Repeated indexed queries + row updates | Zero query load; reads the WAL/binlog |
| Ordering | Needs care with concurrent pollers | Log order = commit order, per partition |
| Infra complexity | Trivial — a loop in your service | Kafka Connect cluster, connectors, slots |
| Failure surface | Poller crash ⇒ lag, self-heals | Connector crashes, slot bloat, snapshots |
| Cleanup | Poller deletes/marks rows | Separate job deletes; Debezium even supports insert+delete in the same txn (reads inserts from the log regardless) |
| Sweet spot | Few services, modest volume, simple ops | Many services, high volume, existing Kafka Connect investment |

> **Interview tip:** Recommend polling first ("boring, correct, one moving part") and name CDC as the scale-up path. Jumping straight to "Debezium" without being able to explain WAL tailing and replication slots reads as buzzword bingo.

### Delivery semantics downstream

The relay is **at-least-once** by nature: it may crash after publishing but before marking the row, and republish on restart. Broker-side, Kafka's idempotent producer dedupes *retries within a session*, but not a relay restart re-sending row 42. So the end-to-end contract is: **at-least-once delivery, exactly-once effect via consumer dedupe** — every consumer keys idempotency on the outbox `id` carried in the event. This is exactly-once-*ish*, honestly framed; the full decomposition lives in the [exactly-once chapter](/courses/system-design-patterns/consensus-and-coordination/exactly-once-semantics/).

### Inbox pattern (consumer side)

The mirror image: the consumer, in **one local transaction**, inserts the event ID into an `inbox`/`processed_events` table (unique constraint) and applies the state change. A duplicate delivery hits the constraint and is skipped; a crash between insert and commit rolls both back so the redelivery processes cleanly. Outbox on the producer + inbox on the consumer is the complete transactional-messaging handshake — the same mechanism detailed in the [idempotency chapter](/courses/system-design-patterns/consensus-and-coordination/idempotency/). If the consumer's side effect is itself external (an email), the inbox can't protect it — that boundary problem is covered in exactly-once.

> **Pitfall:** Reading unpublished outbox rows with a plain `SELECT` under multiple relay instances double-publishes constantly; forgetting `FOR UPDATE SKIP LOCKED` (or a leader lease) is the classic first-production-incident. The duplicates are *legal* under at-least-once, but a relay that duplicates 5% of traffic will find every consumer that skipped its inbox.

## Variations & Alternatives

- **Raw CDC without an outbox table.** Stream the business tables' changes directly. Generalizes to cache invalidation and search-index sync, but your *internal schema becomes your public event contract* — every column rename breaks consumers. The outbox is the cure: a curated, versioned event payload written on purpose. Rule of thumb: raw CDC for data replication, outbox for domain events.
- **Listen-to-yourself.** The service publishes the event first (to Kafka), and *its own consumer* of that event performs the DB write. One write system (Kafka) at request time, so no dual write — but reads-after-write are stale until the loop completes, and validation must happen before publish. Niche; useful when Kafka is already the source of truth.
- **Event sourcing.** Dissolves the problem: the event *is* the write (append to the event store), and state is a projection. Outbox is unnecessary — but you've adopted a much bigger architectural commitment to fix a small problem.
- **Kafka transactions.** If both "writes" live in Kafka's world (consume topic A, produce topic B + commit offsets), Kafka's transactional producer makes them atomic — no outbox needed. It does nothing for DB + Kafka, which is the case the outbox exists for.
- **Transactional enqueue in the DB** (Postgres `LISTEN/NOTIFY`, or a Postgres-backed queue like SQS-on-RDS patterns / pgmq): keep the queue *in* the database so the enqueue is trivially transactional. Works beautifully until queue throughput outgrows the primary.

## Where It Shows Up in Interviews

- **Any "update DB and notify others" edge:** order events, payment webhooks, search-index sync, cache-invalidation feeds, notification fan-out. The moment your design has an arrow from a service to both a DB and a broker, expect the crash-window question.
- **Saga transport:** each saga step's "commit state + emit event/command" is a dual write; outbox is how [saga](/courses/system-design-patterns/consensus-and-coordination/saga-pattern/) choreography and orchestrator commands are made reliable.
- **Payment systems:** the [payment chapter's](/courses/system-design/commerce-and-transactions/design-a-payment-system/) ledger writes and provider-webhook emissions are the highest-stakes version — a lost `PaymentCaptured` event is unreconciled money.
- **The trap question:** "can't you just publish inside the transaction?" — the expected answer walks all three orderings and shows each one's crash window, then lands on the outbox.

> **Deep dive:** For staff loops, connect outbox to CDC theory: the outbox relay is a tiny, application-level replication log consumer. Debezium just substitutes the database's *actual* replication log. Framing it as "we're reusing the same log-shipping machinery that makes replicas consistent" (DDIA ch. 11's argument) shows you see the pattern behind the pattern.

## Trade-offs & Failure Modes

- **Outbox growth.** The table takes a write per business event; unbounded, it bloats storage and (for polling) index scans. Delete after publish, or partition by day and drop partitions. With Debezium you can even delete immediately in a later transaction — the connector reads inserts from the log, not the table.
- **Relay lag = event lag.** Consumers see events only as fast as the relay runs. Monitor *publish lag* (oldest unpublished row age / replication-slot lag) as a first-class SLO; a stuck relay looks like "downstream is mysteriously frozen" while writes hum along.
- **Ordering is per-aggregate, not global.** Key Kafka messages by `aggregate_id` so one order's events serialize on one partition. Cross-aggregate order is not guaranteed and consumers must not assume it; if a consumer needs it, it needs sequence numbers in payloads.
- **Duplicates are a feature of the contract.** Every consumer without dedupe is a latent double-effect bug — enforce inbox/idempotency as an org-level rule for subscribing to outbox-fed topics.
- **CDC operational surface:** connector restarts and rebalances, *replication-slot bloat* holding WAL on the primary when a connector stalls (can fill the disk — page on slot lag), schema changes breaking serialization, and initial-snapshot storms on big tables.
- **The outbox write isn't free:** it roughly doubles write amplification on the hot path and lives inside your latency budget; batch-heavy flows sometimes move to raw CDC for this reason.

## Interview Follow-up Questions

**Q: Why not publish to Kafka inside the DB transaction and abort if publish fails?**
A: The publish isn't transactional with the DB — after the broker acks, a failed commit can't unsend the event, and a broker outage now blocks all DB writes. You get both a correctness hole and an availability coupling; the outbox removes both.

**Q: Is the outbox exactly-once?**
A: No — it's *atomic capture* plus *at-least-once delivery*. The relay can republish after a crash. Exactly-once *effect* is achieved end-to-end by consumers deduping on the event ID (inbox pattern); claiming more than that is the answer interviewers are testing for.

**Q: How do you guarantee event ordering?**
A: Per aggregate only: monotonic outbox IDs, partition key = `aggregate_id`, so one entity's events land in one partition in commit order. Global ordering is neither guaranteed nor needed; consumers requiring per-aggregate order also handle duplicate-with-old-sequence by ignoring it.

**Q: Polling relay vs Debezium — how do you choose?**
A: Polling for simplicity: one loop, no new infra, latency in the hundreds of ms — fine for most domain events. CDC when you have many outbox-bearing services, tight latency needs, or query load on primaries matters; you pay in Kafka Connect operations (connectors, slots, snapshots).

**Q: The relay dies for an hour. What happens?**
A: Nothing is lost — events accumulate in outbox tables (or WAL) and drain on restart; that durability is the point. The cost is downstream staleness, so alert on oldest-unpublished-age, and watch for the restart burst overwhelming consumers (rate-limit the drain).

**Q: When is Kafka transactions the right tool instead of an outbox?**
A: When the atomic pair is consume+produce entirely inside Kafka (stream processing read-process-write). The moment one leg is a database or an external API, Kafka transactions can't span it and the outbox (or its inverse, the inbox) is the tool.

**Q: What about the consumer that sends an email — can the inbox make that safe?**
A: Not fully: the email send is an external side effect that can't join the inbox transaction, so a crash between send and commit re-sends it. You shrink the window (record intent, send, then mark sent) and rely on provider-side idempotency keys where offered — the boundary problem from the exactly-once chapter.

## Resources

- [microservices.io — Transactional outbox](https://microservices.io/patterns/data/transactional-outbox.html) — the canonical statement of the pattern, with the polling-publisher and log-tailing relay sub-patterns.
- [Debezium — Outbox event router](https://debezium.io/documentation/reference/stable/transformations/outbox-event-router.html) — the production-grade CDC implementation; read alongside their [Reliable Microservices Data Exchange](https://debezium.io/blog/2019/02/19/reliable-microservices-data-exchange-with-the-outbox-pattern/) post.
- [Designing Data-Intensive Applications, ch. 11 (Kleppmann)](https://dataintensive.net/) — "keeping systems in sync" and log-based integration; the theory that makes outbox/CDC one idea.
- [Brandur Leach — Transactionally staged job drains in Postgres](https://brandur.org/job-drain) — the same pattern applied to background jobs, with sharp writing on why "enqueue after commit" is broken.
- [Gunnar Morling — "Why you should not publish events directly from your service"](https://www.decodable.co/blog/revisiting-the-outbox-pattern) — a 2023+ revisit weighing outbox vs listen-to-yourself vs CDC from Debezium's founder.
- [Shopify Engineering — Capturing every change from Shopify's sharded monolith](https://shopify.engineering/capturing-every-change-shopify-sharded-monolith) — CDC at serious scale, including the operational failure modes (lag, snapshots, schema churn) interviewers like to hear named.
