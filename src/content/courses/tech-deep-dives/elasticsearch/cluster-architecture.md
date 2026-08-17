---
title: "Cluster Architecture"
description: "Node roles, shards & replicas, master election and quorums, the scatter-gather query path, and hot/warm/cold ILM — how Elasticsearch distributes Lucene across a cluster."
order: 2
status: complete
chapterType: concept
difficulty: advanced
tags: [elasticsearch, sharding, replication, cluster, master-election, ilm]
companies: [Elastic, Uber, Netflix, Datadog, Cloudflare, GitHub]
---

## What & Why

A single [Lucene index](/courses/tech-deep-dives/elasticsearch/inverted-indexes-and-lucene-internals/)
lives on one machine and is bounded by that machine's disk, heap, and CPU.
Elasticsearch's entire job as a *distributed* system is to take that single-node
unit — a **shard is one whole Lucene index** — and spread it across many nodes for
capacity, throughput, and fault tolerance. Everything in this chapter is the
routing, replication, election, and recovery machinery layered on top of that
unit.

Interviewers reach for Elasticsearch sharding as a proxy for general
distributed-systems fluency. The questions — *how do you avoid split-brain? what's
the write quorum? what happens when a node dies mid-write? how do you rebalance
without downtime?* — are the same questions you'd ask about Kafka, Cassandra, or
Spanner, just with ES vocabulary. If you can reason about shard allocation and
quorum-based master election, you can reason about any leader-based replicated
store.

## How It Works

### Node roles

Every Elasticsearch node is one JVM process, and each can hold one or more
**roles**. In production you separate them so one workload can't starve another.

| Role | Responsibility | Why separate it |
|------|----------------|-----------------|
| **master-eligible** | Owns the **cluster state**: index metadata, mappings, shard allocation table, node membership. Only one is the *elected* master at a time. | A busy data node making decisions about the cluster is a stability risk; dedicate 3 small master nodes |
| **data** (hot/warm/cold/frozen tiers) | Stores shards, executes indexing and the per-shard query/fetch | The heavy lifting; scale these horizontally |
| **coordinating** | Receives client requests, routes them, runs scatter-gather, merges results. *Every* node can coordinate; a dedicated coordinating-only node is a "smart load balancer" | Offloads the reduce phase and result-merge memory from data nodes |
| **ingest** | Runs ingest pipelines (grok, enrich, set) before indexing | Keeps ETL CPU off data nodes |

The **cluster state** is the single source of truth — which indices exist, their
mappings and settings, and where every shard copy lives. The elected master is the
only node allowed to *mutate* it; it then publishes the new version to all nodes.
Keeping cluster state small is a real operational concern: it's replicated
everywhere and diffed on every change.

### Shards and replicas

An index is partitioned into **primary shards** (fixed at creation) and each
primary can have **replica shards** (copies, adjustable any time).

- **Primary shard** — the authoritative copy; all writes go here first.
- **Replica shard** — a full copy on a *different* node; serves reads and is a
  hot standby for failover. `number_of_replicas: 1` means one replica per primary,
  so each shard's data exists on two nodes.

A document's home shard is deterministic:

```
shard = hash(_routing) % number_of_primary_shards      // _routing defaults to _id
```

Because the modulo uses `number_of_primary_shards`, **that number cannot change
after creation** — changing it would move documents to different shards and break
the routing math (and every existing term-frequency statistic). This is the single
most-asked ES architecture gotcha.

> **Interview tip:** The two escape hatches when you outgrow your primary shard
> count: **`_reindex`** into a new index with more shards (full copy, flexible), or
> the **`_split`** API (fast, but only multiplies the count — 5 → 10 or 5 → 15 —
> and the source must have been created with a `number_of_routing_shards` that
> allows it). For shrinking, there's `_shrink`. In practice, time-based indices
> with **rollover** sidestep the whole problem: you never resize, you just start a
> new index.

```mermaid
flowchart TB
  subgraph N1[Node A - hot]
    P0[(P0 primary)]
    R1[(R1 replica)]
  end
  subgraph N2[Node B - hot]
    P1[(P1 primary)]
    R0[(R0 replica)]
  end
  subgraph N3[Node C - hot]
    P2[(P2 primary)]
    R2c[(R2 replica)]
  end
  P2 -.replicates.-> N1
  P0 -.replicates.-> N2
  P1 -.replicates.-> N3
```

