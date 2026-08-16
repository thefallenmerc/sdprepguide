---
title: "Conflict Resolution & CRDTs"
description: "When replicas disagree: LWW's silent data loss, version vectors and siblings, shopping-cart merges, and CRDTs that converge by construction."
order: 8
status: complete
chapterType: pattern
difficulty: advanced
tags: [crdt, conflict-resolution, lww, version-vectors, or-set, collaborative-editing, eventual-consistency]
companies: [Amazon, Figma, Redis, Riak, Atlassian]
---

## What & Why

Any system that accepts writes at more than one place at a time — multi-leader replication across regions, leaderless quorum stores like Dynamo/Cassandra/Riak, offline-first mobile apps, collaborative editors — will eventually accept **two concurrent writes to the same data**. Neither writer saw the other. Replication then delivers both versions to every replica, and the system must answer one question: *which state wins — or how do the states combine?*

There is a resolution ladder, ordered by how much information survives:

1. **Last-write-wins (LWW):** pick one version by timestamp, silently discard the other.
2. **Detect and surface:** use version vectors to *detect* concurrency and hand both versions ("siblings") back to the application.
3. **Semantic merge:** the application merges siblings using domain knowledge (union the shopping carts).
4. **CRDTs:** data types whose merge is defined mathematically so that *any* order of delivery converges to the same result — conflict resolution by construction.

This ladder is prime staff-interview territory: the shopping-cart merge comes straight from the Dynamo paper, "LWW loses data — show me how" is a favorite correctness probe, and any [collaborative editor design](/courses/system-design/messaging-and-realtime/design-a-collaborative-editor/) becomes a CRDT-vs-OT discussion within ten minutes. It also continues the write-conflict thread from the [distributed key-value store problem](/courses/system-design/foundational-problems/design-a-distributed-key-value-store/) and [quorum reads and writes](/courses/system-design-patterns/partitioning-and-replication/quorum-reads-and-writes/) — quorums overlap replicas, but they do **not** prevent concurrent writes from creating conflicting versions.

## How It Works

### What "concurrent" actually means

Two writes conflict when neither *happened before* the other: writer B never observed writer A's value and vice versa. This is a causality statement, not a wall-clock one — writes hours apart on the clock are still concurrent if B was an offline phone. Everything below is machinery for ordering, detecting, or absorbing that concurrency.

### Rung 1 — LWW and its data-loss trap

LWW attaches a timestamp to each write and keeps the highest. Cassandra does this per column; it's beautifully simple, needs no extra metadata, and guarantees convergence.

The trap, worked through:

1. Key `cart:alice` currently holds `{book}`.
2. Alice's phone (clock skewed **+2s**) adds a lamp: writes `{book, lamp}` at t=`10:00:02`.
3. Alice's laptop adds a pen 1 real second later: writes `{book, pen}` at true time `10:00:01`.
4. Replicas exchange versions. LWW compares timestamps: `10:00:02 > 10:00:01` — the phone's write wins.
5. The laptop's write is discarded **silently and permanently**. No error, no log, no sibling. The pen is gone, and the "winning" write wasn't even the later one in real time.

Two independent failure modes stack here: even with perfect clocks, LWW throws away one of two concurrent writes by design; with skewed clocks, it can throw away the *causally newer* one. NTP skew of tens or hundreds of milliseconds is normal; that is an enormous window at database write rates.

> **Pitfall:** "We use quorum writes, so we don't have conflicts" is a classic false belief. R + W > N guarantees a read *sees* the latest committed version — it does not stop two clients from writing concurrently to different coordinators. Cassandra runs quorums *and* still resolves every conflict with LWW timestamps underneath.

When is LWW fine? When lost updates are cheap and values are write-complete snapshots: session heartbeats, device-state "last seen", metrics gauges, caches. When is it malpractice? Counters, carts, balances, anything users typed — i.e., anywhere a lost write is a lost fact, not a stale reading.

### Rung 2 — Version vectors and siblings (the Riak model)

