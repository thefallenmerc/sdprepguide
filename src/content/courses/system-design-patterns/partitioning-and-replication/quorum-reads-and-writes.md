---
title: "Quorum Reads & Writes"
description: "N/W/R mechanics with overlap proofs, Cassandra consistency levels, sloppy quorums, and why quorum overlap still isn't linearizability."
order: 4
status: complete
chapterType: pattern
difficulty: advanced
tags: [quorum, r-w-n, tunable-consistency, dynamo, cassandra]
companies: [Amazon, DataStax, ScyllaDB, Riak, Netflix]
---

## What & Why

Leaderless replication — the Dynamo model used by Cassandra, ScyllaDB, Riak, and DynamoDB's internals — has no primary to serialize writes. Any replica can accept a write, so the system needs a different mechanism to guarantee that a read observes the latest write. That mechanism is the quorum inequality:

**With N replicas, if every write is acknowledged by W replicas and every read consults R replicas, then W + R > N guarantees the read set and the most recent write set intersect in at least one replica.**

The proof is pigeonhole: the write touched W nodes, the read touches R nodes, and W + R > N means the two sets cannot be disjoint subsets of N nodes. At least one replica the read contacts holds the latest acknowledged write; the coordinator picks the newest version among the R responses (by timestamp or vector clock) and returns it.

Why this matters beyond the math: quorums make consistency a **per-operation dial** rather than a cluster-wide constant. The same table can serve a `W=QUORUM` financial write and a `R=ONE` analytics read. No leader means no failover pause — availability degrades gracefully as nodes fail instead of stopping while an election runs.

> **Interview tip:** State the inequality *and* its limit in the same breath: "W + R > N gives read-your-latest-acknowledged-write overlap, but it is not linearizability — I'll come back to why." Interviewers at Amazon and DataStax use the linearizability trap as the separator between candidates who memorized the formula and those who understand it.

This pattern is the backbone of the replication story in [Design a Distributed Key-Value Store](/courses/system-design/foundational-problems/design-a-distributed-key-value-store/) — read that problem after this chapter and the "how do you keep replicas consistent?" section will write itself.

## How It Works

### The write path, N=3 / W=2

A client sends `PUT k=v` to any node, which becomes the **coordinator** for the request. The coordinator forwards the write to all N replicas responsible for the key (placement comes from consistent hashing) but returns success as soon as W acknowledgments arrive.

```mermaid
sequenceDiagram
    participant C as Client
    participant Co as Coordinator
    participant A as Replica A
    participant B as Replica B
    participant D as Replica C (slow)
    C->>Co: PUT k=v (W=2)
    Co->>A: write k=v, ts=17
    Co->>B: write k=v, ts=17
    Co->>D: write k=v, ts=17
    A-->>Co: ack
    B-->>Co: ack
    Co-->>C: success (2 of 3 acked)
    D-->>Co: ack (arrives later, ignored for latency)
```

Replica C still receives the write — W caps *acknowledgment latency*, not *fan-out*. The write is always sent to all N; W just decides when the coordinator stops waiting.

### The read path, R=2

The coordinator queries R replicas (many implementations send a full read to one and digest requests to the others), collects versions, and returns the one with the highest timestamp. If versions disagree, it can trigger read repair — covered in [Hinted Handoff & Read Repair](/courses/system-design-patterns/partitioning-and-replication/hinted-handoff-and-read-repair/).

With N=3, W=2, R=2: the write landed on at least {A, B}. Any 2-of-3 read set — {A,B}, {A,C}, {B,C} — contains A or B. Overlap holds in every case. Contrast W=2, R=1: the read might hit only C before the write propagated there, returning stale data with no violated guarantee, because W + R = 3 = N.

### Tunable consistency: the Cassandra levels

Cassandra names its quorum settings as **consistency levels**, chosen per statement:

| Level | Meaning (N = replication factor) | Typical use |
|---|---|---|
| `ONE` / `LOCAL_ONE` | 1 ack / 1 ack in the local DC | Metrics, logs, feeds — latency above all |
| `TWO`, `THREE` | Fixed counts regardless of N | Rare; explicit durability floors |
| `QUORUM` | ⌊N/2⌋ + 1 across all DCs | Strong-ish reads/writes, single-DC or global |
| `LOCAL_QUORUM` | ⌊N_local/2⌋ + 1 in the coordinator's DC | The multi-DC workhorse: quorum without WAN RTT |
| `EACH_QUORUM` | Quorum in *every* DC (writes only) | Cross-DC durability; pays the slowest DC's latency |
| `ALL` | All N replicas | Maximum consistency; any node down ⇒ unavailable |
| `ANY` | Any node, even just a hint (writes only) | Extreme write availability; weakest durability |

`LOCAL_QUORUM` writes + `LOCAL_QUORUM` reads in the *same* DC preserve overlap within that DC; a `LOCAL_QUORUM` read in a *different* DC than the write does not overlap until async replication catches up — a classic multi-region gotcha.

### Choosing N/W/R for real workloads

| Config | Write latency | Read latency | Survives (still consistent) | Fits |
|---|---|---|---|---|
| N=3, W=1, R=1 | Fastest | Fastest | Nothing — no overlap | Like counters, presence, page-view logs |
| N=3, W=1, R=3 | Fastest | Slowest replica | Reads see everything written anywhere | Write-heavy ingest, rare authoritative reads |
| N=3, W=3, R=1 | Slowest replica | Fastest | Any 1 read node has the data | Read-heavy config/catalog data |
| N=3, W=2, R=2 | Median | Median | 1 node down for both reads and writes | Default for correctness-sensitive data |
| N=5, W=3, R=3 | Median of 5 | Median of 5 | 2 nodes down | Higher-value data, larger clusters |

**Worked example — session store:** sessions are written once per login, read on every request, and losing one forces a re-login (annoying, not catastrophic). Choose N=3, W=QUORUM (2), R=ONE. Reads are single-replica fast; a stale read window of milliseconds occasionally logs someone out early. Acceptable.

**Worked example — financial ledger:** a balance read after a debit must see the debit. Choose N=5, W=QUORUM (3), R=QUORUM (3), and pair it with LWT/compare-and-set for the debit itself, because — as the next section shows — quorum overlap alone still isn't enough for read-modify-write correctness.

> **Pitfall:** W=1, R=1 is seductive because both paths hit only the fastest replica — p99 latency looks fantastic in the benchmark. But there is *zero* overlap guarantee, and worse, durability is one disk: a node that acks a W=1 write and dies before replicating has silently lost the write. If you propose W=1 in an interview, volunteer the blast radius unprompted.

### Latency anatomy

Quorum latency is an order statistic: with W=2 of N=3, you wait for the **2nd-fastest** replica, which conveniently ignores one straggler — quorums are a tail-tolerance mechanism as well as a consistency one. `ALL` waits for the *slowest* replica, which is why its p99 is dominated by GC pauses and compaction stalls on any single node.

## Variations & Alternatives

**Sloppy quorum + hinted handoff (Dynamo, Riak; Cassandra with `ANY`).** When some of the N "home" replicas are unreachable, the coordinator writes to the next healthy nodes on the ring instead, storing a hint for later delivery. Availability stays high — but W acks no longer come from the home set, so **W + R > N no longer implies overlap**: a subsequent read of the home replicas can miss the write entirely until hints are replayed. Sloppy quorum trades the overlap guarantee for write availability; say this explicitly.

**Read-one-write-all (ROWA).** W=N, R=1: every read is cheap and consistent, but a single down replica blocks all writes. Used where reads outnumber writes by orders of magnitude and write unavailability is tolerable.

**Leader-based quorums (Raft/Paxos).** Raft also commits on a majority, but a single elected leader serializes proposals and assigns log positions, which is what upgrades majority-overlap into **linearizability**. Reads either go through the leader (with a read-index heartbeat to confirm leadership) or a lease. The cost: failover downtime and a leader bottleneck — exactly what Dynamo-style quorums avoid.

