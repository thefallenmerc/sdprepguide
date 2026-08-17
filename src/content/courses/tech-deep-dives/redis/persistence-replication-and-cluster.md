---
title: "Persistence, Replication & Cluster"
description: "RDB vs AOF and fsync policies, async replication and PSYNC, Sentinel failover, and Redis Cluster's 16384 hash slots — what survives a crash and what silently doesn't."
order: 2
status: complete
chapterType: concept
difficulty: advanced
tags: [redis, persistence, replication, cluster, sentinel, durability]
companies: [Amazon, Netflix, Uber, Stripe, Coinbase, Robinhood]
---

## What & Why

The first question a good interviewer asks about your Redis box is: **is it a cache or a store?** The answer changes every configuration below it. A cache is loss-tolerant — if the process dies you refill from the source of truth, so you optimize for availability and throughput and may run with persistence off entirely. A store holds data that has no other home — a job queue, a rate-limiter budget you bill against, a session that logging out must respect — and now durability, replication acknowledgment, and failover data loss become correctness questions, not ops trivia.

Redis gives you a **ladder of availability and durability**, and a senior answer places the workload on the right rung rather than reflexively turning everything on:

```mermaid
flowchart LR
  A[Single node<br/>no persistence] --> B[Single node<br/>RDB and/or AOF]
  B --> C[Primary + replica<br/>async replication]
  C --> D[Sentinel<br/>auto-failover]
  D --> E[Redis Cluster<br/>sharded + HA]
```

Each rung buys something and costs something. The trap is treating Redis's defaults as a durability guarantee — they are not, and the gap is exactly where interviews live.

## How It Works

### Persistence: RDB, AOF, and the hybrid

Redis has two on-disk formats, and modern deployments use both.

**RDB (Redis Database)** is a compact, point-in-time binary snapshot. Redis `fork()`s a child process; the child walks the (copy-on-write) memory and writes a `.rdb` file while the parent keeps serving. RDB is fast to load and small on disk, ideal for backups and fast restarts. Its cost: the fork's copy-on-write pages, and a **loss window equal to the time since the last snapshot** — a crash between snapshots loses every write since.

**AOF (Append-Only File)** logs every write command to a file as it executes. On restart Redis replays the log to rebuild state. Durability is governed by the **fsync policy**:

| `appendfsync` | Durability | Throughput | Loss window on crash |
| --- | --- | --- | --- |
| `always` | fsync every write | Lowest | ~0 (last write only) |
| `everysec` (default) | fsync once/sec on a bg thread | High | Up to ~1 second of writes |
| `no` | let the OS flush | Highest | Whatever the OS buffered (seconds+) |

Because an append-only log grows unbounded, Redis periodically **rewrites** it: it forks and writes a minimal set of commands that reconstruct current state, then appends new writes on top. Since Redis 7, the AOF is a **multi-part** directory (a base file plus incremental files) managed by a manifest, which cleaned up a lot of the old rewrite fragility.

**Hybrid (`aof-use-rdb-preamble yes`, default in 7+)** is the best-of-both: an AOF rewrite writes the base as a compact RDB snapshot and then appends subsequent commands in AOF format. You get RDB's fast, dense load *and* AOF's second-by-second durability tail.

> **Interview tip:** "RDB or AOF?" is a false choice. The strong answer is: hybrid persistence with `everysec` fsync for most stores, RDB-only (or nothing) for a pure cache, and `always` only when a ~1s loss window is genuinely unacceptable and you've accepted the throughput hit.

### Replication: async by default

A replica connects to a primary and issues `PSYNC`. The primary either does a **full resync** — snapshots to RDB, streams it to the replica, then streams the buffered command backlog — or, if the replica is reconnecting and its offset still lives in the primary's **replication backlog** (a fixed-size ring buffer), a **partial resync** that ships only the missed bytes. Partial resync is what makes a brief network blip cheap instead of a full re-snapshot.

