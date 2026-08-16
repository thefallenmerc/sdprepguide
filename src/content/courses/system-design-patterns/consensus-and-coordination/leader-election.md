---
title: "Leader Election"
description: "Why systems elect a single writer, coordinator-based elections (ZooKeeper/etcd recipes), leases plus fencing tokens, and split-brain prevention."
order: 1
status: complete
chapterType: pattern
difficulty: intermediate
tags: [leader-election, split-brain, leases, fencing-tokens, zookeeper, coordination]
companies: [Google, Amazon, Kubernetes, Kafka, LinkedIn, Uber]
---

## What & Why

Most distributed systems need *some* task done by exactly one node at a time: applying writes to a primary replica, assigning partitions to consumers, firing a scheduled job. A single leader collapses a whole class of coordination problems into one: elect one node, let it decide unilaterally, everyone else follows. The wins are concrete: a **single serialization point** (one node orders all writes — no vector clocks or conflict resolution, which is why single-leader replication dominates OLTP databases), **cheap authoritative reads** (ask the leader instead of running a quorum read), and **simpler protocol design** (Kafka's controller, HDFS's NameNode, and Kubernetes' controller-manager are each a singleton brain that would be far harder to build peer-to-peer).

The hazard is equally concrete: **two nodes simultaneously believing they are leader (split-brain) is worse than having no leader at all**. No leader means unavailability — writes queue up, alerts fire, and you fail over. Two leaders means both accept writes, the replicas diverge, and you discover it hours later when the data is already corrupted. Every real leader-election design is therefore really two problems: *electing* a leader, and *making sure a deposed leader can't keep acting like one*.

Where you'll meet it in production: ZooKeeper- and etcd-backed primaries (Kafka's classic controller, HDFS HA NameNode), Kubernetes controllers coordinating via `Lease` objects, and consensus-native elections inside Raft groups (etcd itself, CockroachDB ranges, Kafka KRaft).

## How It Works

There are two fundamentally different places to run an election: **outside** the cluster, on a coordination service that already solved consensus for you, or **inside** the cluster, as part of a consensus protocol your nodes run themselves.

### Election via an external coordinator (ZooKeeper / etcd)

The most common production pattern: your stateless-ish application nodes don't run consensus at all. They delegate to a strongly consistent coordination service and compete for a marker.

The classic **ZooKeeper leader-election recipe** uses ephemeral sequential znodes:

1. Every candidate creates an **ephemeral, sequential** znode under `/election/`, e.g. `/election/node-0000000007`. *Ephemeral* means ZooKeeper deletes it automatically when the candidate's session dies; *sequential* means ZooKeeper appends a monotonically increasing counter.
2. Each candidate lists the children. The node with the **lowest sequence number is the leader**.
3. Every non-leader sets a watch on **the znode immediately preceding its own** — not on the leader's znode.

Step 3 is the herd-avoidance trick. If all candidates watched the leader's znode, its deletion would wake *every* candidate simultaneously, and they'd all stampede ZooKeeper re-listing children and racing — a **thundering herd** that gets worse exactly when the system is already stressed. Watching the predecessor means each failure wakes exactly one node, and succession proceeds in sequence-number order with no contention.

```mermaid
flowchart TB
  subgraph ZK["ZooKeeper /election"]
    A["node-0001 (leader)"]
    B["node-0002"]
    C["node-0003"]
    D["node-0004"]
  end
  B -- watches --> A
  C -- watches --> B
  D -- watches --> C
  A -. "session dies → znode deleted,<br/>only node-0002 is notified" .-> B
```

etcd offers the same capability with leases instead of sessions: a candidate creates a key with an attached **lease** (TTL, kept alive by heartbeats) and uses the built-in `election` API (or a transaction on key revision numbers). Kubernetes wraps this pattern in its `coordination.k8s.io/Lease` object — every controller-manager and scheduler replica runs the `leaderelection` client library, and only the current lease holder does work.

> **Interview tip:** If you're asked to design a singleton service (cron scheduler, migration runner, partition assigner), reach for the coordinator-based recipe first and *name the herd-avoidance detail* — "watch the predecessor, not the leader" is a one-sentence signal that you've seen this at production depth, not just in a diagram.

### Consensus-native election (Raft-style)

The alternative: the replicas themselves run a consensus protocol, and election is built in. In Raft, time is divided into numbered **terms**; a follower that stops hearing heartbeats starts an election with a **randomized timeout** (so candidates rarely collide), increments the term, and asks peers for votes. A candidate needs a **majority**, and each node votes at most once per term — so two leaders can never exist in the same term. The term number acts as a built-in fencing token: messages from an old term are rejected on arrival.