### The write path

```mermaid
sequenceDiagram
  participant C as Client
  participant Co as Coordinating node
  participant Pr as Primary shard (Node A)
  participant Re as Replica shard (Node B)
  C->>Co: index doc (id=42)
  Co->>Co: hash(42) % nshards -> shard 1
  Co->>Pr: forward to primary of shard 1
  Pr->>Pr: validate, write to buffer + translog
  Pr->>Re: replicate to in-sync replicas (parallel)
  Re-->>Pr: ack
  Pr-->>Co: success
  Co-->>C: 200 (with _shards: total/successful)
```

The primary writes locally, then forwards to all **in-sync replicas** in parallel
and waits for them before acking. ES tracks an **in-sync set** per shard; a replica
that falls behind is dropped from the set (and later re-syncs) rather than blocking
writes forever. The `wait_for_active_shards` parameter (default 1 = just the
primary) lets you demand more copies be available before a write is accepted,
trading availability for durability.

### The read path: query-then-fetch (scatter-gather)

A search must consult *every* shard, because any shard could hold matching
documents. ES uses a two-round **query-then-fetch**:

```mermaid
sequenceDiagram
  participant C as Client
  participant Co as Coordinating node
  participant S1 as Shard 0
  participant S2 as Shard 1
  participant S3 as Shard 2
  C->>Co: search size=10
  Note over Co: QUERY PHASE (scatter)
  Co->>S1: query, return top-10 (ids + scores only)
  Co->>S2: query, return top-10
  Co->>S3: query, return top-10
  S1-->>Co: 10 doc ids + scores
  S2-->>Co: 10 doc ids + scores
  S3-->>Co: 10 doc ids + scores
  Note over Co: merge 30 -> global top-10
  Note over Co: FETCH PHASE (gather)
  Co->>S2: fetch full _source for the winning ids
  Co->>S3: fetch full _source
  Co-->>C: 10 hydrated results
```

1. **Query phase (scatter):** the coordinating node sends the query to one copy
   (primary or replica) of *each* shard. Each shard computes its own top-`size`
   and returns just **doc IDs + scores** — cheap.
2. **Reduce:** the coordinator merges the per-shard top-`size` lists into a global
   top-`size`.
3. **Fetch phase (gather):** the coordinator asks only the shards that own the
   *winning* documents for their full `_source`, and returns them.

This is why **deep pagination is catastrophic**. `from: 100000, size: 10` forces
each shard to return its top **100,010** hits so the coordinator can merge and
discard 100,000 — memory and CPU scale with `from + size` on *every shard*. ES
caps this at `index.max_result_window` (default 10,000) and pushes you toward
`search_after` (cursor-based) or the `scroll`/PIT APIs for deep traversal.

> **Deep dive:** Scores are computed **per shard** using that shard's local term
> statistics (document frequency). On large indices this is statistically fine, but
> on small or skewed indices two shards can disagree on how "rare" a term is,
> producing slightly wrong global ranking. The fix is `dfs_query_then_fetch`, which
> adds a preliminary round to gather **global** term statistics before scoring — at
> the cost of an extra network round trip. Relevant when a demo index has 3 docs
> and rankings look "wrong."

### Master election and the split-brain lesson

The elected master mutates cluster state; if two nodes both believe they're master
(a **split-brain**), they make conflicting decisions and corrupt the cluster. The
defense is a **quorum**: a decision needs votes from a strict majority of
master-eligible nodes, so two isolated partitions can't both reach majority.

Pre-7.0, you set `discovery.zen.minimum_master_nodes` **by hand** to
`(N/2)+1`. Forget to update it after adding nodes and you'd created a split-brain
footgun. Elasticsearch **7.0 replaced Zen with a new coordination subsystem**
(Raft-inspired, though not literally Raft) that manages a **voting configuration**
automatically. You no longer set the quorum manually; ES maintains the set of
voting master-eligible nodes and only commits cluster-state changes with a
majority. The classic rule survives as guidance: run **3 dedicated
master-eligible nodes** (tolerates 1 failure), never 2 (any single failure loses
quorum, and 2 is strictly worse than 1 for availability).

| master-eligible nodes | quorum | failures tolerated |
|-----------------------|--------|--------------------|
| 1 | 1 | 0 (no HA) |
| 2 | 2 | 0 (worse than 1!) |
| 3 | 2 | 1 |
| 5 | 3 | 2 |

