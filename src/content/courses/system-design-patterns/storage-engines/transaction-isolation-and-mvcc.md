---
title: "Transaction Isolation Levels & MVCC"
description: "The anomaly catalog interviewers test, the isolation-level ladder mapped to it, and how MVCC lets readers run without blocking writers."
order: 4
status: complete
chapterType: pattern
difficulty: advanced
tags: [isolation-levels, mvcc, snapshot-isolation, serializable, write-skew, anomalies]
companies: [Stripe, PostgreSQL, Oracle, CockroachDB, Uber]
---

## What & Why

Isolation is the "I" in ACID: the guarantee about what concurrent transactions may observe of each other's work. Perfect isolation — *serializability* — means the outcome is identical to some serial (one-at-a-time) ordering of the transactions. Almost no production database runs serializable by default, because full isolation costs throughput. Instead, databases ship weaker levels that permit specific, named **anomalies**, and it's your job as the application engineer to know which anomalies your level permits and whether your invariants survive them.

This is a favorite staff-loop topic because it separates "I've used transactions" from "I know what transactions actually guarantee." Interviewers probe it through double-booking scenarios, oversell bugs, and financial flows where a lost update is lost money.

### The anomaly catalog

Each anomaly below is a concrete interleaving of two transactions, T1 and T2, that produces a result no serial execution could produce. Learn them as worked examples, not definitions.

**Dirty read** — reading uncommitted data.

```text
T1: UPDATE accounts SET balance = 500 WHERE id = 1;   -- not yet committed
T2: SELECT balance FROM accounts WHERE id = 1;        -- sees 500
T1: ROLLBACK;                                         -- 500 never existed
```