A **version vector** tags each value with a map of `{replica → counter}`. Comparing two vectors yields exactly three outcomes: A descends from B (A wins, safely), B descends from A, or **neither descends from the other → the writes were concurrent**. Version vectors are a *detector*, not a *resolver*.

Riak's classic behavior on detected concurrency: keep **both** values as *siblings* and return them to the next reader, which must merge them and write back the union with a merged vector. Data loss is eliminated; the cost is pushed to the application — and to the read path, where every consumer of the key must implement a correct merge.

### Rung 3 — Semantic merge: the Dynamo shopping cart

Amazon's Dynamo paper made this concrete: diverged cart replicas are merged by **set union**, so "add to cart" operations are never lost. The famous asymmetry: a *deleted* item can resurrect, because a removal on one replica looks identical to "never saw the add" on another, and union brings it back. Amazon judged a resurrected item (customer deletes again, mildly annoyed) categorically better than a vanished one (lost revenue and trust). Choosing *which* anomaly your merge produces, aligned with business cost, is exactly the judgment interviewers want to hear.

### Rung 4 — CRDTs: merge by construction

A **Conflict-free Replicated Data Type** bakes rung 3 into the datatype. The state-based formulation: states form a **join-semilattice** — a partial order with a merge (join) that is:

- **Commutative** — `merge(a,b) = merge(b,a)`: delivery order doesn't matter
- **Associative** — grouping doesn't matter: merges can be batched arbitrarily
- **Idempotent** — `merge(a,a) = a`: duplicate delivery is harmless

Intuition: merge only ever moves state "upward" (set union, element-wise max), so all replicas climb the same lattice and meet at the least upper bound of everything anyone wrote — regardless of message order, duplication, or delay. That yields **Strong Eventual Consistency**: replicas that have received the same updates are in the same state, no coordination required.

Two delivery flavors:

| | State-based (CvRDT) | Operation-based (CmRDT) |
| --- | --- | --- |
| What's shipped | Entire state (or **delta**, in delta-CRDTs) | Individual operations |
| Network needs | Any unreliable channel — idempotence absorbs duplicates and reordering | Reliable, exactly-once-effect **causal** broadcast |
| Message size | Large (state) → small with deltas | Small per op |
| Used by | Riak data types, Redis Enterprise CRDBs (delta-style) | Yjs/Automerge editing ops, in-editor pipelines |

### A catalog of core types

| CRDT | Models | Mechanism | Gotcha |
| --- | --- | --- | --- |
| **G-Counter** | Grow-only counter | Per-replica slot; increment own slot; merge = element-wise max; value = sum | No decrement |
| **PN-Counter** | Counter with decrement | Two G-Counters (P − N) | Can't enforce "never below zero" — no invariants |
| **G-Set** | Grow-only set | Merge = union | No remove, ever |
| **OR-Set** | Add/remove set | Adds carry unique tags; remove deletes only *observed* tags | Tombstones/tags accumulate; concurrent add+remove → **add wins** |
| **LWW-Register** | Single opaque value | Timestamped value, max-timestamp wins | It's LWW — same data-loss trap, now scoped to one register |
| **Sequence CRDTs** (RGA, Yjs/YATA, Automerge, Logoot) | Ordered text/lists | Elements get stable unique position IDs between neighbors; concurrent inserts ordered deterministically by ID | Metadata per character; interleaving anomalies in naive designs |

**G-Counter mechanics** — the "distributed like counter" answer — visualized:

```mermaid
flowchart LR
  subgraph A["Replica A"]
    a1["{A:2, B:0, C:0}<br/>two local likes"]
  end
  subgraph B["Replica B"]
    b1["{A:0, B:3, C:0}<br/>three local likes"]
  end
  subgraph C["Replica C"]
    c1["{A:2, B:0, C:1}<br/>merged A earlier, one local like"]
  end
  a1 -- "gossip state" --> M["merge = element-wise max<br/>{A:2, B:3, C:1}"]
  b1 -- "gossip state" --> M
  c1 -- "gossip state" --> M
  M --> V["value = 2+3+1 = 6<br/>identical on every replica, any merge order"]
```

