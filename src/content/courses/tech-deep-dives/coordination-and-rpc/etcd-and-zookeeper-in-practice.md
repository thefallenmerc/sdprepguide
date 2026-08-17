---
title: "etcd & ZooKeeper in Practice"
description: "Raft and ZAB consensus applied: leases, watches, ephemeral znodes, and the recipe catalog for leader election, locks, service discovery, and config."
order: 1
status: complete
chapterType: concept
difficulty: advanced
tags: [etcd, zookeeper, raft, zab, coordination]
companies: [Google, Kubernetes, Confluent, Cloudflare, Datadog]
---

## What & Why

Almost every distributed-systems interview eventually reaches a question that sounds operational but is really about coordination: "How do you make sure exactly one worker runs the nightly job?", "How do services find each other?", "How does a config change reach every replica without a redeploy?". The honest answer to all of them is: you delegate the hard part to a **coordination store** — etcd or ZooKeeper — and build a small recipe on top of its primitives.

A coordination store is not a database. It is **consensus made usable**: a small, strongly-consistent key-value store that every node in a cluster agrees on, exposed through primitives (leases, ephemeral nodes, watches) that let you build leader election, distributed locks, service registries, and dynamic config. Kubernetes stores its entire cluster state in etcd. Kafka ran on ZooKeeper for a decade; HBase, Solr, and ClickHouse (historically) all lean on it. Understanding these two systems is understanding the load-bearing wall behind most modern infrastructure.

> **Interview tip:** When an interviewer asks "how do you elect a leader?", the strong answer names the store, names the primitive (etcd lease or ZooKeeper ephemeral node), and names the failure mode (session expiry during a GC pause). Three sentences, and you sound like you have operated one of these.

## How It Works

### Consensus underneath: Raft vs ZAB

Both systems replicate a log across a cluster of typically 3 or 5 nodes and require a **majority quorum** to commit a write. A 5-node cluster tolerates 2 failures; a 3-node cluster tolerates 1. Writes go through a single leader; reads can be served locally (with a staleness caveat) or linearized through the leader.

| | etcd | ZooKeeper |
|---|---|---|
| Consensus | Raft | ZAB (ZooKeeper Atomic Broadcast) |
| Data model | Flat MVCC key-value with a global revision | Hierarchical znode tree (like a filesystem) |
| Change notification | Watch on a key or prefix, from a revision | One-shot watch on a znode |
| Liveness primitive | Lease with TTL, keys attach to a lease | Ephemeral znode tied to a session |
| API | gRPC | Custom binary (Jute) |
| Wire cursor | `revision` (monotonic int64) | `zxid` (transaction id) |

The [Raft deep dive](/courses/system-design-patterns/consensus-and-coordination/raft-in-depth/) covers leader election, log replication, and majority commit in detail; ZAB is close cousin — leader-based, majority-committed, with a recovery phase that syncs followers to the leader's history. For interviews, the working-knowledge summary is enough: **writes need the leader and a majority, so write throughput is bounded by a consensus round-trip and a disk fsync per commit.**

### The primitive toolkit

Everything you build reduces to a handful of primitives:

- **etcd lease**: a keep-alive'd TTL object. Keys attached to the lease vanish automatically when the lease expires (client stops sending keepalives). This is the ephemeral-ness primitive.
- **etcd compare-and-swap** (`Txn` with a compare on `createRevision` or `value`): atomic conditional writes — the foundation of "acquire only if free".
- **etcd watch**: stream every change to a key or key-prefix *from a given revision*, so a reconnecting client never misses an event (no gap between read and watch).
- **ZooKeeper ephemeral znode**: a node that exists only while the creating session is alive. Session death removes it.
- **ZooKeeper sequential znode**: the server appends a monotonic counter to the name (`lock-0000000042`). Combined with ephemeral, this is the lock primitive.
- **ZooKeeper watch**: a one-shot callback on a znode change — you must re-arm it after each fire.

### Recipes built from primitives

```mermaid
flowchart TD
  subgraph Primitives
    L[etcd lease / ZK ephemeral]
    S[ZK sequential node]
    C[etcd CAS / Txn]
    W[watch]
  end
  L --> LE[Leader election]
  C --> LE
  S --> DL[Distributed lock]
  L --> DL
  L --> SR[Service registry]
  W --> SR
  W --> CFG[Config / feature flags]
  L --> MB[Membership]
```

**Leader election.** Every candidate tries to create the same key, attached to a lease (etcd) or as an ephemeral node (ZK). Exactly one wins the CAS; it holds leadership as long as it keeps the lease alive. When it dies, the lease expires, the key disappears, and the watchers race for the now-empty key. etcd ships this as the `election` API in its concurrency package. See [leader election](/courses/system-design-patterns/consensus-and-coordination/leader-election/) for the full pattern.

