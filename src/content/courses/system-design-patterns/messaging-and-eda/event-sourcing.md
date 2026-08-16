---
title: "Event Sourcing"
description: "State as an append-only event log: fold/replay mechanics, snapshots, upcasting, projections — and the honest costs interviewers probe."
order: 5
status: complete
chapterType: pattern
difficulty: advanced
tags: [event-sourcing, audit-log, projections, snapshots, upcasting, ddd]
companies: [Walmart, Zerodha, Klarna, Netflix, Stripe]
---

## What & Why

In a CRUD system, the database stores **current state** and every update destroys the previous value. `UPDATE accounts SET balance = 90` tells you nothing about whether that was a deposit, a fee, or a correction — the history is gone.

**Event sourcing** inverts this: the source of truth is an **append-only log of events** — immutable facts about things that happened — and current state is *derived* by replaying them. Formally:

```
current_state = fold(apply, initial_state, events)
```

Nothing is ever updated or deleted; changing state means appending a new event. The bank ledger is the mental model: accountants have event-sourced for centuries. You don't erase a ledger line, you append a correcting entry.

Why accept this indirection? Three superpowers fall out for free:

- **Perfect audit trail.** Every state change has a first-class record of what happened, when, triggered by whom, with what payload. For ledgers, trading systems (Zerodha), payments (Klarna, Stripe), and anything regulated, this isn't a nice-to-have — the audit log *is* the requirement, and event sourcing makes it the primary artifact instead of a bolted-on, drift-prone `audit_log` table.
- **Temporal queries and debugging.** "What was this account's balance on March 3?" — replay events up to March 3. "How did this order reach this bizarre state?" — read its event stream; the bug report writes itself. You can copy production events into a test and replay the exact sequence that triggered the defect.
- **Retroactive derivation.** Product asks for a new report over the last two years. With CRUD, that data was never captured. With an event log, you build a new projection and replay history through it.

## How It Works

### The write path

1. A **command** arrives (`WithdrawMoney {amount: 50}`) — an intent, which may be rejected.
2. Load the aggregate's current state: read its event **stream** (all events for `account-123`), optionally starting from a snapshot, and fold.
3. **Validate invariants** against that state (sufficient balance?).
4. Emit new **events** (`MoneyWithdrawn {amount: 50}`) — facts, past tense, which cannot be rejected, only recorded.
5. **Append** to the stream with **optimistic concurrency**: "append at version 43, expecting stream version 42." If another writer got there first, the append fails and the command retries against fresh state. This is the mechanism that protects invariants without long-lived locks.

```mermaid
flowchart LR
    C[Command<br/>WithdrawMoney 50] --> A[Aggregate<br/>account-123]
    ES[(Event Store<br/>append-only streams)] -- "load events / snapshot" --> A
    A -- "validate invariants,<br/>append MoneyWithdrawn @v43" --> ES
    ES -- subscription --> P1[Balance projector]
    ES -- subscription --> P2[Statement projector]
    P1 --> R1[(balances table)]
    P2 --> R2[(search index / statements)]
    Q[Queries] --> R1
    Q --> R2
```

### Worked example: bank account

| # | Event | Payload | Balance after fold |
|---|---|---|---|
| 1 | `AccountOpened` | `{owner: "asha", currency: "INR"}` | 0 |
| 2 | `MoneyDeposited` | `{amount: 100}` | 100 |
| 3 | `MoneyWithdrawn` | `{amount: 30}` | 70 |
| 4 | `FeeCharged` | `{amount: 5, reason: "atm"}` | 65 |
| 5 | `MoneyDeposited` | `{amount: 200}` | 265 |

The `balance` column never exists as authoritative state — it is `fold(+deposit, -withdrawal, -fee)` over the stream. Balance on any past date = fold up to that date. Why the balance is 265 = read rows 1–5. A disputed fee = event 4 is the evidence, and the correction is a *new* `FeeRefunded` event — never an edit.

> **Interview tip:** Use past-tense event names (`OrderShipped`, not `ShipOrder`) and let the grammar carry the semantics: commands are requests that can fail; events are history that cannot. Interviewers use this vocabulary check to gauge whether you've actually built one.

### Snapshots: bounding replay cost

An aggregate with 500k events (an exchange order book, a hot account) cannot re-fold everything per command. A **snapshot** is a cached fold result stored every N events (N = 100–1000 is typical): load `snapshot @v499,900` + 100 events instead of 500k. Key discipline: snapshots are **disposable derived data**, never truth — you can delete them all and rebuild from events. That also means snapshot schema changes are trivial (throw away, re-fold), while event schema changes are not (below).

### Event schema design and versioning

Events live forever, so their schemas are your longest-lived API:

- **Facts, not deltas of intent:** capture business meaning (`FeeCharged {reason}`), not row diffs (`BalanceChanged {-5}`). The reason is the audit value.
- **Self-contained enough to fold:** include what `apply` needs without reaching into other aggregates.
- **Versioning via upcasting:** you can never rewrite the millions of stored `MoneyWithdrawn_v1` events. When the shape must change (say v2 adds `channel`), you write an **upcaster** — a pure function `v1 → v2` applied on read (defaulting `channel: "unknown"`) — so domain code only ever sees the latest version. Upcasters chain (`v1→v2→v3`) and accumulate for the lifetime of the system: this is the long-term tax of event sourcing. Prefer additive, optional fields to avoid minting versions at all.

### Projections and read models

Folding streams answers "state of aggregate X" but is terrible at "all accounts with balance > 10,000." **Projections** solve queries: subscribers consume the event log and maintain query-shaped **read models** — a SQL `balances` table, an Elasticsearch index, a fraud-feature store — each tracking a **checkpoint** (last processed position) so it can resume or be rebuilt from event zero. Projections are eventually consistent with the log, which is precisely the [CQRS](/courses/system-design-patterns/messaging-and-eda/cqrs/) read side; the projection concept itself is a log-fed [materialized view](/courses/system-design-patterns/storage-engines/denormalization-and-materialized-views/).

> **Deep dive:** Projection updates must be idempotent or transactionally paired with the checkpoint, because a projector that crashes between "write row" and "save checkpoint" will reprocess events on restart — the same at-least-once problem as any [message consumer](/courses/system-design-patterns/consensus-and-coordination/idempotency/). Store the checkpoint in the same transaction as the read-model write and the problem disappears.

## Variations & Alternatives

- **Full event sourcing:** the log is the *only* truth; state is always derived. Maximum superpowers, maximum tax.
- **CRUD + event-carried audit log:** a normal database plus events published via the [outbox pattern](/courses/system-design-patterns/consensus-and-coordination/outbox-pattern-and-transactional-messaging/) or CDC. You get integration events and decent audit without replay mechanics — the right default for most systems, and a strong interview answer when audit is a requirement but temporal reconstruction isn't.
- **Event sourcing per bounded context:** sourcing only the subdomains that earn it (ledger, order lifecycle) while the rest stays CRUD. This is how it succeeds in practice — nobody event-sources their user-preferences table.
- **Purpose-built stores (EventStoreDB/KurrentDB, Axon Server, Marten on Postgres)** vs **Kafka-as-event-store:** purpose-built stores give per-stream appends, expected-version concurrency, and cheap per-aggregate reads. Kafka gives none of these naturally: reading one aggregate's events means scanning a partition, there's no per-stream optimistic concurrency, and **log compaction actively fights you** — compaction keeps only the latest record per key, which destroys exactly the history event sourcing exists to keep. Kafka is a superb event *bus* between systems and a poor event *store* within one; conflating them is a classic trap.

### Event sourcing vs event-driven architecture — they're different

| | Event-driven architecture | Event sourcing |
|---|---|---|
| Events are | **communication** between services | **storage** within a service |
| Source of truth | each service's own DB | the event log itself |
| Events can be lossy/trimmed? | often acceptable | never — they *are* the state |
| Adopt independently? | yes — most EDA systems are CRUD inside | yes — an ES service could expose a REST API and no bus |

A system can be event-driven without event sourcing (services with CRUD stores exchanging events) and event-sourced without being event-driven. Saying "we use Kafka, so we're event-sourced" is the single most reliable red flag interviewers listen for.

## Where It Shows Up in Interviews

- **Ledger/wallet/banking design:** the flagship use case; expect to walk the fold example and defend optimistic concurrency on the append.
- **Order lifecycle / trading systems:** state machines with dispute, audit, and "how did it get into this state?" requirements.
- **"How would you support undo / audit / point-in-time queries?"** — the follow-up where proposing event sourcing (or an event-carried audit log, if lighter-weight fits) scores.
- **The reverse test:** interviewers frequently probe whether you know when *not* to use it. Reaching for event sourcing on a CRUD problem loses more points than never mentioning it.

## Trade-offs & Failure Modes

The honest cost side — reciting these is what makes the answer senior:

- **Query complexity.** Every read that isn't "one aggregate's state" requires building and operating a projection. Ad-hoc queries, ORMs, BI tools, and every engineer's SQL instincts stop working against the primary store. You are signing up to run a small data platform.
- **Event-version migrations.** Schemas are forever; upcasters accumulate for years, and a poorly designed early event (too CRUD-ish, missing a field nobody can backfill) haunts you permanently. Getting event design right requires domain maturity teams rarely have on day one.
- **Eventual consistency of projections.** Read models lag the log by projector latency. Every UI must handle "I just did X and the list doesn't show it" — see [read-your-writes tactics in CQRS](/courses/system-design-patterns/messaging-and-eda/cqrs/). Rebuilding a large projection can take hours, during which you serve stale or partial reads unless you rebuild into a shadow store and cut over.
- **Deletion and GDPR pain.** "Immutable forever" collides head-on with the right to erasure. The standard mitigation is **crypto-shredding**: encrypt each user's personal fields with a per-user key; deleting the key renders those fields permanently unreadable while the log stays intact. It works, but it means key management per data subject, and projections holding plaintext must also be purged. Design for this on day one — see [Designing for Privacy & Compliance](/courses/system-design/staff-level-dimensions/designing-for-privacy-and-compliance/).
- **Cognitive and operational load.** Optimistic-concurrency retries, snapshot policies, checkpoint management, replay tooling — a large fixed cost paid before the first superpower is used.