The defining property: replication is **asynchronous**. The primary acknowledges a write to the client *before* the replica has it. That means an acknowledged write can be lost if the primary dies before propagating. `WAIT numreplicas timeout` lets a client block until N replicas acknowledge the current offset — a *semi-synchronous* checkpoint — but it is best-effort (it can time out and return fewer than requested) and is not a distributed transaction. `min-replicas-to-write` goes the other way: refuse writes unless at least N replicas are connected, trading availability for a smaller loss window.

```mermaid
sequenceDiagram
  participant C as Client
  participant P as Primary
  participant R as Replica
  C->>P: SET k v
  P-->>C: OK (acknowledged)
  Note over P,R: async — replica may not have it yet
  P->>R: propagate SET k v
  Note over P: if P crashes here, the write is lost
```

### Sentinel: automatic failover

Redis Sentinel is a separate set of processes (run 3+ for quorum) that monitor primaries and replicas. When enough Sentinels agree a primary is unreachable (**subjectively down** → **objectively down** once quorum agrees), they elect a leader Sentinel, promote the most up-to-date replica to primary, reconfigure the other replicas to follow it, and update clients (which discover the topology by asking Sentinel, not by hardcoding an IP). Sentinel provides **automatic failover and service discovery** but not sharding — the whole dataset still lives on one primary.

### Redis Cluster: sharding with 16384 slots

Cluster shards the keyspace across primaries using **16,384 hash slots**. Each key maps to a slot via `CRC16(key) mod 16384`, and each primary owns a contiguous-ish range of slots. Nodes discover each other and share health via a **gossip** protocol on a separate cluster bus port. Clients are cluster-aware: if a client sends a command to the wrong node, it gets a `-MOVED` redirect telling it which node owns that slot (and it caches the mapping); during a live slot migration it may get a transient `-ASK` redirect for keys mid-move.

Multi-key commands (`MGET`, `SUNIONSTORE`, transactions) only work if all keys live in the **same slot**. **Hash tags** force that: `{user:42}:profile` and `{user:42}:sessions` hash only the `user:42` inside the braces, so they co-locate and multi-key ops work. **Resharding** moves slots between nodes while serving traffic, migrating keys slot by slot with `MIGRATE` and `ASK` redirects covering the in-flight window.

> **Deep dive:** Cluster replaces Sentinel — each primary in a cluster has its own replicas and the cluster does its own failure detection and promotion via gossip, so you don't run Sentinel on top of Cluster. Sentinel is for a single non-sharded primary; Cluster is for a sharded deployment that also needs HA.

## Variations & Alternatives

- **Client-side vs proxy routing:** cluster-aware clients (Lettuce, redis-py-cluster, go-redis) handle `MOVED`/`ASK` and slot maps directly. Proxies like Twemproxy or Envoy's Redis filter present a single endpoint and hide sharding, at the cost of an extra hop and (for Twemproxy) no live resharding.
- **Managed offerings:** AWS ElastiCache / MemoryDB, GCP Memorystore, Azure Cache, Upstash. **MemoryDB** is notable — it uses a multi-AZ transaction log for **durable** primary writes, closing the async-loss window that vanilla Redis has. Most others are managed vanilla Redis; know what failover behavior (and data-loss window) they inherit.

## Where It Shows Up in Interviews

- **"What happens if Redis dies?"** — your answer must branch on persistence config *and* replication mode. This is the whole point of the chapter.
- **Sizing a cache/store tier**, choosing Sentinel vs Cluster, and explaining why cross-slot transactions are illegal. Pairs with [Design a Distributed Cache](/courses/system-design/infrastructure-problems/design-a-distributed-cache/) and the coordination view in [Distributed Locks & Fencing Tokens](/courses/system-design-patterns/consensus-and-coordination/distributed-locks-and-fencing-tokens/).

## Trade-offs & Failure Modes

- **Acknowledged-but-lost writes:** async replication means a failover can drop writes the client already saw as `OK`. `WAIT` and `min-replicas-to-write` shrink but never fully close the window without a durable log (MemoryDB-style).
- **Split-brain:** during a network partition, an old primary may keep accepting writes until it notices it's been replaced. `min-replicas-to-write`/`cluster-node-timeout` bound the damage; writes to the losing side after failover are lost.
- **Fork-time latency + memory:** `BGSAVE` and AOF rewrite fork; on a write-heavy instance copy-on-write can approach **2× RAM**, and the fork call itself pauses the loop for milliseconds proportional to page-table size on huge instances.
- **Hot slots / hot keys:** Cluster spreads *slots* evenly, not *load*. A single viral key lives on one slot on one node, and no amount of resharding spreads it — you need client-side caching or key-splitting.

