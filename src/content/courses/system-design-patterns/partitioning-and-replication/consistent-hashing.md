---
title: "Consistent Hashing"
description: "Why mod-N fails, ring mechanics, virtual nodes and their load math, bounded loads, jump and rendezvous hashing, and where Dynamo, Cassandra, and Discord run it."
order: 2
status: complete
chapterType: pattern
difficulty: intermediate
tags: [consistent-hashing, ring, virtual-nodes, jump-hash, rendezvous-hashing, partitioning]
companies: [Amazon, Discord, Akamai, Google, DataStax, Vimeo]
---

## What & Why

Suppose you spread keys over N cache servers with `server = hash(key) mod N`. It's perfectly balanced — until N changes. Go from 4 to 5 servers and a key stays put only when `hash(key) mod 4 == hash(key) mod 5`, which is true for roughly 1/5 of keys. **About 80% of all keys move.** In general, growing from N to N+1 relocates N/(N+1) of the data — at N=100, adding *one* node reshuffles ~99% of keys.

For a cache tier, that's near-total invalidation: hit rate collapses, the database behind it absorbs the full read load, and you've built your own [thundering herd](/courses/system-design-patterns/caching-and-cdn/thundering-herd-and-cache-stampede/). For a storage tier, it means moving ~99% of your bytes over the network to add 1% capacity.

**Consistent hashing** (Karger et al., 1997 — originally for Akamai's CDN caching) fixes the coupling between "how many nodes exist" and "where every key lives." Its guarantee: when a node joins or leaves a cluster of N nodes holding K keys, only **~K/N keys move** — the theoretical minimum, since a new node must take *some* keys to be useful.

It runs everywhere: Dynamo and Cassandra data placement, memcached client sharding (Ketama), Riak, Discord's request routing rings, Envoy's ring-hash load balancing, and CDN cache selection. It is also probably the single most-asked pattern topic in system design interviews.

> **Interview tip:** Open with the mod-N failure math ("adding one node to 100 moves ~99% of keys; consistent hashing moves ~1%") before drawing the ring. Quantifying the problem first is what separates a memorized answer from an understood one.

## How It Works

### The ring

Both **nodes and keys** are hashed into the same space — say `[0, 2^32)` — treated as a circle (values wrap around). Each key belongs to the **first node clockwise** from the key's position (its *successor*).

```mermaid
flowchart TB
  subgraph ring ["Hash ring [0, 2^32), clockwise"]
    direction LR
    A["Node A @ 0x2000"] --> B["Node B @ 0x7000"]
    B --> C["Node C @ 0xC000"]
    C --> A
  end
  k1["key 'user:42' → 0x5500"] -.->|clockwise successor| B
  k2["key 'user:99' → 0x9AB0"] -.->|clockwise successor| C
  k3["key 'user:7' → 0xE900"] -.->|wraps around| A
```

- **Lookup:** keep node positions in a sorted array; `lookup(key)` is a binary search for the first position ≥ `hash(key)` (wrapping to index 0 past the end). O(log N) per lookup, and the entire data structure is a few KB — trivially cached in every client.
- **Node joins:** it lands somewhere on the ring and takes over the arc between its predecessor and itself — keys move **only from its successor**. Nothing else changes.
- **Node leaves:** its arc is absorbed by its successor. Again, only one node's worth of keys moves.

**Worked example.** 4 nodes, 1M keys, ~250k each. Add node E: it takes ~K/(N+1) = 200k keys (with vnodes evening out the expectation), sourced only from arcs it now owns — under mod-N the same operation would move ~800k keys and touch every node. Remove a node: its ~250k keys transfer to successors; the other 750k don't move. The moved fraction is always **~1/N of the keyspace per topology change**.

### Virtual nodes — why a raw ring isn't enough

With one point per server, arc lengths are wildly uneven. Placing N points randomly on a circle gives arcs that are exponentially distributed: the expected largest arc is ~(ln N)/N — **O(log N) times the fair share** — and the standard deviation of a node's load is comparable to the mean. With 10 nodes, it's normal for the unluckiest node to carry 2–3× the average. Worse, when a node dies, its **entire arc dumps onto one successor**, which may then also overload — a cascade.

**Virtual nodes (vnodes)** fix both: each physical server is hashed at V positions (`hash(node_ip + "#" + i)` for i in 1..V), owning V small arcs scattered around the ring.

- **Balance:** a node's load is the sum of V independent arc lengths; by concentration, relative load imbalance shrinks like **O(√(log N / V))** — the standard deviation of load falls roughly as 1/√V. In practice V = 100–256 brings peak-to-mean load within a few percent. Cassandra's original default was 256 tokens per node (newer versions default to 16 with a smarter allocation algorithm that places tokens to even out ownership rather than randomly).
- **Failure spreading:** a dead node's V arcs are absorbed by ~V *different* successors — each inheriting ~1/N·(1/V) extra load instead of one node inheriting 1/N.
- **Heterogeneity:** a machine with 2× the capacity simply gets 2× the vnodes — weighted placement for free.
- **The cost:** ring metadata grows to N×V entries (still small: 1000 nodes × 256 vnodes = 256k entries ≈ a few MB), and in *storage* systems, more vnodes means more distinct ranges per node — which multiplies the token ranges repairs and streaming must track (the operational reason Cassandra walked 256 back to 16).

> **Pitfall:** Consistent hashing balances the *keyspace*, not the *load*. If one key is 1000× hotter than the rest, vnodes do nothing — that key still lives on exactly one node. Hot-key mitigation (caching, key salting, replicated reads) is a separate layer; see [rebalancing and hot partitions](/courses/system-design-patterns/partitioning-and-replication/rebalancing-and-hot-partitions/).

### Replication on the ring

Storage systems store each key on R nodes: the successor plus the next R−1 **distinct physical nodes** walking clockwise — the key's **preference list** (Dynamo's term). Two subtleties interviewers reward: you must *skip vnodes belonging to a physical node already in the list*, and production systems also skip same-rack/same-AZ nodes so one rack failure can't take out all replicas (Cassandra's NetworkTopologyStrategy). Quorum reads/writes over the preference list are covered in [quorum reads and writes](/courses/system-design-patterns/partitioning-and-replication/quorum-reads-and-writes/).

