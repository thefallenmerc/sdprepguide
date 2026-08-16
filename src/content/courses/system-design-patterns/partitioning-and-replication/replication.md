---
title: "Replication: Leader-Follower, Multi-Leader, Leaderless"
description: "The three replication topologies, sync vs async vs semi-sync durability, replication-lag anomalies and their fixes, log formats, and how failover loses data."
order: 3
status: complete
chapterType: pattern
difficulty: intermediate
tags: [replication, leader-follower, multi-leader, leaderless, replication-lag, failover, split-brain]
companies: [Amazon, Google, GitHub, PostgreSQL, Stripe, Uber]
---

## What & Why

Replication keeps copies of the same data on multiple machines. You do it for four distinct reasons, and being explicit about *which one* drives your design is a senior signal:

1. **Durability** — a disk dies; the data survives elsewhere.
2. **Availability** — a node dies; another copy keeps serving.
3. **Read scaling** — many replicas serve a read-heavy load one node couldn't.
4. **Latency** — a copy near the user (cross-region) cuts round trips.

The hard part is not copying bytes — it's that **writes keep happening while you copy**. Every replication design is an answer to "who may accept writes, and how do the copies converge?" There are exactly three answers:

- **Single-leader (leader-follower):** one node accepts writes; followers replay its log. PostgreSQL, MySQL, MongoDB replica sets, Redis, Kafka partitions.
- **Multi-leader:** several nodes accept writes (typically one per region) and replicate to each other; conflicts are possible and must be resolved. CouchDB, cross-region MySQL/Postgres setups, calendar/notes apps with offline clients.
- **Leaderless:** any replica accepts writes; clients (or a coordinator) write to and read from several replicas at once, and quorum overlap plus repair yields convergence. Dynamo, Cassandra, Riak, ScyllaDB.

```mermaid
flowchart TB
  subgraph SL ["Single-leader"]
    W1[Writes] --> L1[Leader] --> F1[Follower]
    L1 --> F2[Follower]
  end
  subgraph ML ["Multi-leader"]
    W2[Region A writes] --> LA[Leader A]
    W3[Region B writes] --> LB[Leader B]
    LA <-->|async, conflicts possible| LB
  end
  subgraph LL ["Leaderless"]
    W4[Client] -->|write W=2| N1[(Replica)]
    W4 --> N2[(Replica)]
    W4 -.->|failed/slow| N3[(Replica)]
  end
```

Orthogonal to topology is the **synchrony knob** — does the leader wait for replicas before acknowledging? — which trades durability against latency and availability in every topology.

## How It Works

### Leader-follower

The leader appends every write to a **replication log**; followers stream and replay it, staying (approximately) in sync. Reads can go to the leader (fresh) or followers (scalable, possibly stale).

**Sync vs async vs semi-sync:**

| Mode | Leader acks after | Durability | Latency | Availability risk |
|---|---|---|---|---|
| Synchronous | Follower(s) confirm | No acked write lost on failover | +1 RTT per write, stalls on slow follower | A dead sync follower blocks all writes |
| Asynchronous | Local commit only | Acked writes can vanish on failover | Lowest | None from followers; data-loss risk instead |
| Semi-sync | ≥1 of K followers confirm | ≥1 surviving copy of every ack'd write | +1 RTT to the *fastest* follower | Degrades to async if all followers lag (MySQL's rpl_semi_sync timeout) |

Fully synchronous to *all* followers is rarely used — one slow node stalls the world. The practical spectrum runs from async (MySQL default, Postgres default) through semi-sync (wait for one) to quorum-commit consensus logs (wait for a majority — Raft, covered in [Raft in depth](/courses/system-design-patterns/consensus-and-coordination/raft-in-depth/)).

**Replication log formats** — what actually ships:

| Format | What ships | Pros | Cons | Examples |
|---|---|---|---|---|
| Statement-based | The SQL text | Compact | Breaks on nondeterminism: `NOW()`, `RAND()`, auto-increment ordering, triggers | Old MySQL binlog (statement mode) |
| WAL / physical shipping | Block-level write-ahead-log records | Byte-exact replicas; already exists for crash recovery | Coupled to storage format and version — can't replicate across major versions or engines | Postgres streaming replication, Oracle |
| Logical / row-based | Row images: "in table T, row with PK=k became X" | Version-independent, engine-independent, feeds [CDC](/courses/system-design-patterns/messaging-and-eda/change-data-capture/) | Verbose for statements touching many rows | MySQL row-based binlog, Postgres logical decoding, MongoDB oplog |

(The WAL itself — why it exists and how it doubles as the replication stream — is covered in [write-ahead log](/courses/system-design-patterns/storage-engines/write-ahead-log/).)

**Replication lag and its pathologies.** With async replication, followers trail the leader — usually by milliseconds, but seconds-to-minutes under load spikes, long transactions, or follower I/O stalls. Lag turns "read from any replica" into a consistency minefield:

- **Read-your-writes violation:** user updates their profile (leader), refreshes (stale follower), and their edit has vanished. Fixes: route a user's reads to the leader for a short window after they write; or return the commit's log position (LSN/GTID) with the write ack and have replicas serve the read only once they've replayed past it (MySQL `WAIT_FOR_EXECUTED_GTID_SET`, Postgres LSN checks); or pin own-profile reads to the leader.
- **Monotonic-reads violation:** two successive reads hit replicas with different lag — the second shows an *older* state than the first. Fix: session stickiness (hash each user to one replica), or track the max LSN seen per session and never accept older.
- **Causal violations across keys:** an answer replicates before its question. Requires causal tracking or prefix-consistent reads — see [consistency models](/courses/system-design-patterns/distributed-fundamentals/consistency-models/).

> **Interview tip:** The moment you say "add read replicas" in any design, volunteer the lag problem and one concrete fix (LSN-tracking or leader-pinned reads-after-write). Interviewers deliberately wait to see if you raise it yourself.

**Failover choreography** (the "leader dies" answer, step by step): (1) detect failure — no heartbeat for T seconds (too small T → false failovers during GC pauses or network blips; see [failure detection](/courses/system-design-patterns/distributed-fundamentals/failure-detection/)); (2) choose the new leader — the follower with the most complete log, via [leader election](/courses/system-design-patterns/consensus-and-coordination/leader-election/) or an orchestrator (orchestrator/Patroni); (3) fence the old leader so it cannot return believing it still leads — kill it, revoke its VIP, or use [fencing tokens](/courses/system-design-patterns/consensus-and-coordination/distributed-locks-and-fencing-tokens/); (4) repoint clients/proxies; (5) reconcile the old leader's unreplicated writes when it comes back — typically by discarding them.

### Multi-leader

