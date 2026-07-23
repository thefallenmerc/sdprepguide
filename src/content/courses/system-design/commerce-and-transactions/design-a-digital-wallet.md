---
title: "Design a Digital Wallet"
description: "Balance transfers at scale: overdraft prevention under concurrency, the hot-account problem, and cross-shard transfers via saga and TCC."
order: 3
status: complete
chapterType: problem
difficulty: advanced
tags: [wallet, transactions, saga, hot-accounts, ledger]
companies: [PayPal, Paytm, PhonePe, Stripe, Grab]
---

## Problem Statement

Design a wallet service (PayPal / Paytm / PhonePe style): users hold a stored balance, top it up from cards or bank accounts, pay merchants, transfer P2P, and withdraw. Two invariants define the system: **no balance ever goes negative** (unless a product explicitly allows credit) and **money is never created or destroyed** — every debit has a matching credit, exactly once, even across crashes.

This builds directly on the [payment system](/courses/system-design/commerce-and-transactions/design-a-payment-system/) chapter (which owns the PSP edge). The new problems a wallet adds: **internal money movement at thousands of TPS**, **overdraft prevention under concurrent debits**, **cross-shard atomic transfers** when the two accounts live on different databases, and the **hot-account problem** — a single merchant receiving 1,000 credits/sec is a contention pattern no generic sharding fixes.

## Functional Requirements

- Top-up (card/bank → wallet) and withdraw (wallet → bank), delegating the external leg to the payment system.
- P2P transfer between users; wallet payment to a merchant. Both instant from the user's view.
- Balance query (fast, accurate) and paginated transaction history.
- Holds/reservations for pending operations (e.g. funds reserved during a withdrawal).
- Extensions to name, not build: multi-currency wallets, interest-bearing balances, credit lines.

## Non-Functional Requirements

- **Exactly-once transfer effect**: retries, crashes, and duplicate requests never double-move money.
- **Balance ≥ 0 invariant enforced at the database**, not just in application code.
- Thousands of TPS sustained; transfer p99 < 500 ms; balance read p99 < 50 ms.
- Full auditability: regulators can reconstruct any balance at any past instant (wallets are regulated stored-value products in most jurisdictions).
- Per-transfer consistency is strict; cross-account *reporting* may lag seconds.

## Capacity Estimation

