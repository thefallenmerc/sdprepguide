---
title: "Distributed Locks & Fencing Tokens"
description: "Lease-based lock mechanics, why TTLs alone can't be safe, the Redlock debate distilled, and fencing tokens enforced at the resource."
order: 5
status: complete
chapterType: pattern
difficulty: advanced
tags: [distributed-locks, fencing-tokens, redlock, leases, mutual-exclusion, cas]
companies: [Amazon, Stripe, Redis, Google, Shopify]
---

## What & Why

A distributed lock promises **mutual exclusion across machines**: at most one process runs the critical section at a time. Teams reach for one to stop duplicate cron runs, serialize writes to a shared file, guard an inventory decrement, or prevent a refund from being issued twice.

The pattern's central tension, and the reason this chapter exists: **"at most one holder" cannot be guaranteed by the lock service alone.** A holder can pause (GC, VM migration, page-fault storm) at any moment, for any duration, without knowing it. If the lock has a timeout, it can expire mid-pause — now two processes believe they hold it. If it has *no* timeout, a crashed holder wedges the system forever. Every distributed lock design negotiates this dilemma; the resolution — **fencing tokens enforced at the protected resource** — is the single most important idea to carry into an interview.

Martin Kleppmann's framing separates two very different jobs:

| | Efficiency lock | Correctness lock |
|---|---|---|
| Purpose | Avoid duplicate work (two crons both send the report) | Prevent corruption (two writers both mutate the order) |
| Cost of a rare double-holder | Wasted compute, duplicate email | Lost updates, corrupted data, double-charged customer |
| Acceptable implementation | Single Redis `SET NX PX`, best-effort | Consensus-backed lease **plus fencing at the resource** |

Most production "distributed locks" are efficiency locks, and a single Redis instance is a perfectly good one. The trouble starts when an efficiency-grade lock quietly guards a correctness-grade invariant.

## How It Works

### Anatomy of a lease-based lock

Every practical distributed lock is really a **lease** — a lock with an expiry — because without expiry, crash recovery requires a human. The full lifecycle:

1. **Acquire:** atomically create the lock record with a TTL and a **unique owner token** (random UUID). Redis: `SET lock:job42 <uuid> NX PX 30000`. etcd: create a key bound to a lease. ZooKeeper: create an ephemeral znode.
2. **Renew (watchdog):** a background thread extends the TTL at ~TTL/3 intervals while work continues. Renewal must verify the owner token — extend only if you still hold it.
3. **Release:** delete *only if the value still equals your UUID* — a check-and-delete, which in Redis requires a Lua script because `GET`+`DEL` is not atomic. Without the check, a slow client whose lease already expired deletes the *next* holder's lock.
4. **Expiry:** if the holder dies, the TTL (or session/lease expiry) frees the lock without intervention.

### The failure sequence you must be able to narrate

This is the scenario interviewers use to separate candidates who've memorized `SET NX` from those who understand the problem:

```mermaid
sequenceDiagram
    participant C1 as Client 1
    participant L as Lock service
    participant C2 as Client 2
    participant S as Storage (resource)
    C1->>L: acquire(lock) — granted, token=33, TTL=30s
    Note over C1: stop-the-world GC pause (45s)…
    L->>L: TTL expires — lock released
    C2->>L: acquire(lock) — granted, token=34
    C2->>S: write(data, token=34) ✓
    Note over C1: …GC ends. C1 still believes it holds the lock
    C1->>S: write(data, token=33)
    S-->>C1: REJECTED — 33 < 34 (fencing)
    Note over S: Without fencing, C1's stale write<br/>would silently corrupt C2's work
```

The pause needn't be GC: VM migration, swap thrashing, or a network partition delaying packets all produce the same shape. And **the client cannot defend itself by checking the clock before writing** — check and write are two steps, and the pause can land between them. Clock drift makes it worse: "my lease has 10 seconds left" is a statement about someone else's clock.

> **Pitfall:** "I'll just set the TTL longer than any possible pause." There is no such number. Kleppmann's point is that in an asynchronous system, process pauses and message delays are unbounded — any finite TTL can be exceeded. Longer TTLs only trade one failure (false expiry) for another (minutes of unavailability after a real crash).

### Fencing tokens: closing the loop at the resource

A **fencing token** is a number that the lock service **increments monotonically with every grant**. The fix has two halves, and everyone remembers the first and forgets the second:

1. The lock service returns the token with each acquisition (33, then 34, then 35…).
2. **The protected resource stores the highest token it has seen and rejects any request bearing a lower one.**

Step 2 is where the safety actually lives. The lock stops being the enforcement point and becomes a *token dispenser*; enforcement moves to the storage system, which — unlike the lock service — actually observes every write. A stale holder resuming from a pause presents an old token and is turned away.

Tokens come for free from: **etcd** — the lock key's creation revision (cluster-wide monotonic); **ZooKeeper** — the ephemeral-sequential znode's zxid or sequence number; **a database-backed lock** — a `version` column incremented per grant. Redis's `SET NX` with a random UUID does *not* provide one — UUIDs are unique but unordered, so the resource can't tell stale from fresh.

Tokens get checked via conditional writes (`UPDATE orders SET ... WHERE fence_token <= 34`, or CAS on a version), a trigger comparing a stored high-water mark, or object-store conditional puts (S3 `If-Match` on ETag, GCS `x-goog-if-generation-match`). Notice: if the resource can check a token, **it can usually do a conditional write directly** — which is why the strongest candidates pivot to "do we need the lock at all?" (see below).

> **Interview tip:** When asked "is your lock safe if the holder stalls?", the winning answer names both halves in one breath: "No lock is, by itself — I'd have the lock service issue monotonic fencing tokens and have the *database* reject writes with a stale token, so safety doesn't depend on any timing assumption."

## Variations & Alternatives

### Single Redis vs Redlock — and the Kleppmann critique distilled

A **single-instance Redis lock** (`SET key uuid NX PX ttl`, Lua check-and-delete) is simple and fast, but the Redis node is a SPOF, and failover breaks it: Redis replication is async, so a lock acquired on the primary may not exist on the replica that gets promoted — instant double-grant.