Each of several leaders accepts local writes and asynchronously exchanges change streams with the others (all-to-all is the standard topology; star and circular add fragility — one dead hop halts propagation). Use cases: **multi-region write locality** (a local leader saves 100–300 ms cross-region RTT per write), **warm writable standbys**, and **offline-capable clients** (every device is a "leader" for its local copy — CouchDB's model, and effectively what collaborative editors do).

The unavoidable cost: **write conflicts** — two leaders accept conflicting writes to the same key before either sees the other's. Detection is easy (version vectors); *resolution* is policy: last-writer-wins (drops one write silently — fine for a like counter, catastrophic for a bank balance), per-field merge, application merge hooks, or [CRDTs](/courses/system-design-patterns/partitioning-and-replication/conflict-resolution-and-crdts/) that make merges commutative by construction. The senior take: multi-leader is worth it only when write-locality or offline operation is a hard requirement — conflicts must be *designed for*, not hoped away.

### Leaderless (Dynamo-style)

No distinguished leader: a client (or any coordinating node) sends each write to all N replicas for the key (placed via [consistent hashing](/courses/system-design-patterns/partitioning-and-replication/consistent-hashing/)) and considers it committed after **W** acks; reads query **R** replicas and take the newest version. With **R + W > N**, read and write sets overlap, so a read sees at least one up-to-date copy — the quorum condition, treated fully in [quorum reads and writes](/courses/system-design-patterns/partitioning-and-replication/quorum-reads-and-writes/).

Because there's no leader to serialize writes or replay logs to laggards, convergence relies on repair machinery: **read repair** (fix stale replicas noticed during reads), **hinted handoff** (a stand-in node holds writes for a down replica and delivers them later — a *sloppy quorum* that boosts write availability at the cost of weakening the overlap guarantee), and background **anti-entropy** with Merkle trees. These are the next chapters: [hinted handoff and read repair](/courses/system-design-patterns/partitioning-and-replication/hinted-handoff-and-read-repair/), [anti-entropy and Merkle trees](/courses/system-design-patterns/partitioning-and-replication/anti-entropy-and-merkle-trees/). The payoff: no failover event at all — losing a node just shrinks the ack pool — which is why Dynamo chose it for always-writable shopping carts.

### The three topologies compared

| | Single-leader | Multi-leader | Leaderless |
|---|---|---|---|
| Write path | All writes through one node | Local leader per region/client | Any W of N replicas |
| Write conflicts | None (serialized) | Yes — must resolve | Yes — versioned, reconciled on read |
| Consistency ceiling | Linearizable reads possible (read leader / sync) | Eventual + conflict resolution | Tunable via R/W quorums; not strictly linearizable in practice |
| Leader failure | Failover event (seconds; riskiest moment) | Other leaders continue | No event — degraded quorum |
| Cross-region write latency | 1 region is remote for everyone else | Local everywhere | Depends on quorum placement |
| Ops complexity | Lowest, best understood | Highest (conflict policy + topology) | Moderate (repair machinery) |
| Canonical systems | Postgres, MySQL, MongoDB, Kafka, Redis | CouchDB, cross-region RDBMS, offline apps | Dynamo, Cassandra, Riak |

## Variations & Alternatives

- **Chain replication:** writes enter at the head, propagate to the tail, acks come from the tail; tail reads are strongly consistent. **CRAQ** lets *every* node serve reads (clean versions locally; dirty ones check the tail) — strong consistency with read scaling. Used in Azure Storage's stream layer; a great "beyond the big three" card.
- **Consensus-replicated logs:** Raft/Paxos groups are single-leader replication with election and majority-commit built in — the modern convergence of replication and consensus (etcd, CockroachDB ranges, Spanner Paxos groups). Details in [Raft in depth](/courses/system-design-patterns/consensus-and-coordination/raft-in-depth/).
- **Shared-storage separation (Aurora):** compute replicas share a distributed storage layer doing 4-of-6 quorum writes across 3 AZs; replicas replay only cache invalidations, so lag is ~10–20 ms and failover copies no data. Replication can move *below* the database.
- **Kafka ISR replication:** the leader acks (`acks=all`) once the in-sync replica set has the record; leaders are elected only from the ISR (unless `unclean.leader.election` trades durability for availability). A clean, well-documented instance of semi-sync + fencing.

## Where It Shows Up in Interviews

- **Every read-heavy HLD:** "add read replicas" → immediate follow-up on lag and read-your-writes. Have the LSN-tracking fix ready.
- **"What happens when the leader dies?"** — interviewers want the failover timeline (detect → elect → fence → repoint → reconcile) with the dangers named at each step, not "we promote a replica."
- **Multi-region designs:** active-passive (single leader in one region, DR standby — simple, but remote-region write latency and a scary failover runbook) vs active-active (multi-leader or leaderless — local writes, but conflicts). Payments and inventory → single-leader/consensus; social and carts → conflict-tolerant. See [disaster recovery](/courses/system-design-patterns/resilience-and-reliability/disaster-recovery/).
- **[Design a distributed key-value store](/courses/system-design/foundational-problems/design-a-distributed-key-value-store/):** replication is the second pillar after partitioning — you'll choose leaderless-with-quorums (Dynamo) or leader-per-shard (Bigtable-style) and must defend the choice.
- **Durability interrogations:** "is an acked write ever lost?" — the sync/semi-sync/async table above *is* the answer.

## Trade-offs & Failure Modes

- **Async failover loses acked writes.** The promoted follower is missing the old leader's last commits; discarding them makes confirmed user actions vanish, and if downstream systems already consumed them you get cross-system inconsistency. GitHub, October 2018: a 43-second partition triggered promotion of a lagging cross-country replica, both sides accepted divergent writes, and reconciliation took over 24 hours of degraded service.
- **Split brain.** Two nodes believe they're leader — a partitioned old leader keeps accepting writes while a new one is promoted. Prevention: quorum-based election (the minority side self-demotes), STONITH, and fencing tokens on downstream resources. A failover design without an explicit fencing story is broken.
- **Failover-timeout dilemma.** Aggressive detection causes false failovers during GC pauses and packet loss — and unnecessary failovers are how you *cause* the data loss above. Conservative timeouts mean longer outages. Production systems use multi-signal detection and human-confirmed failover for critical tiers.
- **Semi-sync silently degrading.** MySQL semi-sync falls back to async when followers time out — precisely when you most need the guarantee. Monitor the degradation flag, not just the setting.
- **Lag amplification loops.** A lagging replica gets pulled from the LB → survivors take more read QPS → lag spreads. Pair replica health checks with [load shedding](/courses/system-design-patterns/load-balancing-and-traffic/backpressure-and-load-shedding/) rather than naive eviction.
- **Multi-leader LWW data loss.** Last-writer-wins silently drops concurrent writes — and clock skew means "last" may be *earlier* in real time (see [time, clocks, and ordering](/courses/system-design-patterns/distributed-fundamentals/time-clocks-and-ordering/)). Cassandra's LWW-by-timestamp is the classic footgun.
- **Statement-based replication drift.** Nondeterministic statements silently diverge replicas — discovered only when failover promotes the divergent copy. Row-based formats plus checksum audits (pt-table-checksum) are the defense.

> **Pitfall:** "Synchronous replication" to *one* designated follower is not the same as majority quorum commit. If that one sync follower is itself behind a partition with the leader, you can still lose both copies' availability at once. Majority-commit (Raft-style) is the only mode that survives any single-node loss without either blocking or losing data.

## Interview Follow-up Questions

**1. Walk me through leader failover without losing acknowledged writes.**
Don't ack writes until they're on a majority (or at least one guaranteed-promotable follower): semi-sync or Raft-style quorum commit. On failure: detect via heartbeat timeout, elect the follower with the most complete log (compare GTID/LSN), fence the old leader (revoke VIP/credentials, require fencing tokens downstream), then repoint clients. With majority-commit, every acked write exists on the elected majority member by construction.

**2. Your API writes then immediately reads, and users see stale data. Fixes, cheapest to strongest?**
(a) Pin reads to the leader for N seconds after a user's write — trivial, leader-load cost; (b) return the commit LSN/GTID in the write response and have replica reads wait until the replica has replayed past it — precise, standard in MySQL/Postgres tooling; (c) sticky-route each session to one replica for monotonic reads; (d) make those specific reads leader-only. Choose per-endpoint, not globally.

**3. When would you actually choose multi-leader?**
When each region must accept writes locally (a write-latency SLO rules out one global leader) or clients operate offline — and the data model tolerates merges (documents, presence, carts). Pair it with version vectors for detection and CRDTs or app-level merges for resolution — never bare LWW for data users care about. For conflict-intolerant workloads (money, inventory), use single-leader per shard with regional shard placement instead.

**4. Statement-based vs WAL shipping vs logical replication — when does each win?**
WAL/physical: same-version, byte-identical replicas for HA — cheapest and exact, but version-locked. Logical/row-based: cross-version upgrades, replicating a subset of tables, feeding CDC/search/caches — the flexible default. Statement-based: essentially obsolete due to nondeterminism (`NOW()`, `RAND()`, concurrent auto-increments); name it only to explain why row-based replaced it.

**5. What exactly is split brain and how do you prevent it?**
Two nodes simultaneously acting as leader after a partition — both accept writes, histories diverge. Prevention: leadership requires a majority lease (minority partition self-demotes when it can't renew), fence the old leader before promotion (STONITH, VIP revocation), and have downstream systems reject stale leaders via monotonically increasing fencing tokens/epochs — Kafka's controller epoch and ZooKeeper's zxid are production examples.

**6. How is leaderless replication's failure handling fundamentally different?**
There is no failover event. A dead replica just means writes collect W acks from the remaining pool (optionally via hinted handoff to a stand-in), and reads still overlap a fresh copy while R + W > N. The cost moves from "risky failover moments" to "continuous repair machinery" — read repair, hinted handoff, Merkle-tree anti-entropy — and to weaker guarantees under sloppy quorums.

**7. Kafka's `acks=all` with `min.insync.replicas=2` — what guarantee is that, in this chapter's terms?**
Semi-sync quorum-style commit: the leader acks only when every current in-sync replica (at least 2 of 3) has the record, and leaders are elected only from the ISR, so an acked record survives any single-broker loss. Setting `unclean.leader.election.enable=true` deliberately trades that durability back for availability — the async-promotion data-loss scenario, made configurable.

**8. Why does Aurora claim ~10–20 ms replica lag when Postgres replicas can lag by seconds?**
Aurora replicas don't replay a full WAL against their own storage — all compute nodes share one distributed storage layer (log records quorum-written 4-of-6 across three AZs), and replicas apply only in-memory cache invalidations. Replication of the data itself happens below the database, so replica lag reduces to cache-freshness propagation and failover needs no data copy.

## Resources

- **[Designing Data-Intensive Applications, ch. 5 (Replication)](https://dataintensive.net/)** — Kleppmann's chapter is the definitive treatment of the three topologies and lag anomalies; this chapter is a compressed, interview-oriented version of it.
- **[GitHub: October 21 post-incident analysis (2018)](https://github.blog/2018-10-30-oct21-post-incident-analysis/)** — the canonical real-world async-failover/split-brain incident: 43 seconds of partition, 24+ hours of reconciliation. Read the timeline closely.
- **[PostgreSQL docs: Warm Standby / Streaming Replication](https://www.postgresql.org/docs/current/warm-standby.html)** — how WAL shipping, `synchronous_commit` levels, and replication slots actually work in the system you'll most likely be asked about.
- **[Amazon Aurora: Design Considerations (SIGMOD 2017)](https://web.stanford.edu/class/cs245/readings/aurora.pdf)** — "the log is the database": 4-of-6 quorum storage and why replicas barely lag; excellent for a differentiated interview answer.
- **[Chain Replication for Supporting High Throughput and Availability (van Renesse & Schneider, OSDI 2004)](https://www.cs.cornell.edu/home/rvr/papers/OSDI04.pdf)** — short, readable paper behind the chain/CRAQ alternative.
- **[Dynamo: Amazon's Highly Available Key-value Store (2007)](https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf)** — sections 4.4–4.7 cover leaderless writes, sloppy quorums, and hinted handoff from the source.
- **[MySQL docs: Semisynchronous Replication](https://dev.mysql.com/doc/refman/8.0/en/replication-semisync.html)** — read for the degradation-to-async timeout behavior, the subtlety most candidates miss.
- **[Uber Engineering: Postgres to MySQL migration](https://www.uber.com/blog/postgres-to-mysql-migration/)** — a strong engineering-blog discussion of physical vs logical replication trade-offs driving a real architecture decision.