### Shard allocation, rebalancing, recovery

The **allocation decider** places shards according to constraints: never put a
primary and its replica on the same node; respect disk watermarks
(`low`/`high`/`flood_stage` at 85/90/95%); honor
**allocation awareness** (spread copies across racks/AZs). When a data node dies:

1. Cluster goes **yellow** (some replicas unassigned) — but stays fully available.
2. The master **promotes** an in-sync replica of each lost primary to primary.
3. The master **re-replicates** the now-under-replicated shards onto surviving
   nodes to restore the replica count.
4. Cluster returns to **green**. If the dead node rejoins soon, recovery reuses its
   on-disk data (sync-flush IDs) instead of copying whole shards.

> **Pitfall:** On a single-node dev cluster, health is **yellow forever** and that
> is correct — replicas can't be allocated because there's no second node to hold
> them. Don't chase green locally; set `number_of_replicas: 0` if the yellow
> bothers you.

### Shard sizing and hot/warm/cold + ILM

Two failure modes bracket sizing:

- **Oversharding** — thousands of tiny shards. Each shard is a Lucene index with
  fixed overhead (memory, file handles, cluster-state entries); thousands of them
  bloat the master and slow every scatter-gather. Rule of thumb: **≤ 20 shards per
  GB of heap**, and target **10–50 GB per shard**.
- **Undersharding** — one giant 500 GB shard. No parallelism, slow recovery, hot
  spots.

For time-series data (logs, metrics, traces), **Index Lifecycle Management (ILM)**
plus **rollover** automates the whole thing across data tiers:

```mermaid
flowchart LR
  W["Writes -> alias 'logs'"] --> Hot["HOT tier<br/>fast NVMe, indexing<br/>+ recent search"]
  Hot -->|rollover 50GB / 1 day| Hot
  Hot -->|age 3d| Warm["WARM tier<br/>read-only, force-merged<br/>fewer replicas"]
  Warm -->|age 30d| Cold["COLD tier<br/>searchable snapshots<br/>on object storage"]
  Cold -->|age 90d| Delete["DELETE"]
```

Rollover starts a fresh index when the current one hits a size/age/doc threshold;
ILM then migrates each index hot → warm → cold → delete on a schedule. Cold/frozen
tiers back shards with **searchable snapshots** on S3-class object storage, so you
keep months of data queryable at a fraction of the hot-tier cost.

## Variations & Alternatives

- **Rollover + ILM vs one giant index** — always prefer time-based indices for
  append-heavy, retention-bounded data; resizing a monolith is painful.
- **Cross-cluster search (CCS)** — query multiple clusters from one endpoint
  without moving data; good for geo-distributed or team-isolated clusters.
- **Cross-cluster replication (CCR)** — leader/follower index replication across
  regions for DR and read-locality.
- **Searchable snapshots** — decouple compute from storage; the basis of the
  frozen tier and cheap long retention.
- **Managed services** — Elastic Cloud, AWS OpenSearch Service, remove the
  node-ops burden but constrain tuning.

## Where It Shows Up in Interviews

- **Shard-sizing math** — "You ingest 1 TB/day of logs, 30-day retention. Lay out
  the indices." (Worked below in follow-ups.)
- **"A data node dies — walk me through it."** Yellow → promote replica →
  re-replicate → green, with availability preserved throughout.
- **Split-brain / quorum** — a distributed-systems litmus test; explain why 3
  masters, not 2.
- **Deep pagination** — surfaces in any [distributed search](/courses/system-design/search-and-discovery/design-distributed-search/)
  design; `search_after` over `from`/`size`.

## Trade-offs & Failure Modes

- **Oversharding** melts the master via cluster-state bloat; **undersharding**
  kills parallelism and creates hot shards.
- **Hot-spotting via custom routing** — routing all of a big tenant's docs to one
  shard concentrates load; balance tenancy against query-locality gains.
- **Deep-pagination amplification** — `from + size` cost paid on every shard.
- **Split-brain (historical)** — the cautionary tale behind quorum-based
  coordination; the 7.x redesign removed the manual footgun but the *reasoning*
  still gets tested.
- **Rebalancing storms** — adding/removing nodes triggers shard relocation that
  competes with live traffic; throttle with
  `cluster.routing.allocation.node_concurrent_recoveries` and indexing/recovery
  bandwidth limits.

## Interview Follow-up Questions

