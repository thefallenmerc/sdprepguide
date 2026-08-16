---
title: "CAP Theorem & PACELC"
description: "What CAP actually proves, the misreadings that sink interviews, and why PACELC is the framework that classifies real systems like Dynamo, Spanner, and ZooKeeper."
order: 1
status: complete
chapterType: pattern
difficulty: intermediate
tags: [cap, pacelc, consistency, availability, partition-tolerance, trade-offs]
companies: [Google, Amazon, Uber, Flipkart, Atlassian]
---

## What & Why

The CAP theorem, conjectured by Eric Brewer in 2000 and proven by Gilbert and Lynch in 2002, says something narrower than most people quote. The formal claim: **in an asynchronous network, no read-write register can guarantee all three of consistency (linearizability), availability (every request to a non-failed node gets a response), and partition tolerance (the system keeps operating when messages between nodes are lost)**.

The popular "pick two of three" framing is the first thing to unlearn:

- **Partition tolerance is not optional.** Networks partition — switches fail, AZ links flap, GC pauses make a healthy node indistinguishable from a dead one. A distributed system that "chooses CA" is a system with no plan for the inevitable. The real choice is only ever **what you sacrifice when a partition happens**: consistency or availability.
- **CAP says nothing about normal operation.** The theorem constrains behavior only during a partition. Two systems can both be "CP" and have wildly different latency and consistency behavior 99.99% of the time when the network is healthy.
- **C and A are extreme definitions.** CAP's C is linearizability (the strongest practical consistency model) and its A is "every non-failed node answers." Most real systems live between the poles — a fact CAP's vocabulary cannot express.

That second gap is why Daniel Abadi's **PACELC** (2010) is the formulation worth carrying into an interview: **if Partition, trade Availability vs Consistency; Else (normal operation), trade Latency vs Consistency.** The "ELC" half captures the trade-off you actually pay for every single request: synchronously replicating to a quorum before acking a write buys consistency at the cost of latency; acking locally and replicating asynchronously buys latency at the cost of staleness. That trade-off exists with zero partitions.

> **Interview tip:** Never say "this system is AP" and stop. Say what it *does* during a partition: "Dynamo-style stores stay writable on both sides of a split and reconcile with vector clocks afterward — that's the availability choice, and the cost is sibling versions the application must merge."

## How It Works

### The proof intuition

You don't need the formal proof, but you should be able to reconstruct its core in 30 seconds, because it's the best possible answer to "why can't I have both?"

Take two replicas, N1 and N2, and cut the link between them:

```mermaid
sequenceDiagram
    participant W as Writer
    participant N1 as Replica N1
    participant N2 as Replica N2
    participant R as Reader
    Note over N1,N2: Network partition — no messages cross
    W->>N1: write x = 2 (was x = 1)
    N1--xN2: replicate (lost)
    N1-->>W: choice point: ack now, or block?
    R->>N2: read x
    N2-->>R: choice point: answer x = 1 (stale), or refuse?
```

N2 must respond to the read (availability) but cannot have learned about the write (partition). If it answers, it returns `x = 1` — a stale value, violating linearizability. If it refuses or blocks until the partition heals, it preserves consistency but violates availability. There is no third option; the contradiction *is* the theorem. Every real design is a decision about which side of this fork each operation takes.

### The two responses to a partition

| Choice | Mechanism | What users see | Recovery work |
|---|---|---|---|
| **Sacrifice availability (CP)** | Minority side refuses writes (and often reads); quorum/leases fence the minority | Errors or timeouts on the minority side; correct data everywhere that answers | None — no divergence was allowed |
| **Sacrifice consistency (AP)** | Both sides accept writes; versions tagged (vector clocks, LWW timestamps) | Every request succeeds; reads may be stale; concurrent writes create siblings | Anti-entropy, read repair, conflict resolution — possibly pushed to the app |

The CP failure mode is an **unavailability window**; the AP failure mode is **divergence you must reconcile**. Neither is free, and "which is cheaper" depends entirely on the domain: a refused payment is better than a double-spent one; a refused "like" is worse than a briefly miscounted one.

### PACELC: the four-quadrant classification

PACELC gives every system a two-part label: `P → A or C`, `E → L or C`. Here's the table interviewers love to see filled in from memory — with the *why*, which is what separates you from the flashcard:

| System | PACELC | Why |
|---|---|---|
| **Dynamo / Cassandra / Riak** | PA/EL (default) | Sloppy quorums and hinted handoff keep writes flowing during partitions; default consistency levels ack before full replication for latency. Tunable toward PC/EC via `QUORUM`/`ALL`. |
| **DynamoDB** | PA/EL | Eventually consistent reads by default (half the cost, lower latency); strongly consistent reads are opt-in per request and refused during some failure modes. |
| **Google Spanner** | PC/EC | Writes commit through Paxos and wait out TrueTime uncertainty (commit-wait) even when the network is healthy — latency deliberately spent on external consistency. |
| **MongoDB** | PC/EC (modern defaults) | A partitioned primary that can't reach a majority steps down and stops accepting writes; `w: majority` write concern pays replication latency for durability and consistency. With `w: 1` it drifts toward PA/EL in practice — rollbacks on failover. |
| **ZooKeeper / etcd** | PC/EC | ZAB/Raft require a quorum; the minority side of a partition serves no writes (and in etcd's linearizable mode, no reads). Coordination systems must be PC — a split-brain lock service is worse than a down one. |
| **PostgreSQL + async replica** | PC/EL (typical) | Failover tooling fences the old primary (C under P), but async streaming replication means replica reads are stale in normal operation (L over C). |

> **Pitfall:** "Is a single-node RDBMS CA?" is a malformed question, and interviewers ask it as a trap. A single node isn't a distributed system, so CAP doesn't apply — there's nothing to partition. The moment you add a replica or a client on the other side of a network, P is on the table. The strong answer names this rather than picking a letter.

## Variations & Alternatives

**Tunable consistency — the binary becomes a dial.** Cassandra and Dynamo-style stores expose per-operation quorum knobs: with `N` replicas, read quorum `R` and write quorum `W`, setting `R + W > N` gives you read-your-latest-acked-write overlap; `R = W = 1` gives you maximum availability and latency at the price of staleness. The same cluster can serve a PA/EL shopping-cart workload and a PC/EC (well, closer to it) ledger workload on different tables. This is the practical refutation of "a database *is* CP or AP" — consistency is a per-request property, not a system property. (Note the sharp edge: `R + W > N` quorum overlap is *not* linearizability — sloppy quorums and failed partial writes can still surface anomalies, which is exactly Kleppmann's argument for retiring the CP/AP labels.)

**Harvest and yield** (Fox & Brewer, 1999) reframe the trade-off continuously instead of binarily: **yield** is the fraction of requests answered, **harvest** is the fraction of the data reflected in each answer. A search index that answers from 47 of 50 shards during a partition has 100% yield at 94% harvest — a far more useful engineering statement than "we chose A."

**BASE** (Basically Available, Soft state, Eventually consistent) is the older marketing-flavored vocabulary for the AP end. Know it, but prefer PACELC's precision; "BASE" tells you nothing about *which* anomalies you've accepted.

**CRDTs** (conflict-free replicated data types) attack the AP recovery cost directly: data structures (G-counters, OR-sets, LWW-registers) whose merge function is commutative, associative, and idempotent, so divergent replicas converge deterministically without application-level conflict resolution. Riak's data types and collaborative editors use them. They make PA/EL palatable for a real class of problems — counters, sets, presence — but they can't express invariants like "balance never goes negative," which fundamentally require coordination.

**Consistency as a spectrum.** CAP's C is one point on a ladder — causal consistency, session guarantees, and bounded staleness all sit between linearizable and eventual, and several are achievable with high availability (causal consistency is provably the strongest model an always-available system can offer). The full ladder is the subject of [Consistency Models](/courses/system-design-patterns/distributed-fundamentals/consistency-models/).

## Where It Shows Up in Interviews

**The direct question:** "Would you pick consistency or availability here?" The strong answer has a fixed shape: (1) name the partition scenario concretely, (2) state the choice *per operation type*, not per system, (3) name the recovery mechanism. Example for a shopping cart: "During a partition I keep carts writable on both sides — losing a cart add costs revenue, and merging two cart versions by set-union is cheap and user-invisible. That's PA/EL with a CRDT-ish merge. Checkout, though, goes through a PC path with an idempotency key, because charging twice is worse than asking the user to retry."

**Datastore justification in HLD rounds.** This is where PACELC quietly earns points in almost every problem: choosing Cassandra for the write-heavy feed in [Design a News Feed](/courses/system-design/social-and-feeds/design-a-news-feed/), demanding quorum writes and fencing in [Design a Distributed Lock Service](/courses/system-design/infrastructure-problems/design-a-distributed-lock-service/), or explaining replication choices in [Design a Distributed Key-Value Store](/courses/system-design/foundational-problems/design-a-distributed-key-value-store/) — which is essentially "implement your PACELC answer as an architecture."

**Multi-region design.** The ELC half dominates [multi-region active-active](/courses/system-design/staff-level-dimensions/multi-region-active-active/) discussions: synchronous cross-region replication costs 60–150ms per write (see [Latency Numbers](/courses/system-design-patterns/distributed-fundamentals/latency-numbers/)), so you either pay it (Spanner), avoid it with async replication and accept regional staleness, or partition the data so each record has one home region.

**Payments and ledgers.** In [Design a Payment System](/courses/system-design/commerce-and-transactions/design-a-payment-system/), the expected position is PC/EC for the money-moving core — banks genuinely do prefer downtime over double-spends — with PA/EL edges (retries + idempotency keys, async notification) wrapped around it.

> **Interview tip:** Deploy the vocabulary in passing, not as a lecture. "This is a PA/EL choice — I'm acking writes locally and replicating async, so cross-region reads can be a few hundred milliseconds stale" sounds like engineering. Reciting the theorem's history sounds like a flashcard.

## Trade-offs & Failure Modes

**The cost of choosing C:**

- **Unavailability windows.** Leader-based CP systems stall during failover: detection timeout + election + client rediscovery is seconds of write unavailability even in healthy deployments.
- **Minority-side outage.** A partitioned minority region serves nothing (or read-only). If your "minority" is an entire continent's users, C means a regional outage by design.
- **Everyday latency (the EC half).** Quorum writes pin your p50 to the median replica's RTT and your p99 to stragglers; cross-region quorums put a floor of one WAN round-trip under every commit. Spanner's commit-wait adds uncertainty-interval delay on top.

**The cost of choosing A:**

- **Stale reads become product bugs.** "I posted and it disappeared on refresh" is an eventual-consistency anomaly filed as a support ticket.
- **Conflict resolution lands on someone.** Last-writer-wins silently drops concurrent writes (Cassandra's default — a real data-loss mode under clock skew). Vector-clock siblings push merge logic into every reader. The famous Dynamo shopping-cart merge resurrecting deleted items is the canonical cautionary tale.
- **Anti-entropy is an operating cost.** Hinted handoff, read repair, and Merkle-tree sync are permanent background work, and unbounded divergence during long partitions makes healing expensive.

**Split-brain — the failure mode of choosing badly.** The worst outcome isn't CP or AP; it's *intending* CP and getting AP by accident. A partitioned old leader that keeps accepting writes because quorum enforcement or fencing is misconfigured produces divergence in a system with no merge story — data loss on reconciliation. Guards: majority quorums for leader election, epoch/fencing tokens on every downstream write, and leases shorter than failure-detection timeouts.

> **Deep dive:** Availability in CAP is binary, but production availability is a percentile game. A "CP" system with 5-second failovers and a "AP" system with 800ms p99s during partitions may both ship the same user-facing SLO. Staff-level answers translate the letters back into SLO numbers: how long is the unavailability window, how stale is the stale read, and what does the product tolerate?

## Interview Follow-up Questions

**1. "Classify DynamoDB and Spanner in PACELC and justify each half."**
DynamoDB is PA/EL: default reads are eventually consistent and writes ack before global replication; strong reads are opt-in and cost double. Spanner is PC/EC: Paxos-committed writes plus TrueTime commit-wait mean it pays latency for external consistency even with a healthy network, and a minority partition can't commit.

**2. "Design the consistency story for a shopping cart."**
PA/EL: accept cart writes on any replica during partitions, model the cart as an OR-set-style CRDT so merges are deterministic set-unions (add wins over concurrent remove). Move to a PC path only at checkout, with an idempotency key to make retries safe.

**3. "Why do banks run PC systems if downtime loses money?"**
Because the cost asymmetry is extreme: a refused transaction is a retry; a double-spend or negative-balance violation is unrecoverable liability plus regulatory exposure. Invariants like "balance ≥ 0" require coordination — no CRDT can express them — so the core ledger must serialize.

**4. "Is a system using R + W > N quorums linearizable?"**
No — quorum overlap alone isn't linearizability. Sloppy quorums break the overlap entirely, and even strict quorums admit anomalies: a partially failed write can be seen by one reader and not a later one. You need read repair with careful ordering, or consensus, for true linearizability.

**5. "The network inside one datacenter is reliable — can I ignore P?"**
No. Partitions include anything that delays messages indistinguishably from loss: GC pauses, overloaded NICs, misconfigured firewalls, a rack switch dying. Intra-DC partition rates are lower but nonzero, and your design's behavior in that rare event is exactly what CAP forces you to decide in advance.

**6. "Your PM wants 'strong consistency and five nines and multi-region.' What do you say?"**
Decompose by operation: identify the few writes that need linearizability (give them a quorum/consensus path and accept its failover windows), let everything else ride an async-replicated PA/EL path, and quantify the ELC cost — synchronous cross-region writes add ~100ms floor, so strong + multi-region + fast picks at most two.

**7. "How does Cassandra's tunable consistency map onto PACELC?"**
Per-query: `ONE`/`ANY` is PA/EL — fastest, stalest, most available. `QUORUM` reads+writes give overlap at higher latency and less partition tolerance (minority side fails). `ALL` is effectively PC/EC and fragile — one dead replica fails the request. Same cluster, four positions on the spectrum.

**8. "What actually happens when the partition heals in an AP system?"**
Anti-entropy: hinted handoffs replay buffered writes to returning replicas, read repair fixes divergence on access, and Merkle-tree comparison syncs the rest in the background. Conflicting versions resolve by LWW (silent loss under clock skew) or surface as siblings for the application to merge.

## Resources

- [Brewer — "CAP Twelve Years Later: How the 'Rules' Have Changed" (IEEE Computer, 2012)](https://www.infoq.com/articles/cap-twelve-years-later-how-the-rules-have-changed/) — the theorem's author walking back the "2 of 3" framing himself; the source for partition recovery as a design phase.
- [Gilbert & Lynch — "Brewer's Conjecture and the Feasibility of Consistent, Available, Partition-Tolerant Web Services" (2002)](https://users.ece.cmu.edu/~adrian/731-sp04/readings/GL-cap.pdf) — the actual proof; skim it once so you know how narrow the formal claim is.
- [Abadi — "Consistency Tradeoffs in Modern Distributed Database System Design" (IEEE Computer, 2012)](https://www.cs.umd.edu/~abadi/papers/abadi-pacelc.pdf) — the PACELC paper; short, readable, and the classification table interviewers implicitly test.
- [Kleppmann — "Please stop calling databases CP or AP"](https://martin.kleppmann.com/2015/05/11/please-stop-calling-databases-cp-or-ap.html) — precise demolition of lazy CAP labels, including why quorum systems aren't linearizable; inoculates you against the most common interview overclaims.
- [DeCandia et al. — "Dynamo: Amazon's Highly Available Key-value Store" (SOSP 2007)](https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf) — the canonical PA/EL system: sloppy quorums, vector clocks, and the shopping-cart merge story.
- [Corbett et al. — "Spanner: Google's Globally-Distributed Database" (OSDI 2012)](https://static.googleapis.com/media/research.google.com/en//archive/spanner-osdi2012.pdf) — the canonical PC/EC system; read §3 on TrueTime and commit-wait to understand paying latency for consistency.
- [Fox & Brewer — "Harvest, Yield, and Scalable Tolerant Systems" (1999)](https://s3.amazonaws.com/systemsandpapers/papers/FOX_Brewer_99-Harvest_Yield_and_Scalable_Tolerant_Systems.pdf) — the continuous (harvest/yield) reframing of availability that makes "we degrade gracefully" a precise statement.
- [Jepsen analyses (jepsen.io)](https://jepsen.io/analyses) — real distributed databases failing their claimed consistency guarantees under induced partitions; the best empirical intuition-builder for what P actually does to systems.
