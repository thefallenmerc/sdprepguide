---
title: "Saga Pattern"
description: "Long-running transactions without 2PC: local transactions plus compensations, choreographed or orchestrated, with the isolation loss managed explicitly."
order: 7
status: complete
chapterType: pattern
difficulty: intermediate
tags: [saga, compensation, distributed-transactions, orchestration, choreography, microservices]
companies: [Uber, Netflix, Amazon, Temporal, Airbnb]
---

## What & Why

A business flow like "book flight + book hotel + charge card" spans three services, each owning its own database. You cannot wrap the flow in one ACID transaction, and two-phase commit (2PC) is off the table in most service architectures: it holds locks across the network for the lifetime of the slowest participant, the coordinator is a blocking single point of failure, and managed services (Stripe, a partner airline API, DynamoDB) simply don't speak XA.

The saga answer, from Garcia-Molina and Salem's 1987 paper, is to decompose the long-running transaction into a **sequence of local transactions** T1, T2, … Tn, each committed independently in one service, and to pair each Ti with a **compensating transaction** Ci that *semantically* undoes it. If step k fails, you run C(k-1), C(k-2), … C1 in reverse order. The system never holds cross-service locks, and every step is a normal fast local commit.

What you give up is precisely stated: **atomicity** (the flow can be observed half-done) and **isolation** (other transactions can read intermediate states). A saga guarantees only that eventually either all Ti complete or the completed prefix is compensated. That loss is not a footnote — designing around it is most of the real work, and it's what interviewers probe.

This pattern is the transactional backbone of the [payment system](/courses/system-design/commerce-and-transactions/design-a-payment-system/) and [Amazon checkout](/courses/system-design/commerce-and-transactions/design-amazon/) chapters: reserve inventory → authorize payment → create shipment is a textbook saga.

> **Interview tip:** Open with "cross-service atomicity is impossible without shared locks, so I'll use a saga: local transactions plus compensations, and I'll explicitly manage the isolation we lose." Naming the loss before the interviewer does is the senior move.

## How It Works

### Compensation ≠ rollback

A rollback restores the exact prior state and erases all evidence. A compensation is a **new forward transaction** that semantically reverses business effect: a refund (not an un-charge), a cancellation (not an un-booking), a stock release (not a delete). The original step and its compensation both remain in the ledger. Consequences:

- Compensations must be **idempotent** (they will be retried — see the [idempotency chapter](/courses/system-design-patterns/consensus-and-coordination/idempotency/)) and should be **commutative** with concurrent operations where possible.
- Some steps are **non-compensatable**: an email sent, goods shipped, a wire settled. These are *pivot* steps — once a pivot commits, the saga can only roll forward. Order steps so compensatable ones precede the pivot: reserve (compensatable) → charge (compensatable via refund) → ship (pivot).
- Compensation can be observed: the customer sees a charge then a refund on their statement. That's acceptable; a phantom booking that never gets released is not.

