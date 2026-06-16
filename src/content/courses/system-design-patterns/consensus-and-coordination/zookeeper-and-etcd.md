---
title: "ZooKeeper & etcd"
description: "Coordination services in practice: data models, watches, sessions and leases, and the recipes built on them."
order: 4
status: stub
chapterType: pattern
difficulty: intermediate
tags: [zookeeper, etcd, coordination, watches, leases]
companies: [Yahoo, Kafka, Kubernetes, HashiCorp]
---

## What & Why

- The role: outsource the hard consensus problems to one hardened service, then build locks, elections, and config on top
- ZooKeeper (ZAB protocol, znode tree) vs etcd (Raft, flat keyspace + MVCC revisions) — history and design contrasts
- Who depends on them: Kafka (historically), HBase, Hadoop on ZK; Kubernetes entirely on etcd

## How It Works

- ZooKeeper primitives: persistent/ephemeral/sequential znodes, watches (one-shot), sessions and session expiry
- etcd primitives: leases, watch streams (resumable via revisions), transactions (compare-and-swap on revisions)
- Recipes walked through: leader election (ephemeral-sequential), distributed lock with herd avoidance, service registry

## Variations & Alternatives

- Consul's take: integrated service discovery + health checks + KV
- Kafka's KRaft: removing ZooKeeper by embedding consensus — why the industry trend is inward
- Database-as-coordinator (Postgres advisory locks) for small-scale pragmatism

## Where It Shows Up in Interviews

- "Where do you store cluster metadata / who assigns shards?" — the answer is usually one of these
- Using etcd/ZK correctly in your HLD without making it a bottleneck or SPOF
- The watch-based cache-invalidation and config-push discussion

## Trade-offs & Failure Modes

- Write throughput ceilings (single Raft/ZAB group) — why you don't put data-plane traffic through them
- Session expiry vs GC pauses: ephemeral nodes vanishing while the owner still runs (fencing again)
- The herd effect on watches; etcd's mvcc compaction and the db-size operational trap

## Interview Follow-up Questions

- 5-7 pushes: ZK vs etcd choice, what happens on session expiry, why Kafka moved to KRaft, watch scalability limits
- Each with a 1-3 sentence model answer

## Resources

- The ZooKeeper paper and its recipes page, etcd docs on leases/watches/transactions
- The Chubby paper (the ancestor of both) and Kafka's KRaft design KIP-500
