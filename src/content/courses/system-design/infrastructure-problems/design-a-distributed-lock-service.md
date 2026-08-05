---
title: "Design a Distributed Lock Service"
description: "Chubby/etcd territory: leases and fencing tokens, the Redlock critique as a worked failure scenario, consensus-backed lock state, and herd-safe release."
order: 8
status: complete
chapterType: problem
difficulty: advanced
tags: [locking, consensus, leases, fencing, coordination]
companies: [Google, Amazon, Uber, Stripe, Atlassian, Netflix]
---

## Problem Statement

Design a service that grants exclusive locks to clients spread across a distributed system: elect one leader among N replicas of a scheduler, ensure exactly one worker migrates a shard at a time, guard a cron job so it fires once per fleet. Google's Chubby is the canonical example; ZooKeeper and etcd are the open-source descendants — and Chubby's authors note that what teams *actually* consumed it for, more than locking, was leader election and small-file config, which shapes the design.

The interviewer's trap is sitting in plain sight: in an asynchronous network with process pauses, **a lock service alone cannot make your data safe**. The client can be alive, hold a valid-looking lock, and still be wrong about it. The chapter's punchline — fencing tokens enforced *at the protected resource* — is the difference between a senior answer and a staff answer.

## Functional Requirements

- `acquire(name, ttl)` — take a named lock with a lease; immediate-fail or blocking-wait modes.
- `renew(lease)` / `release(lease)` — extend or give up a held lock.
- **Ephemeral ownership**: locks tied to a client session auto-release when the client dies (heartbeat loss).
- `watch(name)` — notify waiters on release instead of making them poll.
- Every grant returns a **fencing token** — a strictly monotonically increasing integer per lock.
- Inspection: who holds what, since when, queue of waiters (operators live in this view).

## Non-Functional Requirements

State the two correctness properties precisely — interviewers listen for this:

- **Safety (mutual exclusion):** at no point do two clients both *act* as holder of the same lock — enforced end-to-end via fencing, not just inside the service.
- **Liveness (deadlock freedom):** every acquire request is eventually decided, and a lock whose holder dies is eventually released (leases guarantee this without human intervention).

Plus: the service survives minority node failure (2 of 5) with no data loss; acquire p99 < 50 ms in-region; the service is a Tier-0 dependency, so its own availability target exceeds every client's.

## Capacity Estimation

Lock services are deliberately **small and coarse-grained** — Chubby's stated philosophy. Every state change is a consensus write (one round of Raft replication, majority fsync), so the write ceiling is the ceiling:

- 5-node ensemble, consensus commit ≈ 1–2 ms (in-region RTT + fsync) → **~10K writes/s** practical ceiling on the leader
- 10K distinct locks held fleet-wide, TTL 10 s, renew every TTL/3 ≈ 3.3 s → 10K / 3.3 ≈ **3K renew writes/s** — renewals dominate, which is why TTL choice is a capacity decision, not a tuning detail
- Acquire/release churn: 500/s at steady state; reads (who-holds-X) serve from leader memory or lease-safe follower reads — effectively free at this scale
- **Watch fan-out:** 5K watchers on a hot lock (a leader key) × 1 release = 5K notifications in one burst. Notifications are tiny (~100 B → 0.5 MB), but the *reaction* to them is the real problem (see herd effect below)

Sizing summary: one 5-node cell handles ~6.5K writes/s of the 10K budget. If someone proposes per-request locks (100K/s fine-grained), the answer is "wrong tool" — that workload belongs in the datastore's own concurrency control, not a consensus-backed lock service.

## API Design

```
POST /v1/locks/{name}/acquire   { "ttl_s": 10, "wait": true, "session": "s-19" }
  → 200 { "lease_id": "l-77", "fencing_token": 34, "expires_at": ... }
  → 409 { "holder": "s-04", "watch_url": ... }          # wait=false

POST /v1/leases/{lease_id}/renew      → 200 { "expires_at": ... }
DELETE /v1/leases/{lease_id}          → 204                # release
GET  /v1/locks/{name}/watch           # long-poll / gRPC stream: fires on release
```