**Worked example — trip booking.** T1: book flight (C1: cancel flight, pay airline's cancellation rules). T2: book hotel (C2: cancel hotel). T3: charge card (C3: refund). If T3 is declined, run C2 then C1. Note C1 may cost money — compensations aren't free, which is why real systems prefer *reservation/hold* steps (hold a seat for 10 minutes) that expire cheaply instead of full bookings that must be actively cancelled.

### Choreography: events, no central brain

Each service subscribes to the previous service's events and emits its own:

```mermaid
flowchart LR
  O[Order service] -- OrderCreated --> B[(Event bus)]
  B -- OrderCreated --> I[Inventory service]
  I -- StockReserved --> B
  B -- StockReserved --> P[Payment service]
  P -- PaymentFailed --> B
  B -- PaymentFailed --> I
  I -- StockReleased --> B
  B -- StockReleased --> O
  O -. marks order FAILED .-> O
```

On failure, the failing service emits a failure event and upstream services compensate reactively. Events must be published atomically with each local commit — that's the [outbox pattern](/courses/system-design-patterns/consensus-and-coordination/outbox-pattern-and-transactional-messaging/), which is why these two patterns almost always ship together.

### Orchestration: a durable state machine

A saga orchestrator holds the flow definition, commands each participant, and consumes replies:

```mermaid
sequenceDiagram
  participant O as Orchestrator (durable state machine)
  participant I as Inventory
  participant P as Payment
  participant S as Shipping
  O->>I: ReserveStock(orderId)
  I-->>O: StockReserved
  O->>P: AuthorizePayment(orderId)
  P-->>O: PaymentDeclined
  Note over O: enter COMPENSATING state
  O->>I: ReleaseStock(orderId)
  I-->>O: StockReleased
  Note over O: saga FAILED (terminal, consistent)
  O--xS: (never invoked)
```

| Dimension | Choreography | Orchestration |
|---|---|---|
| Coupling | Services coupled to event contracts | Participants dumb; orchestrator knows the flow |
| Where the flow lives | Emergent, scattered across subscribers | One explicit state-machine definition |
| Debugging "where is order 123?" | Trace events across N services | Query one saga instance's state |
| Failure/compensation logic | Distributed, easy to miss an edge | Centralized, testable as a unit |
| Adding a step | Touch multiple services' subscriptions | Change one definition |
| Risk | Event cycles, invisible god-flows | Orchestrator becomes a mini-monolith; needs HA |
| Sweet spot | 2–3 steps, naturally reactive domains | 4+ steps, money movement, anything audited |

**Orchestrator implementation sketch.** The orchestrator must survive crashes mid-saga, so it's a *durable* state machine: a `saga_instance` row (`saga_id, definition, current_step, status ∈ {RUNNING, COMPENSATING, COMPLETED, FAILED}, updated_at`) plus a step log. Every transition is: (1) in one DB transaction, update state and write the outbound command to an outbox; (2) relay sends the command; (3) reply (matched by `saga_id`) drives the next transition. Timeouts are scheduled events that trigger retry or compensation. Recovery after a crash is just "load RUNNING sagas, resume from `current_step`." This is exactly what Temporal, AWS Step Functions, and Camunda give you off the shelf — Temporal's durable execution model additionally makes the *code itself* the recoverable state machine, with retries and timers built in.

### Failure handling matrix

| Failure | Recovery mode | Action |
|---|---|---|
| Step fails with a business error (card declined) | Backward recovery | Compensate completed prefix in reverse; terminal state FAILED |
| Step fails transiently (timeout, 503) | Forward recovery | Retry the same step with idempotent commands until success or retry budget exhausted, then go backward |
| Failure after the pivot step | Forward only | Retry remaining steps forever (or park for humans) — compensation is no longer possible |
| Compensation itself fails | Retry, then escalate | Retry with backoff; then dead-letter queue + alert + manual runbook. A stuck compensation is an inconsistency leaking money |
| Orchestrator crashes | Resume | Reload durable state, re-issue the in-flight command (idempotency absorbs the duplicate) |

> **Pitfall:** Treating every failure as "compensate everything." A payment gateway timeout is *ambiguous* — the charge may have succeeded. Blindly compensating (refunding) something that never happened, or failing the saga while the charge stands, both corrupt state. Ambiguous steps need a query/reconcile action ("did charge X land?") before choosing forward or backward recovery.

## Variations & Alternatives

- **Reservation / hold (Try-Confirm/Cancel style).** Split risky steps into a cheap *hold* with a TTL (seat hold, payment authorization) and a later *confirm* (ticket, capture). Compensation becomes "let the hold expire," and the window in which expensive compensations are needed shrinks to seconds. Payment auth/capture is exactly this.
- **Countermeasures for lost isolation** (from Bernstein & Newcomer, popularized by Chris Richardson). Because other flows can dirty-read intermediate saga state:
  - **Semantic lock:** mark records touched by an in-flight saga with a pending state (`order.status = APPROVAL_PENDING`); other flows treat pending rows as locked or queue behind them.
  - **Commutative updates:** design steps as `+= / -=` deltas so interleaved sagas can't clobber each other regardless of order.
  - **Pessimistic ordering:** reorder steps so the ones that create dirty-readable value run last (increase credit after the saga that spends it, not before).
  - **Reread/version check:** revalidate assumptions (price, stock) with an optimistic version check just before the pivot; abort if stale.
- **Workflow engines** (Temporal, Cadence, Step Functions, Camunda) as productionized orchestrators — Uber runs Cadence/Temporal for exactly these flows. You still design the compensations; the engine owns durability, retries, timers, and visibility.
- **2PC/XA** remains correct where you control both resource managers, need true isolation, and the participant count is tiny — e.g., inside one database cluster. Decision rule: heterogeneous services or third parties ⇒ saga; single trust/latency domain with lock-friendly durations ⇒ 2PC is defensible.

## Where It Shows Up in Interviews

- **Order placement and checkout HLDs** — the interviewer draws order, inventory, and payment services and asks "how do you keep these consistent?" Saga + outbox is the expected answer over 2PC; the [Amazon checkout](/courses/system-design/commerce-and-transactions/design-amazon/) chapter runs this exact flow.
- **Payment flows** — auth/capture/refund in the [payment system chapter](/courses/system-design/commerce-and-transactions/design-a-payment-system/) is a saga whose compensations are themselves money movements.
- **The failure walkthrough** — "step 3 of 5 fails: show me exactly what happens." Answer with the matrix above: classify the failure (business vs transient vs ambiguous), then backward or forward recovery, then what the user sees at each point.
- **The choreography-vs-orchestration debate** — have an opinion: choreography for ≤3 steps in reactive domains, orchestration for anything involving money or ≥4 steps, because compensation logic must live somewhere auditable.

> **Deep dive:** Interviewers who press further want the isolation story. Walk them through a concurrent scenario: saga A reserves the last unit, saga B reads "in stock" before A completes, both proceed. Then show the fix — semantic lock on the reservation row plus a version check at the pivot — and you've demonstrated the part of sagas most candidates don't know exists.

## Trade-offs & Failure Modes

- **No isolation, by construction.** Intermediate states are visible; anomalies (lost updates, dirty reads across sagas) are real and must be countered case-by-case with the countermeasures above. If your domain truly cannot tolerate them, sagas are the wrong tool.
- **Compensations can fail.** Retry with backoff → dead-letter → human escalation is a mandatory design element, not an ops afterthought. Budget for a reconciliation job that sweeps for stuck sagas.
- **Choreography's emergent complexity.** After a dozen event types you get cycles, hidden ordering dependencies, and no artifact that shows the whole flow. Mitigate with an event catalog and correlation IDs on every event — or switch to orchestration.
- **Orchestrator as SPOF / bottleneck.** Run it stateless over durable storage with leader election or partitioned ownership of saga instances; otherwise you've rebuilt the 2PC coordinator problem one level up.
- **Duplicate commands are guaranteed** (retries + crash-resume), so every participant endpoint must be idempotent; skipping this quietly double-charges.
- **Latency and UX.** Sagas are eventually consistent; the UI must model `PENDING`/`FAILED` states honestly. "Payment processing…" is a saga leaking into product design — that's correct, embrace it.

## Interview Follow-up Questions

**Q: Why not just use 2PC here?**
A: 2PC holds locks across the network for the slowest participant, blocks entirely if the coordinator dies between phases, and requires XA support that third-party APIs and most cloud datastores don't offer. Sagas trade isolation for availability and heterogeneity — the right trade for service architectures.

**Q: Design the compensation for "charge customer $500."**
A: An idempotent refund keyed on the original charge ID, not a deletion — both charge and refund stay in the ledger for audit. Handle the ambiguous case: if the original charge status is unknown (timeout), first query the gateway; only refund a confirmed charge.

**Q: Step 4 is "send confirmation email" and step 5 fails. Now what?**
A: Email is non-compensatable, so either order it after the pivot as a best-effort forward-only step (preferred — a rare "ignore that email" apology beats blocking the saga), or send a corrective email as a semantic compensation. Generally: put non-compensatable side effects as late as possible.

**Q: How does the orchestrator survive a crash mid-saga?**
A: State transitions and outbound commands commit in one local transaction (state row + outbox). On restart it loads all `RUNNING` instances and re-issues the in-flight command; participant idempotency absorbs the duplicate. No saga is ever lost or forked.

**Q: Two sagas race for the last inventory unit — what stops overselling?**
A: The reserve step is a conditional local transaction (`UPDATE stock SET qty = qty - 1 WHERE qty >= 1`) so one saga wins atomically; the loser's step fails and it compensates. The saga doesn't replace local ACID — it composes it.

**Q: Choreography or orchestration for a 6-step checkout with refunds?**
A: Orchestration. Money movement demands one auditable place where the flow and its compensations are defined, timeouts are owned, and support can query "where is order X." Choreography's coupling savings aren't worth losing that at 6 steps.

**Q: How do other requests avoid acting on half-finished saga state?**
A: Semantic locks — pending statuses on affected rows that other flows respect (block, queue, or exclude from reads) — plus commutative updates where feasible and a version recheck before the pivot step.

**Q: When would you reach for Temporal instead of hand-rolling?**
A: Whenever the saga count or complexity is nontrivial. Hand-rolled orchestrators grow retries, timers, versioning of in-flight definitions, and visibility tooling anyway; Temporal gives durable execution with those built in, and you spend your effort on compensation semantics, which no engine can design for you.

## Resources

- [Garcia-Molina & Salem, "Sagas" (1987)](https://www.cs.cornell.edu/andru/cs711/2002fa/reading/sagas.pdf) — the original paper; short, readable, and the source of the compensation and forward/backward recovery vocabulary.
- [microservices.io — Saga pattern](https://microservices.io/patterns/data/saga.html) — Chris Richardson's canonical write-up of choreography vs orchestration with the countermeasures (semantic lock, commutative updates) treatment.
- [Temporal — Saga pattern guide](https://temporal.io/blog/saga-pattern-made-easy) — how durable execution collapses the orchestrator boilerplate; useful for the "build vs buy" follow-up.
- [Uber Engineering — Cadence/Temporal origins](https://www.uber.com/blog/announcing-cadence/) — why Uber built a workflow engine for exactly these long-running, compensating flows.
- [Caitie McCaffrey — "Applying the Saga Pattern" (GOTO talk)](https://www.youtube.com/watch?v=xDuwrtwYHu8) — the best 40-minute spoken explanation, including sagas at Halo/Azure scale.
- [Chris Richardson — "Managing data consistency in a microservice architecture using Sagas"](https://chrisrichardson.net/post/sagas/2019/08/15/developing-sagas-part-1.html) — multi-part series that goes deepest on the isolation countermeasures.