**Distributed lock — and why sequential nodes matter.** The naive lock is "everyone tries to create `/lock`; the winner holds it; everyone else watches `/lock` for deletion." This works but creates a **herd**: when the lock releases, *all N waiters* wake up, all try to acquire, N-1 fail and re-watch. With sequential nodes, each waiter creates `/lock/req-<seq>` and only watches the *one node immediately ahead of it in line*. Release wakes exactly one waiter. This turns an O(N) thundering herd into an O(1) handoff. etcd's lock recipe achieves the same fairness by ordering waiters on `createRevision`.

> **Deep dive:** The lock these systems give you is a *lease*, not a mutex. A holder can be paused (GC, VM freeze) past its TTL; the store hands the lock to someone else while the first holder still believes it holds it. Both can now write. The fix is not a better lock — it is a **fencing token**: a monotonically increasing number the store hands out with the lock, which the protected resource checks and rejects if stale. This is covered in [distributed locks and fencing tokens](/courses/system-design-patterns/consensus-and-coordination/distributed-locks-and-fencing-tokens/). etcd's `createRevision` and ZooKeeper's `zxid`/sequence number are natural fencing tokens.

**Service registry.** Each instance registers itself under a prefix (`/services/payments/<instance-id>`) with a lease. As long as it heartbeats, it stays discoverable; if it crashes, the lease lapses and it disappears within one TTL. Clients watch the prefix to keep a live list. This is exactly the coordination-store approach to [service discovery](/courses/system-design-patterns/load-balancing-and-traffic/service-discovery/).

**Config and feature flags.** Store config under a key; consumers watch it from the current revision and reload on change — no redeploy, no polling. The revision cursor guarantees you can reconnect and replay from exactly where you left off.

**Membership.** A group of workers each register an ephemeral/leased node under `/members/`; the set of live nodes *is* the membership, and watches notify everyone of joins and leaves — the substrate for rebalancing partitions or shards.

### Session semantics — the source of most incidents

A session (ZK) or lease (etcd) is kept alive by heartbeats. Miss enough heartbeats and the server declares you dead: ephemeral nodes vanish, leadership transfers. The danger is a **false positive** — a healthy process that simply stalled. A long JVM GC pause, a `STOP`ped VM, or a saturated network can make a perfectly alive leader miss its heartbeats. The store, correctly, ejects it — but the process wakes up seconds later still believing it is the leader. That gap is where split-brain damage happens, and why fencing tokens are non-negotiable for anything that writes.

## Variations & Alternatives

- **Consul** (HashiCorp): Raft under the hood like etcd, but *discovery-first* — health checks and DNS/HTTP service catalog are the headline feature, with a KV store alongside. Choose it when service discovery with rich health checking is the primary need.
- **The "embed the consensus" trend.** Kafka's **KRaft** mode replaced ZooKeeper with an internal Raft quorum controller (GA in Kafka 3.3, ZooKeeper removed in 4.0). ClickHouse Keeper reimplements the ZooKeeper API on Raft. The industry is collapsing the external-coordinator dependency into the product itself.
- **etcd vs ZooKeeper as a default.** New systems overwhelmingly pick etcd: gRPC API, a cleaner watch model with the revision cursor (no missed-event gap), and the Kubernetes gravity well. ZooKeeper remains where it is already embedded. The pattern-level comparison of the two — data models, guarantees, and when each fits — lives in [ZooKeeper and etcd](/courses/system-design-patterns/consensus-and-coordination/zookeeper-and-etcd/).
- **When you need none of this.** A single Redis `SET key val NX PX 30000` or a Postgres advisory lock is honestly enough for a best-effort lock inside one region with one datastore — *if* you accept that Redis lock loss on failover is possible and you do not need strict correctness. Do not stand up a 5-node etcd cluster to serialize a cron job that can tolerate an occasional double-run.

## Where It Shows Up in Interviews

- **"How do you ensure exactly one worker runs the cron / owns the partition?"** → leader election recipe, lease/ephemeral primitive, fencing for correctness.
- **"How do services discover each other?"** → registry-with-lease recipe, watch the prefix, TTL controls staleness.
- **"How does Kubernetes store cluster state, and what happens when etcd is unhealthy?"** → etcd is the single source of truth; the API server is a client. Slow etcd (disk latency, quorum loss) means the control plane can't write — no new pods scheduled, no status updates — though running pods keep running.
- **"Push config to 500 servers without a redeploy."** → watch a key/prefix from a revision.

## Trade-offs & Failure Modes

