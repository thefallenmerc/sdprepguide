---
title: "ZooKeeper & etcd"
description: "Coordination kernels in practice: znodes, watches, and ZAB vs leases, MVCC revisions, and Raft — plus the recipes and operational limits."
order: 4
status: complete
chapterType: pattern
difficulty: intermediate
tags: [zookeeper, etcd, coordination, watches, leases, consul, zab]
companies: [Yahoo, LinkedIn, Kubernetes, HashiCorp, Confluent, Uber]
---

## What & Why

Every distributed system eventually needs a small amount of **strongly consistent, highly available state**: who is the leader, which nodes are alive, who owns shard 42, what is the current config. Getting that right requires consensus — and consensus is famously hard to implement correctly. The industry's answer is the **coordination kernel**: run one small, hardened, consensus-replicated service (3 or 5 nodes), and build everything else — locks, elections, membership, config — as *recipes* on top of its primitives.

The lineage starts with Google's **Chubby** (2006), a Paxos-backed lock service. Yahoo open-sourced **ZooKeeper** (2008) with a deliberate twist: instead of exposing locks directly, expose a filesystem-like API of primitives and let clients compose recipes. **etcd** (2013, CoreOS) rebuilt the same idea on Raft with a flat MVCC keyspace, and became the backbone of Kubernetes. Kafka, HBase, Hadoop, and Solr grew up on ZooKeeper; Kubernetes stores *its entire cluster state* in etcd; HashiCorp's Consul plays the same role with service discovery built in.

The core insight to say in an interview: these systems are **CP under partition** (they sacrifice availability on the minority side), handle **small data** (metadata, not data-plane traffic), and their real product is not storage — it's **ordering, liveness tracking, and change notification**.

## How It Works

### ZooKeeper: znodes, sessions, watches, ZAB

ZooKeeper's data model is a tree of **znodes** — small nodes (default limit 1 MB, in practice keep them under a few KB) that hold both data and children, like a filesystem where files can also be directories. Three flags generate almost all of its power:

- **Ephemeral** znodes are bound to a client **session**; if the session ends (explicit close or missed heartbeats past the session timeout), ZooKeeper deletes them automatically. This is the liveness primitive.
- **Sequential** znodes get a server-assigned, monotonically increasing suffix (`lock-0000000042`). This is the ordering/queueing primitive.
- **Watches** are one-shot triggers: a client reads a znode and asks to be notified once when it changes. Watches fire on change *events*, not with the new data — you must re-read and re-arm, which means notification is a hint, not a delivery.

Every write is stamped with a **zxid** (a global, totally ordered transaction id). Writes are replicated by **ZAB** (ZooKeeper Atomic Broadcast): a leader-based protocol that, like Raft, gets a quorum of followers to acknowledge each proposal before commit, and runs a recovery/sync phase on leader change. Reads are served locally by any replica by default — fast, but possibly stale; `sync()` before a read gives you a linearizable read.

### etcd: flat KV, leases, MVCC revisions, watch streams

etcd drops the tree for a **flat, ordered keyspace** (prefix scans replace directory listings) and replicates every write through **Raft** — the same protocol covered in [Raft in Depth](/courses/system-design-patterns/consensus-and-coordination/raft-in-depth/). Three design choices distinguish it:

- **Leases replace sessions.** A lease is a first-class object with a TTL; you attach any number of keys to it and keep it alive with heartbeats. When the lease expires, all attached keys vanish. Unlike ZK sessions, leases are decoupled from the connection — a client can reconnect to any endpoint and keep renewing.
- **MVCC revisions.** Every write increments a single cluster-wide **revision** counter, and old versions are retained until compaction. Any read can ask "as of revision N," and every response carries the current revision.
- **Watch streams, resumable.** Because history is retained, a watch is a *stream* starting from a revision. If your client disconnects, it resumes from the last revision it saw — no lost events (until compaction), no one-shot re-arm race. This is exactly the mechanism behind Kubernetes' list-then-watch controllers.
- **Mini-transactions.** `Txn(if compare(key.revision == N) then put(...) else get(...))` gives you compare-and-swap on revisions — the building block for locks and elections without server-side recipe code.

### The recipe catalog

