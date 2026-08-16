---
title: "Raft in Depth"
description: "Terms and elections, AppendEntries and commit rules, the Figure-8 subtlety, membership changes, snapshots, and what Raft costs in production."
order: 2
status: complete
chapterType: pattern
difficulty: advanced
tags: [raft, consensus, log-replication, replicated-state-machine, etcd, kraft]
companies: [CockroachDB, etcd, HashiCorp, MongoDB, PingCAP, Confluent]
---

## What & Why

Consensus is the problem of getting a group of machines to agree on values despite crashes and network faults. Raft packages it in the most useful form for builders: a **replicated log**. Once an entry is *committed*, it exists at that index, with that content, on every node's log forever. Feed the log into a deterministic state machine on each node and you get a **replicated state machine**: all replicas apply the same commands in the same order and stay identical — the substrate underneath every strongly consistent key-value store, lock service, metadata store, or database range replica.

Paxos solved this first, but Raft's explicit design goal — argued in Ongaro and Ousterhout's paper — was **understandability**: decompose consensus into three separately explainable pieces (leader election, log replication, safety) and cut state space by being deliberately more restrictive than necessary. The bet paid off in adoption: etcd (and therefore Kubernetes), Consul and Nomad, CockroachDB and TiKV (one Raft group per data range), Kafka's KRaft metadata quorum, and MongoDB's Raft variant all run it.

At any moment each node is a **leader**, **follower**, or **candidate**. All writes flow through the single leader; followers are passive replicas; candidates exist only during elections. Time is sliced into monotonically increasing **terms** — Raft's logical clock. Every message carries the sender's term; any node that sees a higher term immediately adopts it and steps down to follower. Terms are how Raft neutralizes stale leaders without synchronized clocks.

## How It Works

### Leader election: terms, randomized timeouts, split-vote math

Followers expect periodic heartbeats (empty `AppendEntries`) from the leader. Each follower runs an **election timeout randomized per election** in a range like 150–300 ms. If it fires with no valid heartbeat, the follower increments its term, becomes a candidate, votes for itself, and sends `RequestVote(term, lastLogIndex, lastLogTerm)` to all peers.

A peer grants its vote iff (a) it hasn't voted in this term — **one vote per node per term**, persisted to disk before answering — and (b) the candidate's log passes the *election restriction* (below). A candidate with a **majority** of votes becomes leader and immediately heartbeats to suppress further elections. Majority voting plus one-vote-per-term yields the core invariant: **at most one leader per term**, because two disjoint majorities cannot exist in a cluster of 2f+1 nodes.

If votes split (two candidates each get 2 of 5), nobody wins, the term expires, and candidates retry after *fresh random* timeouts. The randomization is the whole trick: with timeouts drawn from a range much wider than broadcast RTT, one candidate almost always times out first and wins before the next timer fires. The paper measures elections resolving in under 300 ms on average with a 150–300 ms range; the probability of k consecutive split votes decays geometrically. This is Raft's pragmatic dodge of FLP impossibility — randomness plus partial synchrony instead of the deterministic asynchronous consensus FLP proves cannot exist.

