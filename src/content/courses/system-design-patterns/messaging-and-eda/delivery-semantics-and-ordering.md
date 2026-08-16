---
title: "Delivery Semantics & Ordering Guarantees"
description: "At-most / at-least / exactly-once defined by the ack-timing failure window, ordering from global to per-key, and the ack/commit design space that decides which you get."
order: 3
status: complete
chapterType: pattern
difficulty: advanced
tags: [exactly-once, idempotency, ordering, kafka, acks]
companies: [Stripe, PhonePe, Netflix, Uber, Confluent]
---

## What & Why

Every message system makes two promises you must pin down precisely: **how many times** a message can be delivered, and **in what order**. Vague answers here ("we use Kafka, so it's exactly-once and ordered") are the fastest way to lose a distributed-systems interview, because both guarantees are subtler than the slogans.

The delivery guarantees are defined entirely by **what happens in the failure window** — the gap between processing a message and acknowledging it. Move the acknowledgement to one side of processing and you get at-most-once; move it to the other and you get at-least-once. There is no third knob. "Exactly-once" is then a property you *engineer on top*, not a delivery mode a broker hands you.

Ordering is likewise not one guarantee but a scale: **global**, **per-partition**, or **per-key** — and the strongest one (global) is the one that doesn't scale. This chapter defines each precisely by its mechanism, so you can map a business requirement to the exact semantics it needs and no more.

> **Interview tip:** The sentence that signals seniority: "Exactly-once *delivery* is impossible across an unreliable network; exactly-once *processing* is achievable with at-least-once delivery plus idempotency or transactions." Say it early — it reframes the whole conversation from magic to engineering.

## How It Works

### The three delivery contracts, by ack timing

A consumer does two things per message: **process** it (run side effects) and **acknowledge** it (tell the broker to stop redelivering). The order of those two operations, and where a crash lands, defines the guarantee.

**At-most-once — acknowledge *before* processing.** The consumer commits the offset, then processes. If it crashes in the window after ack but before processing completes, the message is gone — the broker won't redeliver an acked message. Zero duplicates, possible loss. Fine for high-volume, loss-tolerant data (metrics samples, best-effort telemetry).

**At-least-once — acknowledge *after* processing.** The consumer processes, then commits. If it crashes after processing but before the ack, the broker redelivers on restart — the side effect runs again. No loss, possible duplicates. This is the **pragmatic default** for anything that matters.

```mermaid
sequenceDiagram
    participant B as Broker
    participant C as Consumer
    Note over B,C: At-least-once (ack after process)
    B->>C: deliver msg (offset 42)
    C->>C: process (side effect runs)
    Note right of C: 💥 crash here → redelivered → duplicate
    C->>B: commit offset 42
    Note over B,C: At-most-once (ack before process)
    B->>C: deliver msg (offset 42)
    C->>B: commit offset 42
    Note right of C: 💥 crash here → message lost
    C->>C: process
```

**Exactly-once processing — the engineered third option.** You cannot make the network deliver exactly once (a lost ack is indistinguishable from a lost message, so the sender must retry, so duplicates are inevitable). What you *can* do is make **duplicate deliveries have no additional effect**, so the observable outcome is as if each message were processed once. Two mechanisms:

- **Idempotent consumer:** the side effect is safe to repeat. Either it's naturally idempotent (`SET status = 'shipped'`), or you dedupe on an **idempotency key** — record processed message IDs and skip repeats. See [Idempotency](/courses/system-design-patterns/consensus-and-coordination/idempotency/).
- **Transactional / atomic commit:** the side effect and the offset commit happen in one atomic step, so "processed but not acked" (the duplicate window) can't occur. Kafka's transactions (read-process-write) and the [outbox pattern](/courses/system-design-patterns/consensus-and-coordination/outbox-pattern-and-transactional-messaging/) are the two standard forms.

The deep mechanics of transactional exactly-once — Kafka's transaction coordinator, producer epochs, `read_committed` isolation — are covered in [Exactly-Once Semantics](/courses/system-design-patterns/consensus-and-coordination/exactly-once-semantics/); this chapter stays at the level of *which* semantics a design needs.

### The ack / commit design space