**Leader election (ephemeral-sequential / lease + CAS).** Every candidate creates an ephemeral-sequential znode under `/election/`; lowest sequence number is the leader; everyone else watches *only the node immediately before theirs* (herd avoidance — one watcher wakes per departure, not N). In etcd: campaign by creating a key with your lease and taking ownership via a CAS transaction; the key's **create-revision** orders candidates. Covered more broadly in [Leader Election](/courses/system-design-patterns/consensus-and-coordination/leader-election/).

```mermaid
flowchart TB
  subgraph election["/election znode"]
    A["lock-0001 (client A) — LEADER"]
    B["lock-0002 (client B)"]
    C["lock-0003 (client C)"]
  end
  B -- "watches only 0001" --> A
  C -- "watches only 0002" --> B
  A -. "session dies → znode deleted,<br/>only B is notified" .-> B
```

**Distributed lock.** Same structure under `/locks/resource-x`: create ephemeral-sequential, lowest holds the lock, watch your predecessor. etcd ships this as the `lock` API and — critically — returns the key's revision, which doubles as a **fencing token**. The safety caveats (paused holders, expired leases) are the entire subject of [Distributed Locks & Fencing Tokens](/courses/system-design-patterns/consensus-and-coordination/distributed-locks-and-fencing-tokens/).

**Group membership / service registry.** Each instance writes an ephemeral (or leased) key `/services/api/instance-17 → {host, port}`. Consumers list the prefix and watch it. Crash → session/lease expiry → key disappears → watchers converge. This is service discovery's consistent-store flavor.

**Config and feature flags.** Config lives at a known key; clients read once and watch for changes. Push latency is typically tens of milliseconds — this is how Kubernetes components see spec changes "instantly." Keep payloads small; store a pointer (an S3 URL, a version number) if the config is large.

**Barriers and queues.** A barrier is a znode whose existence blocks entry; participants watch for its deletion. Double barriers count children until N have arrived. These recipes exist and get asked about, but in production a message queue is almost always the better tool — say that.

> **Interview tip:** When you drop etcd/ZK into an HLD, immediately scope it: "control plane only — shard assignment, leader election, config. Data-plane requests never touch it." That one sentence defuses the "isn't that a bottleneck/SPOF?" follow-up before it's asked.

## Variations & Alternatives

| | ZooKeeper | etcd | Consul |
|---|---|---|---|
| Consensus | ZAB | Raft | Raft |
| Data model | Hierarchical znode tree | Flat KV, prefix scans | KV + service catalog |
| Liveness primitive | Session + ephemeral znodes | Leases (connection-independent) | Sessions + gossip health checks (Serf) |
| Watches | One-shot, re-arm required, no history | Streaming, resumable from revision | Blocking queries (long-poll on index) |
| Transactions | `multi()` (all-or-nothing ops) | CAS on revisions/values in `Txn` | Check-and-set on ModifyIndex |
| Consistent reads | Only with `sync()` | Linearizable by default (serializable opt-in) | `consistent` mode opt-in |
| Sweet spot | JVM ecosystem legacy (HBase, Solr, Kafka < 3.x) | Kubernetes and cloud-native infra | Service discovery + health checking + multi-DC |
| Client protocol | Custom binary (Jute) | gRPC | HTTP + DNS interface |

**Consul** deserves its own sentence: it bundles the KV store with an agent-based gossip layer (Serf) for health checking, so "is this instance alive" comes from actual health probes rather than a heartbeated session — a better fit when discovery, not coordination, is the primary need.

**Embedding consensus instead of outsourcing it** is the industry's clear trend. Kafka's **KRaft** (KIP-500) removed ZooKeeper entirely, moving metadata into an internal Raft quorum: the metadata *is* a replicated log, brokers replay it, and the failover path no longer spans two distributed systems. The stated motivations are worth memorizing as a case study — see Trade-offs below. CockroachDB, TiKV, and MongoDB likewise embed their consensus.

**Database-as-coordinator** is the pragmatic low end: Postgres advisory locks or a `leases` table with `UPDATE ... WHERE owner IS NULL OR expires < now()` gives small systems election and locking with zero new infrastructure. Below ~10 nodes of coordination need, this is often the right answer — and saying so signals judgment.

## Where It Shows Up in Interviews

