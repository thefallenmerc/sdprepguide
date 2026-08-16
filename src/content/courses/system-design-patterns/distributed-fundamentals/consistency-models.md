---
title: "Consistency Models: Linearizability to Eventual"
description: "The full ladder with precise definitions — linearizable, sequential, causal, session guarantees, bounded staleness, eventual — what each costs, and which real systems sit where."
order: 2
status: complete
chapterType: pattern
difficulty: advanced
tags: [linearizability, sequential-consistency, causal-consistency, session-guarantees, eventual-consistency, quorums]
companies: [Google, Amazon, Meta, Microsoft, Uber]
---

## What & Why

A consistency model is a **contract between a replicated store and its clients about which values reads are allowed to return**. Stronger contracts forbid more anomalies and cost more coordination; weaker contracts are faster and more available but leak reordering and staleness into application code. The whole subject fits on one ladder, and interviews at the senior level test whether you can (a) define each rung precisely, (b) name what it costs, and (c) pick the *weakest rung that makes the feature correct*.

Why weaker models exist at all: strong consistency requires replicas to agree on an order before answering, which means round-trips — to a leader, to a quorum, possibly across an ocean. CAP says you lose availability during partitions if you insist on linearizability; PACELC adds that you pay latency for it *all the time* (see [CAP Theorem & PACELC](/courses/system-design-patterns/distributed-fundamentals/cap-theorem-and-pacelc/)). Every rung down the ladder is a purchase of latency and availability paid for with permitted anomalies.