This is the right shape when the leader's job *is* the data — the leader of a Raft group is the write serializer for that group's state. It's covered fully in [Raft in Depth](/courses/system-design-patterns/consensus-and-coordination/raft-in-depth/).

| | External coordinator | Consensus-native |
|---|---|---|
| Who votes | ZooKeeper/etcd ensemble | The replicas themselves |
| App complexity | Low — use a client recipe | High — embed a Raft library |
| Extra infrastructure | Yes (ZK/etcd cluster) | No |
| Failure coupling | Coordinator outage stalls elections for *all* apps | Isolated per group |
| Fencing story | You must build it (epoch/fencing tokens) | Terms give it to you |
| Typical users | Kafka (classic), HDFS HA, K8s controllers, Flink | etcd, Consul, CockroachDB, Kafka KRaft |

### Leases and fencing: making leadership *safe*

Winning an election gives you a *claim* to leadership. It does not give you a guarantee that you're still leader at the moment you act. This is **the deposed-leader problem**, and it's the part interviewers most want to hear. Walk through it:

1. Node A holds a 10-second leadership lease and is about to write a checkpoint to shared storage.
2. A hits a 20-second stop-the-world GC pause (or VM migration, or disk stall).
3. The lease expires. Node B is elected, believes — correctly — that it is the sole leader, and starts writing.
4. A's pause ends. A has no idea time passed; its next instruction is the checkpoint write. **A writes as leader while B is leader.** Data is corrupted even though the election protocol never malfunctioned.

