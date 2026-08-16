---
title: "Hinted Handoff & Read Repair"
description: "How leaderless stores stay writable through node outages and heal drift: hint storage and replay, blocking vs async read repair, and where each breaks."
order: 5
status: complete
chapterType: pattern
difficulty: advanced
tags: [hinted-handoff, read-repair, anti-entropy, dynamo, cassandra]
companies: [Amazon, DataStax, ScyllaDB, Riak, Uber]
---

## What & Why

In leaderless replication there is no replication log for a recovering node to tail. When replica C is down for an hour, every write to its key ranges during that hour simply never reaches it. When C comes back, it serves reads immediately — with hour-old data. Multiply by continuous rolling restarts, GC pauses, and network blips across a large cluster, and replicas are *always* slightly divergent. The system needs repair as a first-class, permanent background activity, not an exceptional event.

Dynamo-style stores layer three mechanisms, cheapest-first:

| Mechanism | Trigger | Heals | Misses |
|---|---|---|---|
| **Hinted handoff** | Write time, target down | Writes made *during* an outage the coordinator noticed | Anything past the hint window; hint loss |
| **Read repair** | Read time, versions differ | Keys that get read ("hot" keys) | Keys never read ("cold" data) |
| **Anti-entropy (Merkle repair)** | Scheduled | Everything, eventually | Nothing — but expensive |

This chapter covers the first two; the scheduled backstop is the next chapter, [Anti-Entropy & Merkle Trees](/courses/system-design-patterns/partitioning-and-replication/anti-entropy-and-merkle-trees/).

Why interviewers love this topic: it's the natural follow-up after you present quorums in a [distributed KV store design](/courses/system-design/foundational-problems/design-a-distributed-key-value-store/). "A replica was down for an hour — how does it catch up?" separates candidates who understand availability-first systems as *living* systems from those who only know the happy path.

## How It Works

### Hinted handoff: keeping writes flowing during outages

When the coordinator fans a write out to N replicas and one is unreachable, it doesn't fail the write (assuming W is still met by the live replicas). Instead, some node — the coordinator itself in Cassandra, a designated fallback replica in classic Dynamo — durably stores a **hint**: the mutation plus metadata saying "this belongs to node C, deliver when it returns."

```mermaid
sequenceDiagram
    participant Co as Coordinator
    participant A as Replica A
    participant B as Replica B
    participant C as Replica C (down)
    Note over Co,C: Write with W=2, C is unreachable
    Co->>A: write k=v
    Co->>B: write k=v
    Co--xC: unreachable
    Co->>Co: store hint (target=C, mutation, ts)
    A-->>Co: ack
    B-->>Co: ack
    Note over Co: W=2 met, client gets success
    Note over C: ...C recovers, gossip marks it UP...
    Co->>C: replay hint (throttled stream)
    C-->>Co: ack, hint deleted
```

Mechanics that matter:

- **Failure detection drives everything.** Gossip marks C down; the coordinator hints instead of timing out on every write. When gossip marks C up, hint replay starts — throttled (Cassandra: `hinted_handoff_throttle` KB/s per node, divided among senders) so a recovering node isn't crushed.
- **Hints are durable but second-class.** Cassandra stores them as flat files per target node (pre-3.0 they lived in a system *table*, which created its own compaction disaster — a good war story to know). Hints can be lost if the *hinting* node dies; they are an optimization, never a durability guarantee.
- **The hint window (TTL).** Cassandra keeps hints for `max_hint_window` (default 3 hours). If C is down longer, coordinators *stop accumulating* hints for it. Rationale: unbounded hint queues would consume unbounded disk on live nodes, and a node down that long needs a proper repair or rebuild anyway.
- **Sloppy quorum is hinted handoff's aggressive sibling.** In Dynamo and Riak, the write is redirected to a node *outside* the home replica set, which counts toward W and holds the data plus a hint. Writes survive even when most home replicas are down — at the cost of the quorum-overlap guarantee, as covered in [Quorum Reads & Writes](/courses/system-design-patterns/partitioning-and-replication/quorum-reads-and-writes/). Cassandra's default is stricter: hints do **not** count toward consistency level (only `ANY` allows a bare hint to satisfy a write).

