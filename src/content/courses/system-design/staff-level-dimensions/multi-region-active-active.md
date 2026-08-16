---
title: "Multi-Region Active-Active"
description: "Running live in multiple regions: the topology ladder from passive DR to active-active, conflict resolution, geo-routing, and failover that actually works."
order: 1
status: complete
chapterType: concept
difficulty: advanced
tags: [multi-region, replication, failover, conflict-resolution, disaster-recovery]
companies: [Netflix, Amazon, Google, Uber, Stripe, Cloudflare]
---

## What & Why

"Now make it survive a region failure" is the canonical staff-level escalation to any completed design. Three distinct forces push a system multi-region, and a strong answer names which one applies before choosing a topology:

1. **Latency.** Speed of light is non-negotiable: ~70 ms RTT US-East ↔ EU-West, ~180–230 ms US-East ↔ Mumbai or Sydney. If your product is interactive and global, a single region means a large fraction of users pay 150+ ms before your service does any work.
2. **Disaster recovery.** Regions do fail — AWS us-east-1 has had multi-hour, multi-service outages (December 2021, June 2023, October 2025). If your availability target is beyond ~99.95%, the error budget cannot absorb a region-length outage.
3. **Data residency.** GDPR, India's DPDP, and China's PIPL can require certain user data to be stored in-region. That forces regional infrastructure regardless of latency or DR goals — see [/courses/system-design/staff-level-dimensions/designing-for-privacy-and-compliance/](/courses/system-design/staff-level-dimensions/designing-for-privacy-and-compliance/).

The core cost of going active-active is that your data layer must now answer: *what happens when two regions accept a write to the same key at the same time?* Every topology below is a different answer to that question.

> **Interview tip:** The staff answer includes the option of *not* doing it. "This system's SLO is met by single-region multi-AZ plus a warm standby with a 15-minute RTO; full active-active doubles infra cost and adds conflict resolution we don't need" is a stronger opening than jumping straight to global active-active.

### The topology ladder

| Topology | What runs in region 2 | RTO (time to recover) | RPO (data loss window) | Cost vs single region |
|---|---|---|---|---|
| Backup & restore | Nothing; backups shipped cross-region | Hours–days | Hours (since last backup/WAL ship) | ~1.05x |
| Pilot light | Data replicated; core services on, fleet off | 30–60 min | Seconds–minutes (async lag) | ~1.1–1.2x |
| Warm standby | Scaled-down full copy, no live traffic | 5–15 min | Seconds–minutes | ~1.3–1.6x |
| Active-passive (hot standby) | Full-size copy, idle | ~1–5 min (routing flip) | Seconds | ~1.8–2x |
| Active-active | Full copy serving live traffic | Seconds–minutes (drain) | ~0 for replicated writes; lag window for in-flight | 2x+ infra, plus egress and complexity |

Active-active's underrated advantage over a hot standby: the "standby" is continuously proven by real traffic. A passive region that has never served production load fails in creative ways on the day you need it.

## How It Works

An active-active deployment has three moving parts: request routing, data replication, and failover mechanics.

```mermaid
flowchart TB
  U1[Users - Americas] -->|geo-DNS / anycast| LB1
  U2[Users - Europe] -->|geo-DNS / anycast| LB2
  subgraph R1[Region us-east-1]
    LB1[Edge / LB] --> S1[Stateless services]
    S1 --> D1[(DB - home for US users)]
    S1 --> C1[(Cache)]
  end
  subgraph R2[Region eu-west-1]
    LB2[Edge / LB] --> S2[Stateless services]
    S2 --> D2[(DB - home for EU users)]
    S2 --> C2[(Cache)]
  end
  D1 <-->|async bidirectional replication| D2
```

### Request routing