> **Pitfall:** Deriving the *current* state a command validates against from an eventually-consistent projection breaks invariants — you might approve a withdrawal against a stale balance. Command validation must fold the aggregate's own stream (snapshot + tail), which is strongly consistent via the expected-version append. Projections are for queries, never for invariant checks.

**When NOT to use it: most CRUD.** If the business genuinely only cares about current state — profiles, settings, catalogs, CMS content — event sourcing buys audit nobody reads at the price of everything above. `updated_at` plus a history table covers 90% of "audit" asks. The bar to clear: the *history itself* must be a business asset (money, compliance, disputes, temporal analytics), not just a debugging convenience.

## Interview Follow-up Questions

**Q: How do you choose snapshot frequency?**
Empirically: bound worst-case rehydration latency. If folding one event costs ~10µs and your budget is 5ms of replay per command, snapshot every ~500 events. Low-traffic aggregates may never need one. Snapshots are disposable, so tuning is safe — change N, invalidate, rebuild lazily.

**Q: How do you rebuild a projection without downtime?**
Build v2 as a shadow: new projector replays from event zero into a new table/index while v1 keeps serving. When v2's checkpoint catches up to the live head, atomically switch reads (feature flag or view swap), then drop v1. Never rebuild in place — you'd serve partially-rebuilt data.

**Q: What's your event versioning strategy?**
Prefer additive optional changes that need no new version. Otherwise, keep a version field per event type and write pure upcasting functions applied on read, chaining v1→v2→…→latest, so domain code sees only the newest shape. Never rewrite stored events; a copy-transform migration of the whole store is a last resort because it forges history and breaks checksums/consumers.

**Q: How do you query across aggregates ("top 100 accounts by balance")?**
Never by folding streams at query time. A projection subscribed to the relevant events maintains a query-optimized read model (SQL table, search index), with its own checkpoint. Accepting projection lag for cross-aggregate queries while keeping per-aggregate command validation strongly consistent is the standard consistency split.

**Q: Two commands hit the same account concurrently — what happens?**
Both load state at version 42; the first append with `expectedVersion: 42` wins; the second gets a version-conflict, re-loads (now v43), re-validates, and either succeeds or correctly rejects (e.g., insufficient funds after the first withdrawal). Optimistic concurrency on the stream is what makes invariants safe without locks. Under heavy per-aggregate contention, you serialize through a single writer per aggregate or split the aggregate.

**Q: How does GDPR deletion work against an immutable log?**
Crypto-shredding: personal fields encrypted with a per-user key held in a key store; erasure = destroy the key. The events remain for integrity (versions, checksums, non-personal analytics) but the PII is unrecoverable. Additionally purge plaintext from all projections, which are mutable and can simply delete rows.

**Q: Is Kafka an event store?**
It's an excellent event *bus* and a poor event *store*: no per-aggregate stream reads, no expected-version optimistic concurrency, and log compaction deletes the very history event sourcing needs (and infinite-retention uncompacted topics make per-entity rehydration a partition scan). Use a real event store (or Postgres-based one like Marten) inside the service and publish integration events to Kafka via the outbox.

## Resources

- [Martin Fowler — Event Sourcing (bliki)](https://martinfowler.com/eaaDev/EventSourcing.html) — the canonical definition with the reversal/temporal-query discussion; the vocabulary interviewers expect comes from here.
- [Greg Young — CQRS and Event Sourcing documents](https://cqrs.wordpress.com/documents/) — from the person who named the pattern; the versioning and "events as facts" sections are the deepest treatment available free.
- [Kurrent (EventStoreDB) — Event Sourcing guide](https://www.kurrent.io/event-sourcing) — concrete stream/append/subscription mechanics from a purpose-built store; grounds the abstract pattern in real APIs.
- [Martin Kleppmann — Designing Data-Intensive Applications, ch. 11 (Derived Data / Stream Processing)](https://dataintensive.net/) — frames event logs, projections, and materialized views as one unified derived-data story; the best mental model for the projection side.
- [Oskar Dudycz — Event-driven ≠ Event-sourced (event-driven.io)](https://event-driven.io/en/event_streaming_is_not_event_sourcing/) — precisely the ES-vs-EDA and Kafka-as-event-store distinction interviewers use as a trap.
- [Michiel Rook — Forget me please? Event sourcing and the GDPR](https://www.michielrook.nl/2017/11/forget-me-please-event-sourcing-gdpr/) — practical crypto-shredding walkthrough for the deletion problem most write-ups ignore.