The vocabulary to own: **stale read** (a read returning an older value than some completed write), **anomaly** (an observable execution the model forbids/permits), **session guarantee** (a promise scoped to one client's session rather than all clients), **convergence** (replicas that stop receiving writes eventually agree).

```mermaid
flowchart TD
    L["Linearizability<br/><i>real-time, single-copy illusion</i>"] --> S["Sequential consistency<br/><i>one global order, no real-time bound</i>"]
    S --> C["Causal+ consistency<br/><i>causes before effects, convergent</i>"]
    C --> RYW["Session guarantees<br/><i>read-your-writes, monotonic reads,<br/>monotonic writes, writes-follow-reads</i>"]
    C --> BS["Bounded staleness<br/><i>lag ≤ K versions or T seconds</i>"]
    RYW --> E["Eventual consistency<br/><i>convergence, eventually</i>"]
    BS --> E
```

Arrows point from stronger to weaker: every linearizable execution is sequentially consistent, every sequentially consistent one is causal, and so on. (Bounded staleness sits slightly off the main chain — it bounds *lag* rather than *ordering*.)

## How It Works

### The ladder, rung by rung

**Linearizability** — every operation appears to take effect atomically at some instant between its invocation and its response, consistent with **real time**. If write `x=2` completes (client got the ack) before your read *starts*, you must see `x=2` — no matter which replica you hit. It's the "single copy" illusion; it's also *composable* (a system of linearizable objects is linearizable), which none of the weaker models are. Cost: consensus or leader-serialized access — you cannot implement it with purely local reads.

```mermaid
sequenceDiagram
    participant A as Client A
    participant S as Store (logical single copy)
    participant B as Client B
    A->>S: write x = 2
    S-->>A: ack (write is complete)
    Note over A,B: real time passes — B starts strictly after A's ack
    B->>S: read x
    S-->>B: must return 2 (returning 1 breaks linearizability)
```

**Sequential consistency** — there exists **one global order** of all operations, consistent with each client's own program order, that explains every read — but that order need *not* match real time. B can read `x=1` after A's `x=2` write completed, as long as everyone agrees on the same story. Real-world sightings are rare as an explicit product feature; it mostly shows up as "linearizability minus the real-time clause" (e.g., ZooKeeper writes are linearizable, but its default local reads make the whole system sequentially-consistent-ish per client).

**Causal (and causal+) consistency** — operations that are **causally related** (A read it, then wrote something) must be seen in cause-before-effect order by everyone; **concurrent** operations may be seen in different orders by different replicas. The canonical anomaly it prevents: Alice posts "I lost my keys," then posts "Found them!"; Bob replies "Great!" to the second post. Under eventual consistency, Carol's replica can show Bob's "Great!" attached to "I lost my keys." Causal consistency forbids delivering the reply before the post it depends on. **Causal+** adds convergent conflict handling for concurrent writes (so replicas don't disagree forever). Crucially, causal is **the strongest model achievable with high availability during partitions** — you can keep serving from a disconnected replica and merge later. Implemented with dependency tracking: version vectors or explicit dependency lists (COPS), or single-log shipping in causal order.

**Session guarantees** (Terry et al., Bayou project) — promises scoped to one client session, cheap because they don't constrain what *other* clients see:

| Guarantee | Promise | Anomaly it kills |
|---|---|---|
| **Read-your-writes** | A session's reads see that session's completed writes | "I posted, refreshed, and my post vanished" |
| **Monotonic reads** | Reads never go backwards in time within a session | Comment count goes 42 → 40 → 42 across refreshes |
| **Monotonic writes** | A session's writes apply in the order issued | Profile update #2 applied before #1, then #1 clobbers it |
| **Writes-follow-reads** | Writes are ordered after the reads they depended on | Your reply lands "before" the post you replied to |

All four together, applied to every session, add up to causal consistency — which is a useful way to remember both.

**Bounded staleness** — reads may lag writes by at most K versions or T seconds. It's the SLA-friendly rung: "reads are at most 5 seconds stale" is a promise product managers understand. Cosmos DB offers it explicitly; follower reads with a max-lag check are the DIY version.

**Eventual consistency** — if writes stop, replicas converge to the same value. It says **nothing about when**, and nothing about ordering in the meantime — any read may return any sufficiently recent-ish value. It's a liveness guarantee with no safety guarantee, which is why "it's eventually consistent" should always be followed by "and here's the anomaly budget."

### Client-centric vs data-centric views

The ladder mixes two perspectives, and naming this distinction reads as senior. **Data-centric** models (linearizable, sequential, causal, eventual) constrain the global execution over all clients — the store's promise about the universe. **Client-centric** models (the session guarantees, bounded staleness as experienced per client) constrain only what one session observes — the store's promise to *you*. Client-centric guarantees are dramatically cheaper: read-your-writes needs no cross-client coordination at all, just session state. Most product bugs blamed on "eventual consistency" are actually missing *session* guarantees — users rarely notice global reordering, but they always notice their own write disappearing.

### Session guarantees: implementation sketches

Three standard mechanisms, in increasing sophistication:

1. **Sticky routing.** Pin a session to one replica (or the leader) via consistent hashing on session ID or an LB affinity cookie. All four session guarantees fall out for free because one replica is trivially consistent with itself. Fails on replica death or resharding — the session's next request lands cold.
2. **Client-tracked versions (tokens).** Every write returns a version (LSN, log offset, hybrid logical clock timestamp). The client sends its high-water mark with each read; a replica serves the read only if it has applied at least that version, else it waits, forwards to the leader, or redirects. This is exactly MongoDB's causal sessions (`afterClusterTime`) and DynamoDB-style read-after-write patterns. Monotonic reads come from also remembering the highest version *read*.
3. **Write-through with pinned freshness.** After a user writes, route that user's reads to the leader for T seconds (T > max replication lag), then release them to followers. Crude but effective — this is the classic "read your own posts from the primary for 10 seconds" pattern used in front of async MySQL replicas.

### What each rung costs

| Model | Coordination required | Read latency | Available under partition? |
|---|---|---|---|
| Linearizable | Consensus / leader + quorum per op | 1 RTT to leader or quorum; cross-region = WAN RTT | No (minority side blocked) |
| Sequential | Global ordering (leader/log), no real-time wait | Leader or ordered-log read | No |
| Causal+ | Dependency metadata, no global coordination | Local replica (wait only for missing deps) | **Yes** |
| Session guarantees | Session token or sticky routing | Local, occasionally leader | Yes (with degraded freshness) |
| Bounded staleness | Lag monitoring, backpressure on writes | Local if within bound | Only while within bound |
| Eventual | Anti-entropy in background | Local, always | Yes |

> **Interview tip:** When asked "what consistency does this feature need?", answer with the *weakest* sufficient rung and name the anomaly you're accepting: "Likes counter: eventual with monotonic reads so it never visibly decreases. Bank balance shown before a transfer: linearizable read, or a stale balance authorizes an overdraft."

### Real systems mapped to the ladder

| System / mode | Model |
|---|---|
| Spanner (r/w transactions), etcd (linearizable reads), ZooKeeper writes | Linearizable |
| CockroachDB (per-key linearizable; no strict serializability across keys) | Linearizable per key |
| ZooKeeper reads (default, local) | Sequential-ish per client (sync() upgrades) |
| MongoDB causal sessions, COPS, AntidoteDB | Causal+ |
| Cosmos DB | Five explicit levels: strong, bounded staleness, session, consistent prefix, eventual |
| DynamoDB default reads, S3 (pre-2020), DNS, Cassandra `ONE` | Eventual |
| Cassandra `QUORUM` R+W>N | Strong-ish per key (not linearizable — see follow-ups) |
| CRDT stores (Riak data types) | Strong eventual consistency |

## Variations & Alternatives

**Isolation levels vs consistency models — two different axes.** Serializability and snapshot isolation are **transaction isolation** properties: they order *multi-object transactions* but say nothing about real time or replicas. Linearizability is a **single-object, real-time** replica property. They compose: **strict serializability** = serializable transactions whose serial order also respects real time (Spanner's guarantee, via TrueTime commit-wait). A system can be serializable but not linearizable (serial order ignores real time — old snapshot reads) or linearizable per key but not serializable (no multi-key transactions — classic Dynamo-style stores). Interviewers deliberately probe whether you conflate these.

**Tunable consistency as a product surface.** Cosmos DB's five levels and Cassandra's per-query consistency levels make the ladder a runtime knob rather than an architecture decision. The senior insight: tunable per *operation* beats tunable per *system*, because features differ (the same app's checkout and its activity feed shouldn't share a consistency level).

**Strong eventual consistency (CRDTs).** CRDTs guarantee that replicas which have received the same set of updates are in the same state, regardless of delivery order — convergence becomes deterministic instead of "eventually, somehow." This upgrades eventual consistency's vague promise for data types with commutative merges (counters, sets, registers), and underpins collaborative editing — see [Design a Collaborative Editor](/courses/system-design/messaging-and-realtime/design-a-collaborative-editor/).

**Consistent prefix.** Reads see some prefix of the write history — never an out-of-order suffix. Weaker than causal (no cross-client dependency tracking) but kills the "reply before post" anomaly within a single log/partition; it's what single-partition Kafka consumers get naturally.

## Where It Shows Up in Interviews

**Per-feature model selection** — the most common form. A feed problem ([Design a News Feed](/courses/system-design/social-and-feeds/design-a-news-feed/)) wants eventual for the timeline, read-your-writes for the author's own posts, causal for comment threads. A chat problem ([Design WhatsApp](/courses/system-design/messaging-and-realtime/design-whatsapp/)) wants causal ordering per conversation (consistent prefix per conversation partition gets you there) but nothing global. A wallet ([Design a Digital Wallet](/courses/system-design/commerce-and-transactions/design-a-digital-wallet/)) wants linearizable/serializable at the ledger.

**The "disappearing post" debugging question.** "User posts, refreshes, post is gone, appears a minute later — what happened?" Expected answer: write went to the leader, read went to a lagging async replica; fix with a session guarantee — session token with `min_version`, sticky reads to leader for T seconds, or MongoDB-style causal sessions. This exact scenario appears in [Design Instagram](/courses/system-design/social-and-feeds/design-instagram/) and any read-replica discussion.

**Quorum arithmetic.** "You have N=3 replicas — what R and W do you pick and what does R+W>N buy you?" Show the overlap argument, then volunteer its limits (below).

**Cache composition.** Any design with a cache in front of a database ([Design a Distributed Cache](/courses/system-design/infrastructure-problems/design-a-distributed-cache/)): a linearizable store behind an invalidation-based cache is no longer linearizable end-to-end. **A pipeline is as weak as its weakest stage** — saying this sentence unprompted is a strong signal.

**KV-store deep dives.** [Design a Distributed Key-Value Store](/courses/system-design/foundational-problems/design-a-distributed-key-value-store/) is essentially this chapter as an implementation exercise: pick a model, then derive replication, quorums, and repair from it.

## Trade-offs & Failure Modes

**Strong models' costs are latency-shaped and availability-shaped.** Every linearizable operation funnels through a leader or quorum: the leader is a throughput ceiling and a single point of tail latency (one GC pause inflates p99 for all clients); cross-region deployment puts a WAN RTT (60–150ms — see [Latency Numbers](/courses/system-design-patterns/distributed-fundamentals/latency-numbers/)) under every write; during partitions the minority side is down by design. Leader failover is a visible unavailability window.

**Weak models' costs are correctness-shaped and land later.** The anomalies are real user-visible bugs: vanished posts (missing read-your-writes), flickering counters (missing monotonic reads), replies orphaned from their parents (missing causal), and — worst — silent data loss from last-writer-wins under clock skew resolving concurrent writes by dropping one. These surface as support tickets and irreproducible bug reports months after the design review where "eventual is fine" was said.

> **Pitfall:** Composition breaks guarantees silently. Common versions: (1) linearizable DB + async-invalidated cache = eventual; (2) causal store + a client that talks to two services which don't share session tokens = causality violated across the seam; (3) reading from a quorum but writing with `ANY` = your R+W math is fiction. Always evaluate the model of the *end-to-end path*, not the datastore's brochure.

> **Deep dive:** Why does linearizability need consensus? A linearizable register must, during a partition, refuse to serve possibly-stale reads — which requires knowing whether you might be stale, which requires communicating — which is exactly the agreement problem. Formally, a linearizable read-write register is equivalent in hardness to consensus's building blocks (and FLP says even that is impossible to solve deterministically in a fully asynchronous system with one faulty process; real systems escape via timeouts/partial synchrony, i.e., Raft's and Paxos's leader leases). This is the theory link interviewers at staff loops occasionally pull.

**Bounded staleness has a hidden coupling:** honoring the bound under replication lag means either rejecting reads (availability loss) or throttling writes (backpressure). The bound is a promise that must be *enforced*, not just monitored.

## Interview Follow-up Questions

**1. "Implement read-your-writes over async MySQL replicas."**
On each write, capture the primary's log position (GTID/LSN) into the user's session; on read, send it along and have the router pick a replica whose applied position ≥ the token, falling back to the primary. Cheaper variant: route the user's reads to the primary for T seconds after any write, with T set above p99 replication lag.

**2. "Why can't you get linearizability from local replica reads, even with synchronous replication?"**
Because linearizability binds reads to *real time*: a replica can't know whether a newer write committed elsewhere in the nanoseconds before the read without communicating. You need leader reads, quorum reads with repair ordering, or leader leases (a lease is itself a timing-based coordination mechanism).

**3. "Is Cassandra with R+W>N linearizable?"**
No. Quorum overlap guarantees a read intersects the latest *successful* write, but a *failed* partial write can be observed by one reader and then not by a later one (no ordering), and sloppy quorums void the overlap entirely. Linearizability additionally needs something like Cassandra's LWT (Paxos) path.

**4. "How would you guarantee causal ordering in a chat app?"**
Partition by conversation and serialize each conversation through a single log/partition — consistent prefix per conversation gives cause-before-effect within it. For cross-conversation causality (rarely needed), attach version vectors or dependency IDs and have clients/servers delay display of a message until its dependencies arrived.

**5. "What's the difference between serializability and linearizability?"**
Serializability: multi-object transactions behave as if executed in *some* serial order — no real-time requirement. Linearizability: single-object operations respect real time. Strict serializability is both, which is what Spanner sells and pays commit-wait latency for.

**6. "Your monitoring shows a user's comment count went 42 → 40 → 42. Which guarantee is missing and how do you add it?"**
Monotonic reads — successive reads hit replicas with different lag. Fix with session-sticky replica routing, or a client-remembered high-water version the serving replica must have reached, or serve counters from one designated replica per user hash.

**7. "Cosmos DB's session consistency is its default. Why is that the sweet spot?"**
It gives each session read-your-writes + monotonic guarantees (the anomalies humans actually notice) at near-eventual cost — no cross-client coordination, just a session token — while global observers get eventual. It's the client-centric/data-centric trade made explicit as a product default.

**8. "When is eventual consistency simply wrong, no matter the engineering effort?"**
When the feature enforces a global invariant across concurrent actors: unique username claims, inventory that can't oversell below zero, balance non-negativity, leader election. Invariant enforcement requires coordination at decision time; convergence after the fact can't un-sell a seat. Everything else — counters, feeds, presence, caches — is negotiable.

## Resources

- [Jepsen — Consistency Models map](https://jepsen.io/consistency) — the definitive interactive hierarchy diagram with precise definitions and availability annotations per model; the single best companion to this chapter.
- [Kleppmann — *Designing Data-Intensive Applications*, ch. 5 & 9](https://dataintensive.net/) — the clearest published treatment of linearizability vs causality, replication lag anomalies, and why linearizability implies consensus.
- [Viotti & Vukolić — "Consistency in Non-Transactional Distributed Storage Systems" (ACM CSUR 2016)](https://arxiv.org/abs/1512.00168) — the survey that formally defines 50+ models; skim §3 to see the full lattice the interview ladder is cut from.
- [Terry et al. — "Session Guarantees for Weakly Consistent Replicated Data" (1994)](https://www.cs.utexas.edu/~dahlin/Classes/GradOS/papers/SessionGuaranteesPDIS.pdf) — the Bayou paper that named read-your-writes and monotonic reads; short and directly implementable.
- [Azure Cosmos DB — Consistency levels documentation](https://learn.microsoft.com/en-us/azure/cosmos-db/consistency-levels) — the best production example of the ladder as a five-position product knob, with honest latency/availability trade-off tables.
- [Lloyd et al. — "Don't Settle for Eventual" (COPS, SOSP 2011)](https://www.cs.cmu.edu/~dga/papers/cops-sosp2011.pdf) — causal+ consistency defined and implemented with scalable dependency tracking; the reference for "strongest model that stays available."
- [Herlihy & Wing — "Linearizability: A Correctness Condition for Concurrent Objects" (1990)](https://cs.brown.edu/~mph/HerlihyW90/p463-herlihy.pdf) — the original definition, including composability (locality), which is linearizability's underrated superpower.
- [Aphyr (Kyle Kingsbury) — "Strong consistency models" blog post](https://aphyr.com/posts/313-strong-consistency-models) — a readable tour of the upper rungs with diagrams of the exact anomalies each model forbids; excellent pre-interview refresher.