- **"Where does cluster metadata live? Who assigns shards to nodes?"** Any design with a control plane — distributed cache, message queue, job scheduler — needs this answer. "A 3–5 node etcd/ZK cluster holds the shard map; a controller elected through it does assignment" is the expected shape.
- **Service discovery and config push.** When you say "services register themselves and config changes propagate in seconds," the interviewer may ask *how* — leased keys plus watches is the mechanism.
- **The bottleneck probe.** "You've made etcd a SPOF." Answer: it's a replicated quorum (availability), it sees only control-plane traffic (throughput), and clients cache the state they've watched, so a coordination outage degrades reconfiguration, not serving.
- **Justifying the choice.** ZK vs etcd vs Consul vs "just Postgres" — interviewers at staff level care less about which you pick and more about whether you can defend it with the table above.

> **Pitfall:** Proposing to put per-request data (session state, counters, queue payloads) in ZooKeeper or etcd. Both top out around 10–50K writes/sec *cluster-wide* — one Raft/ZAB group, every write through the leader with an fsync. The moment your design's write volume scales with user traffic, you've disqualified it.

## Trade-offs & Failure Modes

**Write throughput has a hard ceiling.** All writes serialize through one leader and one replicated log; adding nodes adds read capacity and failure tolerance but *reduces* write throughput (more acks to wait for). This is why 3 or 5 nodes — never 9 — and why the data must stay small and slow-changing.

**Session/lease expiry vs reality.** The classic pathology: a JVM client takes a 40-second GC pause with a 30-second session timeout. ZooKeeper declares it dead, deletes its ephemeral znodes, another node becomes leader — and then the original process *resumes, still believing it's the leader*. The coordination service was never wrong; the client's local knowledge went stale. Every consumer of ephemeral state needs to handle `SESSION_EXPIRED` as "stop everything, you own nothing," and every protected resource downstream needs fencing tokens — the deep dive is in the [locks chapter](/courses/system-design-patterns/consensus-and-coordination/distributed-locks-and-fencing-tokens/).

**Watch pathologies.** ZK watches are one-shot: between a watch firing and the client re-reading and re-arming, changes can be missed (you see the latest state, not every transition). Herd effect: 5,000 clients watching one hot znode means 5,000 notifications and 5,000 re-reads per change — that's why recipes watch predecessors, not the lock node. etcd's streaming watches fix the re-arm race but move the cost: every watcher on a hot prefix receives every event, so watch fan-out multiplies outbound bandwidth on the serving nodes — Kubernetes at scale mitigates this with the apiserver acting as a watch cache in front of etcd.

**etcd compaction and the db-size trap.** MVCC retains every revision until compacted. Forget to enable auto-compaction and the backend grows until it hits the quota (default 2 GB), at which point etcd raises a cluster-wide **alarm and goes read-only** — a famous way to brick a Kubernetes control plane. Compact, then defragment (compaction frees pages; defrag returns them to the OS).

**The Kafka–ZooKeeper divorce as a systems lesson.** KIP-500's reasons for removing ZK generalize: (1) *two* distributed systems to operate, secure, and monitor doubles operational surface; (2) metadata lived in two places — ZK and the Kafka controller's memory — and could disagree; (3) controller failover required reloading all metadata from ZK, taking O(partitions) time, capping clusters at low hundreds of thousands of partitions. KRaft made metadata an ordered internal log that brokers tail continuously, so failover is near-instant and the partition ceiling rose by an order of magnitude. The lesson: outsourced coordination is the right *first* architecture, and mature infrastructure sometimes graduates to embedded consensus.

> **Deep dive:** ZooKeeper's ordering guarantee is stronger than "linearizable writes": it guarantees **A-linearizability with FIFO client order** — all of a client's operations execute in the order issued, and watch events are delivered before the client sees any later state. This is what makes the recipes safe: when your watch on `lock-0041` fires, you *cannot* have already observed a world where `lock-0042` acted on the lock. When comparing to home-grown coordination over Redis, this ordering property is precisely what's missing.

## Interview Follow-up Questions

**Q: ZooKeeper or etcd for a new system — how do you choose?**
A: Default to etcd for anything cloud-native: resumable watches, connection-independent leases, gRPC, linearizable reads by default, and operational familiarity from Kubernetes. Choose ZooKeeper when the ecosystem demands it (HBase, Solr, legacy Kafka) — its recipes are battle-tested but its one-shot watches and session model push more correctness burden onto client code.