### Bounded-load consistent hashing

Even with vnodes, a node can drift above average load. **Consistent hashing with bounded loads** (Mirrokni, Thorup, Zadimoghaddam — Google, 2016) adds one parameter: a cap of **c × average load** per node (e.g., c = 1.25). Lookup walks clockwise as usual, but a node at its cap spills the key to the next node clockwise. Every node stays under the cap while key movement on topology change stays small. Vimeo shipped it in HAProxy for video cache routing and eliminated worst-node overload with negligible spill. This is the right answer to "what if one server still gets too hot?"

## Variations & Alternatives

### Jump consistent hash

Google's jump hash (Lamping & Veach, 2014) is ~5 lines of arithmetic, needs **zero memory** (no ring, no table), runs in O(ln N), and achieves near-perfect balance. The catch: buckets are numbered `0..N-1` — you can **only add or remove at the end**, not remove an arbitrary failed node. Ideal for *fixed-pool* sharding over numbered storage groups; wrong for clusters with arbitrary membership churn.

### Rendezvous (HRW) hashing

Highest-random-weight hashing (1996, actually predates the ring): for a key, compute `score = hash(key, node)` for **every node**; the key belongs to the highest scorer. Node removal reassigns only that node's keys (each to its second-highest scorer — which also gives you natural fallback lists for replication). O(N) per lookup, so it shines at small N — picking one of 5 coordinators, sharding across a handful of queues — where its simplicity (no vnodes, no ring state, perfect balance in expectation) beats the ring. Used in Ceph's CRUSH ancestry and many load balancers.

### Maglev hashing

Google's Maglev network load balancer builds a large lookup table (a prime size like 65,537 slots) via each backend's permutation of preferences, giving O(1) lookups and near-perfect balance. Trade-off: a backend change disturbs slightly more than the minimal number of keys, and table rebuilds cost O(table size) — fine for LBs where connection stickiness just needs to be *mostly* preserved.

| | Ring + vnodes | Bounded-load ring | Jump hash | Rendezvous (HRW) | Maglev |
|---|---|---|---|---|---|
| Lookup | O(log NV) | O(log NV + spill walk) | O(ln N) | O(N) | O(1) table |
| Memory | O(N·V) | O(N·V) | **O(1)** | O(N) | O(table) |
| Balance | ±few % (V≈100–256) | Hard cap c×mean | Near-perfect | Near-perfect | Near-perfect |
| Remove arbitrary node | Yes | Yes | **No — end only** | Yes | Yes (small extra churn) |
| Weighted nodes | Vnode count | Vnode count | Awkward | Weighted scores | Preference frequency |
| Sweet spot | Storage clusters, caches | Caches with hot spots | Fixed numbered pools | Small N (<~100) | L4 load balancers |