- **Geo-DNS** (Route 53 latency/geolocation policies): resolves the same hostname to the nearest healthy region. Simple, but failover speed is bounded by DNS TTLs — and resolvers that ignore your 60 s TTL can pin clients to a dead region for many minutes.
- **Anycast** (Cloudflare, Google front ends, AWS Global Accelerator): one IP advertised via BGP from many edge sites; the network routes each packet to the nearest one. Failover is a BGP withdrawal — seconds, no client cooperation needed — and you keep static IPs.
- **Session affinity:** stateless services don't care which region serves a user, but stateful flows (a WebSocket, an in-progress checkout) do. Common answer: route by user's *home region* at the edge — the gateway looks up the user's home from a small, globally replicated directory and proxies cross-region if needed.

### The data problem — four answers

This is where the design lives or dies. Ranked from weakest to strongest consistency:

**1. Async bidirectional replication + conflict resolution.** Both regions accept writes to any key; replication streams cross both ways with typical lag of 100 ms–2 s. Concurrent writes to the same key conflict, and you must pick a resolution policy: last-writer-wins (LWW) with timestamps (silently drops one write — clock skew makes "last" a lie), or application-level merge. DynamoDB Global Tables and Cassandra multi-DC work this way (LWW by default).

**2. CRDTs.** Conflict-free replicated data types make merge mathematically commutative: counters (increments from both regions sum), observed-remove sets, LWW-registers with vector clocks. Redis Enterprise CRDBs and Riak use these. Great for likes, presence, carts; useless for invariants like "account balance ≥ 0" — CRDTs guarantee convergence, not constraint preservation. Details in [/courses/system-design-patterns/partitioning-and-replication/conflict-resolution-and-crdts/](/courses/system-design-patterns/partitioning-and-replication/conflict-resolution-and-crdts/).

**3. Region-pinned (home-region) data.** Avoid conflicts *by construction*: every entity has exactly one home region that accepts its writes; other regions hold read replicas and forward writes home. There is never a concurrent-write conflict because there is never a second writer. This is the pragmatic mainstream — most "active-active" systems at Uber, Slack, and Stripe scale are really this.

**4. Global consensus (Spanner-style).** Every write commits via Paxos/Raft across regions, so there is one serializable order globally. Spanner makes this bearable with **TrueTime**: GPS + atomic clocks give each node a bounded clock-uncertainty interval ε (single-digit ms); a transaction waits out ε before making its commit timestamp visible ("commit wait"), which buys external consistency without a global lock. The price: every write pays a cross-region round trip — 50–120 ms commit latency in a multi-continent config. CockroachDB offers the same shape without TrueTime by leaning on NTP-bounded clocks and Raft leaseholders.

| Approach | Write conflicts | Write latency | Region-loss data loss | Fits |
|---|---|---|---|---|
| Async bidirectional + LWW | Resolved (lossy) | Local (~1 ms) | Rep-lag window | Profiles, preferences |
| CRDTs | Merged (lossless for supported types) | Local | Rep-lag window | Counters, sets, presence |
| Home-region pinning | Impossible | Local for home users; +RTT for roamers | Lag window for that region's homed data | Most user-owned data |
| Global consensus | Impossible | +cross-region RTT (50–120 ms) | ~0 (majority survives) | Ledgers, control planes, inventory |

> **Deep dive:** The mature answer mixes these *per table*. A payments system pins ledger writes to a home region (or uses consensus), lets session/preference data be LWW, and makes engagement counters CRDTs. "Which of your tables can tolerate LWW?" is the question behind the question.

### The split-brain scenario, walked through

A network partition — not a region death — is the nastiest case: both regions are alive, can't see each other, and both keep accepting writes.

```mermaid
sequenceDiagram
  participant UA as User A (US)
  participant US as us-east-1
  participant EU as eu-west-1
  participant UB as User B (EU)
  Note over US,EU: Inter-region link partitions - replication halts
  UA->>US: Book seat 14A (succeeds locally)
  UB->>EU: Book seat 14A (succeeds locally)
  Note over US,EU: Both regions believe 14A is theirs
  Note over US,EU: Partition heals - replication resumes
  US->>EU: replicate booking(14A, A)
  EU->>US: replicate booking(14A, B)
  Note over US,EU: Conflict detected: LWW silently cancels one booking,<br/>or app-level reconciliation compensates (refund + rebook)
```

