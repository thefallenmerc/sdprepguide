---
title: "CQRS"
description: "Command Query Responsibility Segregation: why writes and reads want opposite data shapes, the sync spectrum from views to async projections, and when plain CRUD wins."
order: 6
status: complete
chapterType: pattern
difficulty: advanced
tags: [cqrs, read-models, eventual-consistency, ddd, projections]
companies: [Microsoft, Flipkart, Uber, Booking.com, Zalando]
---

## What & Why

CQRS — **Command Query Responsibility Segregation** — is one idea: **use a different model to write data than the one you use to read it.** A *command* changes state (`PlaceOrder`, `CancelReservation`); a *query* returns state without changing it. In a normal CRUD app both go through one model — the same ORM entities, the same normalized tables. CQRS splits them into a **write model** and one or more **read models**, connected by a synchronization mechanism.

The motivation is an **asymmetry** that a single model can't serve well at once:

- **Writes want invariants and normalization.** The write side's job is to *reject bad state*: enforce "an order can't ship twice," "balance can't go negative," "email is unique." That means a normalized model with a clear consistency boundary (the aggregate), where each fact lives in exactly one place so it can be validated and updated without contradiction.
- **Reads want denormalized, query-shaped data.** The read side's job is to *return data fast in the shape the screen needs*: an order-history page wants order + line items + shipment status + product names in one row, pre-joined. Normalization — the write side's virtue — forces that page into a six-table join executed on every request.

One model serving both means every read pays the normalization tax, and every write fights the denormalized shapes reads want. CQRS lets each side optimize independently: the write model stays normalized and invariant-focused; the read models are denormalized, duplicated, and indexed exactly for their queries.

```mermaid
flowchart LR
    Client -->|Command| CH[Command handler]
    CH --> DM[Domain / write model<br/>normalized, invariants]
    DM --> WS[(Write store)]
    DM -->|events / CDC| Proj[Projectors]
    Proj --> R1[(SQL read model<br/>order history)]
    Proj --> R2[(Elasticsearch<br/>search)]
    Proj --> R3[(Redis<br/>hot counters)]
    Client -->|Query| R1
    Client -->|Query| R2
    Client -->|Query| R3
```

> **Interview tip:** The crispest one-liner is "writes optimize for correctness, reads optimize for shape — CQRS stops them from compromising each other." Say the asymmetry *before* you draw the diagram; interviewers want the *why*, and most candidates jump straight to boxes.

## How It Works

### The flow

1. A **command** hits a command handler, which loads the relevant **aggregate** from the write store and validates invariants against strongly-consistent state.
2. The write model **persists the change** — either as updated rows (CQRS without event sourcing) or as appended events (CQRS with event sourcing).
3. The change **propagates** to read models via events, [Change Data Capture](/courses/system-design-patterns/messaging-and-eda/change-data-capture/), or a projector polling the write store.
4. **Projectors** transform each change into denormalized rows/documents in the read stores, each tracking a **checkpoint** (last-processed position) so it can resume after a crash and be rebuilt from scratch.
5. **Queries** read directly from the read models — no domain logic, no joins across aggregates, just fetch-and-return.

### The synchronization spectrum

"CQRS" doesn't mandate a message bus. The read side can be anywhere on a spectrum from *same database, same transaction* to *fully separate store, async*. The choice sets the **staleness window** — how long after a write the read model reflects it.

| Sync approach | Where read model lives | Staleness | When to use |
|---|---|---|---|
| DB view / same tables | Same DB, live | **Zero** (always consistent) | Light shape mismatch; read load fits one DB |
| Materialized view (DB-refreshed) | Same DB, refreshed | Seconds–minutes | Heavy read queries, tolerable lag |
| Read replica | Replica DB | Milliseconds (replication lag) | Read scaling, same shape as write |
| Sync projection (same txn) | Separate table, written in write txn | **Zero**, but couples write latency | Must-be-fresh denormalized view |
| Async projection (events/CDC) | Separate store (ES, Redis, another DB) | Milliseconds–seconds | Different store engine, independent scaling |

The important insight: **CQRS is a design continuum, not a binary.** A read-optimized SQL view alongside your write tables is already CQRS — separate read and write models — with zero staleness and near-zero cost. You only take on eventual consistency when you move to async projection, and you do that deliberately, to get a *different storage engine* (Elasticsearch for search, Redis for counters) or *independent scaling*.

### CQRS with and without event sourcing

These are **independent choices** — conflating them is the classic interview trap.

