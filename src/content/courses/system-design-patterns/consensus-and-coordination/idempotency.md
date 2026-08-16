---
title: "Idempotency"
description: "The retry-safety pattern behind every payment API: idempotency-key design, dedupe-store implementation levels, and naturally idempotent operations."
order: 9
status: complete
chapterType: pattern
difficulty: intermediate
tags: [idempotency, retries, dedup, payments, api-design, at-least-once]
companies: [Stripe, PayPal, Razorpay, Amazon, Adyen]
---

## What & Why

Every network call has a third outcome besides success and failure: **ambiguity**. A timeout on `POST /charges` means the charge may have executed, may have never arrived, or may be executing right now. The only sane client policy is to retry — but retrying a non-idempotent operation on an ambiguous failure is how customers get charged twice. The same ambiguity appears everywhere delivery is at-least-once: HTTP retries, queue redeliveries, saga command re-issues, webhook re-sends.

**Definition, precisely:** an operation is idempotent when performing it N times has the same *effect* as performing it once — `f(f(x)) = f(x)` at the state/side-effect level. The *response* can differ (the replay returns the cached original), but the effect must not repeat. `GET`, `PUT /users/42 {name: "x"}`, and `DELETE` are naturally idempotent; `POST /charges {amount: 500}` is not — so we make it idempotent with an **idempotency key**: a client-generated unique token identifying the *logical operation*, letting the server detect "I've seen this exact intent before" and replay the stored outcome instead of re-executing.

This is the single most-probed pattern in payments interviews. "How do you prevent double charge on retry?" is near-universal in the [payment system](/courses/system-design/commerce-and-transactions/design-a-payment-system/) and [Amazon checkout](/courses/system-design/commerce-and-transactions/design-amazon/) problems, and every [saga](/courses/system-design-patterns/consensus-and-coordination/saga-pattern/) step and [outbox](/courses/system-design-patterns/consensus-and-coordination/outbox-pattern-and-transactional-messaging/)-fed consumer depends on it. It's also one half of the honest decomposition of [exactly-once semantics](/courses/system-design-patterns/consensus-and-coordination/exactly-once-semantics/): at-least-once delivery + idempotent processing.

> **Interview tip:** Say "at-least-once delivery is unavoidable, so idempotency is not optional — every retried edge needs an idempotent handler" early. It reframes idempotency from a nice-to-have API feature into a system invariant, which is how staff engineers talk about it.

## How It Works

### Key design (client side)

- **Generation:** the client mints a UUIDv4 (or ULID) per *logical operation* — one key for "pay for cart 991", reused verbatim across every retry of that operation. New attempt at a genuinely new operation ⇒ new key. Getting this wrong inverts the guarantee: a key per HTTP attempt gives zero protection; a key reused across different operations wrongly suppresses real work.
- **Scope:** keys are namespaced per merchant/API-credential and per endpoint. Stripe scopes to the account — two customers can send the same UUID without collision; your same key on `POST /charges` and `POST /refunds` must not interfere.
- **Derivation option:** keys can be *derived* from business identity (`order-991-payment`) instead of random — this extends protection across client crashes that lose the UUID, because re-deriving reproduces the same key. Natural keys are stronger; random keys are easier.
- **TTL:** the server retains keys for a window (Stripe: 24 h; adjust to your retry horizon). After expiry, the same key is treated as new — so TTL must comfortably exceed the longest possible client retry/replay window, including queue redelivery delays and human "click again tomorrow" behavior for high-stakes ops.

### Server implementation levels

