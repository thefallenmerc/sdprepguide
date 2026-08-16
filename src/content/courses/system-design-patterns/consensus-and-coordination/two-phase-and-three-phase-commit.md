---
title: "Two-Phase & Three-Phase Commit"
description: "The atomic commit problem: 2PC mechanics and its blocking flaw, why 3PC never shipped, Spanner-style commit over Paxos, and when sagas win."
order: 6
status: complete
chapterType: pattern
difficulty: advanced
tags: [2pc, 3pc, atomic-commit, distributed-transactions, xa, spanner, percolator]
companies: [Google, Oracle, PayPal, Amazon, PingCAP]
---

## What & Why

The **atomic commitment problem**: a transaction touches data on N nodes — debit on the accounts shard, credit on another, a ledger entry on a third — and the outcome must be all-or-nothing. Every node commits, or every node aborts. No mixed states, ever, even across crashes.

Be precise about how this differs from **consensus**, because interviewers probe the distinction. Consensus (Paxos, [Raft](/courses/system-design-patterns/consensus-and-coordination/raft-in-depth/)) lets a majority agree on one of several proposed values, tolerating minority failure. Atomic commit is harsher: **every participant holds a veto** (one NO — a constraint violation, out of disk — forces global abort), and the classic protocols need to hear from **all N**, not a majority. That unanimity requirement is where 2PC's fragility comes from — and running the commit decision *through* consensus is the modern fix, as we'll see with Spanner.

