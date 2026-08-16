---
title: "Exactly-Once Semantics"
description: "Why exactly-once delivery is impossible, what systems actually promise — exactly-once processing — and Kafka's machinery dissected honestly."
order: 10
status: complete
chapterType: pattern
difficulty: advanced
tags: [exactly-once, kafka, flink, delivery-semantics, stream-processing, transactions]
companies: [Confluent, Apache-Flink, Uber, LinkedIn, Stripe]
---

## What & Why

The delivery-semantics ladder every messaging system sits on:

| Semantics | Mechanism | Failure behavior |
|---|---|---|
| At-most-once | Fire and forget; no retry | Messages lost on any failure; never duplicated |
| At-least-once | Retry until acknowledged | Never lost; duplicated whenever an ack goes missing |
| "Exactly-once" | — | Not achievable as a *delivery* guarantee |

**Why exactly-once delivery is impossible.** This is the Two Generals problem wearing a message-queue costume. Sender transmits; receiver processes; receiver's acknowledgment is lost. The sender now faces an undecidable choice: retry (possible duplicate — the receiver may have processed it) or don't (possible loss — it may never have arrived). No finite protocol over an unreliable network lets both sides *know* the message was delivered exactly once, because the last ack is always unacknowledged. Every real system therefore picks at-least-once (retry) or at-most-once (don't) at the delivery layer. Tyler Treat's essay title is the interview soundbite: *you cannot have exactly-once delivery.*

**What systems actually promise: exactly-once processing** (Confluent's careful term; also "effectively-once"). Deliver at-least-once, then make duplicates *harmless* — either by deduplication ([idempotency](/courses/system-design-patterns/consensus-and-coordination/idempotency/)) or by binding processing and acknowledgment into one atomic transaction so a redelivered message is recognized or its partial effects never became visible. The observable *effect* happens once even though delivery may happen many times.

Interviewers ask this to separate candidates who repeat vendor marketing from those who can decompose it. "Kafka supports exactly-once — is that real?" has a precise answer: yes, *within a strictly bounded domain*, and knowing the boundary is the whole game. It matters most where double-effect is money: billing pipelines, metering, ledger updates — the exact terrain of the [payment system](/courses/system-design/commerce-and-transactions/design-a-payment-system/) and [Amazon checkout](/courses/system-design/commerce-and-transactions/design-amazon/) chapters, whose consistency stories are literally at-least-once delivery + [outbox](/courses/system-design-patterns/consensus-and-coordination/outbox-pattern-and-transactional-messaging/) + idempotent consumers.

> **Interview tip:** When the phrase "exactly-once" appears, immediately split it: "exactly-once *delivery* is impossible (Two Generals); exactly-once *processing* is achievable inside a transactional domain; end-to-end you get *effectively-once* via idempotence." That thirty-second taxonomy is the filter the question exists to apply.

## How It Works

### Kafka's version, dissected

Kafka's "exactly-once semantics" (KIP-98, 2017) is three cooperating mechanisms:

**1. Idempotent producer — dedupes *broker-side* on retry.** Each producer gets a producer ID (PID); every batch carries a per-partition **sequence number**. The broker accepts sequence n+1 after n and discards duplicates from retries (network blips, leader failovers). This closes the classic "produce retried after a lost ack ⇒ duplicate in the log" hole. Scope: one producer session, one partition — it does *not* dedupe application-level re-sends (your relay re-publishing outbox row 42 is a new message with a new sequence).

**2. Transactions — atomic read-process-write.** The consume-transform-produce loop's atomic unit is: *the messages produced to output topics* + *the consumer offset commit for input topics* (offsets are themselves writes to an internal topic, so one transactional machinery covers both). A transaction coordinator (broker-side module, per `transactional.id`) runs a two-phase-commit-like protocol, writing commit/abort **markers** into each touched partition. Crash mid-transaction ⇒ abort ⇒ neither outputs nor offset commit become visible ⇒ reprocessing from the old offset is *not* a duplicate, because the first attempt's outputs never counted. The `transactional.id` gives producers a stable identity across restarts; a new incarnation's **epoch bump fences zombie** predecessors so a paused-then-resumed old process can't commit stale work.

**3. `read_committed` consumers.** Downstream consumers buffer/skip messages from open or aborted transactions, delivering only committed data. Without this, the atomicity upstream is invisible.

```mermaid
flowchart LR
  IT[(Input topic)] --> P[Stream processor]
  subgraph TX[One Kafka transaction]
    P -->|produce| OT[(Output topic)]
    P -->|commit offsets| CO[(__consumer_offsets)]
  end
  TC[Transaction coordinator] -->|commit / abort markers| OT
  TC -->|markers| CO
  OT --> RC[Consumer, read_committed]
  P -.->|crash before commit| AB[abort: outputs invisible, offsets unmoved, replay is clean]
```

**The honest framing:** delivery from broker to processor is still at-least-once (the processor re-reads after a crash). What's exactly-once is the *visible effect inside Kafka* — committed output records and offsets move in lockstep. Flink achieves the equivalent for stateful computation with Chandy-Lamport-style checkpoint barriers plus transactional/two-phase sinks: on failure it rewinds state *and* input position to the last consistent snapshot, so reprocessing replaces, rather than duplicates, uncommitted work.

### The boundary problem

The transaction can only cover writes to systems that participate in it. The moment your processor does something *outside* the transactional domain, the guarantee stops:

- Sends an **email** or SMS → replay after a pre-commit crash sends it again. **Emails can't be unsent** and can't be aborted retroactively.
- Calls an external **HTTP API**, moves money at a gateway, mutates a non-transaction-aware DB → same story.

For external writes you're back to the two honest tools: make the write **idempotent** at the receiver (upsert keyed by event ID; pass an idempotency key to the gateway), or accept at-least-once and reconcile. This is the same lesson as the outbox pattern's consumer side, and it's why "exactly-once" pipelines still require the idempotency chapter.

### The end-to-end argument

Saltzer, Reed, and Clark (1984): correctness guarantees implemented in the middle of a system are at best optimizations — only the **endpoints** can enforce the property end-to-end, because only they see the full effect. Applied here: Kafka can make broker-internal hops exactly-once, but your pipeline is source → Kafka → processor → sink → side effects, and the guarantee is the *minimum across hops*. A duplicate ingested before Kafka (client retried the original HTTP POST) sails through the most perfect transactional pipeline as two distinct, exactly-once-processed events. End-to-end effectively-once therefore requires an end-to-end identity — a stable event ID minted at the true source (the client's idempotency key) and honored by dedupe at the final sink.

> **Pitfall:** Enabling `processing.guarantee=exactly_once_v2` in Kafka Streams and declaring the *system* exactly-once. The flag governs the Kafka-to-Kafka core only. Audit every arrow that leaves Kafka — DB writes, caches, notifications, third-party calls — each one needs its own idempotence story or it's an at-least-once hole in an "exactly-once" pipeline.

## Variations & Alternatives

- **Effectively-once via idempotent sinks — the pragmatic default.** Skip transactions; run plain at-least-once and make the sink an upsert keyed by event ID (`INSERT … ON CONFLICT (event_id) DO NOTHING`, versioned puts). Simpler, faster, and — unlike Kafka transactions — it survives crossing system boundaries. Most production "exactly-once" is this.
- **Transactional sink via outbox-in-reverse (inbox):** the consumer commits event ID + state change in one DB transaction — exactly-once *effect* in the consumer's database from at-least-once delivery. The microservices equivalent of stream-processor transactions.
- **Exactly-once state updates vs exactly-once side effects.** Flink/Kafka Streams give the first (rewindable internal state — counts, windows, joins). Nobody gives the second for non-transactional external effects; the side effect is always the hard part because it can't be rewound.
- **At-most-once on purpose:** metrics sampling, best-effort notifications — where a duplicate is worse than a loss, or neither matters. Cheapest option; underused.
- **Dedupe-window services** (e.g., a Redis/Bloom-filter ID cache in front of a sink) as a probabilistic middle ground — honest framing: it *shrinks* the duplicate window to the cache's retention/accuracy, it doesn't close it.

### Decision table — how much machinery does the use case need?

| Use case | Duplicate cost | Right level | Machinery |
|---|---|---|---|
| Metrics / logs / analytics events | Negligible (aggregates tolerate noise) | At-least-once, no dedupe | Nothing extra |
| Search-index / cache sync | Zero (overwrite converges) | Naturally idempotent sink | Upsert by document ID |
| Order/state propagation between services | Real (double fulfillment) | Effectively-once | Outbox + inbox dedupe on event ID |
| Billing / metering aggregation in-stream | Money | Exactly-once processing | Kafka transactions / Flink checkpoints + transactional or idempotent sink |
| Payment capture via external gateway | Money + irreversibility | End-to-end idempotence | Client-minted idempotency key passed through every hop; reconciliation job as backstop |
| Email / SMS notification | Annoyance, not corruption | At-least-once + best-effort dedupe | Send-log keyed by (user, event), accept rare double-sends |

## Where It Shows Up in Interviews

- **Stream-pipeline designs** — click-fraud counting, usage metering, billing rollups: "what happens when a worker dies mid-batch?" The strong answer names replay, then shows why the sink doesn't double-count (transactional offsets or idempotent upsert).
- **The direct challenge:** "Kafka claims exactly-once — is that real?" Expected: yes for read-process-write within Kafka (idempotent producer + transactions + read_committed), no across external boundaries, impossible as pure delivery.
- **Payment systems:** the [payment chapter's](/courses/system-design/commerce-and-transactions/design-a-payment-system/) ledger must apply each capture event exactly once — the interview answer chains client idempotency key → outbox → at-least-once bus → inbox dedupe at the ledger, i.e., this chapter end to end.
- **Cross-links interviewers reward:** duplicates exist because delivery is at-least-once (this chapter) → handlers dedupe ([idempotency](/courses/system-design-patterns/consensus-and-coordination/idempotency/)) → events are captured atomically ([outbox](/courses/system-design-patterns/consensus-and-coordination/outbox-pattern-and-transactional-messaging/)) → multi-step flows compensate ([saga](/courses/system-design-patterns/consensus-and-coordination/saga-pattern/)). Presenting them as one toolkit is a staff signal.

> **Deep dive:** Know why Kafka's transactions aren't textbook 2PC-with-its-problems: participants are Kafka's own brokers (no heterogeneous resource managers), the coordinator's decision is durably logged in an internal topic and recovers with the broker, and consumers rather than locks provide isolation (`read_committed` filtering plus the LSO — last stable offset — capping reads while transactions are open). The known cost: an open transaction stalls `read_committed` consumers at the LSO, so a hung producer raises tail latency for everyone downstream — bounded by `transaction.timeout.ms`, after which the coordinator aborts and fences it.

## Trade-offs & Failure Modes

- **Latency and throughput cost of Kafka transactions:** coordinator round trips, transaction markers in every touched partition, and consumers waiting on the LSO. Commit interval becomes the pipeline's latency floor (100 ms-ish commits are typical; sub-10 ms budgets rule transactions out). At-least-once + idempotent sink often wins the benchmark *and* the operability comparison.
- **Zombie and fencing complexity:** stable `transactional.id` management across deploys/rescales; a mis-scoped ID either loses fencing (duplicates) or fences live instances (spurious aborts). Kafka Streams' v2 (KIP-447) moved to per-consumer-group fencing largely to tame this.
- **Checkpoint-replay re-executes side effects:** anything non-transactional a Flink job did between the last checkpoint and a crash happens again on recovery. Two-phase-commit sinks (Kafka, Iceberg) close this for supported systems; `print`/HTTP/email effects stay at-least-once forever.
- **Dedupe state growth:** exact dedupe over an unbounded stream needs unbounded IDs. Every practical system bounds it — TTLs, retention windows, Bloom filters — and every bound *reopens a duplicate window* for arrivals older than it. State the window ("we dedupe within 7 days; reconciliation catches the tail") instead of claiming perfection.
- **The guarantee silently narrows:** teams enable exactly-once for the Kafka core, then bolt on a Redis counter or a webhook call inside the processor. The system's real guarantee just dropped to at-least-once at that arrow, and nothing warns you — only architectural review catches it.
- **False security displaces reconciliation:** even "exactly-once" pipelines moving money keep an independent reconciliation job (compare source totals vs sink totals). Treating the streaming guarantee as a reason to skip reconciliation is how metering bugs become revenue incidents.

## Interview Follow-up Questions

**Q: Prove exactly-once delivery is impossible in one minute.**
A: Two Generals: the final acknowledgment can itself be lost, so the sender can never distinguish "processed, ack lost" from "never arrived." Retrying risks a duplicate; not retrying risks a loss; no finite exchange resolves it. Hence delivery is at-least-once or at-most-once, and "exactly-once" must be built above delivery.

**Q: What exactly does Kafka's idempotent producer protect against — and not?**
A: It dedupes broker-side using per-partition sequence numbers under a producer ID, eliminating duplicates from *producer retries* within a session. It does not cover application-level re-sends (new session or new `send()` call = new sequence), cross-partition atomicity, or the consumer side — those need transactions and dedupe respectively.

**Q: What does `transactional.id` actually do?**
A: It gives a producer a durable identity so the coordinator can recover its transaction state across restarts and, via epoch bumping, *fence zombies* — an old instance that wakes up and tries to commit is rejected. Without stable IDs, a partitioned-then-healed producer could commit a transaction that duplicates its successor's work.

**Q: Design exactly-once billing aggregation from usage events.**
A: Stable event IDs minted at ingestion (client idempotency key); Kafka Streams/Flink with exactly-once processing for windowed aggregation so state and offsets move atomically; sink writes as idempotent upserts keyed by (customer, window); `read_committed` downstream; plus a daily reconciliation comparing raw event sums to billed sums — machinery *and* a backstop.

**Q: The processor must send an email per event — how do you handle exactly-once there?**
A: You can't, honestly — the send is outside any transaction and can't be unsent. I minimize duplicates: transactionally record "intent to send" keyed by event ID, send, then mark sent; a crash between send and mark re-sends at most that one email. I'd state the residual window and confirm with product that a rare duplicate email is acceptable.

**Q: When is at-least-once + idempotent sink better than Kafka transactions?**
A: Whenever the sink can be keyed by event ID — you get the same effective guarantee with lower latency (no markers/coordinator), simpler operations, and, crucially, it extends across system boundaries where Kafka transactions can't follow. Transactions earn their cost for multi-topic atomicity and non-idempotent aggregations inside Kafka.

**Q: Where does the end-to-end argument bite in a real pipeline?**
A: At both edges: a client retrying the original ingest POST creates two "distinct" events that a perfect pipeline processes perfectly twice, and a non-transactional sink duplicates on replay. Only an endpoint-to-endpoint identity — client-minted key, deduped at ingestion and at the final sink — closes it; the middle can't.

**Q: Your dedupe store TTLs at 24 h and a partner replays a 3-day-old batch. What saves you?**
A: Defense in depth: natural-identity constraints at the sink (one ledger entry per charge ID regardless of dedupe-cache state) and reconciliation. The TTL'd cache is an optimization layer; the durable business-key constraint is the actual invariant.

## Resources

- [Tyler Treat — "You Cannot Have Exactly-Once Delivery"](https://bravenewgeek.com/you-cannot-have-exactly-once-delivery/) — the crisp impossibility argument and the delivery-vs-processing distinction; the framing device for the whole interview answer.
- [Confluent — "Exactly-Once Semantics Are Possible: Here's How Kafka Does It" (Neha Narkhede)](https://www.confluent.io/blog/exactly-once-semantics-are-possible-heres-how-apache-kafka-does-it/) — KIP-98 explained by its authors: idempotent producer, transactions, read_committed.
- [Confluent — "Transactions in Apache Kafka"](https://www.confluent.io/blog/transactions-apache-kafka/) — the coordinator protocol, markers, LSO, and zombie fencing in implementation-level detail.
- [Flink blog — "An Overview of End-to-End Exactly-Once Processing in Apache Flink"](https://flink.apache.org/2018/02/28/an-overview-of-end-to-end-exactly-once-processing-in-apache-flink-with-apache-kafka-too/) — checkpoint barriers plus the two-phase-commit sink, i.e., the other major implementation.
- [Saltzer, Reed & Clark — "End-to-End Arguments in System Design" (1984)](https://web.mit.edu/Saltzer/www/publications/endtoend/endtoend.pdf) — the classic paper; §on reliable delivery maps one-to-one onto this chapter.
- [Kafka docs — Semantics under failures](https://kafka.apache.org/documentation/#semantics) — the primary-source statement of what each configuration actually guarantees; worth quoting precisely.
- [Pat Helland — "Life Beyond Distributed Transactions" (CIDR 2007)](https://queue.acm.org/detail.cfm?id=3025012) — why at-least-once + idempotence, not distributed transactions, is the scalable architecture; the intellectual backbone of this whole module.