> **Pitfall:** "Hinted handoff means no data is lost during outages" is wrong on three counts: hints expire (window exceeded ⇒ writes silently missing until anti-entropy), hints can die with their holder, and a hinted write that satisfied only `ANY` exists *nowhere* in the home replica set until replay. Hints reduce the *entropy window*; they don't close it.

### The permanently-down problem

Hints assume the target returns. If C's disk is gone forever, its hints are useless — and worse, they sit on live nodes until TTL. Replacing C means streaming its ranges from surviving replicas (bootstrap/rebuild), and until repair completes, the replacement's data is only as fresh as the replicas it streamed from. This is why operators run `nodetool repair` after replacing a node rather than trusting hints: hints heal *blips*; rebuilds plus anti-entropy heal *deaths*.

### Read repair: healing on the read path

Quorum reads already fetch versions from R replicas. Read repair exploits the coordinator's vantage point: it just *saw* the divergence, so it fixes it.

- **Blocking (foreground) read repair:** if the R responses disagree, the coordinator resolves the winner (timestamp or vector clock), writes it back to the stale replicas *within the read's contacted set*, waits for acks, then answers the client. Cassandra 4.0+ does exactly this for the replicas involved in the query — it's required for its monotonic-read guarantees. Cost: the unlucky read pays extra round trips; divergence shows up as read tail latency.
- **Async (background) read repair:** the coordinator answers the client immediately with the newest version and repairs stale replicas in the background. Cheaper reads, weaker guarantees — a subsequent read can still see the old value if it hits a not-yet-repaired replica.
- **Global/chance read repair (retired):** older Cassandra had `read_repair_chance` — a probability that a read at `ONE` would nonetheless check *all* replicas in the background. Removed in 4.0: it generated large amounts of speculative cross-DC read traffic for marginal benefit, and anti-entropy repair covers the gap properly. Knowing that it was removed *and why* is a strong signal.

### Interplay with consistency levels

Read repair's reach depends on the consistency level. A `ONE` read contacts one replica — there is nothing to compare, so no repair happens (digest mismatch repair needs ≥2 responses). `QUORUM` reads compare R replicas and can repair within that set. `ALL` compares everything. So the *weaker* your read level, the *more* you rely on hints and scheduled anti-entropy, because the read path isn't inspecting enough replicas to notice drift. Low consistency levels don't just risk stale reads — they also disable the self-healing that reads would otherwise provide.

There's also a subtle correctness interaction: blocking read repair in Cassandra 4.0 writes the resolved value to a number of replicas that preserves the *write* consistency guarantee of the data — otherwise a repaired value could later be "un-seen," breaking monotonic reads (the oscillation race from the quorum chapter).

## Variations & Alternatives

**Cassandra vs. Dynamo vs. Riak:**

| Aspect | Cassandra | Dynamo (paper) | Riak |
|---|---|---|---|
| Hint holder | Coordinator | Fallback node in preference list | Fallback node |
| Sloppy quorum | No (except CL `ANY`) | Yes, default | Yes, configurable per bucket |
| Hints count toward W? | Only at `ANY` | Yes (fallback node is a real write target) | Yes under sloppy quorum |
| Hint window | 3h default, then stop hinting | Until replay | Configurable |
| Conflict resolution on repair | Last-write-wins timestamps | Vector clocks, app-level merge | Vector clocks/dotted version vectors, siblings |
| Read repair | Blocking within contacted replicas (4.0+) | On read, via vector-clock comparison | Configurable, plus active anti-entropy (AAE) |

Riak's **active anti-entropy** deserves a mention: rather than only scheduled repairs, it maintains persistent Merkle trees updated on every write, letting replicas exchange and repair continuously in the background — trading constant low-level overhead for never having a giant repair to run.

**Leader-based systems' equivalent.** With a replication log and a leader, none of this machinery exists: a returning follower asks the leader for everything after its last log position (Raft `AppendEntries` backtracking, Postgres streaming replication, Kafka follower fetch). Catch-up is trivially precise *because* writes are serialized in one ordered log. The Dynamo trade: you gave up that ordered log to get always-on writes, so you buy it back with hints, read repair, and Merkle trees. Framing hints/read-repair as "the price of leaderlessness" is a strong interview move.