T2 acted on data that was never committed. Every mainstream database prevents this at its default level (only READ UNCOMMITTED permits it, and Postgres doesn't even implement true READ UNCOMMITTED — it silently upgrades to READ COMMITTED).

**Non-repeatable read** — the same row changes between two reads inside one transaction.

```text
T1: SELECT balance FROM accounts WHERE id = 1;  -- 100
T2: UPDATE accounts SET balance = 200 WHERE id = 1; COMMIT;
T1: SELECT balance FROM accounts WHERE id = 1;  -- 200 (changed mid-transaction)
```

Harmless for many workloads, fatal for "read, compute, verify" logic like generating a report that must be internally consistent.

**Phantom read** — a *predicate* returns different rows on re-execution because another transaction inserted or deleted matching rows.

```text
T1: SELECT COUNT(*) FROM bookings WHERE room = 42 AND day = '2026-09-01';  -- 0
T2: INSERT INTO bookings (room, day) VALUES (42, '2026-09-01'); COMMIT;
T1: SELECT COUNT(*) ... -- now 1: a "phantom" row appeared
```

Phantoms are the reason "just lock the rows you read" doesn't work — you can't lock rows that don't exist yet.

**Lost update** — two read-modify-write cycles interleave and one write silently vanishes.

```text
T1: SELECT views FROM posts WHERE id = 7;   -- 10
T2: SELECT views FROM posts WHERE id = 7;   -- 10
T1: UPDATE posts SET views = 11; COMMIT;
T2: UPDATE posts SET views = 11; COMMIT;    -- T1's increment is lost
```

Two increments, counter goes up by one. In a payments context this is a missing ledger entry.

**Write skew** — two transactions read an overlapping set, each writes a *disjoint* row, and together they violate an invariant neither violated alone. The canonical example is on-call scheduling (Kleppmann's doctors):

```text
Invariant: at least one doctor must remain on call.
State: Alice and Bob are both on call.

T1 (Alice): SELECT COUNT(*) FROM oncall WHERE on_duty;  -- 2, safe to leave
T2 (Bob):   SELECT COUNT(*) FROM oncall WHERE on_duty;  -- 2, safe to leave
T1: UPDATE oncall SET on_duty = false WHERE name = 'Alice'; COMMIT;
T2: UPDATE oncall SET on_duty = false WHERE name = 'Bob';   COMMIT;
-- Nobody is on call. Both transactions were individually valid.
```

No serial ordering produces this outcome, yet snapshot isolation happily commits both because they wrote different rows. Write skew is *the* discriminator question: candidates who know it demonstrate they understand why snapshot isolation is not serializable.

### The isolation-level ladder

| Level | Dirty read | Non-repeatable read | Phantom | Lost update | Write skew |
|---|---|---|---|---|---|
| READ UNCOMMITTED | possible | possible | possible | possible | possible |
| READ COMMITTED | prevented | possible | possible | possible | possible |
| REPEATABLE READ / Snapshot Isolation | prevented | prevented | prevented in MVCC impls* | prevented in Postgres; possible in MySQL | possible |
| SERIALIZABLE | prevented | prevented | prevented | prevented | prevented |

\* The ANSI standard only requires REPEATABLE READ to prevent non-repeatable reads; MVCC implementations (Postgres, InnoDB snapshot reads) also prevent phantoms for plain reads. InnoDB's locking reads at REPEATABLE READ can still observe phantom-adjacent behavior, which is why it uses gap locks.

> **Pitfall:** The ANSI levels are defined by which anomalies they *exclude*, and the 1995 paper "A Critique of ANSI SQL Isolation Levels" showed the definitions are ambiguous and miss anomalies entirely — write skew and lost update aren't in the original standard. Two databases advertising "REPEATABLE READ" can behave measurably differently. Always answer in terms of the specific engine.

## How It Works

**MVCC — multi-version concurrency control** — is the mechanism behind Postgres, InnoDB, Oracle, and most modern engines. The core move: instead of updating rows in place and making readers wait for writers' locks, every write creates a **new version** of the row. Readers pick the version visible to *their snapshot* and never block, writers never block readers.

In Postgres terms, every tuple carries `xmin` (the transaction ID that created it) and `xmax` (the transaction ID that deleted/superseded it, if any). A transaction's **snapshot** records: the set of transaction IDs in flight when the snapshot was taken, plus the horizon of completed transactions. The visibility rule for a tuple is:

1. `xmin` committed before my snapshot, and
2. `xmax` is absent, aborted, or belongs to a transaction not yet committed as of my snapshot.

```mermaid
sequenceDiagram
    participant T1 as T1 (txid 100)
    participant Store as Row id=1 versions
    participant T2 as T2 (txid 101, snapshot at start)
    T2->>Store: BEGIN; read id=1
    Store-->>T2: v1 (xmin=90, balance=100)
    T1->>Store: UPDATE id=1 SET balance=200
    Note over Store: v2 created (xmin=100), v1 marked xmax=100
    T1->>Store: COMMIT
    T2->>Store: read id=1 again (same snapshot)
    Store-->>T2: still v1 — txid 100 not in snapshot
    Note over Store: v1 becomes garbage once no snapshot needs it (VACUUM)
```

The isolation levels differ mainly in **when the snapshot is taken**:

- **READ COMMITTED**: a fresh snapshot per *statement*. Each statement sees everything committed before it started — hence non-repeatable reads across statements.
- **REPEATABLE READ (Postgres) / snapshot isolation**: one snapshot per *transaction*, taken at the first query. The whole transaction sees a frozen, consistent view — no non-repeatable reads, no phantoms for reads.
- Writes always operate on the *latest* version regardless of snapshot; at snapshot isolation, if the latest version was modified by a concurrent committed transaction, Postgres aborts you with a serialization error ("could not serialize access due to concurrent update") — this is **first-committer-wins**, and it's what prevents lost updates at that level.

Old versions must eventually be reclaimed — Postgres `VACUUM`, InnoDB purge of undo logs. A long-running transaction pins the horizon: no version newer than its snapshot's oldest requirement can be reclaimed, so bloat accumulates behind it.

### Snapshot isolation is not serializable

The doctors example above runs perfectly under snapshot isolation: T1 and T2 each read a consistent snapshot (both see 2 doctors), and their write sets are disjoint (Alice's row vs Bob's row), so first-committer-wins never fires. The invariant lived in the *read set*, and SI only checks write-write conflicts.

**Serializable Snapshot Isolation (SSI)** — Postgres's `SERIALIZABLE` since 9.1 — closes this gap optimistically. It runs transactions under SI while tracking read/write dependencies (`SIREAD` locks, which are bookkeeping, not blocking locks). When it detects a dangerous structure — two consecutive read-write anti-dependency edges in the conflict graph — it aborts one transaction. The cost is false positives and retries; the win is that readers still never block writers.

## Variations & Alternatives

| Approach | Mechanism | Blocks? | Contention cost | Used by |
|---|---|---|---|---|
| Two-phase locking (2PL) | Acquire read/write locks, hold until commit; predicate/gap locks for phantoms | Yes — readers and writers block each other | Lock waits, deadlocks | SQL Server (pessimistic mode), InnoDB locking reads |
| Snapshot isolation (MVCC) | Per-transaction snapshot + first-committer-wins | No | Write-write aborts | Postgres RR, Oracle "serializable" (actually SI) |
| SSI (optimistic serializable) | SI + dependency tracking, abort on dangerous structures | No | Aborts + retries, ~10-30% overhead | Postgres SERIALIZABLE |
| Deterministic (Calvin/FaunaDB) | Pre-order all transactions, execute deterministically | N/A | Requires knowing read/write sets up front | Calvin, FoundationDB-style layers |

**Explicit locking as an application-level tool.** When you need to prevent a lost update or double-booking without going fully serializable, `SELECT ... FOR UPDATE` takes a row lock at read time, turning a read-modify-write into a mutually exclusive section:

```sql
BEGIN;
SELECT seats_left FROM shows WHERE id = 42 FOR UPDATE;  -- blocks rivals here
UPDATE shows SET seats_left = seats_left - 1 WHERE id = 42;
COMMIT;
```

Alternatives on the same spectrum: atomic single-statement updates (`UPDATE ... SET views = views + 1` — no read-modify-write window at all), optimistic version columns (`WHERE version = $expected`, retry on 0 rows), and Postgres advisory locks for invariants that don't map to a row (e.g., "at most one active on-call schedule edit"). For write skew specifically, the trick is to **materialize the conflict**: `FOR UPDATE` on a row that both transactions must touch, so disjoint write sets become overlapping ones.

**Distributed MVCC.** Spanner and CockroachDB run MVCC across shards using timestamps as versions: Spanner uses TrueTime (GPS/atomic-clock bounded uncertainty) to assign globally meaningful commit timestamps; CockroachDB uses hybrid logical clocks plus transaction restarts when clock uncertainty makes visibility ambiguous. Same visibility model, but "which version can I see" now depends on clock quality.

### The reality check: what databases actually default to

| Database | Default level | Notes |
|---|---|---|
| PostgreSQL | READ COMMITTED | True SSI available via SERIALIZABLE |
| MySQL/InnoDB | REPEATABLE READ | Snapshot reads + gap locks; lost update still possible on plain read-then-write |
| Oracle | READ COMMITTED | Its "SERIALIZABLE" is actually snapshot isolation |
| SQL Server | READ COMMITTED (locking) | RCSI/SI opt-in flips it to MVCC-style |
| CockroachDB | SERIALIZABLE | The rare serializable-by-default system |

> **Interview tip:** Dropping "Postgres defaults to READ COMMITTED, so this read-then-write flow has a lost-update window unless we use `FOR UPDATE` or an atomic update" into an LLD round is a high-signal move — it shows you design against the engine you'd actually deploy, not against textbook ACID.

## Where It Shows Up in Interviews

- **Double-booking / oversell** (Ticketmaster, hotel booking, flash sale): the interviewer wants you to notice that READ COMMITTED — and even snapshot isolation, if the check and the write touch different rows — permits the race, and to name a concrete fix: `SELECT FOR UPDATE`, an atomic conditional `UPDATE ... WHERE seats_left > 0`, a unique constraint on `(seat_id, show_id)`, or SERIALIZABLE with retries.
- **"What bugs can Postgres's default cause in your design?"** — a direct probe. Answer with lost updates on read-modify-write and cross-statement inconsistency inside a transaction.
- **Financial flows / ledgers**: balance checks before debits are textbook write-skew shape (check invariant across rows, write one row). Expected answers: serializable, materialized conflict rows, or an append-only ledger with constraints.
- **Inventory decrement in an e-commerce HLD**: distinguishing "atomic decrement in one statement" from "read stock, check, write stock" shows you see the race window.

> **Deep dive:** When you propose SERIALIZABLE in an interview, immediately add the second half: serialization failures are *expected* behavior, so every transaction needs a retry loop, and the transaction body must be safe to re-execute — which links directly to idempotency design. Saying only "use serializable" without retries is an incomplete answer at the staff level.

## Trade-offs & Failure Modes

- **Serializable costs aborts, not just CPU.** Under contention, SSI abort rates climb and effective throughput can crater from retry storms. Retry with backoff and cap attempts; consider whether a narrower fix (`FOR UPDATE` on one hot row) beats a global level change.
- **MVCC bloat from long transactions.** A single idle-in-transaction connection (a forgotten analytics query, a stuck ORM session) pins the vacuum horizon; dead tuples pile up, tables and indexes bloat, and query plans degrade. Real-world mitigations: `idle_in_transaction_session_timeout`, statement timeouts, keeping analytical reads off the OLTP primary.
- **Hot-row locking serializes throughput.** `SELECT FOR UPDATE` on one popular row (the flash-sale SKU) makes every buyer queue on a single lock. Escape hatches: atomic decrements, sharded counters, or moving the contention into a queue.
- **Gap-lock deadlocks in MySQL.** InnoDB's REPEATABLE READ takes gap/next-key locks on locking reads and inserts; concurrent inserts into the same index range deadlock in patterns that never occur in Postgres. Some large shops (e.g., following Alibaba's lead) run MySQL at READ COMMITTED to reduce gap-lock deadlocks — accepting weaker isolation for fewer aborts.
- **The untestable-by-accident bug class.** Isolation anomalies need a precise interleaving; unit tests and staging almost never produce them. They surface only under production concurrency, as rare, unreproducible data corruption. This is the strongest argument for choosing mechanisms (constraints, atomic statements, serializable+retry) whose correctness doesn't depend on timing.

> **Pitfall:** "We use transactions, so we're safe" is the classic trap answer. A transaction at READ COMMITTED gives you atomicity and durability, but the isolation guarantee is exactly the anomaly table above — lost updates and write skew sail straight through.

## Interview Follow-up Questions

**Q: How do you prevent double-booking if the database runs snapshot isolation?**
A: Make the conflict visible to the engine: `SELECT FOR UPDATE` the seat row so the second transaction blocks, use an atomic conditional update (`UPDATE seats SET booked = true WHERE id = $1 AND NOT booked` and check the row count), or enforce a unique constraint on `(seat_id, show_id)` so the second insert fails. SI alone only detects write-write conflicts, so the check-then-book pattern needs one of these.

**Q: Explain write skew and why snapshot isolation permits it.**
A: Two transactions read an overlapping set, each writes a different row, and jointly break an invariant that held in each one's snapshot — like both on-call doctors signing off simultaneously. SI validates only write-write conflicts at commit; since the write sets are disjoint, both commit, even though no serial order could produce that state.

**Q: Why do long-running transactions hurt Postgres, exactly?**
A: Their snapshot pins the vacuum horizon: no row version any open snapshot might still need can be reclaimed. Dead tuples accumulate in tables and indexes, scans slow, and in the extreme you risk transaction-ID wraparound pressure. The fixes are timeouts on idle-in-transaction sessions and moving long reads to a replica.

**Q: Postgres and MySQL both offer REPEATABLE READ — same guarantees?**
A: No. Postgres RR is snapshot isolation: consistent per-transaction snapshot, no phantoms, first-committer-wins aborts on concurrent updates. InnoDB RR gives snapshot reads but plain read-then-write can still lose updates (no first-committer-wins), and its locking reads use gap locks, which introduces a deadlock class Postgres doesn't have.

**Q: When would you choose SERIALIZABLE over SELECT FOR UPDATE?**
A: When invariants span rows you can't enumerate up front — predicate-shaped constraints like "no overlapping reservations" or "at least one on-call" — explicit locks are error-prone or impossible (you can't lock absent rows). SERIALIZABLE with a retry loop pushes correctness into the engine. For a known hot row with a simple invariant, `FOR UPDATE` is cheaper and has predictable blocking instead of aborts.