Defenses, in order of preference:

1. **Don't share writable keys across regions** (home-region pinning): during the partition, each region can still serve its own homed users; roaming users' writes fail fast or queue.
2. **Leases + fencing tokens** for anything singleton (job schedulers, primaries): a region must hold an unexpired lease to act as writer, so at most one side proceeds — see [/courses/system-design-patterns/consensus-and-coordination/distributed-locks-and-fencing-tokens/](/courses/system-design-patterns/consensus-and-coordination/distributed-locks-and-fencing-tokens/).
3. **Quorum/consensus** for data that must never fork: the minority side loses write availability, by design (the CP choice — [/courses/system-design-patterns/distributed-fundamentals/cap-theorem-and-pacelc/](/courses/system-design-patterns/distributed-fundamentals/cap-theorem-and-pacelc/)).
4. **Detect and reconcile after:** log conflicting versions (vector clocks / CDC streams), run a reconciliation job, and compensate business-side (Sagas, refunds, apology emails). Honest designs budget for this.

### Failover mechanics

Failing over is a *sequence*, not a switch:

1. **Detect** — external health checkers in ≥3 vantage points, majority vote, checking a deep-health endpoint (DB reachable, not just "LB says 200"). Target detection in ≤30–60 s without flapping.
2. **Decide** — automated for clear-cut region death; human-in-the-loop for gray failures (elevated errors, partial partition). Netflix treats region evacuation as a practiced, push-button, human-initiated operation.
3. **Drain and shift** — flip geo-DNS weights or withdraw anycast routes; surviving regions must have headroom for the failed region's load (with N=2 regions each must run ≤50% utilization, or you must shed load — [/courses/system-design-patterns/load-balancing-and-traffic/backpressure-and-load-shedding/](/courses/system-design-patterns/load-balancing-and-traffic/backpressure-and-load-shedding/)).
4. **Re-home data** — promote replicas for users homed in the dead region; writes in the replication-lag window (your RPO, e.g. "p99 lag 800 ms ⇒ we lose ≤1 s of that region's writes") are unavailable until recovery.
5. **Reconcile after recovery** — when the failed region returns, it has writes the world never saw and has missed everything since. Replay both directions via replication logs, resolve conflicts by policy, *then* slowly shift traffic back.

### Capacity and cost flavor

- **Replication bandwidth:** 20k writes/s × 2 KB average row ≈ 40 MB/s ≈ 320 Mbps sustained cross-region per direction. At ~$0.02/GB inter-region, that's ~3.4 TB/day ≈ **$2k+/month just in replication egress** — before caches, logs, and backups.
- **Write latency tax:** home-region writes stay ~1–5 ms; consensus writes pay +1 RTT (70–200 ms). Read-local keeps p50 reads fast everywhere — which is exactly why read-local/write-home is the default shape.
- **Fleet math:** surviving-region headroom means you buy ~2x capacity to safely use ~1x. Three regions at ≤66% each soften this — one reason cell-based shops prefer 3+ regions.

## Variations & Alternatives

- **Read-local / write-home:** full read replicas everywhere, writes forwarded to the entity's home region. Users get fast reads globally; the rare roaming writer pays one RTT. Add **read-your-writes** patching (route a user's reads to home briefly after a write, or use session tokens) to hide replica lag — see [/courses/system-design-patterns/distributed-fundamentals/consistency-models/](/courses/system-design-patterns/distributed-fundamentals/consistency-models/).
- **Cell-based architecture:** partition users into self-contained cells (own compute + data); a region is a set of cells. Blast radius of any failure = one cell, and region evacuation = re-homing cells. This is the AWS/Slack/DoorDash framing — [/courses/system-design-patterns/architecture-patterns/cell-based-architecture/](/courses/system-design-patterns/architecture-patterns/cell-based-architecture/).
- **Dynamo-style full active-active** (any region writes any key, vector clocks + read repair) vs **synchronous cross-region quorum** (Spanner/CockroachDB): availability-first vs correctness-first; quantify the latter's 50–120 ms write cost when you propose it.
- **Follow-the-sun active-passive:** one live region whose identity migrates with daylight/traffic — occasionally right for B2B products with strong regional daily cycles.
- **Static stability:** design each region to keep running (degraded) when it *can't* reach the others — no cross-region synchronous dependency on the request path. This is an AWS Well-Architected pillar and a great term to drop precisely.