**Witness/log-structured hybrids.** Some modern systems (e.g., DynamoDB's internal replication, Aurora's quorum storage) push writes to a quorum of storage nodes with a log per partition, making catch-up log-based even in a quorum system — worth mentioning as evidence the dichotomy is a spectrum.

## Where It Shows Up in Interviews

- **The canonical follow-up:** after you draw quorum replication in a KV store or the metadata tier of an [object store](/courses/system-design/media-and-storage/design-object-storage/): "node down for an hour — walk me through recovery." Model answer structure: hints during the outage → replay on return → read repair catches what hints missed on hot keys → scheduled anti-entropy guarantees cold keys → if outage exceeded the hint window, repair is *mandatory*, not optional.
- **Availability vs. consistency, concretely:** "Why would Dynamo accept a write when the primary replicas are down?" Sloppy quorum + hinted handoff is the *mechanism* behind "always writable" — the shopping-cart requirement in the Dynamo paper.
- **Global design pressure:** "How do you repair a geo-replicated store without saturating WAN links?" Talk hint throttling, `LOCAL_QUORUM` writes with async cross-DC replication, and DC-scoped repairs.
- **Operational maturity signal:** knowing hint windows, replay throttles, and the removed `read_repair_chance` shows you've run these systems, not just read about them.

> **Interview tip:** Present the three mechanisms as a cost-ordered ladder — "hints are write-time and nearly free, read repair is read-time and piggybacked, Merkle repair is scheduled and expensive; each catches what the cheaper one missed." Interviewers reward the *taxonomy* more than any single mechanism's details.

## Trade-offs & Failure Modes

**Hint storms on recovery.** A node returns after two hours; hundreds of coordinators hold hints for it and gossip announces it UP everywhere at once. Unthrottled, the replay flood competes with live traffic on the recovering node — which is also cold-cached and compacting its backlog — and can knock it over again, re-creating hints and repeating the cycle. Mitigations: per-node replay throttles, jittered replay start, and capping concurrent hint-delivery threads.

**Hint buildup during long or partial outages.** Hints consume disk on *healthy* nodes. A flapping node (down 10 minutes of every hour) continuously accumulates hints across the cluster while never staying up long enough to drain them. Hint windows cap this, but the cap converts a storage problem into a *silent data-gap* problem: past the window, missing writes exist only in surviving replicas until anti-entropy runs.

**Hint loss.** The hinting node crashes and loses its disk before replaying: those mutations reach C only via read repair or Merkle repair. Because hints are single-copy, any durability story that leans on them is broken by construction.

**Read repair only heals what you read.** Cold keys — old orders, archived documents — can stay divergent for months. If a replica then dies, and the surviving replica for some cold key happens to be the stale one, the fresh version is gone. This is the precise argument for *scheduled* anti-entropy: run repair at least once per `gc_grace_seconds` in Cassandra, or deleted data can resurrect (tombstones expire before the repair propagates them — the famous "zombie" problem).

**Read repair amplifies tail latency.** Blocking repair turns a divergence-heavy workload into extra synchronous writes on the read path. After a bulk load at `CL.ONE`, the first quorum read of each key pays the repair tax — p99 spikes that mystify teams who "only changed the read level."

| Failure | Symptom | Mitigation |
|---|---|---|
| Recovery hint storm | Recovering node overloaded, flaps | Replay throttling, jitter, bounded delivery threads |
| Outage > hint window | Silent stale data on returned node | Mandatory `nodetool repair` after long outages |
| Hinting node dies | Hinted mutations lost | Treat hints as best-effort; rely on anti-entropy |
| Flapping node | Cluster-wide hint disk growth | Hint window cap; fix the flapping node |
| Cold-key divergence | Stale/lost data after replica loss | Scheduled Merkle repair within gc_grace |
| Blocking repair tax | Read p99 spikes after low-CL writes | Async repair where acceptable; repair after bulk loads |

## Interview Follow-up Questions