**Flexible quorums.** The FPaxos result: only the *election* quorum and the *replication* quorum need to intersect, so you can shrink the common-case write quorum (e.g., N=5 with W=2) at the price of a larger election quorum. Mostly a "have you read beyond the textbook" flex in interviews.

**Probabilistic reasoning (PBS).** Even W + R ≤ N configurations are often *mostly* consistent: the PBS work from Berkeley quantified staleness probability for R=1/W=1 at small numbers of milliseconds in healthy clusters — useful for arguing that a relaxed level is acceptable for a given feature.

## Where It Shows Up in Interviews

- **Directly:** any Dynamo-style design — [distributed KV store](/courses/system-design/foundational-problems/design-a-distributed-key-value-store/), shopping cart, session service, metadata layer of an [object store](/courses/system-design/media-and-storage/design-object-storage/). You'll be asked to pick levels per operation and defend them.
- **The linearizability trap:** "Does QUORUM/QUORUM give strong consistency?" — see the failure-modes section for the exact race to narrate.
- **Availability math:** "N=3, QUORUM both ways — how many failures survive?" One node per replica set. "And N=5, W=3, R=3?" Two. Then the twist: correlated failures (a rack, an AZ) can take out 2 of 3 replicas at once, which is why replica placement uses rack/AZ awareness (`NetworkTopologyStrategy`).
- **Multi-region:** "Users in two regions, both writing — what level?" `LOCAL_QUORUM` for latency plus a story for cross-DC conflicts (LWW timestamps or CRDTs), or `EACH_QUORUM` writes if you truly need global durability and can eat WAN latency.

> **Deep dive:** When asked to compare with leader-based systems, anchor on *where serialization happens*. Raft: at the leader, before ack — linearizable, but elections pause writes. Dynamo: nowhere — concurrent writes race, conflicts surface at read time, availability is continuous. That single sentence frames the entire CAP conversation.

## Trade-offs & Failure Modes

**Quorum ≠ linearizable — the canonical race.** N=3, W=2, R=2. A write of `x=1` (over `x=0`) is in flight: it has landed on replica A but not yet on B or C.

1. Reader 1 reads {A, B} → sees `x=1` (A has it, newer timestamp wins).
2. Reader 2 reads {B, C} a moment *later* → sees `x=0`.

New value, then old value: the reads are not linearizable even though every rule was followed, because a *partially propagated* write is visible to some quorums and not others. If Reader 1's coordinator does **read repair** and writes `x=1` back to B, a still-later reader flips forward again — values can oscillate during the window. Fixing this requires the reader to write back the freshest value to a write quorum *before returning* (the ABD algorithm) — which most production stores skip for latency. That is the precise, walk-through answer to "why isn't quorum linearizable?"

**Partial write failure below W.** Coordinator gets 1 ack of W=2 and times out: the client sees an error, but the write is *not rolled back* — it lives on one replica and may win future LWW comparisons. Dynamo-style writes have no atomic abort; "failed" means "unknown," and repair mechanisms will eventually propagate or bury it. Idempotent retries are the practical mitigation.

**LWW clock skew.** Quorum overlap tells you which replicas to compare; *timestamps* decide the winner. With last-write-wins and skewed clocks, a genuinely later write can lose to an earlier one from a fast-clocked node — silent data loss with no error anywhere. Cassandra is exactly this; mitigations are NTP discipline, client-side timestamps from one source, or vector-clock/CRDT designs.

**Tail latency and load.** Raising W and R shifts latency to a higher order statistic and multiplies read fan-out load. `ALL` turns every single-node hiccup into a client-visible stall.

| Failure | Symptom | Mitigation |
|---|---|---|
| Partial write (< W acks) | "Failed" write later visible | Idempotent retry; hinted handoff |
| Sloppy quorum active | Reads miss acked writes | Accept (availability choice) or disable sloppy quorum |
| Clock skew + LWW | Later write silently lost | NTP/hybrid clocks; CRDTs; single timestamp authority |
| Correlated AZ failure | Quorum lost for many keys at once | Rack/AZ-aware placement |
| Read-repair oscillation | Value flips old→new→old across readers | Blocking write-back before returning (ABD), or accept |

## Interview Follow-up Questions

