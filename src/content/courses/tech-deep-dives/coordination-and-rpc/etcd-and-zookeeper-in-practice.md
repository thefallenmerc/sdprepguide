---
title: "etcd & ZooKeeper in Practice"
description: "Raft and ZAB consensus applied: leader election, distributed locks, service discovery, and config watching with real coordination stores."
order: 1
status: stub
chapterType: concept
difficulty: advanced
tags: [etcd, zookeeper, raft, consensus, coordination]
---

## What & Why

- Every "who is the leader?" and "is this config current everywhere?" question in a distributed design lands on a coordination store — etcd (Kubernetes) or ZooKeeper (Kafka's past, HBase).
- These are consensus made usable: a small, strongly-consistent kv store with watches and sessions/leases, not a general database.

## How It Works

- Consensus underneath: Raft (etcd) vs ZAB (ZooKeeper) at working-knowledge depth — leader-based log replication, majority quorum, why writes need the leader.
- The primitive toolkit: etcd leases + compare-and-swap and ZooKeeper ephemeral + sequential znodes; watches for change notification.
- Recipes built from primitives: leader election (ephemeral/lease-held key), distributed locks (sequential nodes to avoid herd), service registry (ephemeral registrations), config distribution (watch a prefix).
- Session semantics: heartbeats, lease/session expiry on partition, and why a "dead" leader may still think it's alive (fencing again).

## Variations & Alternatives

- Consul's take (Raft + health-checking-first discovery); Kafka and ClickHouse migrating off ZooKeeper to internal Raft — the trend of embedding consensus.
- When Redis or Postgres advisory locks are honestly enough.

## Where It Shows Up in Interviews

- "How does exactly one worker run the cron?" and "how do services find each other?" — recipes from this chapter.
- etcd-in-Kubernetes questions: what breaks when etcd is slow or loses quorum.

## Trade-offs & Failure Modes

- Write throughput bounded by consensus round-trips — keep coordination data tiny and low-churn.
- Watch herds after leader failover; session-expiry false positives during GC pauses ejecting healthy leaders.
- Running your own quorum: 3 vs 5 nodes, cross-AZ latency, disk fsync sensitivity.

## Interview Follow-up Questions

- Why must the lock recipe use sequential nodes instead of everyone watching one lock node?
- The elected leader is partitioned but still processing — what prevents split-brain damage downstream?
- Why is etcd wrong as your application database even though it's strongly consistent?

## Resources

- Curated links: Raft paper + visualization (thesecretlivesofdata), ZooKeeper recipes docs, etcd docs (leases, concurrency API), Kleppmann on fencing.