Leases alone cannot fix this, because A cannot reliably check "is my lease still valid?" — the pause can strike *between* the check and the write. The fix is **fencing**: every elected leader receives a **monotonically increasing token** (ZooKeeper's znode czxid, etcd's lease revision, Raft's term number), attaches it to every downstream operation, and every resource being protected **rejects operations carrying a token older than the highest it has seen**. When A's stale write arrives with token 33 after B has written with token 34, the storage layer refuses it. Safety now depends on the resource checking tokens, not on the leader's clock being sane.

The full fencing walkthrough — including what to do when the downstream store can't check tokens — is in the [distributed lock service design](/courses/system-design/infrastructure-problems/design-a-distributed-lock-service/), which is the same problem wearing a different hat: a lock is just a very short-lived leadership.

> **Pitfall:** "We use short leases, so the window is tiny" is not a safety argument — it's a probability argument. GC pauses of 30+ seconds are routinely observed on large JVM heaps, and clock jumps from NTP corrections or VM live-migration can be arbitrarily large. If a stale leader writing even once is unacceptable, you need fencing at the resource, full stop.

### The bully algorithm: the classic baseline (and why it's flawed)

Textbooks start with the **bully algorithm** (Garcia-Molina, 1982): every node has a fixed ID; a node that detects leader failure messages all higher-ID nodes; if none answers within a timeout, it declares itself leader and broadcasts victory; if a higher-ID node answers, it defers and the higher node runs its own election. Highest ID always wins — the "bully."

It's worth knowing because it isolates the core difficulty: the bully algorithm assumes **failure detection is accurate** — that silence within a timeout means death. On a real network, a partition or slow link produces the same silence. Partition the highest-ID node away and it still believes it's leader while the other side elects a new one: **split-brain by design**. With no terms, no quorum, and no fencing, nothing rejects the old leader's writes. Production systems keep the shape (deterministic winner, everyone informed) but replace timeout-based detection with **majority quorum voting** — precisely what Raft and ZAB do.

### Split-brain prevention, summarized

Three mechanisms, usually layered:

1. **Quorum for election** — a leader must gather votes from a majority; two disjoint majorities can't exist, so at most one leader per term/epoch.
2. **Fencing tokens at the resource** — even if an old leader *acts*, its actions are rejected.
3. **STONITH ("shoot the other node in the head")** — classic HA clustering: before promoting a standby, forcibly power off the old primary via an out-of-band controller (IPMI/PDU). Crude, but the honest option when the protected resource (a shared disk, say) cannot check fencing tokens. Its companion is the **quorum witness**: a lightweight third node that breaks ties in two-node HA pairs, since two nodes alone can't form a meaningful majority.

## Variations & Alternatives

**Sharded leadership — many small leaders.** A single global leader is a throughput ceiling and a blast-radius maximizer, so large systems elect *per-shard* leaders. Kafka is the canonical example at two levels: each **partition** has a leader broker (serializing that partition's writes) chosen by the **controller**, which is itself a singleton elected leader (via ZooKeeper historically; via KRaft's Raft quorum since Kafka 3.x). CockroachDB and TiKV run one Raft group per data range — hundreds of thousands of tiny elections' worth of leadership per cluster, each failing over independently. The pattern: keep leadership per unit of data small so failover is cheap and load spreads, and keep the *assignment* of leaderships in one strongly consistent brain.

**Leaderless designs.** Dynamo-style quorum systems (Cassandra, Riak) skip election entirely: any replica accepts writes, and read-repair plus version vectors reconcile divergence. You gain write availability during partitions and lose the total order — application-level conflict resolution becomes your problem. This is the right trade for shopping carts and the wrong one for account balances.

**Static assignment.** Sometimes the honest answer is "don't elect — configure." A fixed primary with manual failover (classic MySQL + orchestrator) trades automated recovery for immunity to flapping; many ops teams prefer a 2-minute paged failover to a 2-second automatic one that fires during network blips.

| Approach | Failover time | Split-brain risk | Complexity | Use when |
|---|---|---|---|---|
| Coordinator lease (ZK/etcd) | Seconds (lease TTL) | Low with fencing | Low | Singleton workers, controllers |
| Consensus-native (Raft) | ~1–2 election timeouts | Designed out (terms) | High | Replicated state itself |
| Bully / timeout-based | Fast | High | Low | Teaching; closed reliable networks |
| STONITH + witness | Tens of seconds | Low (node is *off*) | Medium ops | Legacy HA, un-fenceable resources |
| Leaderless quorums | N/A | N/A (no leader) | Medium | AP workloads, mergeable data |

## Where It Shows Up in Interviews

- **"Your leader crashed — walk me through recovery."** They want the timeline: failure detection (missed heartbeats ≈ 1–3 lease intervals), election (one round if uncontested), catch-up (new leader confirms committed state), and the writes-blocked window in between. Quote real numbers: with a 10s lease and 2s heartbeats, detection alone is up to 10s.
- **Designing a singleton cron/scheduler service** ("run this job exactly once across the fleet"): lease-based election plus idempotent job execution plus fencing on the job-state store. Interviewers deliberately pick this because naive answers double-fire jobs during failover.
- **The fencing follow-up chain.** Any lock- or leader-based design invites "what if the old leader comes back?" Have the GC-pause walkthrough ready; it's the same discussion as in [designing a distributed lock service](/courses/system-design/infrastructure-problems/design-a-distributed-lock-service/).
- **Kafka architecture questions** — explaining controller vs partition leaders shows you understand leadership at two granularities.

> **Deep dive:** Kubernetes' `leaderelection` package is a great artifact to name: renew-deadline < lease-duration (the holder yields before others can claim), jittered retries for herd avoidance, and docs that openly state it does *not* provide fencing — controllers must be idempotent. Knowing what a famous implementation deliberately doesn't guarantee is staff-level signal.

## Trade-offs & Failure Modes

**Lease duration is a failover-vs-stability dial.** Short leases (2–5s) mean fast failover but false elections under GC pauses, CPU throttling, or packet loss — the system "flaps," and each flap is a leadership change with cache warm-up and catch-up costs. Long leases (30–60s) are stable but turn every real crash into a minute of write unavailability. Production defaults cluster around 10–15s lease with renewal every lease/3, plus jitter.

**The paused-leader problem** (walked through above) is the failure mode to volunteer before you're asked: leases bound *when a new leader may start*, but nothing about a lease bounds *when the old leader stops*, because a paused process doesn't know it's paused. Only resource-side fencing or STONITH closes that gap.

**Election storms.** Under partial network degradation, followers repeatedly time out, force elections, win, and get deposed — the cluster spends its time electing rather than serving. Mitigations: randomized/jittered timeouts, **pre-vote** (check that a majority would vote for you before incrementing the term), and sticky leadership (ignore vote requests while a healthy leader is still heard).

**Coordinator as a correlated failure domain.** When one ZooKeeper ensemble arbitrates leadership for fifty services, a ZK outage freezes failover *everywhere at once*. Existing leaders typically keep running (sessions outlive brief ZK unavailability), but nothing can fail over until ZK returns. Size, isolate, and monitor the coordinator like the tier-0 dependency it is.

**Asymmetric partitions.** A node that can receive heartbeats but not send votes (or vice versa) breaks naive protocols; mature implementations layer bidirectional health checks into failure detection.

## Interview Follow-up Questions

**Q: How would you choose the lease TTL for a leader lease?**
A: Bound it below by worst-case observable pauses (GC, VM migration — measure p99.9, often several seconds) times a safety factor, and above by your write-unavailability budget during failover. A common landing zone is 10–15s TTL with renewal at TTL/3; then state that TTL tuning is an availability knob, not a safety mechanism — safety comes from fencing.

**Q: How do you prevent a cron job from executing twice during a leadership change?**
A: Three layers: lease-based election so normally one scheduler runs; a fencing token written with each job-state transition so a stale leader's "job started" update is rejected; and idempotent job design (dedupe on job-run ID) as the final backstop, since exactly-once *triggering* is unachievable — you engineer exactly-once *effect*.

**Q: What happens to leadership during a network partition?**
A: The side with a majority (of the ZK/etcd ensemble or the Raft group) can elect and serve; the minority side's leader loses its lease/heartbeats and must stop accepting writes when the lease lapses. The dangerous interval is between partition onset and lease expiry — a minority-side leader may still serve stale reads or attempt writes, which is why writes must require quorum acknowledgment or hit fencing checks downstream.

**Q: Why does the ZooKeeper recipe watch the predecessor znode instead of the leader's?**
A: To avoid a thundering herd: watching the leader wakes all N candidates on every failure and they stampede the coordinator re-listing and racing. Watching the predecessor wakes exactly one node per failure and yields orderly succession — O(1) notifications instead of O(N).

**Q: Your leader is elected but the old one is mid-way through writing to S3. Fencing tokens aren't checkable by S3 — now what?**
A: Restructure so the token is checkable: write to keys that embed the epoch (`checkpoint/epoch-34/...`) so stale writes land in a dead namespace, route writes through a thin token-validating service, or use conditional writes (compare-and-swap on a manifest) keyed to the epoch. Failing all that, you need STONITH-style exclusion before the new leader starts.

**Q: Is the bully algorithm ever acceptable?**
A: Only where its assumption holds — a small, closed, reliable network where "no reply" really means "dead" (some embedded/HPC clusters). On any real cloud network, timeout-as-failure-detector plus no quorum equals split-brain; that's precisely the gap quorum-vote protocols exist to close.

**Q: Why does Kafka elect leaders per partition instead of one leader for all data?**
A: Throughput and blast radius: a single global leader caps cluster write throughput at one machine and makes every failover a total outage. Per-partition leaders spread write load across all brokers and localize a broker failure to its partitions — while the singleton *controller* keeps the leader-assignment decisions strongly consistent.

## Resources

- [In Search of an Understandable Consensus Algorithm (Raft paper, §5.2)](https://raft.github.io/raft.pdf) — the cleanest published treatment of quorum-based election: terms, randomized timeouts, and why at most one leader per term.
- [How to do distributed locking — Martin Kleppmann](https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html) — the definitive fencing-token walkthrough, including the GC-pause diagram this chapter's deposed-leader example is modeled on.
- [ZooKeeper Recipes: Leader Election](https://zookeeper.apache.org/doc/current/recipes.html#sc_leaderElection) — the primary-source ephemeral-sequential recipe, including the watch-the-predecessor herd avoidance.
- [Kubernetes client-go leaderelection package docs](https://pkg.go.dev/k8s.io/client-go/tools/leaderelection) — a widely deployed real implementation whose docs explicitly disclaim fencing; read it to see what production lease election does and doesn't promise.
- [etcd election API documentation](https://etcd.io/docs/latest/dev-guide/api_concurrency_reference_v3/) — lease-and-revision-based election as a service; compare the revision number to a fencing token.
- [KIP-500: Replace ZooKeeper with a Self-Managed Metadata Quorum](https://cwiki.apache.org/confluence/display/KAFKA/KIP-500%3A+Replace+ZooKeeper+with+a+Self-Managed+Metadata+Quorum) — Kafka's migration from external-coordinator election to consensus-native KRaft, with the reasoning laid out; a case study in choosing between the two models.
- [Designing Data-Intensive Applications, Ch. 8–9 (Kleppmann)](https://dataintensive.net/) — process pauses, unreliable clocks, and why "the leader checks its lease before acting" is not sufficient; the best long-form grounding for this whole chapter.