- 100M registered users, 20M daily actives × 5 money operations/day → 100M ops/day ≈ **1,160 TPS average**; evening peak 4× → **~5K TPS**; festival spikes (Diwali cashback hour) 3× that → design writes for **~15K TPS**.
- Each transfer = 2 ledger entries + 1 transfer row + 2 balance-snapshot updates ≈ 5 writes → **~75K writes/sec peak** → beyond one primary; shard accounts by `account_id` across ~16 Postgres shards (~5K writes/sec/shard — comfortable).
- **Ledger growth**: 100M ops/day × 2 entries × 250 B = **50 GB/day ≈ 18 TB/year**. Partition by month per shard; move cold partitions to cheap storage after the hot audit window; retention 7–10 years, deletes never.
- **Balance reads**: 20M DAU × 20 reads/day ≈ 4,600 reads/sec average, 20K peak — served from balance snapshot rows / cache, not `SUM(ledger)`.
- **Hot-account math** (the number that justifies a whole section): a serialized read-modify-write on one row — lock, update, fsync commit at ~3–5 ms effective — caps at **~200–300 updates/sec per row**. A viral merchant receiving **1,000 credits/sec** is 4–5× over that ceiling on a single balance row. Sharding by account does nothing (it's *one* account); we need sub-accounts or buffering.

## API Design

```http
POST /v1/transfers
  Idempotency-Key: <uuid>
  { "from_account": "acc_A", "to_account": "acc_B", "amount": 5000, "currency": "INR" }
  → 201 { "transfer_id": "trf_...", "state": "completed" }        # same-shard fast path
  → 202 { "transfer_id": "trf_...", "state": "pending" }          # cross-shard saga path

GET  /v1/transfers/{id}                      # poll pending → completed | failed
GET  /v1/accounts/{id}/balance               # → { available, pending_holds, as_of }
GET  /v1/accounts/{id}/entries?cursor=...    # ledger-backed history
POST /v1/topups      { amount, payment_method }    # drives the payment system
POST /v1/withdrawals { amount, destination }       # hold funds → payout → release/capture
```

Contract notes: the [idempotency key](/courses/system-design-patterns/consensus-and-coordination/idempotency/) makes `POST /transfers` safely retryable; `balance` distinguishes **available** vs **held**; clients must treat `202 pending` as normal — cross-shard transfers are asynchronous-but-fast (tens of ms), and the state is queryable.

## Data Model

Per shard (accounts land on a shard by hash of `account_id`):

```sql
CREATE TABLE accounts (
  account_id UUID PRIMARY KEY, owner_id UUID, currency CHAR(3),
  balance BIGINT NOT NULL CHECK (balance >= 0),   -- cached snapshot; DB enforces invariant
  held    BIGINT NOT NULL DEFAULT 0 CHECK (held >= 0),
  version BIGINT NOT NULL                          -- optimistic concurrency
);

CREATE TABLE ledger_entries (       -- append-only, source of truth
  entry_id BIGINT, transfer_id UUID, account_id UUID,
  direction TEXT CHECK (direction IN ('debit','credit')),
  amount BIGINT CHECK (amount > 0), balance_after BIGINT, created_at TIMESTAMPTZ,
  UNIQUE (transfer_id, account_id, direction)      -- idempotent leg application
);

CREATE TABLE transfers (            -- saga state machine
  transfer_id UUID PRIMARY KEY, from_account UUID, to_account UUID, amount BIGINT,
  state TEXT NOT NULL,   -- initiated | debited | completed | compensating | failed
  idempotency_key TEXT UNIQUE, updated_at TIMESTAMPTZ
);
```

**Balance model — the decision to narrate:** the ledger is the source of truth; `accounts.balance` is a *cached derivation maintained in the same transaction* as the ledger entry, with the `CHECK (balance >= 0)` constraint making overdraft impossible at the lowest layer. Pure ledger-derived balances (`SUM` on read) are audit-perfect but O(history) and can't enforce the invariant atomically at write time; a cached row alone (no ledger) is fast but unauditable. The pair — plus a reconciliation job continuously proving `balance = SUM(entries)` per account — gives both. `balance_after` on each entry makes point-in-time reconstruction and drift-localization a range scan instead of a full replay.

## High-Level Design

```mermaid
flowchart LR
  C[Client] --> GW[API gateway] --> TS[Transfer orchestrator<br/>saga owner]
  TS --> S1[(Shard 1<br/>accounts+ledger+outbox)]
  TS --> S2[(Shard 2)]
  TS --> SN[(Shard N)]
  S1 & S2 & SN -->|outbox relay| BUS[[Event bus]]
  BUS --> HIST[History/read models] & REC[Reconciliation<br/>balance = SUM ledger] & AN[Fraud/analytics]
  TS <--> PAY[Payment system<br/>top-up / withdraw PSP edge]
```

**Same-shard fast path** (majority of transfers): one ACID transaction — conditional debit, credit, two ledger entries, transfer row `completed`. Done; no distributed protocol.

**Cross-shard path**: a [saga](/courses/system-design-patterns/consensus-and-coordination/saga-pattern/) with persisted state and an idempotent step per shard:

```mermaid
sequenceDiagram
  participant O as Transfer orchestrator
  participant A as Shard A (payer)
  participant B as Shard B (payee)
  O->>O: persist transfer(initiated), idempotency check
  O->>A: debit step [txn: balance-, ledger entry, unique(transfer_id) guard]
  alt insufficient funds
    A-->>O: CHECK violation → transfer failed (nothing to undo)
  else debit ok
    A-->>O: debited
    O->>O: state = debited (durable before credit)
    O->>B: credit step [txn: balance+, ledger entry, unique guard]
    alt credit ok
      B-->>O: credited → state = completed
    else credit keeps failing (account frozen/closed)
      O->>A: compensate — reversing credit entry to payer
      O->>O: state = failed (money back, audit trail shows both legs)
    end
  end
  Note over O: crash anywhere → recovery scan of non-terminal transfers,<br/>re-drive steps; unique(transfer_id, account, direction) makes re-runs no-ops
```

Debit-first is deliberate: the failure-prone check (funds) happens first, and the compensation for a stuck credit is a *credit back to the payer* — we never claw back money already given to the payee. The `UNIQUE (transfer_id, account_id, direction)` constraint is what turns "at-least-once step delivery" into [exactly-once effect](/courses/system-design-patterns/consensus-and-coordination/exactly-once-semantics/).

## Deep Dives & Bottlenecks

### Overdraft prevention under concurrency

Two 800-rupee debits race on a 1,000-rupee balance; only one may win. Three implementations:

| Approach | Mechanism | Throughput on a contended account | Failure mode | Use when |
|---|---|---|---|---|
| `SELECT … FOR UPDATE` | Pessimistic row lock, check, write | Serialized ~200–300/s; queuing, predictable | Lock waits → latency; deadlocks if multi-row order is sloppy | Default for moderate contention |
| Serializable isolation | DB detects dangerous interleavings, aborts one | Similar, but aborts instead of waits | Retry storms under contention; must handle 40001 everywhere | Complex multi-row invariants |
| Optimistic (`WHERE version=$v AND balance>=$amt`) | Compare-and-swap, retry on miss | Best when contention is rare; livelock when hot | Wasted retries at high contention | Long-tail accounts (most users) |

The strongest answer is **conditional single-statement update as the workhorse** — `UPDATE accounts SET balance = balance - $amt, version = version + 1 WHERE account_id=$a AND balance >= $amt` (rowcount 0 = insufficient funds) — with the `CHECK` constraint as the last-line guarantee. It's atomic, deadlock-resistant (single row), and doubles as the optimistic path. Lock ordering (always debit-account-then-credit-account by sorted ID within a shard) prevents [deadlocks](/courses/system-design-patterns/concurrency-patterns/deadlocks/) on the same-shard path. See [optimistic vs pessimistic locking](/courses/system-design-patterns/concurrency-patterns/optimistic-vs-pessimistic-locking/).

### The hot account

A flash-sale merchant receives 1,000 credits/sec against a ~250/sec per-row ceiling. Two composable fixes:

1. **Sharded sub-accounts** — split the merchant balance into N sub-account rows (N ≈ 8–16 here); credits hash (or round-robin) across them, multiplying write throughput by N. Reads sum N rows — cheap. Debits are the catch: a payout may exceed any one sub-account, requiring a gather across sub-accounts (lock in sorted order). Works because hot merchants are credit-heavy, debit-rare.
2. **Buffered crediting** — credits append to the ledger (append-only = no contention) and a per-account aggregator folds them into the snapshot row in micro-batches (e.g. every 50 ms or 100 entries: one row update applying the batch sum). Turns 1,000 row-writes/sec into 20. Cost: the *available snapshot* lags tens of milliseconds — fine for incoming credits (funds appear "instantly enough"), never acceptable for debits, which still run conditionally against the snapshot.

> **Deep dive:** debits must *not* be buffered because overdraft checks need current truth, but credits can lag because a stale-low balance is safe — it only under-reports. This asymmetry (safe-stale vs unsafe-stale) is the general trick behind most hot-account designs, and stating it wins the follow-up before it's asked.

> **Pitfall:** "just put the balance in Redis" — an in-memory counter as the enforcement point loses the invariant on failover and can't join the ledger transaction. Redis may *serve* balance reads; the DB row with its CHECK constraint stays the enforcement point.

### TCC (try-confirm-cancel) — reservations as first-class state

Where a plain saga compensates *after* the fact, TCC **reserves first**: *Try* places a hold (`held += amount` with `balance - held >= amount` checked), *Confirm* converts the hold into the real movement, *Cancel* releases it. Users never observe transient balance dips, and multi-leg operations (split payment: wallet + card) become all-or-nothing without 2PC's blocking coordinator ([why not 2PC](/courses/system-design-patterns/consensus-and-coordination/two-phase-and-three-phase-commit/)). Costs: every participant implements three idempotent endpoints, and holds need TTLs + a reaper for orphaned *Tries*. Use TCC for withdrawals and multi-leg checkout; plain saga suffices for P2P.

### Top-up and withdraw — the boundary with the payment system

Top-up: create a payment via the [payment system](/courses/system-design/commerce-and-transactions/design-a-payment-system/); only on its `captured` event (via the [outbox](/courses/system-design-patterns/consensus-and-coordination/outbox-pattern-and-transactional-messaging/)-fed bus) does the wallet credit — money is never credited on "payment initiated". Withdrawals invert with TCC: *Try* holds the funds, payout executes at the PSP, *Confirm* debits the hold on payout success, *Cancel* releases on failure. The hold is what prevents the classic bug: user requests withdrawal, spends the balance during the 2-day payout window, payout then lands → negative balance.

### Negative-balance reconciliation

Despite everything, negatives happen through *external* asymmetries: a top-up credited, spent, then charged back by the card network. Handling: the chargeback debit is allowed to push a dedicated `receivable` leg negative rather than violating the wallet CHECK — concretely, debit what's available, book the shortfall to a per-user `receivable:user_X` account, freeze outbound transfers, and run dunning/recovery. Continuous reconciliation — per-account `balance = SUM(entries)`, global `SUM(all ledger entries) = 0`, wallet float vs the real bank account where customer funds sit — is a paged SLO, not a batch afterthought. Any nonzero global sum means the code created money; that page outranks a latency page.

### Regulatory immutability and audit

Stored-value wallets answer to regulators (RBI PPI rules, EU e-money directives): customer funds segregated in escrow and provably equal to total wallet liabilities; ledger retained for years, tamper-evident. Design consequences: corrections are reversing entries (never UPDATE/DELETE — enforce with DB grants that revoke UPDATE on `ledger_entries`), monthly partitions are checksummed/hash-chained to make tampering evident, and the "prove escrow = liabilities" report is a standing query, which the `balance_after` column makes cheap. [Event-sourcing](/courses/system-design-patterns/messaging-and-eda/event-sourcing/) instincts apply here almost verbatim.

## Trade-offs

| Decision | Chose | Over | Because |
|---|---|---|---|
| Balance model | Ledger + same-txn cached snapshot | Pure derived or pure mutable | Fast reads *and* DB-enforced invariant *and* auditability |
| Cross-shard atomicity | Saga (debit-first) / TCC for holds | 2PC | No blocking coordinator; failure modes are explicit compensations |
| Overdraft guard | Conditional update + CHECK | App-level check-then-write | Race-proof at the storage layer; app checks are advisory |
| Hot merchants | Sub-accounts + buffered credits | Bigger hardware / one row | Contention is per-row physics; hardware doesn't change lock serialization |
| Sharding key | `account_id` hash | User geography / range | Uniform spread; hot accounts handled explicitly, not by placement luck |
| History reads | Async read models off outbox events | Querying ledger shards | Isolates analytics/history load from the money path |

> **Interview tip:** volunteer the fast-path/slow-path split — "same-shard transfers are one ACID transaction; only cross-shard pays the saga tax" — and note you can *make* the common case fast (co-locate frequent counterparties, e.g. user→their-favorite-merchant). It shows you optimize the distribution of cases, not just the worst case.

## Interview Follow-up Questions

**"Transfer debits shard A, then the credit to shard B keeps failing — where is the money?"** In the transfer record, durably, in state `debited` — never limbo. The orchestrator retries the idempotent credit with backoff; if B's account is terminally uncreditable (frozen/closed), it runs the compensation: a reversing credit to A, state `failed`. The ledger shows debit + reversal — auditors see exactly what happened, and recovery after an orchestrator crash is "scan non-terminal transfers, re-drive".

**"How do you serve an accurate balance for an account with 50 in-flight transfers?"** The snapshot row is transactionally current for every *completed* leg; in-flight debits already decremented it (debit-first) and in-flight TCC holds show in `held`. So report `available = balance - held`, plus `pending_in` if the product wants to show incoming money. The one honest caveat: buffered-credit accounts under-report by the buffer window (≤ ~100 ms) — safe-stale by construction.

**"Design the fix for a merchant account that became a write hot spot."** Measure first: per-row ceiling ~250/s vs observed 1,000/s → need ~4× headroom. Split into 8 sub-account rows for credits (round-robin), keep debits against a designated primary sub-account with gather-on-demand, and/or buffer credits through the append-only ledger with a 50 ms folding aggregator. Roll out per-account behind a flag — only the top 0.01% of accounts need it; don't tax everyone.

**"Two debits race on a balance that can cover only one — prove one fails."** Both execute `UPDATE … SET balance = balance - 800 WHERE id=$a AND balance >= 800`. The row lock serializes them: the first commits (balance 200), the second's predicate re-evaluates against the committed value, matches zero rows → insufficient funds. Even a bypassing code path can't overdraw — the `CHECK (balance >= 0)` aborts the transaction.

**"Why not 2PC across the two shards? It's one company's databases."** 2PC blocks: a coordinator crash between prepare and commit leaves both shards holding locks in-doubt, stalling unrelated traffic on hot rows — an availability catastrophe at 5K TPS. Sagas trade a short window of externally-visible intermediate state (money debited, not yet credited) for non-blocking progress and explicit, testable compensations. For user-visible atomicity, TCC holds hide even that window.

**"Exactly-once: the orchestrator retries a credit that actually succeeded before the timeout."** The credit step inserts a ledger entry with `UNIQUE (transfer_id, account_id, direction)` and applies the snapshot delta in the same transaction. The retry's insert violates the constraint, the transaction no-ops, and the step returns "already applied". Exactly-once effect is a *database constraint*, not a protocol promise.

**"How would you add multi-currency?"** Balances are per-`(owner, currency)` accounts — never convert implicitly. A cross-currency transfer is an FX saga: debit INR account, credit an FX-desk INR account, debit FX-desk USD, credit payee USD, with the quoted rate locked (a TCC *Try* on the quote) for a TTL. The ledger's single-currency-per-transaction rule from the payment chapter carries over unchanged.

**"An auditor asks for user X's balance as of March 3, 09:14 UTC last year."** `SELECT balance_after FROM ledger_entries WHERE account_id=X AND created_at <= t ORDER BY created_at DESC LIMIT 1` against the (possibly cold-storage) partition — the `balance_after` column exists precisely for this. Hash-chained partitions let us also demonstrate the history wasn't rewritten since.

## Resources

- [ByteByteGo: Digital wallet design](https://blog.bytebytego.com/p/how-do-we-design-a-wallet-service) — Alex Xu's treatment of this exact problem, useful for its evolution from RDBMS through event sourcing.
- [TigerBeetle design documentation](https://docs.tigerbeetle.com/concepts/debit-credit/) — a database built *for* double-entry accounting; its debit/credit and two-phase transfer model is a masterclass in wallet-ledger invariants.
- [Apache Seata: TCC mode](https://seata.apache.org/docs/user/mode/tcc/) — concrete try-confirm-cancel semantics from the framework Alibaba runs its transactions on, including the empty-rollback and suspension edge cases.
- [microservices.io: Saga pattern](https://microservices.io/patterns/data/saga.html) — the compact canonical reference for orchestration vs choreography and compensation design.
- [Uber Engineering: Money-scale ledger (Gulfstream payments platform)](https://www.uber.com/blog/money-scale-strong-data/) — how Uber keeps money data consistent at scale; the reconciliation-as-a-product mindset maps directly onto wallets.
- [Modern Treasury: Accounting for developers](https://www.moderntreasury.com/journal/accounting-for-developers-part-i) — grounds the debit/credit vocabulary this chapter leans on; read before the interview, not during.
- [Martin Fowler: Accounting patterns](https://martinfowler.com/eaaDev/AccountingNarrative.html) — old but timeless analysis patterns (entries, accounts, posting rules) that show up almost unchanged in modern fintech ledgers.