**Q: A replica was down for 4 hours and the hint window is 3 — what exactly is its state after replay?**
A: It has all writes from hours 0–3 (replayed hints) plus nothing from hour 3–4, and it serves reads immediately. Quorum reads still return correct data because the other two replicas overlap; but the node is silently stale until read repair (hot keys) or a full repair (everything) runs — so the runbook after any outage longer than the window is an immediate targeted repair.

**Q: How would you size hint storage for a cluster?**
A: Worst case per node ≈ write throughput to its ranges × hint window × mutation size. E.g., 10k writes/s cluster-wide, RF=3, 20 nodes, 1 KB mutations: one down node's share is ~10k × 3/20 = 1.5k mutations/s ⇒ ~1.5 MB/s ⇒ ~16 GB for a 3-hour window, spread across the coordinators hinting for it. That math is why the window is capped and why long outages switch to rebuild + repair.

**Q: Why doesn't Cassandra count hints toward the consistency level (except ANY)?**
A: Because a hint is a promise, not a replica: it lives on one node, isn't readable by quorum reads, and can be lost. Counting it toward W would let W+R>N "hold" while a read quorum provably cannot see the write — Dynamo's sloppy quorum accepts precisely that trade for availability; Cassandra chose not to by default.

**Q: When would you choose blocking read repair over async?**
A: When you need monotonic reads — once any client has seen the new value, no client should see the old one — which requires the repair write to complete before returning. Choose async when read latency matters more than that guarantee, e.g., feeds or caches, where a briefly flickering value is invisible to users.

**Q: What happens if a node is down longer than gc_grace_seconds?**
A: Tombstones for deletions it missed may have been compacted away on the live replicas; when it returns, its undeleted copies have no tombstone to suppress them and deleted data resurrects. The standard operational rule: a node down longer than gc_grace (default 10 days) must be rebuilt from scratch, not rejoined — and repairs must run cluster-wide more often than gc_grace.

**Q: How do you repair a multi-region cluster without saturating the WAN?**
A: Write at `LOCAL_QUORUM` so hints and read repair stay mostly intra-DC; throttle hint replay per node; run anti-entropy repairs scoped per-DC ranges and schedule cross-DC repair in off-peak windows with subrange repair to bound each session's transfer. Merkle comparison itself is cheap over WAN — it's the divergent-range streaming you schedule around.

**Q: Your monitoring shows hint files growing on many nodes but no node is reported down. What's happening?**
A: Some node is dropping mutations without being marked dead — overloaded (GC pauses, compaction backlog) enough to time out writes but alive enough to gossip. Hints are the smoke alarm for gray failure: check dropped-mutation metrics and pause times on the hint *targets*, not the hint holders.

## Resources

- [Dynamo paper, §4.6–4.7](https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf) — the original description of hinted handoff and sloppy quorums; read it for the shopping-cart availability rationale interviewers expect you to cite.
- [Cassandra docs: Hinted Handoff](https://cassandra.apache.org/doc/latest/cassandra/managing/operating/hints.html) — concrete knobs (window, throttle, storage format) that turn your answer from conceptual to operational.
- [Cassandra docs: Read Repair](https://cassandra.apache.org/doc/latest/cassandra/architecture/dynamo.html#read-repair) — the 4.0 blocking semantics and why `read_repair_chance` was removed.
- [ScyllaDB docs: Hinted Handoff](https://opensource.docs.scylladb.com/stable/architecture/anti-entropy/hinted-handoff.html) — a crisp independent write-up of the same mechanics with good failure-timeline diagrams.
- [Riak docs: Active Anti-Entropy](https://docs.riak.com/riak/kv/latest/learn/concepts/active-anti-entropy/) — the continuous-AAE alternative design; useful contrast when asked "is scheduled repair the only option?"
- [Designing Data-Intensive Applications, ch. 5 (Kleppmann)](https://dataintensive.net/) — the cleanest conceptual framing of read repair vs. anti-entropy and their consistency implications.
- [Uber engineering: Cassandra at scale](https://www.uber.com/blog/how-uber-optimized-cassandra-operations-at-scale/) — real operational pain (repairs, hints, gc_grace) from a fleet running thousands of nodes; great for war-story credibility.