## Where It Shows Up in Interviews

- **The direct question** — "explain consistent hashing" or "design distributed caching." A complete answer includes, unprompted: the mod-N failure math, the ring, binary-search lookup, **virtual nodes and why**, and replication via successor walks. Stopping before vnodes is the most common way candidates lose points.
- **[Design a distributed key-value store](/courses/system-design/foundational-problems/design-a-distributed-key-value-store/)** — the partitioning pillar of the design; you're expected to name Dynamo and Cassandra as deployments.
- **[Design a rate limiter](/courses/system-design/foundational-problems/design-a-rate-limiter/)** — sharding counters across Redis nodes so a client's keys stay put as the pool scales.
- **Real deployments to name-drop:** Amazon **Dynamo** (the paper's section 4 ring + vnodes + preference lists), **Cassandra/ScyllaDB** token ranges (each node owns token ranges; `num_tokens` = vnodes), **memcached via Ketama** (client-side ring so cache node churn doesn't flush the fleet), **Discord** (consistent-hash rings route millions of concurrent gateway/guild sessions to servers), **Envoy/HAProxy** ring-hash and Maglev policies, **Akamai** (the original use — cache selection within a CDN PoP).
- **Follow-up escalations:** heterogeneous capacity (→ weighted vnodes), hot node despite hashing (→ bounded loads), "implement it" (→ sorted array of token→node + binary search; ~20 lines).

## Trade-offs & Failure Modes

- **Vnode count tuning:** more vnodes → better balance and more parallel, spread-out recovery, but bigger ring metadata, more gossip to converge, and (for storage) many more token ranges for [anti-entropy repair](/courses/system-design-patterns/partitioning-and-replication/anti-entropy-and-merkle-trees/) to iterate — Cassandra's 256→16 default change was driven by repair pain, not lookup cost.
- **Cascading successor overload (no vnodes):** with one token per node, a failed node's entire range lands on its successor, raising its load by ~2×; if that kills the successor, the doubled range cascades onward. Vnodes convert this into ~V small increments across the cluster.
- **Keyspace balance ≠ load balance:** skewed key popularity concentrates load regardless of placement. Detect with per-key hot-spot metrics; fix with caching, key splitting, or bounded loads.
- **Client ring divergence:** with client-side hashing (Ketama-style), two clients with different node lists route the same key differently — for caches that's silent hit-rate loss and stale reads; for storage it's misplaced writes. Fix: version the ring config and distribute via a coordination service or [gossip](/courses/system-design-patterns/distributed-fundamentals/gossip-protocols/).
- **Flapping membership:** a node cycling in/out (bad health check) causes repeated ownership churn and, in storage systems, repeated streaming. Membership changes should be damped and deliberate — see [failure detection](/courses/system-design-patterns/distributed-fundamentals/failure-detection/).
- **Hash quality matters, cryptography doesn't:** you need uniformity and speed, not security — MurmurHash3 (Cassandra), xxHash, or FNV are standard. MD5 (Ketama, Dynamo-era) works but wastes cycles.

> **Deep dive:** Why is ~K/N movement *optimal*? Any scheme that adds a node and gives it less than ~K/N keys has failed to balance; any scheme that moves more than the keys the new node receives has done unnecessary work. Consistent hashing moves exactly the keys the new node will own, and no others — you cannot do better while staying balanced.

## Interview Follow-up Questions

**1. Cluster of 10 nodes, 1M keys. You add one node — how many keys move, and from where?**
~1/11 of the keyspace ≈ 90k keys, and *only onto the new node*. With vnodes, those keys come in small slices from many existing nodes; without vnodes, the new node's single arc takes keys from exactly one successor. Under `mod N` the same change would move 10/11 ≈ 900k keys.

**2. Sketch the lookup implementation.**
Keep a sorted array of `(token, node)` pairs (all vnode positions). `lookup(key)`: binary-search for the first token ≥ `hash(key)`; wrap to index 0 if none. Add/remove a node = insert/delete its V tokens and stream the affected ranges. O(log NV) lookup, a few MB of state even for large clusters.