**Q: How does an ORM's read-modify-save pattern interact with all this?**
A: `entity = find(id); entity.qty -= 1; save(entity)` is a textbook lost-update window at READ COMMITTED — two requests both read qty=5 and both save 4. Fixes: optimistic locking with a version column (JPA `@Version`), pessimistic find-with-lock, or bypassing the ORM with an atomic UPDATE for hot counters.

**Q: How does Spanner get serializable behavior across data centers?**
A: External consistency via TrueTime: commit timestamps come from clocks with a bounded uncertainty interval, and Spanner waits out the uncertainty ("commit wait") before acknowledging, so timestamp order matches real-time order. Reads at a timestamp then see a globally consistent MVCC snapshot without cross-region read locks. CockroachDB approximates this without special hardware using hybrid logical clocks plus transaction restarts on uncertain reads.

## Resources

- [PostgreSQL docs — Transaction Isolation](https://www.postgresql.org/docs/current/transaction-iso.html) — the most precise vendor documentation on what each level actually guarantees; the SSI section is the best short SSI explainer anywhere.
- [A Critique of ANSI SQL Isolation Levels (Berenson et al., 1995)](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/tr-95-51.pdf) — the paper that named snapshot isolation and write skew; skim sections 1-3 for the anomaly definitions interviewers borrow.
- [Martin Kleppmann — Transactions: myths, surprises and opportunities (talk)](https://martin.kleppmann.com/2015/09/26/transactions-at-strange-loop.html) — the doctors write-skew example in its original form, delivered with excellent visuals; DDIA chapter 7 is the book version.
- [Jepsen — Consistency Models map](https://jepsen.io/consistency) — the definitive vocabulary chart relating serializability, snapshot isolation, and the weaker levels; useful for keeping isolation and *distributed* consistency (linearizability) from blurring together.
- [Serializable Snapshot Isolation in PostgreSQL (Ports & Grittner, VLDB 2012)](https://arxiv.org/abs/1208.4179) — how SSI shipped in a production engine, including the false-positive/abort trade-offs; skim the design sections.
- [Hermitage: testing transaction isolation levels (Kleppmann)](https://github.com/ept/hermitage) — runnable scripts showing exactly which anomalies each real database permits at each level; the fastest way to internalize the Postgres-vs-MySQL differences.
- [InnoDB Transaction Isolation Levels (MySQL docs)](https://dev.mysql.com/doc/refman/8.0/en/innodb-transaction-isolation-levels.html) — read alongside the Postgres docs to see how differently "REPEATABLE READ" can behave, including gap locking.
