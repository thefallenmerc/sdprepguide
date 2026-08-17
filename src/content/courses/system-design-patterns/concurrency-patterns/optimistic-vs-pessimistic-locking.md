---
title: "Optimistic vs Pessimistic Locking"
description: "Lock-before-touch vs detect-at-commit: SELECT FOR UPDATE, version columns, retry loops, and choosing by contention."
order: 9
status: complete
chapterType: pattern
difficulty: intermediate
tags: [optimistic-locking, pessimistic-locking, versioning, contention, concurrency-control]
companies: [Amazon, Stripe, Flipkart, Juspay, Booking.com]
---

## What & Why

Two writers reach for the same row. Someone has to lose, or the data corrupts. The classic
example is the lost update: two requests read a wallet balance of ₹100, both add ₹50, both
write ₹150, and ₹50 vanishes. Concurrency control is the machinery that prevents this, and
there are exactly two philosophies for it.

**Pessimistic locking** assumes conflict is likely, so it locks the data *before* touching it.
A transaction takes an exclusive lock (`SELECT ... FOR UPDATE`), does its work while everyone
else waits, then commits and releases. Correctness comes from mutual exclusion: only one
writer is ever in the critical section. The cost is blocking — other writers stall — plus
deadlock risk and the operational hazard of a held lock outliving its owner.

**Optimistic locking** assumes conflict is rare, so it takes no lock at all. It reads the data
(and a version marker), does its work on a private copy, and only at write time checks: *has
anyone changed this since I read it?* If not, the write lands. If yes, the write is rejected
and the caller retries from scratch. Correctness comes from conflict *detection*, not
prevention. The cost is wasted work: every conflict throws away a completed computation.

> **Interview tip:** The entire decision hinges on one variable — **expected contention**.
> Low contention (reads dominate, writes to the same row are rare) favors optimistic: you
> almost never pay the retry cost. High contention (many writers fighting over the same hot
> row, short transactions) favors pessimistic: retries would storm, and a queue is cheaper
> than repeated wasted attempts. Say this out loud before proposing a mechanism.

Neither is "better." Pessimistic trades throughput for simplicity and predictability;
optimistic trades occasional wasted work for lock-free reads and better scaling when
conflicts are genuinely rare. Getting the read on contention right is the whole game.

## How It Works

### Pessimistic: lock, then touch

The transaction acquires a row lock and holds it until commit. In SQL that is `SELECT ... FOR
UPDATE`, which takes an exclusive lock on the matched rows so no other transaction can lock,
update, or `FOR UPDATE`-select them until this one ends.

```sql
BEGIN;
SELECT balance FROM wallets WHERE id = 42 FOR UPDATE;  -- blocks other writers here
-- application computes new balance = balance + 50
UPDATE wallets SET balance = 150 WHERE id = 42;
COMMIT;                                                 -- lock released
```

Any concurrent `SELECT ... FOR UPDATE` on row 42 blocks until this transaction commits, then
proceeds serially. The mechanics you must know:

- **Lock waits and timeouts.** A blocked writer waits up to `lock_timeout` (Postgres) /
  `innodb_lock_wait_timeout` (MySQL), then errors. Tune this so a stuck lock fails fast
  instead of piling up connections.
- **`NOWAIT`** fails immediately if the row is already locked instead of waiting — useful
  when you would rather return "try again" than block a request thread.
- **`SKIP LOCKED`** skips already-locked rows entirely. This is the canonical job-queue
  pattern: many workers run `SELECT ... FOR UPDATE SKIP LOCKED LIMIT 1` and each grabs a
  *different* unlocked job with zero contention.
- **Lock scope.** Locks are held for the whole transaction, so long transactions hold locks
  longer and choke everyone behind them. Keep pessimistic transactions short.

### Optimistic: read, compute, validate at write

Optimistic locking is a compare-and-swap (CAS) at the database level. Add a `version` column
(an integer, or a timestamp / ETag). Every write both checks and bumps the version atomically:

```sql
-- read
SELECT balance, version FROM wallets WHERE id = 42;   -- returns balance=100, version=7

-- compute new balance in the app: 100 + 50 = 150

-- conditional write: only succeeds if nobody changed the row since we read it
UPDATE wallets
SET balance = 150, version = 8
WHERE id = 42 AND version = 7;
```

The magic is in the `WHERE ... AND version = 7`. The `UPDATE` returns an **affected-rows
count**. If it is `1`, we won: the row was still at version 7, our write applied atomically,
version is now 8. If it is `0`, someone bumped the version between our read and our write —
our computed `balance` was based on stale data, so we must **discard it and retry**.

The worked retry loop, in pseudocode:

```python
def add_funds(wallet_id, amount, max_retries=5):
    for attempt in range(max_retries):
        balance, version = db.query(
            "SELECT balance, version FROM wallets WHERE id = ?", wallet_id)
        new_balance = balance + amount
        rows = db.execute(
            "UPDATE wallets SET balance = ?, version = ? "
            "WHERE id = ? AND version = ?",
            new_balance, version + 1, wallet_id, version)
        if rows == 1:
            return new_balance           # committed
        sleep(backoff(attempt))          # exponential backoff + jitter
    raise ConflictError("too many concurrent updates")
```

The `backoff(attempt)` matters: retrying immediately under contention just re-collides.
Exponential backoff with jitter spreads retriers out. Never retry unbounded — cap it and
surface a clean error so the caller (or a queue) can decide.

> **Deep dive:** The version check must be *inside* the same `UPDATE` that mutates the row,
> not a separate `SELECT`. A `SELECT version; if unchanged then UPDATE` sequence has a race
> window between the check and the write — that is exactly the bug optimistic locking exists
> to prevent. The atomicity comes from the database evaluating `WHERE version = ?` and
> applying the write as one indivisible operation.

### Two racing updates, side by side

```mermaid
sequenceDiagram
    participant A as Txn A
    participant DB as wallets row 42
    participant B as Txn B
    A->>DB: SELECT balance=100, version=7
    B->>DB: SELECT balance=100, version=7
    Note over A,B: both computed new balance = 150
    A->>DB: UPDATE ... WHERE version=7  (set version=8)
    DB-->>A: rows affected = 1  ✅ win
    B->>DB: UPDATE ... WHERE version=7  (set version=8)
    DB-->>B: rows affected = 0  ❌ conflict
    Note over B: discard stale result, re-read (version=8, balance=150)
    B->>DB: UPDATE ... WHERE version=8  (set version=9)
    DB-->>B: rows affected = 1  ✅ win, balance now 200
```

Both wanted to add ₹50. Without the version guard, the final balance would be ₹150 (a lost
update). With it, B is forced to re-read the winning value (₹150) and re-apply, landing at
the correct ₹200.

### The same idea outside SQL

Optimistic concurrency is a cross-system pattern, not a database feature:

- **HTTP `If-Match` / ETags.** A client `GET`s a resource with an `ETag`, then `PUT`s with
  `If-Match: "<etag>"`. If the server's current ETag differs, it returns `412 Precondition
  Failed` — HTTP's affected-rows-zero.
- **DynamoDB conditional writes.** `ConditionExpression: version = :expected` on a
  `PutItem`/`UpdateItem` rejects the write with `ConditionalCheckFailedException` on mismatch.
  This replaces distributed locks for single-item updates.
- **JPA `@Version`.** Hibernate auto-adds `AND version = ?` to updates and throws
  `OptimisticLockException`, translating the affected-rows-zero into an exception you catch
  and retry.

## Variations & Alternatives

### MVCC — the database's built-in middle path

Multi-Version Concurrency Control is optimistic in flavor: readers never block writers and
writers never block readers, because each transaction sees a consistent *snapshot* of past
row versions. Postgres, MySQL/InnoDB, and Oracle all use it. Under `SERIALIZABLE` isolation
(specifically Postgres's Serializable Snapshot Isolation), the engine detects write skew and
other anomalies at commit time and *aborts* the losing transaction — which is exactly
optimistic concurrency, done for you by the database, with the retry pushed onto your
application. The isolation level you pick decides how much conflict detection you get for
free. See the [transaction isolation and MVCC
chapter](/courses/system-design-patterns/storage-engines/transaction-isolation-and-mvcc/) for
how snapshots and serialization failures actually work.

### Hybrid: optimistic first, pessimistic on retry storms

Start optimistic. If a row starts thrashing (many conflicts on the same key), fall back to
`SELECT ... FOR UPDATE` for that key so contenders queue instead of storming. This gets
lock-free reads in the common case and bounded, ordered behavior when a hot row appears.

### Escrow / sharded counters for the hot-row problem

When *everyone* fights over one row — a flash-sale inventory count, a viral post's like
counter — both approaches degrade: optimistic retries storm, pessimistic serializes to one
writer at a time. The fix is to stop making it one row. Split the counter into N shards
(`inventory_shard_0..N`), have each writer decrement a random shard, and sum shards for the
total. Contention drops by roughly N×. Escrow locking is the transactional cousin: reserve
units from a pool without locking the whole balance.

### Comparison

| Dimension | Pessimistic (lock-first) | Optimistic (detect-at-commit) |
| --- | --- | --- |
| Best when | High contention, short txns | Low contention, read-heavy |
| Read cost | Lock acquired | No lock, cheap |
| Conflict cost | Others block/wait | Retry from scratch (wasted work) |
| Throughput ceiling | Capped by lock hold time | High until conflicts rise |
| Starvation risk | Lock waits, possible deadlock | Livelock/retry storm without backoff |
| Deadlock possible | Yes (multi-row ordering) | No (no locks held) |
| Complexity | Simple to reason about | Retry loop + backoff needed |
| Distributed fit | Needs a lock service (fragile) | Natural (conditional writes) |

## Where It Shows Up in Interviews

- **Wallet balance updates.** The archetypal debit/credit race. Optimistic version checks are
  the default answer; escrow or per-user serialization when one account is hot. This is worked
  end to end in the [design a digital
  wallet](/courses/system-design/commerce-and-transactions/design-a-digital-wallet/) chapter.
- **Seat / ticket booking.** Two users grab seat 12A. Pessimistic `SELECT ... FOR UPDATE` on
  the seat row (short txn, high contention on popular events) or a conditional write with a
  short reservation TTL. Interviewers want the contention analysis, not a memorized answer.
- **Inventory decrement.** `UPDATE stock SET qty = qty - 1 WHERE sku = ? AND qty > 0` is
  itself an atomic conditional write — the `qty > 0` guard is optimistic conflict detection.
  For flash sales, reach for sharded counters.
- **Collaborative editing / document APIs.** ETags with `If-Match`, or version vectors, so a
  stale client's save is rejected with `412` rather than clobbering a newer edit.
- **Replacing distributed locks.** "How do you update one item safely across services without
  a lock service?" — DynamoDB/Cassandra conditional writes on a version attribute.

## Trade-offs & Failure Modes

**Optimistic under high contention → retry storms.** When conflicts are common, transactions
repeatedly do work and throw it away. Throughput collapses and, without backoff, you get
livelock: everyone retries in lockstep and nobody makes progress. The tell in an interview is
proposing optimistic locking for a single hot row — flag the contention and switch strategy.

**Pessimistic caps throughput.** Every writer serializes through the lock, so max throughput
is `1 / lock_hold_time`. Long transactions that hold locks across network calls or user
think-time are catastrophic — never hold a DB lock while waiting on a human or a remote API.

**Deadlocks.** Two transactions that lock rows in opposite order (A locks row 1 then row 2; B
locks row 2 then row 1) deadlock; the database kills one victim. Prevent it by always
acquiring locks in a consistent order (e.g., ascending primary key). This is covered in depth
in the [deadlocks
chapter](/courses/system-design-patterns/concurrency-patterns/deadlocks/).

**Orphaned locks.** A crashed client or leaked transaction can hold a lock indefinitely. DB
row locks release on transaction end (crash → rollback → release), but application-level or
distributed locks need TTLs and fencing tokens to self-heal. See the [locks, mutexes,
semaphores and monitors
chapter](/courses/system-design-patterns/concurrency-patterns/locks-mutexes-semaphores-and-monitors/).

> **Pitfall:** Optimistic locking silently degrades, pessimistic locking loudly stalls. A
> version-check system under unexpected load doesn't error — it just retries more and more,
> burning CPU while latency creeps up, until you notice the retry-rate metric. Always
> instrument the conflict/retry rate; it is your early warning that contention has outgrown
> the optimistic assumption.

## Interview Follow-up Questions

**Q: How do you design the retry policy for optimistic conflicts?**
Bounded retries (3–5) with exponential backoff plus jitter, so retriers don't re-collide in
lockstep. On exhaustion, fail cleanly with a 409-style error and let the caller or a queue
decide. Track the retry rate as a metric — a rising rate means contention has outgrown the
optimistic assumption and you should shard the row or switch to pessimistic.

**Q: When would you use `SKIP LOCKED`?**
Job-queue / outbox processing with many competing workers. `SELECT ... FOR UPDATE SKIP LOCKED
LIMIT 1` lets each worker atomically claim a *different* unlocked row instead of all blocking
on the same head-of-queue row, giving near-linear worker scaling without a dedicated queue.

**Q: Can optimistic locking have an ABA-style problem?**
Yes if you compare *values* instead of a monotonic version. If a field goes A→B→A between
read and write, a value comparison thinks nothing changed. A strictly incrementing version
column (or timestamp with enough resolution) avoids it because the version never returns to a
prior value even when the data does.

**Q: How does optimistic concurrency work across services with no shared database?**
ETags over HTTP (`If-Match`, `412 Precondition Failed`) or conditional writes in the data
store (DynamoDB `ConditionExpression`, Cassandra `IF`). The version travels with the resource
representation, so each service validates against the version it last saw without any shared
lock manager.

**Q: When would you combine both in one system?**
Optimistic by default for the read-heavy path, with a pessimistic fallback for keys that
prove hot. Or a coarse pessimistic lock to establish an ordering (e.g., per-account
serialization) combined with optimistic version checks on the individual rows inside.

**Q: Why not just wrap everything in `SERIALIZABLE` and forget about it?**
`SERIALIZABLE` gives correctness but pushes cost onto you: under Postgres SSI it aborts
conflicting transactions, so you still need a retry loop — it *is* optimistic concurrency.
And it reduces throughput broadly. Choosing the right isolation level per workload beats
maxing it globally.

**Q: A user complains their update "didn't save" intermittently. What's happening?**
Likely an optimistic conflict surfaced to the UI without a retry — their `If-Match`/version
was stale because someone else saved first, and the app returned the `412`/exception straight
to the user. Either auto-retry after re-reading, or show a proper merge/conflict UI rather
than a silent failure.

## Resources

- [PostgreSQL: Explicit Locking](https://www.postgresql.org/docs/current/explicit-locking.html)
  — the authoritative reference for `FOR UPDATE`, `NOWAIT`, `SKIP LOCKED`, and lock modes;
  read it once and the pessimistic mechanics stop being folklore.
- [PostgreSQL: Transaction Isolation](https://www.postgresql.org/docs/current/transaction-iso.html)
  — how MVCC snapshots and serialization failures work, i.e., the optimistic path the engine
  runs for you under `SERIALIZABLE`.
- Martin Fowler / *PoEAA*, [Optimistic Offline
  Lock](https://martinfowler.com/eaaCatalog/optimisticOfflineLock.html) and [Pessimistic
  Offline Lock](https://martinfowler.com/eaaCatalog/pessimisticOfflineLock.html) — the
  original pattern write-ups that name and frame the trade-off cleanly.
- [DynamoDB: Condition Expressions](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Expressions.ConditionExpressions.html)
  — how conditional writes replace distributed locks for single-item optimistic concurrency.
- *Designing Data-Intensive Applications*, Kleppmann, Ch. 7 (Transactions) — the definitive
  treatment of lost updates, write skew, and where each concurrency-control strategy fits.
- [MDN: HTTP conditional requests / `If-Match`](https://developer.mozilla.org/en-US/docs/Web/HTTP/Conditional_requests)
  — optimistic concurrency at the API layer with ETags and `412 Precondition Failed`.