**3. Why virtual nodes — what breaks with one token per node?**
Random single placements give exponentially distributed arcs: expected max arc is O(log N / N), so some node predictably carries several times its fair share, and a node failure dumps its whole range on one successor. V tokens per node averages V independent arcs (imbalance shrinks ~1/√V) and spreads a failed node's load across ~V successors. 100–256 vnodes gets imbalance to a few percent.

**4. One node is still overloaded despite vnodes. Now what?**
First diagnose: hot *keys* (skewed popularity — hashing can't fix; add caching or split the key) vs hot *node* (unlucky ownership — fixable). For the latter: bounded-load consistent hashing caps every node at c×mean and spills overflow clockwise, preserving minimal-movement properties; or manually shed tokens from the hot node.

**5. Nodes have different capacities — how do you handle heterogeneity?**
Proportional vnode counts: a node with 2× the capacity gets 2× the tokens, so it owns 2× the keyspace in expectation. In rendezvous hashing, weight the scores instead. This is how Cassandra handled mixed-hardware clusters before uniform-instance fleets became the norm.

**6. Compare the ring with jump hash and Maglev — when would you pick each?**
Ring + vnodes: general default; handles arbitrary node removal, weighted nodes, and replication via successor walks. Jump hash: zero memory and near-perfect balance, but only supports resizing the bucket count at the end — use for fixed numbered shard pools, not failure-prone member sets. Maglev: O(1) lookup and near-perfect balance for load balancers with huge connection rates, accepting slightly more churn on backend changes and table-rebuild cost.

**7. How does replication interact with the ring, and what's the rack-awareness subtlety?**
Each key's preference list is its successor plus the next R−1 *distinct physical* nodes clockwise — you must skip additional vnodes of a node already chosen, or a "3-replica" key can land on 2 machines. Production systems also skip nodes in an already-used rack/AZ so a single rack loss can't destroy all replicas. Quorum math over this list is the next chapter: [quorum reads and writes](/courses/system-design-patterns/partitioning-and-replication/quorum-reads-and-writes/).

**8. Where does the ring state live, and how do all clients agree on it?**
Either a coordination service (etcd/ZooKeeper) holds the authoritative membership and clients watch it, or nodes gossip membership epidemically (Dynamo, Cassandra) and clients learn it from any node. The failure mode is divergence — two routers with different rings send the same key to different nodes — so ring state must be versioned and convergence monitored.

## Resources

- **[Dynamo: Amazon's Highly Available Key-value Store (2007)](https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf)** — section 4 is the canonical description of ring partitioning, vnodes, and preference lists; the single most-cited paper in these interviews.
- **[Karger et al., Consistent Hashing and Random Trees (1997)](https://www.cs.princeton.edu/courses/archive/fall09/cos518/papers/chash.pdf)** — the original paper (born from Akamai's web-caching problem); skim for the theorem statements, not the proofs.
- **[Consistent Hashing with Bounded Loads (Google Research blog, 2017)](https://research.google/blog/consistent-hashing-with-bounded-loads/)** — the c-parameter algorithm, readable in 10 minutes.
- **[Vimeo: Improving load balancing with a new consistent-hashing algorithm](https://medium.com/vimeo-engineering-blog/improving-load-balancing-with-a-new-consistent-hashing-algorithm-9f1bd75709ed)** — bounded loads deployed in production HAProxy for video caching; great before/after load graphs.
- **[Lamping & Veach, A Fast, Minimal Memory, Consistent Hash Algorithm (jump hash)](https://arxiv.org/abs/1406.2294)** — the full algorithm fits on one slide; read to understand the fixed-pool trade-off.
- **[Discord: How Discord Scaled Elixir to 5,000,000 Concurrent Users](https://discord.com/blog/how-discord-scaled-elixir-to-5-000-000-concurrent-users)** — consistent-hash rings for routing guild processes, including the ring-lookup performance problems they hit and fixed.
- **[Maglev: A Fast and Reliable Software Network Load Balancer (NSDI 2016)](https://research.google/pubs/maglev-a-fast-and-reliable-software-network-load-balancer/)** — Google's LB hashing design; read section 3.4 for the table-population algorithm.
- **[Cassandra docs: virtual nodes / token allocation](https://cassandra.apache.org/doc/latest/cassandra/architecture/dynamo.html)** — how a real system exposes vnode count (`num_tokens`) and why the default moved from 256 to 16.