## Interview Follow-up Questions

**Q: A client wrote to the primary, got `OK`, and the primary crashed before replicating. What does the app see after failover?**
The write is gone. A replica is promoted from its last-received offset, which predates the un-replicated write, so a subsequent read returns the old value with no error. This is the fundamental cost of async replication; to reduce it use `WAIT`/`min-replicas-to-write`, or use a durable-log offering (MemoryDB) if the write must not vanish.

**Q: Why does Redis Cluster refuse a cross-slot `MGET`, and how do hash tags fix it?**
Because the two keys may live on different nodes, and Redis won't do a cross-node scatter-gather for a multi-key primitive (it would break atomicity and add latency). Hash tags — the `{...}` substring — make Redis hash only the tagged portion, so `{cart:9}:items` and `{cart:9}:total` land in the same slot on the same node and multi-key ops become legal again.

**Q: Which fsync policy for a rate-limiter store vs a job queue?**
A rate limiter is loss-tolerant — dropping a second of counter updates just briefly loosens limits — so `everysec` (or even RDB-only for a pure best-effort limiter) is fine. A job queue where lost jobs mean lost work leans toward `always` or `everysec` with replication and, ideally, an outbox/ack pattern so the source system can redrive.

**Q: When does PSYNC do a full vs partial resync?**
Partial when the reconnecting replica's replication offset is still within the primary's replication backlog ring buffer (so only the missed byte range is shipped). Full — snapshot + stream — when the replica is new, the offset has aged out of the backlog, or the replication IDs don't match after a failover. Sizing `repl-backlog-size` for your write rate × expected disconnect duration avoids expensive full resyncs on blips.

**Q: How many Sentinels, and why odd?**
At least three, odd-numbered, spread across failure domains. Failover requires a quorum to agree the primary is down *and* a majority to elect the leader Sentinel; an odd count avoids tie splits, and three tolerates one Sentinel failure while still forming a majority.

**Q: Your cluster has 3 primaries and one gets a 10× hotter key than the rest. What do you do?**
Resharding won't help — slots move but a single key can't split across nodes. Options: put a client-side/near cache in front of that key, replicate reads to the primary's replicas and read from them, split the logical key (e.g. shard a counter into N sub-keys summed on read), or move the hot entity behind a request-coalescing layer.

**Q: Is `WAIT 1 100` a synchronous-replication guarantee?**
No. It blocks until one replica acknowledges the current offset *or* the 100 ms timeout elapses, then returns how many actually acked — which can be zero. It reduces the loss window opportunistically but is not a transaction and doesn't prevent a failover from losing writes that hadn't yet propagated.

## Resources

- [Redis Persistence documentation](https://redis.io/docs/latest/operate/oss_and_stack/management/persistence/) — the authoritative RDB/AOF/hybrid reference including fsync semantics.
- [Redis Replication documentation](https://redis.io/docs/latest/operate/oss_and_stack/management/replication/) — PSYNC, backlog, `WAIT`, and `min-replicas-to-write` from the source.
- [Redis Cluster specification](https://redis.io/docs/latest/operate/oss_and_stack/reference/cluster-spec/) — hash slots, gossip, MOVED/ASK, and resharding in full detail.
- [Redis Sentinel documentation](https://redis.io/docs/latest/operate/oss_and_stack/management/sentinel/) — quorum, SDOWN/ODOWN, and the failover state machine.
- [Kyle Kingsbury — Jepsen analysis of Redis](https://aphyr.com/posts/283-jepsen-redis) — the classic empirical look at what Redis replication/failover actually loses under partitions.
- [AWS MemoryDB deep dive](https://aws.amazon.com/memorydb/) — how a durable multi-AZ transaction log changes the async-loss story for a Redis-compatible store.