> **Interview tip:** "Why randomized timeouts instead of node priorities?" is a common probe. Priorities need agreement about liveness of higher-priority nodes (a protocol in itself, and the bully algorithm's flaw); randomization needs nothing shared and makes repeated collision exponentially unlikely.

### Log replication: AppendEntries and the commit index

Each log entry holds a command, its **index**, and the **term in which the leader received it**. The write path:

1. Client sends a command to the leader; the leader appends it to its local log (uncommitted).
2. Leader sends `AppendEntries(term, prevLogIndex, prevLogTerm, entries[], leaderCommit)` to each follower.
3. A follower accepts only if its own log contains an entry at `prevLogIndex` with `prevLogTerm` — the **consistency check**. Accept means append (truncating any conflicting suffix); otherwise reject, and the leader retries with an earlier `prevLogIndex` until logs converge.
4. Once the entry is replicated on a **majority** (leader included), the leader advances its **commit index**, applies the entry to its state machine, and replies to the client. Followers learn the commit index from subsequent messages and apply in order.

The consistency check gives Raft the **Log Matching Property** by induction: if two logs agree on the index and term of one entry, they agree on *everything* up to it. Divergent uncommitted suffixes (from crashed leaders) get truncated when the current leader's entries arrive — committed entries are never touched, because commitment required a majority that the current leader's election quorum must intersect.

```mermaid
sequenceDiagram
  participant C as Client
  participant L as Leader (term 3)
  participant F1 as Follower 1
  participant F2 as Follower 2
  C->>L: SET x=5
  L->>L: append (idx 8, term 3)
  par replicate
    L->>F1: AppendEntries(prev=7/t3, [x=5], commit=7)
    L->>F2: AppendEntries(prev=7/t3, [x=5], commit=7)
  end
  F1-->>L: success
  Note over L: majority (L+F1) → commit idx 8, apply
  L-->>C: OK
  F2-->>L: success (late)
  Note over F1,F2: followers apply idx 8 on next<br/>AppendEntries carrying commit=8
```

And a failover, showing terms doing their job:

```mermaid
sequenceDiagram
  participant L as Old leader (term 3)
  participant F1 as Follower 1
  participant F2 as Follower 2
  Note over L: crashes / partitioned
  Note over F1: election timeout fires
  F1->>F1: term 4, vote for self
  F1->>F2: RequestVote(term 4, lastLog 8/t3)
  F2-->>F1: grant (log up-to-date, not voted in t4)
  Note over F1: majority (F1+F2) → leader, term 4
  F1->>F2: heartbeat AppendEntries(term 4)
  L->>F1: AppendEntries(term 3) — comes back
  F1-->>L: reject, term 4 > 3
  Note over L: steps down to follower
```

### The Figure-8 subtlety: never commit prior-term entries by counting

Here is Raft's most famous fine point, named for Figure 8 of the paper. Intuition says: "an entry on a majority of nodes is safe to commit." **False for entries from earlier terms.** The scenario:

1. Leader S1 (term 2) replicates entry at index 2 to S2 — then crashes.
2. S5 wins term 3 with votes from S3, S4 (their logs don't have index 2), appends its own entry at index 2, crashes before replicating it.
3. S1 returns, wins term 4, and continues replicating its *term-2* entry at index 2 — it now sits on S1, S2, S3: **a majority**.
4. If S1 counted that as committed and then crashed, S5 could still win an election (its term-3 entry at index 2 makes its log "newer" by last-term comparison) and would **overwrite index 2 on everyone** — destroying a "committed" entry. Safety violated.

Raft's rule: **a leader only commits by counting replicas for entries of its *own current* term**. Prior-term entries become committed *indirectly*: when the term-4 leader replicates any term-4 entry to a majority, the Log Matching Property means everything before it — including the term-2 entry — is on that majority too, and now no electable candidate can lack it. This is also why real implementations have a new leader immediately append a **no-op entry** in its own term: it exists purely to drag the commit index forward past inherited entries without waiting for client traffic.

> **Pitfall:** Reciting "majority replication = committed" without the own-term qualifier is the classic near-miss in Raft interviews. If you can walk Figure 8 on a whiteboard, you're ahead of most candidates who've "read the paper."

### The safety argument: the election restriction

How does Raft guarantee a new leader already *has* every committed entry, given that followers may lag? Not by transferring missing entries to the winner (Paxos-style) but by **refusing to elect incomplete candidates**. A voter grants its vote only if the candidate's log is **at least as up-to-date** as its own, compared as: higher last-entry *term* wins; equal terms, longer log wins.

The completeness argument is a quorum-intersection proof: an entry committed in term T sat on a majority; any later winner gathered votes from a majority; the two majorities share a node that holds the entry and — by the up-to-date check — refused to vote for any candidate lacking it. Hence the **Leader Completeness Property**: every leader's log contains every entry committed in all earlier terms, which yields the user-facing guarantee (**State Machine Safety**): no two nodes ever apply different commands at the same index.

### Membership changes: joint consensus vs single-server

Changing the voter set is dangerous because "majority" changes meaning: switch 3 nodes to 5 naively and, mid-propagation, the old trio could elect leader A (2-of-3) while new nodes elect leader B (3-of-5) — two leaders, no shared quorum.

- **Joint consensus** (the paper's original): transition through an intermediate config `C_old,new` in which every election and commit needs **separate majorities of both** the old and new sets — no moment exists where two disjoint decision-capable groups can act. General, but complex.
- **Single-server changes** (Ongaro's thesis; what etcd ships): add or remove **one voter at a time**. Majorities of configs differing by one member necessarily overlap, so the joint phase is unnecessary; replacing two nodes is two sequential changes. A subtle bug in the original description (fixed in 2015) is a cautionary footnote: even "simplified" consensus changes are hard.

Practical companions: new nodes join as non-voting **learners** that catch up before promotion (a cold fresh voter raises the commit quorum while contributing nothing), and **pre-vote** stops a removed or partitioned node from forcing term inflation on rejoin.

### Log compaction: snapshots

Unbounded logs would consume infinite disk and make restarts replay history forever. Raft compacts by **snapshotting**: each node independently serializes its state machine at some applied index, records `(lastIncludedIndex, lastIncludedTerm)` plus the current config, and truncates the log through that point. A follower so far behind that the leader has discarded the entries it needs gets an `InstallSnapshot` RPC — full state transfer, then replication resumes. Operationally this is where much of the pain lives: snapshotting large state machines stalls I/O (hence copy-on-write tricks), and snapshot transfer saturates networks exactly when a node is trying to recover.

## Variations & Alternatives

**Read paths.** A naive linearizable read goes through the log (a no-op entry), costing a full consensus round. Two standard optimizations: **ReadIndex** — the leader records its commit index, confirms leadership with one heartbeat round, waits until applied ≥ that index, then serves locally; and **lease reads** — the leader serves reads while holding a time lease bounded by the election timeout, trading a clock-skew assumption for zero-RTT reads. etcd exposes both.

**Pre-vote and leadership transfer.** Pre-vote runs a trial election without incrementing terms, so flapping nodes can't depose a healthy leader. Leadership transfer lets a draining leader push its log to a chosen successor and tell it to campaign immediately — maintenance failovers become ~one RTT instead of a timeout.

**Multi-Raft.** CockroachDB and TiKV shard data into ranges (~512 MB), each its own Raft group. A node participates in tens of thousands of groups, forcing engineering the paper never covers: heartbeat coalescing (one message per node pair, not per group), quiescing idle groups, shared WAL with batched fsyncs, and balancing *leaderships* — not just replicas — across nodes.

| | Raft | Multi-Paxos | ZAB (ZooKeeper) | Viewstamped Replication |
|---|---|---|---|---|
| Unit of agreement | Log entries | Per-slot values | Ordered txn proposals | Log entries (view-based) |
| Leader | Required; election built in | Optional optimization | Required | Required (view change) |
| Log gaps | Never (contiguous) | Possible per-slot | Never | Never |
| New leader syncs by | Election restriction (winner is complete) | Learning chosen values in phase 1 | History exchange in sync phase | State transfer in view change |
| Spec completeness | Full (paper + thesis) | Famously underspecified | Full | Full |
| See also | this chapter | [Paxos Intuition](/courses/system-design-patterns/consensus-and-coordination/paxos-intuition/) | ZooKeeper docs | VR Revisited |

## Where It Shows Up in Interviews

- **Direct knowledge probes** at infra-heavy loops: "walk me through a Raft election" or "how does a write commit?" — table stakes for staff infra roles at Cockroach Labs, HashiCorp, Confluent, PingCAP, and database teams at the majors.
- **Cluster sizing**: why 3 or 5 voters, never 2 or 4. A 2-node cluster has quorum 2, so *either* failure halts writes — strictly worse availability than 1 node with backups. Even sizes add fault-tolerance-free quorum weight: 4 nodes tolerate 1 failure, same as 3, with more replication cost.
- **As a component in HLD**: whenever your design needs a strongly consistent metadata/config store or coordination tier, saying "a 5-node Raft quorum (etcd-style), everything else scales stateless around it" — and knowing why it doesn't need to scale — is the expected move. The [distributed lock service problem](/courses/system-design/infrastructure-problems/design-a-distributed-lock-service/) is exactly this: Raft for the lock state, fencing tokens minted from Raft terms/revisions.
- **Failure walkthroughs**: "leader dies mid-replication — what does the client see?" (timeout; retry hits the new leader; the entry either survived onto the new leader's log or was truncated — hence client-side idempotency keys, since duplicate-suppression is the application's job).

> **Deep dive:** Kafka's KRaft is a great interview case study because it's Raft *with deliberate deviations*: pull-based replication (followers fetch, mirroring Kafka's partition replication machinery) instead of push-based AppendEntries, and the metadata log doubles as the propagation channel to brokers. Citing it shows you understand Raft as a design space, not a fixed recipe.

## Trade-offs & Failure Modes

**Every write pays a majority round trip and an fsync.** Commit latency ≈ leader→median-follower RTT + slowest-of-majority disk sync. Spread 5 replicas across us-east, us-west, and eu-west and the *fastest possible* write is ~30–40 ms because the second-nearest region's ack is required. Geo-placement of the quorum is a latency decision, not just a durability one. Batching and pipelining (many entries per AppendEntries, multiple in flight) rescue throughput, not latency.

**The single-leader throughput ceiling.** All writes for a group traverse one node — its CPU, NIC, and WAL fsync rate cap the group. Raft's answer to scale is *more groups* (multi-Raft sharding), never more leaders per group. If an interviewer pushes on "how do you scale Raft writes," the answer is "you shard; within a group you don't."

**Majority loss halts writes — by design.** 2 of 5 down: fine. 3 of 5: the survivors refuse writes indefinitely. Raft chooses CP; there is no degraded write mode, and manual quorum-override recovery (etcd's force-new-cluster) explicitly risks losing committed-but-unseen entries.

**Slow followers and disk stalls.** A leader with a stalling disk is poison: it holds leadership via heartbeats (network is fine) while every commit waits on its fsync. Mature deployments monitor fsync p99 and proactively transfer leadership off degraded disks. Similarly, a follower in snapshot-recovery can saturate the network and drag the cluster.

**Liveness under asymmetric partitions.** A node that can receive but not send (or vice versa) can chronically time out and — without pre-vote — repeatedly bump terms and depose healthy leaders. Pre-vote plus sticky leaders (ignore RequestVote while recently heartbeated) are considered mandatory in production, though the paper treats them as optional.

> **Pitfall:** Followers can acknowledge AppendEntries *before* applying to their state machines — commit index and applied index are different counters. A "committed" write may not yet be readable at a given follower, which is exactly why follower reads need ReadIndex-style machinery rather than "just read local state."

## Interview Follow-up Questions

**Q: Two candidates split the vote — walk me through resolution.**
A: Neither reaches a majority, so no leader exists for that term; each candidate's randomized timeout eventually fires, it increments the term and re-solicits. Because the new timeouts are independently re-randomized over a range much wider than an RTT, one candidate almost surely campaigns alone next round; expected resolution is one or two extra timeout intervals.

**Q: Why odd cluster sizes?**
A: Quorum is ⌊n/2⌋+1, so 2k and 2k+1 nodes tolerate the same k failures — the even node adds write/replication cost and quorum weight but zero fault tolerance. Worse, even clusters are more prone to perfect vote splits. You pick 3 (tolerate 1) or 5 (tolerate 2, and survive one loss during another's maintenance).

**Q: Can I serve reads from followers?**
A: Not naively — a follower may be arbitrarily behind, and even the "leader" might be deposed without knowing, so both stale-read paths break linearizability. Safe options: route reads through ReadIndex (follower asks the leader for its commit index, waits to apply up to it), leader lease reads, or explicitly accept staleness with bounded-staleness/follower reads as CockroachDB offers.

**Q: Explain the Figure-8 problem in one minute.**
A: An old-term entry can reach a majority *after* the fact yet still be overwritten, because a candidate with a higher-term last entry can win an election without holding it. So majority replication alone doesn't make prior-term entries durable; a leader may only count-commit entries of its own term, and prior-term entries commit implicitly once a current-term entry above them commits. That's also why new leaders append a no-op immediately.

**Q: What exactly is persisted to disk, and why before responding?**
A: `currentTerm`, `votedFor`, and the log entries — each fsynced before answering the relevant RPC. If a node voted, crashed, forgot, and voted again in the same term, two leaders per term become possible; if acked entries vanished, a "majority" could silently shrink below quorum. Raft's safety proof leans on these survivals across crashes.

**Q: How do you add a node without risking availability?**
A: Add it as a non-voting learner first, let it catch up via snapshot + log tail, then promote with a single-server config change. Promoting a cold voter immediately raises the quorum denominator while the newcomer can't yet ack — a 3→4 change with a cold node means 3-of-4 needed with effectively 3 live voters, so one hiccup stalls commits.

**Q: A client's write times out during a leader failover. Did it happen?**
A: Unknown — the entry may have replicated to the new leader's log (and later commit) or been truncated as an uncommitted conflict. Raft gives at-least-once submission semantics to retrying clients; exactly-once *effect* requires client request IDs deduplicated in the state machine, which is what etcd and Spanner-style session layers do.

**Q: Where does Raft's latency floor come from, and can you buy it down?**
A: One leader RTT to the fastest majority plus a durable fsync — that's irreducible for linearizable writes. You can place voters to minimize the median RTT (e.g., 3-of-5 in nearby zones), batch aggressively for throughput, and move reads off the write path; you cannot make a committed write cheaper than quorum agreement without weakening the guarantee.

## Resources

- [In Search of an Understandable Consensus Algorithm (Ongaro & Ousterhout, 2014)](https://raft.github.io/raft.pdf) — the paper itself; unusually readable, and Figures 2 (the condensed spec) and 8 (the commit subtlety) are interview gold.
- [The Secret Lives of Data — Raft visualization](https://thesecretlivesofdata.com/raft/) — the best 10 minutes you can spend building visual intuition for elections and replication before reading the paper.
- [Diego Ongaro's PhD thesis: Consensus — Bridging Theory and Practice](https://web.stanford.edu/~ouster/cgi-bin/papers/OngaroPhD.pdf) — where the practical material lives: single-server membership changes, log compaction options, and client interaction semantics the paper omits.
- [raft.github.io](https://raft.github.io/) — the ecosystem hub: interactive visualization, talks, and the long list of implementations worth skimming to see the algorithm's real-world footprint.
- [etcd-io/raft package documentation](https://pkg.go.dev/go.etcd.io/raft/v3) — the most battle-tested OSS implementation (etcd, Kubernetes, CockroachDB lineage, TiKV's port); its README enumerates the production features (pre-vote, learners, ReadIndex) that separate paper-Raft from deployed Raft.
- [CockroachDB: Scaling Raft](https://www.cockroachlabs.com/blog/scaling-raft/) — the multi-Raft war story: heartbeat coalescing, quiescence, and running tens of thousands of groups per node.
- [KIP-500 / KRaft overview](https://developer.confluent.io/learn/kraft/) — Kafka's Raft-based metadata quorum and its pull-based deviation from standard Raft; a compact case study in adapting consensus to an existing system's idioms.
- [Jepsen analyses (etcd)](https://jepsen.io/analyses/etcd-3.4.3) — what rigorous black-box testing of a Raft system looks like, including real-world subtleties in the read path a paper reading won't surface.