- **CQRS without event sourcing:** the write model is ordinary mutable rows. Reads are served from separate denormalized tables/stores kept in sync by CDC, a same-transaction projection, or a refresh job. This is the common, pragmatic form — you get the read/write split without the [event-sourcing](/courses/system-design-patterns/messaging-and-eda/event-sourcing/) tax (upcasting, replay tooling, immutable-log discipline).
- **CQRS with event sourcing:** the write model appends events; projectors fold those events into read models. Event sourcing *pushes you toward* CQRS (folding one aggregate's stream is terrible at cross-aggregate queries, so you need projections), which is why they're often seen together — but you can do either without the other. Event sourcing without CQRS (query by folding streams) is possible but painful; CQRS without event sourcing is everywhere.

The read model in both cases is essentially a log- or CDC-fed [materialized view](/courses/system-design-patterns/storage-engines/denormalization-and-materialized-views/) — the same denormalization mechanics, just driven by a stream instead of a `REFRESH` command.

### Read-your-writes: the UX problem

Async projections mean a user can `POST` an order and then `GET` their order list before the projector caught up — the order they just created isn't there. This "I did X and don't see it" bug is the number-one operational complaint against CQRS. Tactics, roughly in order of preference:

- **Optimistic UI / client-side echo.** The client already knows what it wrote; render it locally immediately and reconcile when the server view catches up. No backend coordination — the default for most UIs.
- **Version tokens (read-after-write barrier).** The write returns a version/sequence (e.g., projection position `142`); the client passes it on reads, and the query layer waits until the read model's checkpoint `≥ 142` (or routes to a store that has it). Bounded, correct, but adds read latency.
- **Sticky/synchronous read for the author.** Serve *that user's* immediate follow-up read from the write store (strongly consistent) while everyone else reads the projection. Cheap and targeted.
- **Same-transaction projection for the critical view.** Keep the one view that must be read-your-writes-consistent updated inside the write transaction; leave the rest async.

> **Deep dive:** Read-your-writes is a *consistency guarantee scoped to one session*, not global consistency. You rarely need the whole system fresh — you need *the user who just wrote* to see their own write. That framing lets you spend the cheap fix (client echo / sticky read) on the 5% of reads that need it and keep the other 95% happily eventual.

### Multiple specialized read stores

The payoff CQRS unlocks: **one write model, many read models, each in the right engine.** From a single stream of order events you can maintain a SQL table for order history, an Elasticsearch index for full-text product search, a Redis sorted set for "top sellers," and a columnar store for analytics — each independently scaled, rebuilt, and evolved. Adding a new read model is "write a new projector and replay"; it never touches the write side. This is CQRS's strongest argument and its best interview demo.

## Variations & Alternatives

- **Read replicas** — same model, replicated for read scaling. Zero shape change; use when reads just need *more capacity*, not a *different shape*. Not CQRS (one model), but often the correct cheaper answer.
- **Materialized views** — DB-native denormalized reads refreshed on a schedule or incrementally. CQRS-lite inside one database; see [Denormalization & Materialized Views](/courses/system-design-patterns/storage-engines/denormalization-and-materialized-views/).
- **BFF / GraphQL aggregation** — a Backend-for-Frontend or GraphQL layer joins across services at query time. Solves read *shape* without a persisted read model, at the cost of per-request fan-out and latency; good when the shape mismatch is modest and data is fresh-critical.
- **Full CQRS + event sourcing** — maximum flexibility (new projections over full history, temporal queries), maximum operational cost.

## Where It Shows Up in Interviews

- **Feed / timeline design** — the write is "user posts," reads are "render 500 followers' timelines"; fan-out-on-write *is* CQRS (a precomputed read model). See [Fan-out Patterns](/courses/system-design-patterns/messaging-and-eda/fan-out-patterns/).
- **Order-history / account screens over a transactional OLTP system** — denormalize the join-heavy view into a read model instead of hammering the write DB.
- **Search over transactional data** — "let users full-text search orders" → project into Elasticsearch; the canonical "different engine for reads" case.
- **Reporting/analytics on an OLTP system** — offload heavy aggregate queries to a read model so they don't compete with writes.
- Interviewers reliably probe **the staleness window** ("how stale can this read be, and how do you explain it to product?") and **when you'd say no** — reaching for CQRS on simple CRUD is a red flag.

## Trade-offs & Failure Modes

- **Two models to build and keep in sync.** A single logical change now touches the write model *and* every projector. More code, more deploy coordination, a new class of "the read model is wrong" bugs distinct from "the data is wrong."
- **Projector lag and rebuilds.** Read models trail the write side by projector latency; a slow or crashed projector serves increasingly stale data. Rebuilding a large projection (schema change, bug fix) can take hours — do it into a shadow store and cut over, never in place.
- **Duplicate-bug surface.** Business logic that leaks into projectors (computing a derived field two different ways) drifts from the write model. Keep projectors dumb: they *shape and copy*, they don't *decide*.
- **Eventual-consistency UX.** Every screen must tolerate "not there yet" — handled by the read-your-writes tactics above, but it's real product work, not a backend detail.
- **Exactly-once projection updates.** A projector that crashes between "write read-model row" and "save checkpoint" reprocesses on restart. Make projections idempotent (upsert by key) or write the row and checkpoint in one transaction — the same at-least-once problem as any [idempotent consumer](/courses/system-design-patterns/consensus-and-coordination/idempotency/).

> **Pitfall — overengineering.** CQRS's biggest failure mode is applying it where plain CRUD would do. If reads and writes want the *same shape*, load is modest, and no separate query engine is needed, CQRS adds two models, a projection pipeline, and an eventual-consistency UX problem to buy nothing. The bar to clear: a genuine read/write asymmetry (wildly different shapes, independent scaling, or a different storage engine for reads) that a read replica or materialized view can't cover. "Knowing when to say no" scores more points than reciting the pattern.

### Migration path

You don't build CQRS up front — you grow into it when the asymmetry bites:

1. **Start CRUD**, one model.
2. Read pressure appears → **add read replicas** (still one shape).
3. A join-heavy screen hurts → **add a materialized view or read-optimized table**, refreshed from the write DB.
4. Reads need a *different engine* (search, geo, counters) or independent scaling → **introduce async projections** via CDC/events into a dedicated read store — now you're doing async CQRS, and you accept the staleness window deliberately.
5. Only if audit/temporal/replay requirements appear do you layer in **event sourcing** on the write side.

Each step is reversible-ish and adds cost only when a real problem justifies it — the opposite of "adopt CQRS because it's advanced."

## Interview Follow-up Questions

**Q: Is CQRS the same as event sourcing?**
No — independent choices. CQRS is "separate read and write models"; event sourcing is "store state as an append-only event log." You can do CQRS with plain mutable tables synced by CDC (common), and event sourcing pushes you toward CQRS but doesn't require it. Conflating them is the classic trap.

**Q: How do you bound projection lag?**
Monitor the gap between the write log's head and each projector's checkpoint; alert when it exceeds an SLO (e.g., 2s). Scale projectors by partitioning the event stream by key so they run in parallel, and keep projector work O(1) per event (upsert, no cross-store joins). If a view must never lag, make its projection synchronous within the write transaction.

**Q: A projector crashes mid-batch — how do you avoid corruption or double-apply?**
Make projections idempotent — upsert by primary key so replaying an event is a no-op — or write the read-model row and the checkpoint in the same transaction, so a crash rolls back both and reprocessing is safe. Never advance the checkpoint before the write commits.

**Q: How do you handle read-your-writes so a user sees their own change?**
Cheapest: optimistic UI — render what the client just wrote locally. Stronger: return a version token from the write and have the query wait until the read model's checkpoint reaches it, or serve that user's immediate follow-up read from the write store (sticky read). Scope the guarantee to the author's session, not the whole system.

**Q: How do you migrate a read-model schema without downtime?**
Build the new projection as a shadow — a new projector replays from the start into a new table/index while the old one keeps serving. When the new checkpoint catches the live head, atomically switch queries (feature flag / view swap), then retire the old model. In-place migration risks serving half-rebuilt data.

**Q: When would you NOT use CQRS?**
When reads and writes want the same shape, load is modest, and no separate query engine is needed — plain CRUD, maybe with a read replica or materialized view, wins. CQRS's cost (two models, a projection pipeline, eventual-consistency UX) only pays off against a genuine read/write asymmetry.

**Q: Can different read models disagree with each other?**
Yes — each projector has its own checkpoint and lag, so at any instant the search index and the SQL view may reflect different points in the stream. That's acceptable because each answers different queries; if two views must be mutually consistent, project them from the same projector in one transaction, or query the store that owns the invariant.

## Resources

- [Martin Fowler — CQRS (bliki)](https://martinfowler.com/bliki/CQRS.html) — the canonical definition, including the crucial caveat that CQRS is a targeted tool, not a default architecture; the "when not to" framing comes from here.
- [Microsoft — CQRS pattern (Azure Architecture Center)](https://learn.microsoft.com/en-us/azure/architecture/patterns/cqrs) — the most complete practical write-up: sync spectrum, consistency handling, and concrete failure modes, with clear guidance on when it's overkill.
- [Greg Young — CQRS Documents](https://cqrs.wordpress.com/documents/) — from the person who named the pattern; the sharpest treatment of the command/query asymmetry and why the models diverge.
- [Oskar Dudycz — CQRS facts and myths explained (event-driven.io)](https://event-driven.io/en/cqrs_facts_and_myths_explained/) — dismantles the common myths (CQRS ≠ event sourcing, CQRS ≠ two databases) that interviewers use as traps.
- [Martin Kleppmann — Designing Data-Intensive Applications, ch. 11 (Derived Data)](https://dataintensive.net/) — frames read models as derived data / materialized views over a change stream; the best mental model for the projection side.
- [Udi Dahan — Clarified CQRS](https://udidahan.com/2009/12/09/clarified-cqrs/) — an influential correction of early over-application, emphasizing that most systems need only a slice of CQRS, not the full machinery.
