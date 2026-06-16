---
title: "Persistence, Replication & Cluster"
description: "RDB vs AOF, async replication, Sentinel failover, and Redis Cluster's hash slots — what survives a crash and what doesn't."
order: 2
status: stub
chapterType: concept
difficulty: advanced
tags: [redis, persistence, replication, cluster, sentinel]
---

## What & Why

- The core question interviewers probe: is your Redis a cache (loss-tolerant) or a store (needs durability)? The config differs completely.
- Availability options ladder: single node → replica → Sentinel → Cluster.

## How It Works

- RDB: forked point-in-time snapshots, copy-on-write memory cost; AOF: append-only command log, fsync policies (`always`/`everysec`/`no`), rewrite compaction; hybrid RDB+AOF preamble.
- Replication: async by default, replication backlog, partial vs full resync, `WAIT` for semi-sync acknowledgment.
- Sentinel: quorum-based failure detection and promotion; Redis Cluster: 16384 hash slots, gossip, MOVED/ASK redirects, hash tags for multi-key ops.

## Variations & Alternatives

- Client-side vs proxy-based cluster routing (envoy/twemproxy) vs cluster-aware clients.
- Managed offerings (ElastiCache, Upstash) and what failover behavior they hide.

## Where It Shows Up in Interviews

- "What happens if Redis dies?" — the answer must branch on persistence config and replication mode.
- Sizing a cluster for a cache tier; explaining why multi-key transactions break under cluster mode.

## Trade-offs & Failure Modes

- Async replication = acknowledged writes lost on failover; split-brain windows and `min-replicas-to-write`.
- Fork-time latency spikes and 2x memory headroom for BGSAVE on write-heavy instances.
- Cluster resharding while serving traffic; hot slots from popular keys.

## Interview Follow-up Questions

- A client wrote to the master, master crashed before replicating — what does the application observe after failover?
- Why does Redis Cluster refuse cross-slot MGET, and how do hash tags work around it?
- Which fsync policy would you pick for a rate-limiter store vs a job queue?

## Resources

- Curated links: Redis persistence docs, Sentinel spec, Cluster spec/tutorial, Kleppmann-style analyses of Redis failover semantics (Redlock debate context).