## Where It Shows Up in Interviews

- **The universal follow-up:** after any HLD, "now survive the loss of us-east-1." Your answer should produce numbers (RTO, RPO) not vibes.
- **Prompts where it's core:** payments ([/courses/system-design/commerce-and-transactions/design-a-payment-system/](/courses/system-design/commerce-and-transactions/design-a-payment-system/) — ledgers must not fork), chat ([/courses/system-design/messaging-and-realtime/design-whatsapp/](/courses/system-design/messaging-and-realtime/design-whatsapp/) — users roam), ticket/flash sales (single contended inventory vs global users).
- **RPO/RTO negotiation:** interviewers probe whether you'll differentiate subsystems — "likes can lose a second of writes; the ledger can lose none" is the expected shape.
- **Residency twists:** "EU user data must stay in the EU — what changes?" (home-region becomes a legal constraint, not just a latency optimization).

> **Pitfall:** Saying "we'll use DynamoDB Global Tables, so multi-region is handled." Global Tables are async + LWW — that's a specific consistency/conflict posture, and for payments-shaped data it's the *wrong* one. Name the conflict semantics of whatever managed product you invoke.

## Trade-offs & Failure Modes

- **Async replication = a data-loss window.** Region loss forfeits the lag window of that region's un-replicated writes. Put a number on it (p99 lag) and state which data can tolerate it.
- **Split-brain** — walked through above. The failure isn't the partition; it's discovering your reconciliation story doesn't exist during one.
- **Correlated failure via shared control planes:** geo-DNS, feature flags, auth, and config services are often accidentally single-region. A region failover that depends on a control plane *in the failed region* is a classic postmortem plot.
- **Cache-coherence surprises:** regional caches aren't in the replication stream; after failover, stale caches in the surviving region serve pre-failover data. Version your cache keys or scope TTLs to lag tolerance.
- **Untested failover is fiction.** Netflix's answer is routine chaos: regional evacuation drills (Chaos Kong) on production, monthly. Game days that only run in staging validate nothing about DNS TTL behavior, real client retry storms, or the runbook's human steps — see [/courses/system-design-patterns/resilience-and-reliability/chaos-engineering/](/courses/system-design-patterns/resilience-and-reliability/chaos-engineering/) and [/courses/system-design-patterns/resilience-and-reliability/disaster-recovery/](/courses/system-design-patterns/resilience-and-reliability/disaster-recovery/).
- **Cost honesty:** 2x+ infrastructure, sustained inter-region egress, and — the part budgets miss — doubled operational surface: every deploy, migration, and incident now has a cross-region dimension.

> **Deep dive:** Schema migrations in active-active are their own hazard. A migration applied region-by-region means replication briefly flows between different schemas; you need forward/backward-compatible changes (expand → migrate → contract) or replication breaks mid-rollout — the same discipline as [/courses/system-design-patterns/storage-engines/serialization-and-schema-evolution/](/courses/system-design-patterns/storage-engines/serialization-and-schema-evolution/).

## Interview Follow-up Questions

**"US-East just died. Walk me through the next 10 minutes."**
T+0–60 s: external health checks from 3 vantage points agree; alert fires. T+1–3 min: runbook decision (auto for hard-down); DNS weights flip / anycast withdrawn; EU region pre-scaled headroom absorbs load, shedding low-priority traffic if needed. T+3–8 min: promote replicas for US-homed entities, accepting RPO = p99 replication lag (~1 s of US writes unavailable); invalidate suspect caches. T+8–10 min: verify SLIs, comms out. Reconciliation of the lag window happens after the region returns, not now.