The delivery contract falls out of a handful of concrete design choices:

| Choice | At-most-once | At-least-once |
|---|---|---|
| Commit timing | Before processing | After processing |
| Auto vs manual commit | Auto-commit (periodic, offset moves regardless of processing) | Manual commit after side effect confirmed |
| On consumer crash | Message lost | Message redelivered |
| Duplicates possible? | No | Yes → need idempotency |
| Loss possible? | Yes | No |

The subtle trap is **auto-commit**. Kafka's default `enable.auto.commit=true` periodically commits the *latest polled* offset on a timer — which can commit messages you haven't finished processing (at-most-once-ish, silent loss) *or* re-deliver a batch you partly processed (duplicates), depending on where the crash lands. For anything correctness-sensitive, use **manual commit after the side effect is durably done**, giving clean at-least-once.

### Where duplicates actually come from

- **Producer retries.** The producer sends, the broker persists, the ack is lost in the network; the producer retries and the broker stores a second copy. (Kafka's idempotent producer fixes *this specific* source with a producer ID + sequence number — dedupe on the broker.)
- **Consumer crash before ack.** The at-least-once window above.
- **Rebalances.** When a consumer group rebalances (a member joins/leaves), in-flight-but-uncommitted messages get reassigned and reprocessed by the new owner.

Every one of these is a lost-ack or reassigned-work problem — hence "you will get duplicates; design for them."

### Ordering guarantees, precisely

Ordering has three scopes, strongest first:

- **Global (total) order** — every consumer sees *all* messages in the same single order. Requires funneling all messages through **one** sequencer/partition, because two partitions consumed in parallel have no cross-partition order. That single lane is a throughput ceiling and a single point of contention — **global order does not scale**, which is exactly why real systems avoid needing it.
- **Per-partition order** — messages within one partition are strictly ordered; across partitions, no guarantee. This is Kafka's actual promise. Throughput scales with partition count, but only intra-partition order is preserved.
- **Per-key order** — messages sharing a **partition key** (`user_id`, `account_id`) are routed to the same partition and thus strictly ordered *relative to each other*, while different keys spread across partitions and run in parallel. This is the sweet spot: you get order exactly where the business needs it (all events for *one* account) and parallelism everywhere else.

```mermaid
flowchart LR
    P[Producer] -->|hash key % N| P0[Partition 0<br/>key: acct-A]
    P -->|hash key % N| P1[Partition 1<br/>key: acct-B]
    P -->|hash key % N| P2[Partition 2<br/>key: acct-C]
    P0 --> C0[Consumer 0<br/>ordered per key]
    P1 --> C1[Consumer 1]
    P2 --> C2[Consumer 2]
```

The interview one-liner: **ordering is a per-key property, not a global one.** You almost never need "all events in the system in order"; you need "all events for *this* entity in order," which per-key partitioning gives you cheaply. SQS FIFO expresses the same idea as **message groups** — order preserved within a `MessageGroupId`, parallelism across groups.

> **Deep dive:** Per-key ordering and at-least-once interact: a redelivered message can be reprocessed *out of order relative to later messages already handled* if you're not careful (you reprocess event 5 after event 6 committed). The fix is consumer-side idempotency that's also **monotonic** — track the last-applied sequence per key and drop anything not strictly newer (last-write-wins by version), so a stale redelivery is ignored rather than clobbering newer state.

### Redelivery and poison-pill interaction

At-least-once means redelivery, and redelivery has a dark corner: a message that **always fails** (malformed payload, a bug in the handler) gets redelivered forever, blocking the partition behind it (**head-of-line blocking**) and burning retries. That's a **poison pill**. After N failed attempts you must route it to a [Dead Letter Queue](/courses/system-design-patterns/messaging-and-eda/dead-letter-queues-and-poison-pills/) so the stream can advance — the DLQ is the pressure-release valve that makes at-least-once safe in practice. The tension: aggressive retries help transient failures but amplify poison pills; a bounded retry count plus DLQ resolves it.

### Causal ordering and consumer-side reordering

Sometimes per-key isn't enough because causality spans keys ("payment authorized" must precede "order shipped," but they key differently). Options:

- **Co-locate by a shared key** — route causally-related events to the same partition (key both on `order_id`), restoring per-key order over the causal set.
- **Consumer-side reordering** — attach **sequence numbers / logical timestamps** and have the consumer buffer and reassemble in order, holding a message until its predecessor arrives. Correct but adds latency and buffer memory, and needs a timeout for gaps.
- **Version vectors / last-write-wins** — when strict order is too expensive, tag events with a version and let the consumer resolve conflicts by keeping the highest version, tolerating out-of-order arrival entirely.

## Variations & Alternatives

- **Kafka transactions (read-process-write)** — atomically consume, produce, and commit offsets, giving exactly-once *within* a Kafka-to-Kafka pipeline. Costs throughput and adds latency; worth it for stream-processing topologies, overkill for a simple consumer that can be idempotent.
- **Outbox + idempotent consumer** — the workhorse for service-to-service: write business state and an outbox row in one DB transaction, relay to the broker, dedupe on the consumer. Achieves effectively-once across a heterogeneous stack without distributed transactions.
- **Dedupe table with TTL** — store processed message IDs for a bounded window (long enough to cover the maximum redelivery delay); reject repeats. Simple, storage-bounded, the most common idempotency implementation.
- **Ordering relaxation** — accept unordered delivery and reconcile with version numbers / LWW when the cost of enforced order (single partition, no parallelism) exceeds its value.

## Where It Shows Up in Interviews

- **Payments and ledgers** — "can we double-charge?" is the at-least-once-plus-idempotency question in disguise. Answer: at-least-once delivery, idempotency key on the charge, dedupe before the side effect.
- **Inventory decrements / order state machines** — ordering per `sku` or `order_id`, plus idempotent handlers so a redelivery doesn't decrement twice.
- **"What happens if the consumer crashes mid-message?"** — the canonical probe; walk the ack-timing diagram and name which guarantee each choice yields.
- **Cross-topic causality** — "event A on topic X must precede event B on topic Y" tests whether you know per-partition order doesn't span topics, and reach for co-location or sequence numbers.

## Trade-offs & Failure Modes

- **Exactly-once machinery costs throughput and latency.** Transactions, coordinator round-trips, and `read_committed` isolation are real overhead. The pragmatic default — **at-least-once + idempotency** — is cheaper and covers most cases; reserve transactional EOS for when idempotency is genuinely hard to achieve at the consumer.
- **Hot keys from ordering.** Per-key ordering funnels one key's traffic to one partition; a celebrity key (a viral account, a mega-merchant) overloads that single partition while others idle. Mitigate by sub-keying hot entities (`account_id + bucket`) where per-key order can be relaxed, or accepting the hot partition where it can't.
- **Head-of-line blocking.** In strict per-partition/per-group order, one stuck message blocks everything behind it. SQS FIFO blocks the whole message group; Kafka blocks the partition. The DLQ escape hatch trades strict order for liveness — you must decide which matters more per stream.
- **Auto-commit silently breaking your guarantee.** The most common real bug: assuming at-least-once while auto-commit quietly drops or duplicates around crashes. Always reason explicitly about commit timing.

> **Pitfall:** "Exactly-once" as a broker checkbox. Enabling Kafka's idempotent producer or EOS does *not* make your end-to-end pipeline exactly-once if your consumer's side effect (a REST call to a payment gateway, a non-transactional DB write) isn't idempotent or transactional. The guarantee is only as strong as its weakest link — the external side effect is almost always that link.

### Decision table: requirement → semantics

| Business requirement | Delivery | Ordering | Extra machinery |
|---|---|---|---|
| Metrics / telemetry (loss OK) | At-most-once | None | Auto-commit fine |
| Notifications / emails | At-least-once | None | Dedupe key (avoid double-send) |
| Payment / charge | At-least-once | Per-key (per account) | Idempotency key on side effect |
| Ledger / account balance | At-least-once | Per-key, strict | Idempotency + monotonic version |
| Order lifecycle state machine | At-least-once | Per-key (per order) | Idempotent handler + DLQ |
| Cross-entity causal flow | At-least-once | Co-located key or seq numbers | Consumer-side reordering |
| Bank statement export (all in order) | At-least-once | Global (accept the throughput cost) | Single partition / sequencer |

The discipline this table encodes: **ask for the weakest semantics that satisfy the requirement.** Global order and transactional exactly-once are expensive; most requirements are met by at-least-once + per-key order + idempotency.

## Interview Follow-up Questions

**Q: Why is exactly-once delivery impossible but exactly-once processing achievable?**
A lost acknowledgement is indistinguishable from a lost message, so the sender must retry — guaranteeing possible duplicates on the wire. You can't prevent duplicate *delivery*, but you can make duplicate *processing* have no additional effect via idempotency or an atomic process-and-commit, yielding exactly-once *effects*.

**Q: Design an idempotency key for a payment consumer.**
Use a client-supplied, request-stable key (e.g., `order_id + attempt` or a UUID the client generates once). Before executing the charge, atomically insert the key into a dedupe store (unique constraint); if it already exists, return the prior result instead of re-charging. Store the key with the outcome so retries are answered identically.

**Q: How do you size the dedupe/idempotency window?**
Cover the maximum possible redelivery delay: the longest a message can sit before final redelivery (retry backoff × max attempts, plus broker retention and consumer downtime), with margin. Too short and a late redelivery slips past as a "new" message; too long and the dedupe store grows unbounded. TTL entries just past the worst-case window.

**Q: You need ordering across two topics — how?**
Per-partition order doesn't span topics, so either co-locate the causally-related events onto one topic/partition by a shared key, or attach sequence numbers / logical timestamps and reorder on the consumer (buffer until the predecessor arrives, with a gap timeout). If order can be relaxed, use versions and last-write-wins instead.

**Q: Retries conflict with ordering — how do you reconcile?**
A blind retry of a failed message can reorder it after later messages already processed. Enforce monotonicity at the consumer: track the last-applied sequence/version per key and ignore anything not strictly newer, so a stale redelivery is dropped. For strict pipelines, pause the partition on failure and retry in place (accepting head-of-line blocking) rather than skipping ahead, and route to a DLQ after N attempts.

**Q: A single message keeps failing and blocks the partition — what do you do?**
That's a poison pill. Bound retries and, after N attempts, move it to a Dead Letter Queue so the partition advances; alert and inspect the DLQ out of band. This trades strict in-order processing of that one message for liveness of everything behind it — usually the right call.

**Q: When is at-most-once actually the right choice?**
High-volume, loss-tolerant data where a duplicate is worse or as-bad-as a drop, and latency/throughput dominate — e.g., metric samples, best-effort telemetry, or a cache-warming stream. You accept occasional loss to avoid the cost and complexity of dedupe.

## Resources

- [Confluent — Exactly-Once Semantics Are Possible: Here's How Kafka Does It](https://www.confluent.io/blog/exactly-once-semantics-are-possible-heres-how-apache-kafka-does-it/) — the definitive walkthrough of idempotent producers and transactions, and precisely why delivery vs processing differ.
- [Tyler Treat — You Cannot Have Exactly-Once Delivery](https://bravenewgeek.com/you-cannot-have-exactly-once-delivery/) — the clearest argument for why the network makes exactly-once *delivery* impossible, forcing the idempotency-at-the-consumer approach.
- [Stripe — Designing robust and predictable APIs with idempotency](https://stripe.com/blog/idempotency) — production idempotency-key design: scope, storage, and replaying identical responses; the model answer for the payment follow-up.
- [AWS — Amazon SQS FIFO queues (message groups & dedup)](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/FIFO-queues.html) — the cleanest statement of per-group ordering and content-based deduplication, a useful contrast to Kafka partitions.
- [Kafka Documentation — Message Delivery Semantics](https://kafka.apache.org/documentation/#semantics) — the primary source on at-most / at-least / exactly-once and the auto-commit pitfalls, straight from the broker's own contract.
- [Jack Vanlightly — Hunting for inconsistencies in replicated messaging](https://jack-vanlightly.com/blog/2021/5/29/quorum-based-consensus-and-message-ordering) — deep, correctness-focused treatment of ordering and replication that grounds the "global order doesn't scale" claim.