**Q: Pick N/W/R for a shopping cart vs. a like counter.**
A: Cart: N=3, W=QUORUM, R=QUORUM — losing items costs revenue, and Dynamo's cart famously also used version vectors to merge concurrent updates rather than drop them. Like counter: N=3, W=1, R=1 — approximate is fine, latency and availability dominate, and a CRDT counter removes even the merge problem.

**Q: The coordinator got only W−1 acks and returned an error. What state is the system in?**
A: Indeterminate: the write exists on some replicas and may surface later via read repair or win LWW merges — there is no rollback in leaderless systems. The client should retry idempotently; the design answer is to make writes idempotent (same timestamp/ID on retry) so duplicates collapse.

**Q: Does W+R>N survive node *replacement*, not just failure?**
A: Not automatically. A replaced node joins empty; if it counts toward quorums before being backfilled, overlap can break (a read quorum could be the new empty node plus one that missed the write). Real systems stream data to the new node before it serves reads, or repair before changing ownership — membership change is where naive quorum math dies.

**Q: How would you get truly linearizable operations on Cassandra?**
A: Lightweight transactions — `INSERT … IF NOT EXISTS` — which run Paxos among the replicas: roughly 4 round trips versus 1, an order of magnitude slower. Use them only for the narrow keys that need compare-and-set (unique usernames, ledger entries), not as a blanket level.

**Q: N=3 across 3 regions, QUORUM everywhere — what's the user experience?**
A: Every write and read pays at least one cross-region RTT (quorum of 2 needs a second region), so ~50–150 ms added to every operation. The standard fix is N=3 *per region* with `LOCAL_QUORUM`, accepting async cross-region convergence and a conflict-resolution story (LWW or CRDTs) for concurrent multi-region writes.

**Q: Why is R=1 sometimes fine even for important data?**
A: If writes use W=N (ROWA), R=1 still overlaps. And with W=QUORUM, R=1 is *probabilistically* fresh — PBS showed staleness windows of milliseconds in healthy clusters — so for data where a rare millisecond-stale read is harmless (profiles, catalogs), R=1 buys real p99 wins. The skill is naming the risk and bounding it, not refusing it.

**Q: How many failures does N=5, W=3, R=3 survive, and why choose it over N=3?**
A: Two arbitrary node failures with both reads and writes still available and overlapping, versus one for N=3/2/2 — and majority quorums of 5 also tolerate a full AZ loss under 5-way AZ-aware placement. Cost: 67% more storage and wider write fan-out; justified for high-value datasets.

## Resources

- [Dynamo: Amazon's Highly Available Key-value Store](https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf) — sections 4.5–4.6 are the origin of sloppy quorums and per-operation N/W/R; still the most-cited paper in these interviews.
- [Cassandra docs: Consistency levels](https://cassandra.apache.org/doc/latest/cassandra/architecture/dynamo.html) — the authoritative table of levels including `LOCAL_QUORUM`/`EACH_QUORUM` semantics you'll be quizzed on for multi-DC designs.
- [Probabilistically Bounded Staleness (PBS), Bailis et al.](http://pbs.cs.berkeley.edu/) — quantifies *how* stale sub-quorum reads actually are; the ammunition for defending relaxed levels.
- [Jepsen: Cassandra](https://aphyr.com/posts/294-jepsen-cassandra) — demonstrates real LWW clock-skew data loss and quorum edge cases with reproducible tests; the best inoculation against overclaiming consistency.
- [Designing Data-Intensive Applications, ch. 5 (Kleppmann)](https://dataintensive.net/) — the clearest written walkthrough of the quorum-but-not-linearizable race and read-repair interactions.
- [ScyllaDB: Fault Tolerance and Consistency](https://opensource.docs.scylladb.com/stable/architecture/architecture-fault-tolerance.html) — a modern, concise restatement of quorum mechanics with good failure-scenario diagrams.
- [Flexible Paxos: Quorum Intersection Revisited (Howard et al.)](https://arxiv.org/abs/1608.06696) — the flexible-quorums result; short read, great "beyond the textbook" material for staff loops.