Each replica only increments its own slot, so max never loses an increment, and double-merging C's state (which already contained A's) changes nothing — idempotence at work.

**OR-Set mechanics** — why "remove from a set" is the hard part:

```mermaid
sequenceDiagram
    participant R1 as Replica 1
    participant R2 as Replica 2
    R1->>R1: add("milk") → tag t1
    R1-->>R2: sync {milk: {t1}}
    R2->>R2: remove("milk") → tombstone {t1}
    R1->>R1: concurrent add("milk") → new tag t2
    R2-->>R1: sync remove of {t1}
    R1-->>R2: sync {milk: {t2}}
    Note over R1,R2: Both converge to milk PRESENT via t2 —<br/>remove killed only the tags it observed; the concurrent add wins
```

A remove can only kill add-tags it has *seen*. A concurrent add carries a fresh tag the remove never observed, so the element survives — "observed-remove", add-wins semantics. This is precisely the principled version of Dynamo's cart-resurrection story: the anomaly is chosen, documented, and deterministic instead of accidental.

**Sequence CRDTs** give every character a stable position identifier; concurrent inserts at the same spot are ordered by ID deterministically on all replicas. This is the machinery inside Yjs and Automerge and the core of the [collaborative editor design](/courses/system-design/messaging-and-realtime/design-a-collaborative-editor/) discussion.

> **Deep dive:** The recurring cost of every CRDT is **metadata growth**: OR-Set tags, tombstones, per-character IDs in sequence CRDTs, and version vectors with one entry per writer ever seen. Unbounded actor churn (every browser tab = a new replica ID) bloats vectors; tombstones can't be GC'd until you *know* every replica has seen the remove — which quietly reintroduces a coordination problem into a "coordination-free" design. Yjs invests heavily in compaction precisely because naive per-character metadata made early CRDTs 100× the document size.

## Variations & Alternatives

- **Delta-CRDTs** — ship only the recent join-irreducible delta of state instead of the whole state, keeping CvRDT robustness with CmRDT-like bandwidth. This is the practical formulation in Redis Enterprise CRDBs and Akka Distributed Data.
- **Operational Transformation (OT)** — the pre-CRDT approach to collaborative text (Google Docs): concurrent operations are *transformed* against each other so intent is preserved. Works beautifully **with a central server** ordering operations; notoriously hard to prove correct peer-to-peer. CRDTs shift the complexity from transformation functions into the data structure.
- **Server-arbitrated merge** — if you can afford a single ordering point, let one server serialize writes and resolve conflicts with domain logic. Figma's multiplayer is essentially this: a per-file server applies LWW *per object property* with the server as tiebreaker — they explicitly chose "CRDT-inspired" simplicity over full peer-to-peer CRDTs because a central server was acceptable.
- **Consensus / single-leader** — the other end of the spectrum: prevent conflicts from existing by ordering all writes (Raft/Paxos, or plain primary-replica). Pay latency and availability during partitions; get invariants (unique usernames, non-negative inventory) that no CRDT can give you.

| | LWW | Siblings + app merge | CRDTs | OT (central server) | Consensus / single leader |
| --- | --- | --- | --- | --- | --- |
| Data loss on concurrency | **Yes, silent** | No | No | No | No conflicts exist |
| Coordination required | None | None | None (causal delivery for op-based) | Ordering server | Quorum on every write |
| Global invariants enforceable | No | No | **No** | Server-side only | **Yes** |
| Offline / partition-tolerant writes | Yes | Yes | **Yes** | Limited | No (minority side blocks) |
| Complexity lives in | Nothing (and it shows) | Every reader's merge code | Datatype + metadata GC | Transformation functions | Leader election, failover |
| Canonical users | Cassandra cells | Riak (legacy default) | Riak DT, Redis Enterprise, Yjs/Automerge | Google Docs | Spanner, Raft-based stores |

## Where It Shows Up in Interviews