**Q: What exactly happens when a ZooKeeper client's session expires mid-operation?**
A: The quorum deletes all its ephemeral znodes and delivers `SESSION_EXPIRED`; watchers see the deletions. The dangerous part is the gap: the client may keep executing for seconds believing it holds leadership. Correct clients treat expiry as a poison pill — halt privileged work immediately — and downstream resources verify fencing tokens because the halt can't be guaranteed timely.

**Q: Why did Kafka move off ZooKeeper?**
A: Operational cost of running two distributed systems, dual-source-of-truth bugs between ZK state and controller memory, and controller failover that scaled with partition count because all metadata had to be re-read from ZK. KRaft makes metadata a self-hosted Raft log that brokers replay incrementally — failover becomes cheap and the metadata ceiling rises ~10x.

**Q: 10,000 services watch one etcd config key. What breaks and how do you fix it?**
A: Every update fans out to 10,000 watch streams — outbound bandwidth and event serialization on the etcd nodes become the bottleneck, and a reconnect storm after a network blip can compound it. Fix with a watch-cache tier (a few proxies watch etcd and re-serve thousands of clients — the Kubernetes apiserver pattern), or store a version pointer in etcd and serve the payload from a CDN/object store.

**Q: Why not add more etcd nodes to scale writes?**
A: Every write still passes through the single Raft leader and needs a majority ack with an fsync — more nodes means a larger majority, so write latency gets *worse*. You scale a coordination service by putting less through it, not by growing it; 5 nodes is the practical maximum.

**Q: Can you rely on a ZK watch to see every change to a key?**
A: No. Watches are one-shot; between the event and re-registering, intermediate updates are invisible — you're guaranteed to see the latest state, not the full history. If you need every transition, that's a log (Kafka) or etcd watch streams pre-compaction, not ZK watches.

**Q: How would you coordinate 5 workers without ZooKeeper or etcd?**
A: Use the strongly consistent store already in the stack: a Postgres leases table (`UPDATE leases SET owner=$me, expires=now()+'30s' WHERE name='job' AND (owner IS NULL OR expires < now())`) or advisory locks gives election and mutual exclusion with zero new infrastructure. At that scale, a dedicated coordination cluster is more operational risk than it removes.

## Resources

- [ZooKeeper: Wait-free coordination for Internet-scale systems (USENIX ATC 2010)](https://www.usenix.org/legacy/event/atc10/tech/full_papers/Hunt.pdf) — the original paper; short, readable, and the clearest statement of the "primitives, not locks" design philosophy and the ordering guarantees.
- [The Chubby lock service for loosely-coupled distributed systems (OSDI 2006)](https://research.google/pubs/the-chubby-lock-service-for-loosely-coupled-distributed-systems/) — the ancestor of both systems; the "lessons learned" sections on client misuse and coarse vs fine locks are pure interview material.
- [etcd v3 API docs — leases, watches, transactions](https://etcd.io/docs/latest/learning/api/) — the authoritative reference for revisions, lease semantics, and Txn compare-and-swap; read this before claiming etcd behavior in an interview.
- [KIP-500: Replace ZooKeeper with a Self-Managed Metadata Quorum](https://cwiki.apache.org/confluence/display/KAFKA/KIP-500%3A+Replace+ZooKeeper+with+a+Self-Managed+Metadata+Quorum) — the design doc for Kafka's ZK removal; the motivation section is the best real-world critique of external coordination ever written.
- [ZooKeeper Recipes and Solutions (official docs)](https://zookeeper.apache.org/doc/current/recipes.html) — locks, elections, barriers, queues with the herd-avoidance details spelled out; the canonical source for recipe mechanics.
- [etcd: Maintenance — compaction, defragmentation, and space quota](https://etcd.io/docs/latest/op-guide/maintenance/) — the operational chapter behind the "etcd went read-only" war story; skim it to speak credibly about running etcd.
- [Kubernetes API server watch cache design](https://kubernetes.io/docs/reference/using-api/api-concepts/#efficient-detection-of-changes) — how the largest etcd deployment in the world handles watch fan-out: resourceVersion semantics and list-then-watch, straight from the source.