| Level | Mechanism | Guarantees | Gaps |
|---|---|---|---|
| 1. Unique constraint | `UNIQUE(idempotency_key)` on the business row; duplicate insert ⇒ constraint violation ⇒ treat as success | No duplicate *state*; trivially correct when the whole effect is one row in one DB | Retry gets an error or a hand-rolled lookup, not the original response; multi-step effects unprotected |
| 2. Stored-response replay | `idempotency_keys(key, request_fingerprint, response_code, response_body, status, expires_at)`; first request executes and stores the response **atomically with the effect**; retries replay it | Byte-identical response on retry; effect exactly once | Assumes the effect commits in the same transaction as the key record; long handlers need in-flight handling |
| 3. State-machine dedupe | Key row tracks a phase (`created → charged → notified → done`); the handler is a resumable checkpoint sequence; retries resume from the last completed phase | Correct even when the operation spans multiple transactions and *external* calls (the payment-gateway call can't join your transaction) | Most complex; each phase transition must itself be atomic, external calls need their own idempotency keys (pass yours through to Stripe) |

**The atomicity requirement is the crux of level 2:** recording the key and applying the effect must be one atomic action (same DB transaction, or a conditional write in DynamoDB). Record the key first in a separate step and a crash before the effect makes the retry a false-positive no-op (dropped operation); effect first and a crash before recording re-executes on retry. Split them and you've rebuilt the dual-write bug the [outbox pattern](/courses/system-design-patterns/consensus-and-coordination/outbox-pattern-and-transactional-messaging/) exists to kill.

**Concurrent duplicates:** two requests with the same key racing (client retried aggressively, or double-click). Take a claim atomically — insert the key row with status `in_flight` (unique constraint arbitrates; or `SELECT … FOR UPDATE`). The loser either waits or immediately gets `409 Conflict` / `425`-style "original still processing, retry later." Never let both execute.

**Fingerprint mismatch:** same key, *different payload* — a client bug (reused key for a new operation) or a malicious replay. Store a hash of the canonical request body with the key; on mismatch return `422 Unprocessable Entity` (Stripe's behavior) and do **not** execute or replay. Silently replaying the old response for a different request hides a corrupting client bug.

### Worked Stripe-style flow

```mermaid
sequenceDiagram
  participant C as Client
  participant A as API server
  participant D as DB (keys + charges)
  participant N as Network
  C->>A: POST /charges (Idempotency-Key: K1, $500)
  A->>D: txn: INSERT key K1 (in_flight, fingerprint) + INSERT charge + store response
  D-->>A: committed
  A--xN: 200 OK — lost in transit (client sees timeout)
  Note over C: ambiguous outcome → retry with SAME key
  C->>A: POST /charges (Idempotency-Key: K1, $500)
  A->>D: lookup K1 → done, fingerprint matches
  A-->>C: replay stored 200 OK (no new charge)
  C->>A: POST /charges (Idempotency-Key: K1, $900)
  A-->>C: 422 — key reused with different payload
```

> **Pitfall:** Implementing the dedupe as read-then-write — `SELECT key; if absent, execute; INSERT key`. Two concurrent retries both read "absent" and both execute. The check and the claim must be one atomic operation: a unique-constraint insert or a conditional write (`PutItem` with `attribute_not_exists`), never a read followed by a write.

## Variations & Alternatives

- **Idempotent by design (no key infrastructure at all):**
  - *Absolute updates over deltas:* `SET balance = 700` replays harmlessly; `balance += 200` doesn't. Where business logic allows, state the target, not the delta.
  - *Versioned puts / CAS:* `UPDATE doc SET body=…, version=6 WHERE version=5` (or HTTP `If-Match` ETags). A replay finds version already at 6 and no-ops. This is optimistic concurrency doing double duty as dedupe.
  - *UPSERT on natural identity:* `INSERT … ON CONFLICT (order_id) DO NOTHING` — the business key *is* the idempotency key. The strongest form, because it can't be forgotten by a client.
- **Consumer-side dedupe in messaging** — the inbox pattern: the consumer transactionally records the event/message ID with its state change; redeliveries hit the unique constraint and skip. Same pattern, different transport; every at-least-once queue (SQS, Kafka, Pub/Sub) forces it.
- **Provider-chained idempotency:** when your handler calls an external processor, pass an idempotency key downstream (Stripe, Adyen, Razorpay all accept one) so your retry of *their* timeout is also safe. Idempotency composes end-to-end only if every hop honors it.
- **Exactly-once frameworks** (Kafka transactions, Flink sinks) are the alternative for closed pipelines — see the [exactly-once chapter](/courses/system-design-patterns/consensus-and-coordination/exactly-once-semantics/) for why they don't extend past their own domain, which is where keys take over.

## Where It Shows Up in Interviews

- **Payment/order/booking APIs:** the double-charge question is essentially guaranteed in the [payment system chapter](/courses/system-design/commerce-and-transactions/design-a-payment-system/); the strong answer covers key scope, the atomic claim, response replay, and passing the key through to the gateway.
- **Queue consumers:** "your worker crashed after processing but before ack — the message redelivers. Now what?" Expected answer: inbox-style dedupe keyed on message/event ID, transactional with the effect.
- **Webhook receivers:** providers explicitly re-send (Stripe retries for days); receivers dedupe on the event ID. Also the reverse: your outbound webhooks should carry event IDs so *your* customers can dedupe.
- **Saga steps:** orchestrator command retries mean every participant endpoint is an idempotent handler — connect the chapters and you look systematic.

> **Deep dive:** For staff loops, bring up the *checkpointed* handler (level 3) unprompted when the operation includes an external call: "the gateway call can't join my transaction, so I checkpoint state around it — record intent, call with a passed-through key, record outcome — and my retry resumes from the last checkpoint instead of restarting." That one sentence covers atomicity, external side effects, and recovery, and it's Brandur Leach's Stripe-style design in miniature.

## Trade-offs & Failure Modes

- **Eviction reopens the window:** an evicted/TTL-expired key means a very late replay executes twice. TTL is a business decision (retry horizon + audit appetite), not a cache-sizing convenience. For money movement, prefer long TTLs plus natural-key UPSERTs as a backstop.
- **Storage and hot-path cost:** one keyed row (plus response body) per logical write, checked on every request. Payment-scale is fine in Postgres; very high-QPS APIs push keys to Redis and accept weaker durability — a Redis loss reopens duplicates, so tier by stakes.
- **Replaying non-deterministic responses:** the stored response may contain timestamps or state that has since moved on. Contract: the replay returns the *original* response, always — clients needing current state do a fresh `GET`. Don't "helpfully" regenerate.
- **In-flight ambiguity:** the original is still executing when the retry arrives. Return a retryable "in progress" signal rather than blocking worker threads; blocking turns a slow gateway into thread-pool exhaustion.
- **Failure caching decision:** cache and replay definitive failures (card declined) so retries don't re-hit the gateway, but *don't* cache transient 5xx outcomes — mark the key retryable so the client's retry re-executes. Conflating these either hammers the processor or permanently fails a payable charge.
- **Distributed dedupe stores:** if keys live in an eventually consistent store, two regions can both claim a key. Use a store with conditional writes/strong consistency for the claim (DynamoDB conditional puts, Spanner, single-region Postgres) — never read-then-write.

## Interview Follow-up Questions

**Q: Design the dedupe table.**
A: `idempotency_keys(key TEXT, account_id, endpoint, request_hash, status ENUM(in_flight, done, failed_retryable), response_code, response_body, created_at, expires_at, PRIMARY KEY(account_id, endpoint, key))`. The claim is the insert itself (PK violation ⇒ duplicate); the effect and the `done` update commit in the same transaction; a TTL job prunes expired rows.

**Q: Two requests with the same key arrive simultaneously — walk me through it.**
A: Both attempt the atomic claim; the unique constraint lets exactly one through. The winner executes; the loser sees `in_flight` and gets a 409/retry-later (or long-polls briefly). After the winner commits, the retry replays the stored response.

**Q: Same key, different amount — what do you return?**
A: 422 with an explicit "key reused with different parameters" error, decided by comparing a canonical request hash stored with the key. Never execute and never replay — the mismatch signals a client bug that silent behavior would bury.

**Q: The charge handler calls Stripe and your server dies right after Stripe succeeds but before you commit. Retry?**
A: This is why level 3 exists: I checkpoint "attempting gateway call" with the gateway idempotency key *before* calling, so the resumed handler re-calls Stripe with the same key, Stripe replays its stored success, and I complete my commit. No double charge, no lost charge.

**Q: How do you keep the dedupe check from doubling your write latency?**
A: It's one indexed insert in the transaction I'm already running — the claim and the effect share the commit, so marginal cost is a row write, not a round trip. Only if I move keys to a separate store (Redis) do I pay an extra hop, and then only for QPS that justifies it.

**Q: Is idempotency needed if my queue promises exactly-once?**
A: Yes — those promises hold within the broker's transactional domain, not across your side effects (see the exactly-once chapter). The redelivery-after-crash-before-ack case exists in every practical queue, so the handler must dedupe regardless.

**Q: How does idempotency interact with a saga?**
A: Twice over: each participant endpoint dedupes orchestrator command retries (per-step keys, e.g. `saga-991-step-2`), and each compensation is itself idempotent so compensation retries are safe. The saga's correctness argument quietly assumes this everywhere.

**Q: Client crashed and lost its UUID key — is the operation protected?**
A: Not by the key alone; the re-submission mints a new key and would execute again. Mitigate with derived keys (`order-991-payment`) or a backstop natural-identity constraint (one successful payment per order) so business invariants hold even when the key layer fails.

## Resources

- [Stripe — Designing robust and predictable APIs with idempotency](https://stripe.com/blog/idempotency) — the canonical practitioner post: key semantics, replay, and the 24-hour window, from the API everyone imitates.
- [Brandur Leach — Implementing Stripe-like idempotency keys in Postgres](https://brandur.org/idempotency-keys) — the best implementation walkthrough anywhere: atomic phases, recovery points, and foreign-state checkpoints in real SQL.
- [AWS Builders' Library — Making retries safe with idempotent APIs](https://aws.amazon.com/builders-library/making-retries-safe-with-idempotent-APIs/) — Amazon's internal doctrine: token design, server-side storage trade-offs, and retry interplay at AWS scale.
- [Stripe docs — Idempotent requests](https://docs.stripe.com/api/idempotent_requests) — the concrete contract (409 on concurrent duplicates, 422 on payload mismatch) worth quoting verbatim in interviews.
- [Brandur Leach — Idempotency keys and the Two Generals problem](https://brandur.org/fragments/idempotency-keys-crdts) — short piece connecting keys to the impossibility results underneath; pairs with the exactly-once chapter.
- [Pat Helland — Idempotence Is Not a Medical Condition (ACM Queue)](https://queue.acm.org/detail.cfm?id=2187821) — the deepest treatment of why messaging systems force idempotent application semantics; staff-level reading.