Two API philosophies exist: **session-scoped** (ZooKeeper: one heartbeat per client session, all its ephemeral locks live and die together — N locks cost 1 renewal stream) and **per-lease** (etcd: each lease independently renewed, finer blast radius, chattier). We use sessions for cheap renewal with per-lock lease IDs for individual release — the etcd model where many locks can attach to one lease captures both.

## Data Model

The lock table is a **replicated state machine driven by a Raft log** (see [Raft in Depth](/courses/system-design-patterns/consensus-and-coordination/raft-in-depth/) for the log machinery):

```
locks:    name → { holder_session, lease_expiry, fencing_counter }
sessions: id   → { last_heartbeat, ephemeral_locks[], ttl }
waiters:  name → ordered queue of (session, sequence_no)
```

Every mutation — acquire, renew, release, session-expiry — is a log entry committed by majority before it takes effect, so a leader crash never forgets a granted lock. The `fencing_counter` increments on **every** grant of that name and is durable in the same log entry as the grant: two grants can never share a token, and tokens never go backwards, even across service-leader failovers.

**Why leases, not locks?** A pure lock (held until released) plus a dead client equals a permanent deadlock — the service cannot distinguish "crashed" from "slow" (that's FLP impossibility territory). A lease converts the problem to time: hold-until-expiry-unless-renewed gives liveness. The cost: safety now depends on time too, which is exactly the hole fencing plugs.

## High-Level Design

```mermaid
flowchart LR
  C1[Client A] & C2[Client B] --> L[Raft leader]
  L <-->|log replication| F1[Follower] & F2[Follower] & F3[Follower] & F4[Follower]
  L -->|watch events| C2
  C1 -->|"write(data, token=33)"| R[(Protected resource)]
  R -->|"reject: seen 34"| C1
```

Clients talk to the Raft leader (followers redirect). Grants, renewals, and expiries commit through the log; watches are served as push notifications from the leader's committed state. The right-hand edge is the part most candidates omit: the **protected resource validates fencing tokens**, rejecting any write carrying a token lower than the highest it has seen.

### The fencing token section (the part that wins the interview)

Worked failure scenario — walk it step by step:

```mermaid
sequenceDiagram
  participant A as Client A
  participant LS as Lock service
  participant B as Client B
  participant S as Storage
  A->>LS: acquire(lock) → token 33, TTL 10s
  Note over A: stop-the-world GC pause, 40s
  LS->>LS: lease expires at t+10s
  B->>LS: acquire(lock) → token 34
  B->>S: write(token 34) — accepted, S records 34
  Note over A: GC ends; A still believes it holds the lock
  A->>S: write(token 33)
  S-->>A: REJECTED (33 < 34)
```

Without the token check, A's write lands *after* B's and silently corrupts state — while every component behaved "correctly": the service expired the lease on time, B acquired legally, A was merely paused. No amount of cleverness inside the lock service fixes this, because A cannot learn its lease expired *during* a pause, and checking "am I still holder?" before writing just shrinks the race window (the pause can land between check and write). **Safety must be enforced where the write lands.**

This is the heart of Kleppmann's critique of Redis **Redlock**: Redlock (acquire a majority of N independent Redis nodes, each with a TTL) has no monotonic token, and its safety argument assumes bounded clock drift and bounded process pauses — i.e., a synchronous system model that real networks, VMs, and garbage collectors do not honor. A clock jump on one Redis node silently expires a lock early; a GC pause produces exactly the scenario above. Antirez's rebuttal argues such pauses/drift are rare and delimitable in practice — worth knowing both sides — but the design conclusion stands: **Redlock is fine for efficiency locks (avoid duplicate work), never for correctness locks (protect data) — for correctness you need consensus-backed grants plus fencing at the resource.**

> **Interview tip:** Classify the use case before choosing the tool: "Is this lock for *efficiency* (two workers doing the same job wastes money) or *correctness* (two writers corrupt data)?" That one question, asked out loud, organizes the entire Redis-vs-consensus decision and signals you've read the Kleppmann exchange.

> **Pitfall:** "The resource is a legacy FTP server / third-party API — it can't check tokens." Then a lock service cannot give you safety there, full stop. Honest answers: make operations idempotent, route all writes through a single gateway that does check tokens, or accept the documented race. Claiming the lock alone protects it is the wrong answer.

## Deep Dives & Bottlenecks

### Herd effect on release

1,000 clients wait on one lock. Naive design: release fires 1,000 watch events, 1,000 clients stampede acquire, one wins, 999 re-watch — O(N) work and one leader-write burst per handoff, forever. The ZooKeeper recipe: each waiter creates a **sequential ephemeral node** (`/lock/waiter-0007`) and watches only its immediate predecessor (`waiter-0006`). A release wakes exactly one client; the queue is FIFO; a waiter that crashes vanishes (ephemeral) and its successor's watch fires on the deletion, keeping the chain intact. Handoff becomes O(1) notifications. etcd's `Mutex` implements the same idea with lease-attached keys ordered by create-revision.

### The lock service as a SPOF

Everything coordinates through this service, so its failure is everyone's failure. Contain the blast radius:

- **Cells:** many small independent 5-node ensembles (per region, per product line — Chubby ran one cell per datacenter) instead of one global cluster. A cell outage strands only its tenants; there is no global coordination domain to lose.
- **Client-side grace:** on lock-service unavailability, current holders keep working until their *local* lease deadline (fencing still protects them); they must not fail instantly just because renewal is timing out. New acquisitions block — that's the availability you actually lose.
- **Ops discipline:** consensus systems die by quorum loss and misconfiguration, not load. Slow rolling restarts, never reconfigure below quorum margin, alarm on fsync latency (the silent killer of commit latency).
- **Read offload:** who-holds-X queries go to followers via lease-safe reads so a curious dashboard can't add load to the leader's write path.

### Client crashes between acquire and use

Client acquires, then crashes before doing the work: the lease expires after one TTL and the next waiter proceeds — pure liveness cost, size TTL as "how long may work stall after a holder dies." Nastier: client acquires, does *half* the work, dies. The lock never made the work atomic; the next holder must find a consistent state. So protected operations must be idempotent or resumable (write a journal/intent record under the same fencing discipline before mutating), and the new holder's higher token lets it safely overwrite the dead client's partial writes. The lock provides exclusion; **recoverability is the application's contract.**

> **Deep dive:** TTL selection is a two-sided risk. Short TTL (5 s): dead holders detected fast, but renewal traffic scales up and any 5 s pause/partition falsely expires a *live* holder — safe (fencing) but disruptive. Long TTL (60 s): calm, but a crashed leader stalls the system a full minute. Chubby's answer: long-ish sessions plus a `KeepAlive` jeopardy protocol where clients learn they're in danger and stop acting before expiry. There is no correct constant — say the trade-off.

## Trade-offs

| | Redis SET NX / Redlock | ZooKeeper | etcd |
|---|---|---|---|
| Backing guarantee | TTL on 1 or majority-of-N Redis; timing assumptions | ZAB consensus | Raft consensus |
| Fencing token | Not built-in (must bolt on, hard to make monotonic) | zxid / node czxid | ModRevision (native, monotonic) |
| Liveness on client death | TTL expiry | Session ephemeral nodes | Lease expiry |
| Herd-safe queue | DIY | Sequential ephemeral recipe | Native `Mutex` (create-revision order) |
| Latency / throughput | ~0.5 ms, very high | 1–5 ms, ~10K writes/s | 1–5 ms, ~10K writes/s |
| Right use | Efficiency locks, dedupe, rate limiting | Correctness locks, elections (JVM ecosystems) | Correctness locks, elections (cloud-native; it's what Kubernetes trusts) |

Other axes: **session-based renewal** (one heartbeat, N locks — cheap, but session loss drops everything at once) vs **per-lease** (isolated, chattier). **Blocking acquire with queue** (fair, FIFO, more server state) vs **fail-fast + client retry** (simple, unfair under contention, retry-storm risk — cap with jittered backoff, same discipline as [rate limiter](/courses/system-design/foundational-problems/design-a-rate-limiter/) clients).

## Interview Follow-up Questions

**"Client A's lease expires during a 40 s GC pause, B takes the lock, then A wakes and writes. What exactly protects the data?"**
Only the fencing check at the storage layer: A carries token 33, storage has already accepted B's 34 and rejects anything lower. The lock service can't help — it behaved correctly, and A had no opportunity to learn it lost the lease. This is why token validation must live at the resource.

**"Why is Redlock's safety disputed, and when is it still fine?"**
Its mutual-exclusion argument requires bounded clock drift and bounded pauses — assumptions outside the asynchronous model, violated by NTP steps, VM migrations, and GC — and it produces no monotonic token for downstream enforcement. It remains a fine *efficiency* lock: worst case of a rare double-grant is duplicated work, and you keep Redis's sub-ms latency.

**"How does the service distinguish a slow client from a dead one — and what if it's wrong?"**
It can't, fundamentally (failure detection in async systems is only ever a timeout). Leases make wrongness bounded and recoverable: mistaking slow-for-dead falsely releases a live holder — disruptive but safe, because fencing blocks its late writes; mistaking dead-for-slow just delays the next holder by up to one TTL.

**"Why must fencing tokens come from the consensus log rather than a Redis INCR on the side?"**
The token's only property is strict monotonicity across *all* failures. A side-channel counter can regress on failover (async replica missing the last increments), which can hand two holders the same token — silently disabling fencing. Committing counter-increment and grant in one log entry makes regression impossible.

**"Leader election for your own service X — use this lock service or embed Raft in X?"**
Lock service: near-zero code, but adds a hard runtime dependency and the lease-expiry detection lag. Embedded Raft: self-contained and gives X's replicas a consistent log to build on — at the cost of running consensus yourself. Rule of thumb: many small services → shared lock service (that's exactly why Chubby existed); a core stateful system that already replicates data → embed.

**"A network partition splits your 5-node cell 2/3. What do clients on each side see?"**
Majority side: full service after a leader election (if needed). Minority side: no writes — acquires, renews, releases all fail; holders connected there keep working locally until lease deadline, then must stop acting (they can't renew, and the majority side may re-grant with a higher token). Safety holds throughout; availability is lost only for minority-side coordination.

**"Can watch delivery lag break safety?"**
No — watches are a liveness optimization only. A waiter that never gets the event just acquires later (or its long-poll times out and retries). Safety never depends on notification timing; it depends on committed grants and fencing. If a design makes safety depend on a watch arriving, that's the bug to call out.

## Resources

- [The Chubby lock service for loosely-coupled distributed systems (Burrows, OSDI '06)](https://static.googleusercontent.com/media/research.google.com/en//archive/chubby-osdi06.pdf) — the origin: coarse-grained philosophy, sessions/jeopardy, and the admission that clients mostly wanted election + config.
- [How to do distributed locking — Martin Kleppmann](https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html) — the fencing-token argument and Redlock critique this chapter's core scenario is built on; read it verbatim before an interview.
- [Is Redlock safe? — antirez](http://antirez.com/news/101) — the rebuttal; knowing both sides lets you present the controversy instead of a slogan.
- [ZooKeeper recipes: locks](https://zookeeper.apache.org/doc/current/recipes.html) — the sequential-ephemeral-node lock recipe and the herd-effect avoidance pattern, straight from the source.
- [etcd API guarantees](https://etcd.io/docs/v3.5/learning/api_guarantees/) — the revision/lease semantics that make etcd's fencing tokens (ModRevision) trustworthy.
- [In Search of an Understandable Consensus Algorithm (Raft paper)](https://raft.github.io/raft.pdf) — the replication machinery under the lock table; pairs with the [Raft in Depth](/courses/system-design-patterns/consensus-and-coordination/raft-in-depth/) chapter.