| Concern | Reality | Mitigation |
|---|---|---|
| Write throughput | Bounded by consensus round-trip + fsync; low thousands of writes/sec, not a data plane | Keep coordination data tiny and low-churn; never put hot application state in it |
| Watch fan-out | A key many clients watch causes a notification storm on every change | Shard watches; coarsen change granularity; back off on reconnect |
| Session false positives | GC / VM pause ejects a healthy leader → split brain | Fencing tokens; tune TTL above worst-case pause; separate GC-sensitive JVMs |
| Quorum size | 3 nodes tolerate 1 failure, 5 tolerate 2; even numbers add cost without extra tolerance | Use odd counts; 3 for most, 5 for critical control planes |
| Cross-AZ latency | Every write pays inter-AZ RTT for quorum | Keep the quorum within a region; do not stretch across continents |
| Disk fsync | Consensus commit blocks on fsync; slow disks throttle the whole cluster | Fast local SSD/NVMe; monitor `wal fsync` / `commit` latency |

> **Pitfall:** Treating etcd or ZooKeeper as a general-purpose key-value database. They are strongly consistent, so it is *tempting*. But every write costs a quorum round-trip and an fsync, the total dataset is expected to fit comfortably in memory (etcd's default quota is ~2–8 GB), and a high write rate will starve the coordination traffic that actually matters. They are coordination substrates, not your app's database.

## Interview Follow-up Questions

**Why must the lock recipe use sequential nodes instead of everyone watching one lock node?**
Because watching one node creates a thundering herd: releasing the lock wakes all N waiters, N-1 of whom fail and re-watch. Sequential nodes put waiters in a line; each watches only its predecessor, so release wakes exactly one waiter — an O(1) handoff instead of O(N) contention.

**The elected leader is partitioned but still processing — what prevents split-brain damage downstream?**
Nothing at the lock layer. The lease expires and a new leader is elected, but the old leader may not know yet. The protection lives at the *resource*: the store issues a monotonically increasing fencing token with the lock, and the resource (DB, storage) rejects any write carrying a token lower than the highest it has seen. The stale leader's writes bounce.

**Why is etcd the wrong choice as your application database even though it's strongly consistent?**
Every write requires a majority consensus round-trip plus a disk fsync, capping throughput in the low thousands of writes/sec; the dataset is expected to fit in memory; and there are no rich queries, indexes, or large-value support. It is built for small, low-churn, must-agree data, not application workloads.

**etcd is slow in a Kubernetes cluster — what symptoms appear and why?**
The API server can't commit writes promptly, so pod scheduling stalls, object updates lag, and controllers time out. The usual root cause is etcd disk latency (fsync) or lost quorum. Already-running pods keep running because the kubelet doesn't need etcd for steady state — but nothing new gets reconciled.

**Why does the revision/zxid cursor matter for watches?**
It closes the read-then-watch gap. If you read state at revision R and then start a watch from R+1, you are guaranteed to see every change with no missed events and no duplicates on reconnect. Without a cursor (classic one-shot ZK watches), a change between your read and re-arming the watch is silently lost.

**3-node or 5-node cluster — how do you choose?**
5 nodes tolerate 2 simultaneous failures and survive rolling maintenance without losing fault tolerance, at the cost of a wider quorum (higher write latency) and more machines. 3 nodes tolerate 1 failure and are cheaper/faster. Use 3 for most workloads, 5 for critical control planes where you can't afford to lose redundancy during a node replacement. Always odd.

**Why did Kafka move off ZooKeeper?**
Operational simplicity and scale: two systems to run, tune, and secure became one; ZooKeeper's metadata model bottlenecked partition counts and controller failover time. KRaft folds the metadata quorum into the brokers themselves via internal Raft, cutting the external dependency and pushing supported partition counts far higher.

## Resources

- [Raft paper (Ongaro & Ousterhout)](https://raft.github.io/raft.pdf) — the consensus algorithm etcd uses; readable and interview-relevant.
- [The Secret Lives of Data: Raft visualization](https://thesecretlivesofdata.com/raft/) — animated walkthrough of leader election and log replication; the fastest way to build intuition.
- [ZooKeeper Recipes and Solutions](https://zookeeper.apache.org/doc/current/recipes.html) — the canonical source for locks, leader election, and queues, including the sequential-node lock.
- [etcd Concurrency API docs](https://etcd.io/docs/latest/dev-guide/api_concurrency_reference_v3/) — leases, mutex, and election primitives as etcd exposes them.
- [Martin Kleppmann: "How to do distributed locking"](https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html) — the definitive fencing-token argument; required reading before you claim a lock is "safe".
- [Kafka KRaft (KIP-500) overview](https://developer.confluent.io/learn/kraft/) — why and how Kafka removed its ZooKeeper dependency; the embed-the-consensus trend in one place.
- [etcd vs ZooKeeper vs Consul comparison (etcd docs)](https://etcd.io/docs/latest/learning/why/) — a fair, first-party comparison of data models and guarantees.