**Two-phase commit (2PC)** has been the standard solution since the 1970s (Jim Gray's transaction work at IBM), and it genuinely runs in production today: XA transactions across databases and brokers, distributed SQL committing across shards (Spanner, CockroachDB, TiDB), Kafka's transactional producer. It is *not* a museum piece — but its famous **blocking flaw** is the precise technical justification for why microservice architectures reach for [sagas](/courses/system-design-patterns/consensus-and-coordination/saga-pattern/) and the [outbox pattern](/courses/system-design-patterns/consensus-and-coordination/outbox-pattern-and-transactional-messaging/) instead. This chapter exists so you can make that argument with rigor instead of folklore.

## How It Works

### The protocol

One node acts as **coordinator** (often the node where the transaction originated); the rest are **participants**. Two phases, with write-ahead logging at every decision point:

**Phase 1 — Prepare (voting).** The coordinator sends `PREPARE` to all participants. Each runs its local checks, **force-writes a prepare record to its WAL** (so it can survive a crash still able to commit), keeps its transaction locks held, and votes. Voting YES is a binding promise — *I can and will remain able to commit until you tell me the outcome* — and surrenders the right to unilaterally abort.

**Phase 2 — Commit (decision).** On unanimous YES, the coordinator **force-writes a commit record to its own log — the atomic commit point for the whole transaction** — then broadcasts `COMMIT`. Any NO vote or vote timeout → log abort, broadcast `ABORT`. Participants apply the outcome, release locks, and ack; once all acks arrive the coordinator forgets the transaction.

```mermaid
sequenceDiagram
    participant C as Coordinator
    participant P1 as Participant A (accounts)
    participant P2 as Participant B (ledger)
    Note over C: Phase 1 — voting
    C->>P1: PREPARE T1
    C->>P2: PREPARE T1
    P1->>P1: fsync prepare record, hold locks
    P2->>P2: fsync prepare record, hold locks
    P1-->>C: VOTE YES
    P2-->>C: VOTE YES
    Note over C: fsync COMMIT record — the point of no return
    Note over C: Phase 2 — decision
    C->>P1: COMMIT T1
    C->>P2: COMMIT T1
    P1-->>C: ACK (locks released)
    P2-->>C: ACK (locks released)
```

Cost accounting for the happy path: **two network round trips** plus **at least three forced log flushes** (each participant's prepare, the coordinator's decision) before anyone releases a lock. That's the latency floor, and it's why 2PC across datacenters hurts.

### Crash recovery, case by case

The WAL records exist so every crash has a defined answer:

- **Participant crashes before voting** → coordinator times out, aborts globally. Safe: nothing was promised.
- **Participant crashes after voting YES** → on restart it finds the prepare record and knows it's **in doubt**: it must ask the coordinator (or peers) for the outcome, and until it learns it, it keeps the locks and stays ready to go either way.
- **Coordinator crashes before logging the decision** → on restart, no decision record means it can safely abort everything.
- **Coordinator crashes after logging COMMIT** → on restart it re-broadcasts COMMIT; participants that already applied it treat the message idempotently.

### The blocking problem — the flaw that defines the protocol

Now the case that matters: **the coordinator crashes (or partitions away) after participants voted YES but before they learn the outcome.**

Participant B sits with a prepared transaction. Abort? No — the coordinator may have logged COMMIT and told participant A, who committed; aborting creates a mixed outcome. Commit? No — an unreachable participant may have voted NO. Ask the peers? A **cooperative termination protocol** helps only if some peer heard the decision or hadn't voted; if all survivors are equally in-doubt, they still cannot decide. B is **blocked**: it must hold its row locks and prepared state *until the coordinator returns* — seconds, minutes, or until a human intervenes.

The damage compounds: those held locks block *unrelated* transactions on the same rows, which queue and hold their own resources — one coordinator failure radiates into a throughput collapse. And it's not an implementation bug; it's provable that **no atomic commit protocol can be non-blocking in an asynchronous network**. Real systems paper over it with **heuristic decisions**: an operator (or timeout policy) forces an in-doubt branch to commit or abort locally — XA has error codes for it (`XA_HEURCOM`, `XA_HEURRB`, `XA_HEURMIX`), which tells you how often it happens. A heuristic mismatch means the databases now *disagree about committed data*, and reconciliation is manual, business-level cleanup.

> **Pitfall:** Saying "2PC doesn't survive coordinator failure." It does — recovery is well-defined once the coordinator restarts, and no committed data is lost. The precise flaw is *blocking*: correctness is preserved but **availability and throughput are hostage to one node's recovery time**, because in-doubt participants must hold locks indefinitely. Interviewers downgrade candidates who state the flaw sloppily.

## Variations & Alternatives

### Three-phase commit: the fix that couldn't survive partitions

**3PC** (Skeen, 1981) inserts a **pre-commit** phase between voting and commit: after unanimous YES votes, the coordinator broadcasts "prepare to commit," collects acks, and only then sends commit. The invariant this buys: **no one commits until everyone knows the decision is commit.** Now a timeout is informative — stuck in pre-commit, you know all votes were YES and a recovery coordinator can safely drive commit; never saw pre-commit, safe to abort. Under a **synchronous, crash-stop** model (bounded delays, dead nodes stay dead), 3PC is provably non-blocking.

Real networks break both assumptions. Under a **partition**, the two sides recover independently: the side that saw pre-commit commits; the side that didn't, aborts. When the partition heals you have a mixed outcome — the exact disaster atomic commit exists to prevent (and a long GC pause "fakes" a failure the same way). So 3PC pays a third round trip on *every* transaction to remove blocking only in a failure model that doesn't describe real infrastructure. That's why essentially no production system uses it — its value today is as an interview question and as the signpost that pointed toward the real answer: consensus.

### 2PC over consensus: the modern production answer

The insight formalized by Gray & Lamport's *Consensus on Transaction Commit*: 2PC's fragility comes from the **decision living on one node**. Replace the single coordinator's log with a **consensus-replicated log**, and the blocking window collapses — if the coordinator's leader dies, the Paxos/Raft group elects a new leader that already has (or can complete) the decision, in milliseconds instead of "until the DBA arrives."

**Spanner** is the canonical example: data is sharded into Paxos groups; a read-write transaction spanning groups runs classic 2PC where the *participants and the coordinator are each a Paxos group*, not a machine. The prepare records and the commit decision are all Paxos-replicated before they count. Layered on top, TrueTime timestamps give external consistency — but the availability story is exactly "2PC where every actor is made highly available through consensus." CockroachDB does the same over Raft ranges (with a transaction record and in-flight write intents playing the logging roles).

**Percolator** (Google's pre-Spanner design, now TiDB/TiKV's commit protocol) restructures 2PC client-side over Bigtable-style storage: writes land as locks pointing at one designated **primary lock**; commit is a *single atomic write* flipping the primary at a commit timestamp; secondaries are cleaned lazily, and a reader finding a stale lock resolves it by checking the primary. The primary lock *is* the coordinator log — one CAS decides the whole transaction, so no crash can strand an undecidable in-doubt state.

### Giving up atomicity: sagas and eventual consistency

The other escape is to stop demanding atomic commit across services. A **saga** runs the multi-service operation as a sequence of local transactions, each with a **compensating action** (refund, release, cancel) to run if a later step fails. You trade "all-or-nothing at an instant" for "eventually all-done-or-all-compensated," and you accept that intermediate states are *visible* — other transactions can observe the order in `PENDING_PAYMENT`. Combined with the [outbox pattern](/courses/system-design-patterns/consensus-and-coordination/outbox-pattern-and-transactional-messaging/) for reliable event publication and [idempotency](/courses/system-design-patterns/consensus-and-coordination/idempotency/) for safe retries, this is the default architecture for cross-*service* workflows. Full treatment in the [saga chapter](/courses/system-design-patterns/consensus-and-coordination/saga-pattern/).

| | 2PC (classic/XA) | 2PC over consensus (Spanner-style) | Saga | Event-driven eventual consistency |
|---|---|---|---|---|
| Atomicity | All-or-nothing, instantaneous | All-or-nothing, instantaneous | Eventual: completed or compensated | None guaranteed per-flow; convergence only |
| Isolation | Full (locks held across commit) | Full (+ external consistency in Spanner) | **None** — intermediate states visible | None |
| Blocking on failure | Yes — in-doubt participants hold locks | No — consensus replaces the coordinator SPOF | No — steps are local transactions | No |
| Latency | 2 RTTs + fsyncs, synchronous | Similar + consensus replication cost | Each step fast; end-to-end seconds–minutes | Lowest per-write |
| Coupling | Tight: shared protocol, shared availability | Tight, but within one database system | Loose: services own their steps | Loosest |
| Requires | XA-capable resources, one trust domain | A distributed SQL engine built this way | Compensation logic for every step, idempotency | Consumers tolerant of lag and reordering |
| Use when | Few resources, one org, short transactions | You bought Spanner/CRDB/TiDB — it's internal | Cross-service business workflows | Read models, notifications, analytics |

> **Interview tip:** The crisp version of "why sagas over 2PC in microservices" has three prongs, not one: (1) *blocking* — a coordinator stall makes service B's database hold locks for service A's failure, coupling availability; (2) *capability* — most modern stores and every third-party API simply don't speak prepare/commit; (3) *autonomy* — 2PC forces synchronized schema-of-interaction and shared operational fate across team boundaries. Candidates who only say "2PC is slow" miss the point — sagas aren't faster end-to-end, they're *decoupled*.

## Where It Shows Up in Interviews

- **"Why not just wrap both services in a distributed transaction?"** The single most common trap in payment/order design questions. You need the blocking argument stated precisely (locks held by in-doubt participants, availability coupled to the coordinator), then pivot to saga + outbox.
- **Payment and order systems:** reserve inventory + charge card + create shipment. Expected shape: saga with compensations, idempotent steps, outbox for events — and the honest caveat that you're accepting visible intermediate states.
- **Distributed SQL internals:** "How does Spanner commit across shards without 2PC's fragility?" — answer: it *is* 2PC, with every role Paxos-replicated so no single crash creates an in-doubt epoch; TrueTime handles ordering, not atomicity.
- **Kafka exactly-once:** the transactional producer is a coordinator-logged two-phase protocol (transaction coordinator + control markers) — see [exactly-once semantics](/courses/system-design-patterns/consensus-and-coordination/exactly-once-semantics/).
- **The theory probe:** "Is atomic commit the same as consensus?" — no: unanimity vs majority, veto power, blocking; but consensus can run *inside* atomic commit to make the decision durable.

## Trade-offs & Failure Modes

**Latency is structural.** Two sequential round trips and forced fsyncs on every participant before any lock is released — geo-distributed, that's ≥2× cross-region RTT added to every write transaction. Spanner accepts this (and Google provisions accordingly); your 50ms-budget checkout API cannot.

**Lock-hold time is the real throughput killer.** Locks span both phases, so hot rows serialize at the rate of the *slowest participant's* prepare. A coordinator stall converts to lock queues on every participant; measured throughput on contended workloads collapses long before CPU does. This is [pessimistic locking](/courses/system-design-patterns/concurrency-patterns/optimistic-vs-pessimistic-locking/) at its most expensive.

**In-doubt transactions are an operational fact of life.** Anyone who has run XA in production has met `RECOVER`-listed transactions after a crashed app server, and made the heuristic-commit-or-rollback call by hand. Heuristic outcomes can produce genuinely mixed results — money moved in one system, not the other — and the reconciliation is a business process, not a database command.

**The coordinator is a stateful SPOF in classic deployments.** In app-embedded XA (the common Java EE pattern), the *application server* is the coordinator — so app redeploys and crashes strand transactions inside databases. Externalizing or replicating the coordinator log is exactly what the consensus-based designs fix.

**3PC's cost-benefit never closes.** +50% messaging on every transaction, non-blocking only under synchrony and crash-stop, and a partition yields inconsistent commit/abort — worse than blocking, which is at least *correct*. Knowing *why* it fails (partition ≈ indistinguishable from crash; independent recovery on both sides) matters more than knowing the phase diagram.

> **Deep dive:** 2PC's commit point shows why write-ahead logging exists: global atomicity across N machines reduces to **one fsync'd record on the coordinator's disk**. Before that record, crash → abort; after it, crash → commit, guaranteed, however many retries it takes to tell everyone. Every distributed transaction protocol — Spanner, Percolator, Kafka transactions — has such a "single atomic event that decides everything" (Paxos-committed decision entry, primary-lock CAS, commit marker); find it and you understand the protocol. See [Write-Ahead Log](/courses/system-design-patterns/storage-engines/write-ahead-log/).

## Interview Follow-up Questions

**Q: What exactly blocks in 2PC, and when?**
A: A participant that voted YES and then loses the coordinator before hearing the decision. It has promised it can commit, so it can't abort; it can't confirm the others voted YES, so it can't commit — it must hold its locks and prepared state until the coordinator recovers or an operator forces a heuristic outcome. Other transactions hitting those locked rows then queue behind it, spreading the stall.

**Q: Why can't the in-doubt participants just talk among themselves and decide?**
A: They can try (cooperative termination), and it resolves the case where some peer knows the outcome or hasn't voted. But if all reachable peers are also in-doubt, the coordinator might have logged COMMIT and told a participant that's now unreachable — committing or aborting among themselves risks contradicting it. Unanimity plus a possibly-informed missing node means no safe unilateral decision exists.

**Q: Why doesn't anyone use 3PC if it's non-blocking?**
A: Its non-blocking proof assumes a synchronous network and crash-stop failures. A real partition lets both sides run recovery independently — the pre-commit side commits, the other aborts — producing the mixed outcome the protocol exists to prevent. So it adds a full round trip to every transaction to buy safety only in an idealized failure model; consensus-replicating the coordinator's decision achieves real non-blocking and is what production systems actually do.

**Q: How does Spanner avoid the classic 2PC coordinator problem?**
A: It still runs 2PC across shards, but each participant and the coordinator is a Paxos *group*, not a machine — prepare records and the commit decision are replicated to a majority before they count. Coordinator-leader failure triggers a Paxos leader election and the new leader completes the protocol in milliseconds, so the in-doubt window shrinks from "until recovery/operator" to a leader-failover blip. TrueTime is about consistent timestamps, not about fixing blocking.

**Q: Difference between atomic commit and consensus in one minute?**
A: Consensus: many proposed values, agree on *one*, majority suffices, minority failures tolerated. Atomic commit: one bit to decide, but *every* participant has a veto (any NO forces abort) and the classic protocols need all votes, not a majority — so a single silent node stalls it. They compose: use consensus to make the commit decision itself durable, which is Gray & Lamport's "Paxos Commit" and Spanner in practice.

**Q: You're designing checkout across an orders service and a payments provider. 2PC or saga?**
A: Saga — and not by fashion: Stripe doesn't expose prepare/commit, so 2PC is *impossible* across that boundary; even internally, holding order-row locks across a payment API call couples your DB throughput to a third party's p99. Model it as authorize → reserve → capture with compensations (void/release), idempotency keys on every step, and outbox events — then name the trade-off: intermediate states are visible, so the order shows `PENDING` rather than not existing.

**Q: What's a heuristic decision in XA and why is it dangerous?**
A: An in-doubt participant (or its operator) unilaterally commits or rolls back a prepared branch without knowing the coordinator's decision, to free locks and move on. If the guess contradicts the global outcome, systems now permanently disagree about committed data — XA reports it (`XA_HEURMIX`) but can't repair it; fixing it is manual, business-level reconciliation like ledger adjustment.

## Resources

- [Consensus on Transaction Commit — Gray & Lamport (2004)](https://www.microsoft.com/en-us/research/publication/consensus-on-transaction-commit/) — the paper that unifies this whole chapter: proves 2PC is "Paxos Commit with one acceptor" and shows how consensus removes the blocking window; the first sections are very readable.
- [Spanner: Google's Globally-Distributed Database (OSDI 2012)](https://research.google/pubs/spanner-googles-globally-distributed-database/) — Section 4.2's commit protocol is the production blueprint for 2PC over Paxos groups; read it alongside the [Raft chapter](/courses/system-design-patterns/consensus-and-coordination/raft-in-depth/).
- [Large-scale Incremental Processing Using Distributed Transactions (Percolator, OSDI 2010)](https://research.google/pubs/large-scale-incremental-processing-using-distributed-transactions-and-notifications/) — the primary-lock commit design that TiDB adopted; the cleverest "where did the coordinator log go?" answer in the literature.
- [Designing Data-Intensive Applications, ch. 9 — Martin Kleppmann](https://dataintensive.net/) — the clearest textbook walkthrough of 2PC, in-doubt states, XA's practical problems, and the commit-vs-consensus distinction; if you read one thing, read this chapter.
- [It's Time to Move on from Two Phase Commit — Daniel Abadi](https://dbmsmusings.blogspot.com/2019/01/its-time-to-move-on-from-two-phase.html) — a pointed argument that deterministic databases can drop 2PC entirely; excellent for stress-testing whether you can defend 2PC's continued existence.
- [Distributed Sagas — Caitie McCaffrey (talk)](https://www.youtube.com/watch?v=0UTOLRTwOX0) — the widely-cited conference talk connecting 2PC's failure modes to the saga alternative with production war stories; ideal after this chapter and before the [saga chapter](/courses/system-design-patterns/consensus-and-coordination/saga-pattern/).
- [Kafka KIP-98: Exactly Once Delivery and Transactional Messaging](https://cwiki.apache.org/confluence/display/KAFKA/KIP-98+-+Exactly+Once+Delivery+and+Transactional+Messaging) — the design doc for Kafka's coordinator-and-markers protocol; a concrete modern 2PC variant you can cite from primary sources.