- **Design a collaborative editor / offline notes app** — the CRDT-vs-OT decision is the expected centerpiece; strong candidates name Yjs/Automerge, mention Google Docs' OT lineage, and note Figma's server-arbitrated middle path. See the [full editor design](/courses/system-design/messaging-and-realtime/design-a-collaborative-editor/).
- **The Dynamo shopping cart** — "two cart replicas diverged; merge them" tests whether you know union semantics, the deletion-resurrection anomaly, and why Amazon chose that anomaly deliberately.
- **Distributed like/view counter** — the G-Counter/PN-Counter answer, usually pushed further into "now make reads cheap" (aggregate) and "now bound the error."
- **Multi-region active-active KV store** — after quorums, the interviewer asks "both regions wrote the same key — now what?", which is this entire chapter; anchor it in the [KV-store problem](/courses/system-design/foundational-problems/design-a-distributed-key-value-store/).
- **The trap question** — "can CRDTs fix inventory oversell / double-booking?" No: CRDTs guarantee convergence, not invariants. Anything requiring "at most N" needs coordination on the constrained operation.

> **Interview tip:** Lead with the ladder, then place the workload: "Session state → LWW is fine. Cart → siblings with union merge, or an OR-Set. Editor → sequence CRDT or server-arbitrated OT. Inventory decrement → none of the above; that's a consensus/transaction problem." Placing four workloads on four rungs in one breath is a staff-level move.

## Trade-offs & Failure Modes

- **LWW: simplicity vs silent loss.** Zero metadata, trivial mental model — and irreversible discard of concurrent writes, worsened by clock skew. Acceptable for overwrite-style telemetry; unacceptable wherever a write is a fact (money, user content).
- **Siblings: correctness pushed to every reader.** Riak's sibling model loses nothing but obligates every consumer to merge correctly; one lazy reader that "just picks the first sibling" reintroduces data loss. (Riak eventually made CRDT data types the recommended path for exactly this reason.)
- **CRDT semantics vs business intent.** OR-Set says concurrent add+remove → present. If the domain says "removed means removed" (revoking an access grant!), add-wins is a security bug, not a convergence success. You must check the datatype's documented anomaly against the domain's cost model.
- **Convergence ≠ invariants.** A PN-Counter happily goes negative under concurrent decrements; two CRDT replicas will both "successfully" book the last seat. Global constraints require coordination — full stop.
- **Metadata growth and GC.** Tombstones and per-actor entries grow without bound unless garbage-collected, and safe GC needs knowledge of cluster membership and delivery — a coordination-flavored problem hiding inside the coordination-free abstraction. Actor-churn (ephemeral clients) makes this materially worse.
- **Op-based delivery assumptions.** CmRDTs assume causal, effectively-once delivery; violate that (a re-delivered non-idempotent op) and replicas diverge permanently. State/delta-based variants trade bandwidth for robustness here.

> **Pitfall:** Don't present CRDTs as "the modern replacement for consensus." They solve a *different* problem: availability-first convergence of commutative data. The moment the requirement contains the words "exactly one," "at most," or "unique," you've left CRDT territory.

## Interview Follow-up Questions

**1. Two replicas of a shopping cart diverged: `{book, lamp}` and `{book, pen}`, both descended from `{book}`. Merge them.**
Version vectors show neither descends from the other → concurrent → merge semantically by union: `{book, lamp, pen}`. Note the documented anomaly: if `book` had been *deleted* on one side, union resurrects it — which Dynamo accepted as the cheaper error versus losing an addition. An OR-Set formalizes the same choice with observed-remove tags.