**Q: Why can't you change the primary shard count after index creation, and what
are the escape hatches?**
A: Routing is `hash(_routing) % number_of_primary_shards`; changing the divisor
remaps every document. Escape hatches: `_reindex` into a new index (flexible, full
copy), `_split` (fast, multiplies the count, needs a compatible
`number_of_routing_shards`), `_shrink` (reduce count), or — best — time-based
indices with rollover so you never resize.

**Q: How does query-then-fetch work, and why is `from: 100000` catastrophic?**
A: Query phase scatters to one copy of each shard and gathers each shard's top-`N`
(IDs+scores only); the coordinator merges to a global top-`N`; fetch phase pulls
`_source` for just the winners. With `from: 100000`, every shard must return its
top **100,010** hits so the coordinator can skip 100,000 — memory/CPU scale with
`from+size` on all shards. Use `search_after`/PIT instead.

**Q: Design the index layout for 1 TB/day of logs with 30-day retention.**
A: ~30 TB of primary data. Roll over daily (or at 50 GB) so each index ≈ 1 TB/day;
with 30–50 GB target shards that's ~20–30 primaries per daily index, plus 1
replica (so ~60 TB total). ILM: hot tier for ~2–3 days of active indexing/search,
warm (force-merged, read-only, replica-reduced) to ~7 days, cold via searchable
snapshots to 30 days, then delete. Dedicate 3 master nodes; scale data nodes to hold
~60 TB with headroom to the 85% watermark.

**Q: Why 3 master-eligible nodes and never 2?**
A: Quorum is a strict majority. With 3, quorum is 2, so you tolerate 1 failure.
With 2, quorum is 2, so *any* single failure loses quorum and the cluster can't
elect a master — strictly worse availability than a single node, for double the
split-brain surface.

**Q: What happens to write availability when a replica falls behind?**
A: ES removes it from the shard's in-sync set so it doesn't block acks; the primary
keeps serving writes. The stale replica later re-syncs from the primary (or is
rebuilt) and rejoins the in-sync set. `wait_for_active_shards` controls how many
copies must be available before a write is accepted at all.

**Q: What's the difference between a coordinating node and a load balancer in front
of the cluster?**
A: A load balancer distributes TCP/HTTP connections. A coordinating node
understands the cluster state: it routes each request to the right shards, runs the
scatter-gather query/reduce, and merges results. Any node can coordinate;
dedicating coordinating-only nodes offloads the reduce/merge memory from data
nodes.

**Q: When would per-shard scoring give wrong results, and how do you fix it?**
A: On small or skewed indices, per-shard document-frequency statistics diverge, so
identical terms get different IDF across shards and global ranking is slightly off.
`dfs_query_then_fetch` adds a preliminary round to compute global term stats before
scoring, at one extra round trip.

## Resources

- **[Elastic docs — Cluster formation & discovery](https://www.elastic.co/guide/en/elasticsearch/reference/current/modules-discovery.html)** — the authoritative reference for the post-7.x coordination layer and voting configurations.
- **["A new era for cluster coordination in Elasticsearch" — Elastic blog](https://www.elastic.co/blog/a-new-era-for-cluster-coordination-in-elasticsearch)** — why Zen/`minimum_master_nodes` was replaced and how the safe quorum now works. Essential for the split-brain question.
- **[Elastic docs — Size your shards](https://www.elastic.co/guide/en/elasticsearch/reference/current/size-your-shards.html)** — the official shard-sizing guidance (10–50 GB shards, ≤20 shards/GB heap).
- **[Elastic docs — Index Lifecycle Management (ILM) & rollover](https://www.elastic.co/guide/en/elasticsearch/reference/current/index-lifecycle-management.html)** — hot/warm/cold/frozen tiers and rollover automation.
- **[Elastic docs — Paginate search results (`search_after`, PIT)](https://www.elastic.co/guide/en/elasticsearch/reference/current/paginate-search-results.html)** — the deep-pagination alternatives to `from`/`size`.
- **["How many shards should I have?" — Elastic blog](https://www.elastic.co/blog/how-many-shards-should-i-have-in-my-elasticsearch-cluster)** — the classic oversharding write-up with heap-per-shard math.
- **[Elastic docs — Searchable snapshots](https://www.elastic.co/guide/en/elasticsearch/reference/current/searchable-snapshots.html)** — decoupling storage from compute for cold/frozen retention.