**Redlock** (antirez's proposal) attacks the SPOF: run 5 *independent* Redis masters; to lock, acquire on a majority (≥3) within a drift-adjusted time budget; the lock's validity is the TTL minus elapsed acquisition time and a clock-drift allowance.

The famous debate reduces to one core disagreement:

- **Kleppmann's claim:** Redlock is neither fish nor fowl. For *efficiency*, five nodes are pointless — one Redis suffices. For *correctness*, Redlock's safety depends on **bounded clock drift and bounded process pauses** (a "semi-synchronous" system model): a clock jump on one Redis node or a GC pause on the client silently violates mutual exclusion, and Redlock issues no fencing tokens, so the violation is undetectable downstream. Correctness must not rest on timing.
- **antirez's response:** the clock assumptions are engineering-reasonable (no admin resets, NTP slews rather than steps), the client-side pause window is a problem *for every lock including fenced ones* between check and write — and many real resources (an HTTP call to a third-party API) can't check fencing tokens anyway, so bounded-time reasoning is the best available.

The synthesis worth saying at a staff loop: **both are right about different layers.** antirez is right that some side effects are unfenceable. Kleppmann is right that where correctness matters and the resource *can* enforce tokens, that design is strictly safer because it removes timing from the trusted computing base. Practical guidance: efficiency → one Redis; correctness → consensus-backed lease + fencing, or eliminate the lock.

### Consensus-backed locks

ZooKeeper (ephemeral-sequential znodes, watch-the-predecessor) and etcd (lease + key revision) give you a lock whose *service-side* state is replicated via ZAB/Raft and whose grants come with natural fencing tokens. The recipes' mechanics are covered in [ZooKeeper & etcd](/courses/system-design-patterns/consensus-and-coordination/zookeeper-and-etcd/); remember that consensus fixes the lock *service's* failover problem but not the *client's* pause problem — you still need fencing. For the full "design a lock service" treatment — API, architecture, capacity, and operations — see [Design a Distributed Lock Service](/courses/system-design/infrastructure-problems/design-a-distributed-lock-service/).

### Granularity, striping, and read-write variants

- **Granularity:** lock the narrowest correct scope — `lock:order:12345`, never `lock:orders`. Chubby's most-cited lesson: coarse-grained, long-held locks are the healthy use case; fine-grained high-churn locking belongs in the storage layer.
- **Striping:** when one hot lock serializes everything, shard it — `lock:inventory:{sku}`, or N stripes via `hash(key) % N` — the distributed cousin of striped locks in [concurrency patterns](/courses/system-design-patterns/concurrency-patterns/locks-mutexes-semaphores-and-monitors/).
- **Read-write locks:** buildable on ZK (readers watch only prior *write* nodes; writers watch any prior node), but distributed RW locks amplify herd effects and pause hazards for modest gain — MVCC snapshots or versioned reads usually serve readers better.

### The strongest move: avoid the lock

| Instead of a lock… | Use | Example |
|---|---|---|
| Guarding a one-time action | [Idempotency keys](/courses/system-design-patterns/consensus-and-coordination/idempotency/) | Stripe: retried charge with same `Idempotency-Key` returns the original result |
| Guarding a counter/row | Atomic conditional write (CAS) | `UPDATE inventory SET stock = stock-1 WHERE sku=? AND stock > 0` — the flash-sale answer |
| Guarding a partition of work | Single-writer ownership | Kafka consumer groups: each partition has exactly one consumer; ownership *is* the lock |
| Guarding cross-service workflows | [Sagas / outbox](/courses/system-design-patterns/consensus-and-coordination/saga-pattern/) | Order flow as compensable steps, not a distributed critical section |

A conditional write is a fencing check with the token generation inlined — same mechanism, no lock service to operate. When the interviewer's scenario is "prevent double decrement," the conditional `UPDATE` beats any lock design on both safety and simplicity, and saying so is a signal, not a dodge.

## Where It Shows Up in Interviews

- **Singleton workers:** "ensure only one instance of this scheduled job runs" — lease + renewal watchdog + fencing on the job's side effects; also the seed of the [job scheduler problem](/courses/system-design/infrastructure-problems/design-a-distributed-job-scheduler/).
- **Inventory / flash sale:** the bait is a lock per SKU; the expected answer is the conditional decrement, with locks reserved for multi-row invariants.
- **"Prevent double refund":** idempotency key on the refund operation beats a lock — the retry that would double-refund becomes a no-op replay.
- **The direct probe:** "your lock holder stalls for two minutes — what happens?" Narrate the sequence diagram above, then land on fencing at the resource.
- **Redlock as a litmus test:** "would you use Redlock for X?" is really asking whether you know the efficiency/correctness split and can articulate the timing-assumption critique without dogma.

## Trade-offs & Failure Modes

**TTL tuning is a lose-lose dial.** Too short: healthy holders get falsely expired during routine pauses, causing spurious handoffs and (without fencing) corruption. Too long: after a real crash, the resource stays locked for the full TTL — minutes of unavailability. Renewal watchdogs let you keep the TTL short-ish while work runs long, but a watchdog that renews from a zombie process (deadlocked app thread, healthy renewal thread) turns a liveness aid into a permanent wedge — tie renewal to actual progress (heartbeat only after completing a work unit), not to process aliveness.

**Fencing is a retrofit problem.** The token check must live in *every* write path to the protected resource; one unfenced side effect (an email, a third-party API call, a file append) reopens the hole. Legacy stores without conditional-write support may need a version column and schema change — often the most expensive part of "just add fencing," and worth naming as such in an interview.

**The lock service joins your availability equation.** If acquisition is on the request path, lock-service downtime is your downtime. Decide the failure policy explicitly: fail closed (safe, unavailable) for correctness locks; fail open (available, duplicated work) for efficiency locks.

**Herd effects on contended locks.** N waiters polling or watching one key produce a stampede on every release. Use queued grants (ZK's watch-your-predecessor gives FIFO wakeup of exactly one waiter) and jittered backoff for poll-based locks — the same medicine as [thundering herds in caching](/courses/system-design-patterns/caching-and-cdn/thundering-herd-and-cache-stampede/).

**Fairness and starvation.** `SET NX` retry loops are unfair — a fast-spinning client can starve others indefinitely. Sequence-numbered queues (ZK sequential nodes, etcd revision order) grant in arrival order at the cost of maintaining the queue.

> **Deep dive:** Fencing assumes writes reach the resource *in token order per holder* — monotonic tokens protect against a **stale holder**, not against a single holder's own delayed, reordered packets. If holder 34's early write can arrive after its later write (multi-connection clients, retries at the transport layer), pair the token with a per-holder sequence or use full CAS-on-version, which collapses "token + order" into one atomic check. This is the nuance that separates "I read the Kleppmann post" from "I've shipped this."

## Interview Follow-up Questions

**Q: Your lock has a 30s TTL and the holder GC-pauses for 60s. Walk me through what happens.**
A: At T+30 the lease expires and a second client acquires with a higher fencing token; at T+60 the first client resumes and issues writes with its stale token, which the resource rejects because it has already seen the newer token. Without resource-side fencing, those stale writes land and silently overwrite the new holder's work — the lock service alone cannot prevent this.

**Q: How would you implement fencing over S3? Over Postgres?**
A: S3: use conditional writes — `If-Match` on ETag (or `If-None-Match` for create-once) so a stale holder's PUT fails the precondition; keep the current token in the object or its metadata. Postgres: a `fence` column checked in every UPDATE (`... WHERE fence <= $token`, setting `fence = $token`), or a trigger enforcing monotonicity — the DB becomes the enforcement point.

**Q: Critique Redlock in two minutes.**
A: Redlock targets the single-Redis SPOF but its safety proof assumes bounded clock drift and bounded pauses — a clock step on one node or a client GC pause can yield two holders, and with no fencing tokens the downstream can't detect it. For efficiency locks it's over-engineered (one Redis is fine); for correctness locks it's under-engineered (you need fencing regardless, and once the resource enforces tokens the five-node quorum buys little). antirez's fair rebuttal: some side effects can't be fenced, so bounded-time reasoning is sometimes all you have — but then acknowledge you're accepting a probabilistic guarantee.

**Q: Lock vs conditional write for decrementing flash-sale stock?**
A: Conditional write, decisively: `UPDATE inventory SET stock = stock - 1 WHERE sku = ? AND stock > 0` is atomic at the row, needs no external service, can't leave a stale holder, and scales with the database. A lock adds a network round trip, a new dependency, and every pathology in this chapter to achieve a weaker version of what the WHERE clause already guarantees.

**Q: Why isn't the client checking its remaining TTL before writing good enough?**
A: The check and the write are separate steps — the pause can land between them, so a passed check proves nothing about the moment the write arrives. It also trusts two clocks (client's and lock service's) to agree. Only a check performed atomically *with* the write — i.e., fencing or CAS at the resource — closes the window.

**Q: Does a ZooKeeper or etcd lock still need fencing? It's consensus-backed.**
A: Yes. Consensus makes the *lock service's* view consistent and its failover safe, but the *client* can still pause after acquiring and act on stale belief — ZK will have expired the session and granted the lock elsewhere while the client's code is mid-flight. That's exactly why ZK exposes zxids and etcd exposes revisions: consensus systems are where good fencing tokens come from, not a reason to skip them.

**Q: How do you stop a renewal watchdog from keeping a zombie's lock alive?**
A: Bind renewal to progress, not liveness: the worker heartbeats the watchdog only after completing a unit of work, and the watchdog stops renewing (letting the lease lapse) when heartbeats stop — so an app-level deadlock releases the lock even though the process is technically alive. Cap total hold time as a backstop.

## Resources

- [How to do distributed locking — Martin Kleppmann](https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html) — the canonical fencing-token essay; the GC-pause diagram interviewers expect you to reproduce comes from here.
- [Is Redlock safe? — antirez](http://antirez.com/news/101) — the direct rebuttal; read it after Kleppmann's post to be able to state *both* positions fairly, which is what a staff loop actually rewards.
- [Redis docs: Distributed Locks with Redis (Redlock)](https://redis.io/docs/latest/develop/use/patterns/distributed-locks/) — the primary-source algorithm description, including the drift adjustment and validity-time math the critique targets.
- [The Chubby lock service (OSDI 2006)](https://research.google/pubs/the-chubby-lock-service-for-loosely-coupled-distributed-systems/) — Section 2.4 on locks and sequencers is Google independently inventing fencing tokens ("sequencers") years earlier; also the origin of the coarse-vs-fine-grained locking wisdom.
- [etcd API guarantees and lock documentation](https://etcd.io/docs/latest/learning/api_guarantees/) — spells out revision monotonicity and lease semantics, i.e., exactly which primitives make etcd grants usable as fencing tokens.
- [DynamoDB Lock Client — Amazon](https://aws.amazon.com/blogs/database/building-distributed-locks-with-the-dynamodb-lock-client/) — a production lease-lock built on conditional writes; instructive because its README candidly documents the same TTL/pause caveats this chapter covers.
- [Stripe: Designing robust and predictable APIs with idempotency](https://stripe.com/blog/idempotency) — the strongest real-world case for replacing locks with idempotency keys in payment flows; pairs with the "avoid the lock" section.