**2. Design a global like-counter for a viral post.**
PN-Counter (or G-Counter if unlikes don't decrement): each replica increments its own slot, merges by element-wise max, value = sum of slots. No coordination on the write path, converges under any gossip order; serve reads from a periodically-aggregated total so the hot key stays cheap — this also connects to the salted-counter pattern from the hot-partitions chapter.

**3. Why can't LWW be fixed by using NTP-synchronized clocks?**
Skew only worsens LWW; the core flaw is independent of clocks: two *concurrent* writes both represent real user intent, and LWW discards one by definition even with perfect timestamps. Ordering can't recover information that ordering was never given — you need detection (vectors) or merging (CRDTs) to keep both intents.

**4. Why is removing an element from a replicated set fundamentally harder than adding?**
Absence is ambiguous: a replica missing an element can't distinguish "removed" from "never saw the add," so naive union resurrects deletions. OR-Sets fix this by tagging each add uniquely and having remove kill only *observed* tags — at the cost of tombstone metadata and a defined add-wins outcome for concurrent add+remove.

**5. Version vector vs vector clock vs LWW timestamp — when does each apply?**
An LWW timestamp totally orders writes but can't distinguish concurrency from succession, so it silently resolves. A version vector partially orders *object versions per replica*, detecting concurrency exactly so you can keep siblings (vector clocks are the same mechanism applied to events/processes). Use timestamps when losing a concurrent write is acceptable; vectors when you must detect and preserve.

**6. Can CRDTs solve seat booking or inventory oversell?**
No. CRDTs guarantee all replicas converge, not that the converged state satisfies "at most one booking per seat" — both replicas confirm the last seat, then converge on a double-booking. Enforcing a global uniqueness/threshold invariant requires coordination on that operation: consensus, a single leader for that key, or an escrow scheme that pre-partitions the quota so local decrements are safe.

**7. Figma ships real-time multiplayer — why didn't they use full CRDTs?**
They have a mandatory central server per file, so they kept CRDT *ideas* (per-property last-writer-wins registers, order-independent merging) but let the server arbitrate ordering — avoiding peer-to-peer CRDT metadata and complexity they didn't need. Lesson to state in interviews: choose the weakest machinery your topology allows; decentralized CRDTs pay for a decentralization Figma doesn't have.

**8. What breaks CRDTs at scale operationally?**
Metadata: version-vector entries per actor (bad with ephemeral clients), tombstones awaiting GC, per-character IDs in text CRDTs. Safe GC requires knowing all replicas have seen an update — a membership/coordination problem — so production systems bound actor sets (server-held replica IDs, as in Redis Enterprise's per-region CRDBs) and compact aggressively (Yjs).

## Resources

- [A Comprehensive Study of CRDTs — Shapiro, Preguiça, Baquero, Zawirski (INRIA 2011)](https://inria.hal.science/inria-00555588/document) — the foundational survey that defined CvRDT/CmRDT and the core catalog; skim the type definitions, read the semilattice section closely.
- [crdt.tech](https://crdt.tech/) — the community-maintained index of papers, implementations, and talks; the fastest way to go one level deeper on any specific type.
- [Dynamo: Amazon's Highly Available Key-value Store (SOSP 2007)](https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf) — Section 4.4's shopping-cart reconciliation is the original semantic-merge war story every interviewer knows.
- [How Figma's Multiplayer Technology Works](https://www.figma.com/blog/how-figmas-multiplayer-technology-works/) — the best public writeup of *rejecting* full CRDTs and OT in favor of server-arbitrated per-property LWW, with honest reasoning.
- [CRDTs: The Hard Parts — Martin Kleppmann (talk)](https://www.youtube.com/watch?v=x7drE24geUw) — interleaving anomalies in text CRDTs, moving elements, and why "just use a CRDT" hides real research problems; ideal for staff-level nuance.
- [Yjs internals: how Yjs works (docs + YATA background)](https://docs.yjs.dev/) — the production-grade sequence CRDT powering many real editors, including how it crushes metadata overhead.
- [Redis Enterprise: Active-Active geo-distribution with CRDTs](https://redis.io/active-active/) — CRDTs as a managed database feature (delta-style replication, bounded per-region actors) rather than a library.
- [Designing Data-Intensive Applications, Ch. 5 "Replication" — Kleppmann](https://dataintensive.net/) — the "Handling Write Conflicts" and "Detecting Concurrent Writes" sections are the cleanest textbook walkthrough of LWW, version vectors, and sibling merging.