**"Which tables can be LWW and which must never be?"**
LWW: single-owner, low-contention, overwrite-semantics data — profiles, settings, device tokens. Never-LWW: anything with an invariant or arithmetic — ledgers, inventory, uniqueness (usernames). For those, pin to a home region or use cross-region consensus, and accept the latency or availability cost explicitly.

**"A user flies Delhi → New York mid-session. What breaks?"**
Nothing should: geo-routing sends them to us-east, reads hit the local replica, writes are proxied to their Delhi home region (+~200 ms per write, usually fine). If they *relocate*, run an explicit re-homing workflow: quiesce writes briefly, verify replication caught up, flip the home pointer atomically in the directory, resume. Never re-home implicitly on travel — flapping home regions recreates the conflict problem.

**"Why not just do synchronous replication and avoid all conflict handling?"**
Because every write then pays cross-region RTT (70–200 ms) and a partition makes the minority side unavailable for writes. That's the right trade for a ledger or control plane; it's the wrong trade for a feed or chat where local-write latency and availability matter more than a forked like-count. PACELC, applied per dataset.

**"How do you actually know failover works?"**
Only by doing it: scheduled production region-evacuation drills (Netflix does this monthly), where success criteria are measured RTO/RPO, not "the runbook exists." Between drills: continuous replication-lag SLOs, restore-from-backup tests, and failover automation exercised in every deploy pipeline against a staging cell.

**"What's your RPO if replication lag spikes to 30 s during an incident — and who finds out?"**
RPO *is* current replication lag, so it must be a first-class SLI with an alert threshold tied to the stated RPO (e.g. page at lag > 5 s if RPO promise is 10 s). If lag exceeds RPO, you're out of contract and may choose to degrade: block risky writes, or flip high-value flows to synchronous mode until lag recovers.

**"Two regions or three?"**
Two gives DR but ugly economics (each must hold 100% headroom) and no quorum tiebreaker — consensus systems need a third site anyway (even a witness-only region). Three regions at ≤66% utilization each, with quorum placement across them, is the sweet spot for consensus-backed data; latency-driven expansion beyond three is product-geography-driven.

## Resources

- [Active-Active for Multi-Regional Resiliency (Netflix Tech Blog)](https://netflixtechblog.com/active-active-for-multi-regional-resiliency-c47719f6685b) — the canonical writeup: why Netflix went active-active and how they route, replicate, and evacuate.
- [Chaos Engineering Upgraded / Chaos Kong (Netflix Tech Blog)](https://netflixtechblog.com/chaos-engineering-upgraded-878d341f15fa) — regional failure injection in production; the proof that failover must be exercised, not documented.
- [Spanner: Google's Globally-Distributed Database (OSDI 2012 paper)](https://research.google/pubs/spanner-googles-globally-distributed-database-2/) — read §3 on TrueTime and commit wait; the definitive "consistency across regions, priced in latency" design.
- [AWS Well-Architected: Disaster Recovery Options in the Cloud](https://docs.aws.amazon.com/whitepapers/latest/disaster-recovery-workloads-on-aws/disaster-recovery-options-in-the-cloud.html) — the backup/pilot-light/warm-standby/active-active ladder with RTO/RPO framing, straight from the vendor.
- [Amazon DynamoDB Global Tables documentation](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/GlobalTables.html) — read the conflict-resolution section to see LWW semantics stated plainly; useful to cite precisely in interviews.
- [Slack's Cellular Architecture (Slack Engineering)](https://slack.engineering/slacks-migration-to-a-cellular-architecture/) — cell-based isolation and drain-based failover as the practical evolution of multi-AZ/multi-region thinking.
- [How Uber Serves Over 40 Million Reads Per Second (Uber Engineering)](https://www.uber.com/blog/how-uber-serves-over-40-million-reads-per-second-from-online-storage/) — read-local patterns and cache consistency at multi-region scale.
- [Jepsen analyses (jepsen.io)](https://jepsen.io/analyses) — what LWW, sloppy quorums, and clock skew actually do to data under partition; sharpens every claim you'll make about conflict handling.
