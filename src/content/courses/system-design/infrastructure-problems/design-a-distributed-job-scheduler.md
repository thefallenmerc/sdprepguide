---
title: "Design a Distributed Job Scheduler"
description: "Cron-as-a-service: sharded leader-elected triggering, lease + fencing execution, misfire policies, and honest at-least-once contracts."
order: 3
status: complete
chapterType: problem
difficulty: intermediate
tags: [scheduling, cron, leases, idempotency, timing-wheel]
companies: [Google, Amazon, Uber, Atlassian, Stripe]
---

## Problem Statement

Design cron-as-a-service: a multi-tenant platform where teams register jobs — one-shot ("run at T") and recurring ("`0 2 * * *`") — and the platform fires them on time, at scale, through scheduler crashes, and *approximately* once. Executions run on the tenant's worker fleet (or a shared one), with retries, timeouts, and observable run history.

The naive version is a single box running crond — a single point of failure capped at one machine's timers. The interview is about three hidden hard parts: **triggering exactly-once-ish** when multiple scheduler nodes exist for HA, **surviving worker death mid-job** without losing or double-running work, and **the thundering herd** at :00. The strongest signal you can send is honesty about guarantees: this platform promises at-least-once triggering with fencing and demands idempotent jobs — anyone promising true exactly-once execution of arbitrary side effects is bluffing.

## Functional Requirements

- **Job definition**: schedule (cron expression, fixed interval, or one-time timestamp), payload/command reference, timeout, retry policy (max attempts, backoff), concurrency policy (may run N overlapping instances, or forbid overlap), misfire policy (catch up vs skip), priority.
- **CRUD** on jobs; pause/resume; manual "run now".
- **Execution** on worker pools with per-run status: scheduled → dispatched → running → succeeded/failed/timed-out, plus retry lineage.
- **History & observability**: query runs, durations, failure reasons; alert hooks on N consecutive failures.
- **Multi-tenancy**: per-tenant quotas and isolation so one tenant cannot starve others.

Explicit contract with users (write it into the API docs, say it in the interview): **jobs must be idempotent** — the platform guarantees *at-least-once* execution per due time, with duplicates possible but rare and fenced.

## Non-Functional Requirements

- **Trigger accuracy**: fire within ~1–5 s of due time (this is cron, not high-frequency trading — say the tolerance out loud, it shapes the whole design).
- **No silently missed jobs**: a scheduler crash may *delay* triggers, never drop them; on recovery, the misfire policy decides catch-up vs skip.
- **Scale**: 100 M registered jobs, ~10 K job starts/sec sustained, with ~10× spikes at minute/hour boundaries.
- **Durability**: job definitions and run history in replicated storage; no state that lives only in a scheduler's memory.
- **Availability**: scheduler tier survives node loss via leadership failover in seconds.

## Capacity Estimation

- **Trigger rate**: 100 M jobs, average one run per 30 minutes → `100M / 1800 s ≈ 55K triggers/sec` average… but that average is a lie. Human-chosen crons pile onto :00 alignments: assume 20% of an hour's runs land in the top-of-hour second. `100M jobs × 2 runs/hr × 0.2 = 40M` runs at :00 — impossible as a spike; **jitter and smoothing are a capacity requirement, not a nicety** (see Deep Dives). Post-jitter design target: **~10 K dispatches/sec sustained, 100 K/sec for the worst smoothed minute**.
- **Due-scan cost (DB-polling design)**: with 16 shards each polling every 1 s for `next_run_at <= now LIMIT 5000`, an indexed range scan returns ≤ 5 K rows/shard/sec → ~80 K row-reads/sec — trivial for a partitioned Postgres/MySQL fleet.
- **Timer memory (in-memory wheel design)**: only materialize the next hour: `100M jobs × (8 B id + 8 B deadline + overhead ≈ 32 B) ≈ 3.2 GB` fleet-wide → ~200 MB per shard across 16 shards. Cheap; the hard part is rebuilding it on failover, not holding it.
- **Run history storage**: 10 K runs/sec × ~500 B/record × 86,400 s ≈ **430 GB/day**; 90-day retention ≈ **39 TB** → time-partitioned tables with roll-off, or archived to object storage.
- **Queue depth under worker outage**: 30-minute worker-pool outage backlogs `10K/s × 1800 s = 18 M` runs — the dispatch queue must absorb tens of millions of messages and drain by priority; this is exactly why dispatch goes through the [distributed message queue](/courses/system-design/infrastructure-problems/design-a-distributed-message-queue/) rather than RPC.

## API Design

```
POST /v1/jobs
{
  "name": "billing-rollup",
  "schedule": {"cron": "0 2 * * *", "tz": "UTC"},
  "payload": {"queue": "billing-workers", "args": {...}},
  "timeout_s": 3600,
  "retry": {"max_attempts": 5, "backoff": "exponential", "base_s": 30},
  "concurrency": "forbid_overlap",
  "misfire_policy": "fire_once_then_resume",   # or "skip" | "catch_up_all"
  "priority": "default"                         # critical | default | batch
}
GET  /v1/jobs/{id}            GET /v1/jobs/{id}/runs?since=...
POST /v1/jobs/{id}/run-now    POST /v1/jobs/{id}/pause
```

**Worker protocol** — leasing, never fire-and-forget:

```
claim(worker_id, queues) -> {run_id, payload, lease_token, lease_ttl_s: 60}
heartbeat(run_id, lease_token) -> {extend | abort}    # abort => stop, lease lost
complete(run_id, lease_token, result) -> ok | REJECTED_STALE_TOKEN
fail(run_id, lease_token, error) -> {retry_at | dead_lettered}
```

Every state-mutating call carries the **lease token (fencing token)**; the run store rejects calls bearing a stale token. This one field is what turns "two workers accidentally ran it" from a data-corruption incident into a no-op for the loser.

## Data Model

```sql
jobs(
  job_id PK, tenant_id, name, schedule, tz, payload_ref,
  timeout_s, retry_policy, concurrency_policy, misfire_policy,
  priority, status,                      -- active | paused
  next_run_at TIMESTAMP,                 -- ★ the driving column
  shard_id SMALLINT,                     -- hash(job_id) % num_shards
  version BIGINT                         -- optimistic concurrency
)
-- ★ the index the whole system runs on:
INDEX idx_due ON jobs (shard_id, next_run_at) WHERE status = 'active';

runs(
  run_id PK,                             -- deterministic: hash(job_id, scheduled_for)
  job_id, scheduled_for, attempt,
  state,        -- scheduled → dispatched → running → succeeded | failed | timed_out
  lease_token BIGINT, lease_expires_at,
  worker_id, started_at, finished_at, error,
  UNIQUE (job_id, scheduled_for, attempt)   -- ★ dedupes double-triggers at the DB
)
```

Two rows of this schema do the heavy lifting: the **partial index on `(shard_id, next_run_at)`** makes "what's due on my shard" an O(due) range scan, and the **unique key on `(job_id, scheduled_for)`** makes duplicate triggering collapse into a constraint violation instead of a duplicate execution. Recurring jobs compute `next_run_at` from the cron expression when a trigger is enqueued (not when the run finishes — otherwise a 2-hour job with a 1-hour schedule silently halves its frequency, unless `forbid_overlap` says otherwise).

## High-Level Design

```mermaid
flowchart TB
  U[Control plane API] --> DB[(Jobs store<br/>sharded, replicated)]
  subgraph Sched [Scheduler tier - 16 shards]
    S1[Shard 0 leader<br/>in-memory timing wheel]
    S2[Shard 1 leader]
    S3[Shard N leader]
  end
  ZK[Coordination: etcd/ZooKeeper<br/>per-shard leader election + fencing epochs] --- Sched
  DB -->|load next hour of due jobs| S1 & S2 & S3
  S1 & S2 & S3 -->|"enqueue run (idempotent: run_id)"| Q[[Dispatch queues<br/>per priority — see message-queue chapter]]
  Q --> W1[Worker pool A]
  Q --> W2[Worker pool B]
  W1 & W2 -->|claim / heartbeat / complete<br/>with lease token| RS[(Runs store)]
  RS -->|status, history| U
  RP[Reaper] -->|expire dead leases → retry| RS
```

**Flow**: the control plane writes job definitions with a precomputed `shard_id`. Each shard has one **elected leader** (etcd/ZooKeeper lease with an **epoch number** — a fencing token for schedulers themselves). The leader loads its shard's next window of due jobs into an in-memory **hierarchical timing wheel**, and as deadlines pop it (1) inserts the `runs` row (deterministic `run_id` + unique constraint → idempotent), (2) enqueues a dispatch message, (3) advances `next_run_at` — all stamped with its epoch so a deposed zombie leader's writes are rejected. Workers pull from priority queues, execute under heartbeated leases, and report terminal states. A **reaper** scans for expired leases and re-enqueues per retry policy.

**Trigger-mechanism choice** — the comparison interviewers want:

| Mechanism | How | Precision | Failover story | Best when |
|---|---|---|---|---|
| DB polling with index | Each shard queries `next_run_at <= now` every ~1 s | ~1 s (poll interval) | Trivial — state is the DB; new leader just polls | ≤ ~10 K triggers/s; simplest correct design |
| In-memory timing wheel | Hierarchical wheel over the next window; O(1) insert/expire | ms | Must rebuild wheel from DB on failover (bounded by window size) | High trigger rates; sub-second precision |
| Delay queue (SQS/Redis ZSET) | Enqueue with visibility delay | ~ms–s | Queue is durable | One-shot timers; awkward for editable recurring schedules (must find & cancel old timer) |

The pragmatic answer is the **hybrid** drawn above: the DB is the source of truth (poll-recoverable), the wheel is a per-leader accelerator. Under ~10 K/s you can skip the wheel entirely — say so, simplicity is a feature.

**Execution guarantee, stated honestly**: *at-least-once per due time, with duplicates fenced.* Exactly-once triggering is achieved-ish (unique run row); exactly-once *execution* is impossible in general — a worker can crash after its side effect but before `complete`, and the retry re-runs it. Hence: idempotent jobs (dedupe on `run_id` downstream), plus fencing tokens so a paused-and-revived zombie worker can't corrupt state after its lease was reassigned.

```mermaid
sequenceDiagram
  participant Q as Dispatch queue
  participant W1 as Worker 1
  participant RS as Runs store
  participant RP as Reaper
  participant W2 as Worker 2
  W1->>RS: claim(run 42) → lease_token=7, ttl=60s
  W1->>W1: executing… (then GC pause / partition)
  RP->>RS: lease 7 expired → state=retrying
  RS->>Q: re-enqueue run 42
  W2->>RS: claim(run 42) → lease_token=8
  W2->>RS: complete(run 42, token=8) ✓
  W1->>RS: complete(run 42, token=7)
  RS-->>W1: REJECTED_STALE_TOKEN (fenced)
```

> **Interview tip:** Draw the zombie-worker sequence unprompted. The pair "lease for liveness, fencing token for safety" is the exact distinction Kleppmann's distributed-locking essay hammers on, and interviewers use this question to check you know that a lease alone (without fencing) is not safe — the old holder can wake up and write.

## Deep Dives & Bottlenecks

**Thundering herd at minute boundaries.** Everyone schedules at `0 * * * *`. Defenses, layered: (1) **enrollment-time jitter** — hash the job id into a stable offset within a tolerance window (`02:00` becomes `02:00:00 + hash(job_id) % 300s` for jitter-tolerant jobs; stable so each run keeps its relative spacing); (2) **dispatch smoothing** — the queue between scheduler and workers absorbs the residual spike, workers drain at their own rate (triggers on time, *starts* smoothed — an honest distinction to surface); (3) **per-tenant token buckets** at dispatch so one tenant's 1 M-job burst queues behind its own quota, not everyone else's; (4) priority queues so `critical` jobs are not stuck behind a tenant's batch backfill.

**Misfire policy** — the scheduler was down (or the herd delayed it) past a due time; now what? This must be per-job config, because both answers are correct for different jobs:

| Policy | Behavior | Right for |
|---|---|---|
| `catch_up_all` | Fire every missed occurrence in order | Ledger/billing increments where every tick matters |
| `fire_once_then_resume` | Coalesce all misses into one run, resume schedule | Sync/refresh jobs — running "the latest" once is enough |
| `skip` | Drop misses, wait for next scheduled time | Idempotent snapshot jobs where a late run is worthless |

Quartz calls these misfire instructions; Kubernetes CronJob's `startingDeadlineSeconds` is the same knob.

**Long-running jobs and heartbeat leases.** A 6-hour job under a 60 s lease must heartbeat ~360 times; tune lease TTL to ~3× heartbeat interval to survive GC pauses without false expiry. The heartbeat channel doubles as a control channel (`abort` on cancellation, deadline warnings before `timeout_s`). For `forbid_overlap` jobs, the next occurrence checks for a live run and applies the misfire policy instead of stacking. Set lease TTL ≪ timeout: a lease expiry means "worker presumed dead, retry"; timeout means "job itself exceeded budget, fail it."

**DAG dependencies (mini-Airflow).** "Run C after A and B succeed" changes the trigger model: only DAG *roots* are time-triggered; downstream nodes are **event-triggered** by parent terminal states. Implement with a per-DAG-run dependency counter — each parent's completion decrements children's pending count (idempotently, keyed by parent run_id — an at-least-once completion event must not double-decrement); at zero, enqueue the child. Cycles rejected at definition time (topological validation). This is deliberately a small extension, not a new system: the run store already has terminal-state transitions to hook. Scope it if asked; don't volunteer a workflow engine when the question is cron.

**Priority and starvation.** Strict priority queues starve `batch` forever under sustained `critical` load. Use **weighted fair dequeue** (e.g. 70/25/5 draw ratios) so lower tiers always make progress, plus **aging** (a run's effective priority rises with queue wait) for hard starvation-freedom. Per-tenant fairness composes the same way one level down — weighted round-robin across tenants inside each priority band.

> **Pitfall:** Sharding the scheduler by *time bucket* ("node A owns 00:00–00:59"). All load lands on one node at a time and failover loses a whole minute's ownership cleanly. Shard by `hash(job_id)` so every second's load spreads across all shards — time is the one dimension you must not partition on, because load is maximally correlated in time.

> **Deep dive:** Why a *hierarchical* timing wheel and not a heap? A binary heap gives O(log n) inserts and pops — fine at thousands of timers, painful at millions with constant churn (every reschedule is an O(log n) sift). A hashed wheel gives O(1) insert/cancel/expire by bucketing deadlines into slots; hierarchy (seconds wheel → minutes wheel → hours wheel, cascading down as horizons near) bounds memory for far-future timers. This is the same structure inside Kafka's purgatory and Netty; citing either is a strong flourish.

## Trade-offs

| Decision | Chose | Rejected | Why |
|---|---|---|---|
| Execution guarantee | At-least-once + idempotent jobs + fencing | "Exactly-once" platform promise | Crash-after-side-effect makes true exactly-once impossible; honesty + dedupe keys beats a false guarantee |
| Trigger engine | DB-as-truth + per-shard wheel accelerator | Pure in-memory scheduler | Poll-recoverable failover; memory-only state can silently drop triggers on crash |
| Scheduler HA | Per-shard leader election with epochs | Active-active trigger nodes | Active-active double-fires constantly and pushes dedupe cost to the DB's hot path; the unique constraint becomes the bottleneck |
| Dispatch | Durable queue between scheduler and workers | Direct RPC to workers | Queue absorbs herd spikes and worker outages (18 M-run backlog math above); RPC couples trigger latency to worker health |
| Sharding key | `hash(job_id)` | Time buckets | Time-correlated load must spread across all shards every second |
| Recurring semantics | Materialize next occurrence only | Precompute all future runs | Editing a cron would mean rewriting thousands of future rows; one-ahead is always consistent with the current definition |

## Interview Follow-up Questions

**"The trigger node for a shard crashes at 11:59:58 — do its 12:00:00 jobs fire, and how many times?"**
They fire late, once. The etcd lease expires (a few seconds), a standby wins election with a higher epoch, reloads the shard's due jobs from the DB (`next_run_at` was never advanced), and triggers them per misfire policy. If the old leader had enqueued some runs before dying, the deterministic `run_id` + unique constraint absorbs re-triggers; its epoch fences any post-mortem writes.

**"A worker finishes the job's side effect, then crashes before reporting — what does the platform do?"**
Lease expires, reaper re-enqueues, another worker re-executes: this is *the* at-least-once duplicate. The platform can't distinguish "died before the work" from "died after"; that's why the contract demands idempotency — the job dedupes on `run_id` (or a business key) so the second execution is a no-op.

**"A job's retries keep failing — walk through the lifecycle."**
Attempt 1 fails → exponential backoff with jitter (30 s, 60 s, 120 s…) → each retry is a new `runs` row (attempt++, same `scheduled_for`) → after `max_attempts`, the run is **dead-lettered**: parked in a DLQ table with full error context, alert fired to the owning tenant, job optionally auto-paused after N consecutive dead-letters. Retries must respect `forbid_overlap` and never leapfrog a newer occurrence.

**"How do you stop one tenant scheduling 1 M jobs at 00:00 from delaying everyone?"**
Layered: enrollment jitter spreads their due times; per-tenant token buckets at dispatch cap their starts/sec so overflow queues in *their* lane; weighted fair dequeue across tenants and priorities keeps others draining; quotas at job-creation time cap registered-job counts in the first place.

**"Why not just use the database's unique constraint as the entire exactly-once mechanism and skip leader election?"**
Correct but wasteful: N active schedulers all scan and all insert, so (N−1)/N of trigger writes become constraint-violation round-trips at the busiest moment, and the due-scan is duplicated N×. Leadership makes the common case single-writer; the constraint stays as the safety net for rare handoff overlap.

**"Clocks drift between scheduler nodes — does the design care?"**
Mildly, by construction: all due-ness is computed against the DB's/leader's clock per shard, so cross-shard skew only shifts different jobs by the skew amount (seconds-level tolerance absorbs NTP-grade drift). What would break is *lease* reasoning with wildly wrong clocks — which is why lease expiry is judged by the coordination service's clock, not the worker's, and why fencing tokens (ordering, not time) carry the safety guarantee.

**"How would you extend this to 'run job B only after A succeeds'?"**
Event-triggered edges on the run store: A's terminal transition idempotently decrements B's dependency counter for that DAG-run; at zero, B enqueues through the same dispatch path. Time triggers only DAG roots; validation rejects cycles. Same leases, retries, and fencing — the DAG layer is bookkeeping over the existing run machine, not a second scheduler.

## Resources

- [Reliable Cron across the Planet — Google SRE Book](https://sre.google/sre-book/distributed-periodic-scheduling/) — Google's production distributed-cron design: Paxos-elected leader, the "launch is not idempotent" problem, and misfire reasoning; the closest thing to an answer key for this question.
- [How to do distributed locking — Martin Kleppmann](https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html) — the definitive explanation of why leases alone are unsafe and fencing tokens are mandatory; the zombie-worker diagram above is this essay operationalized.
- [Hashed and Hierarchical Timing Wheels — Varghese & Lauck (SOSP '87)](https://www.cs.columbia.edu/~nahum/w6998/papers/sosp87-timing-wheels.pdf) — the original paper behind O(1) timer facilities; skim for the scheme taxonomy.
- [Apache Kafka, Purgatory, and Hierarchical Timing Wheels — Confluent](https://www.confluent.io/blog/apache-kafka-purgatory-hierarchical-timing-wheels/) — timing wheels applied in a real high-throughput system, with the heap-vs-wheel trade-off made concrete.
- [Scaling Slack's Job Queue — Slack Engineering](https://slack.engineering/scaling-slacks-job-queue/) — production migration to Kafka-fronted job dispatch; excellent on backlog absorption and why the queue sits between trigger and execution.
- [Asynchronous task scheduling at Dropbox — Dropbox Tech](https://dropbox.tech/infrastructure/asynchronous-task-scheduling-at-dropbox) — ATF's lease-based store-queue-worker architecture mirrors this chapter's shape almost 1:1; good validation of the pattern.
- [Quartz misfire instructions — Quartz Scheduler docs](https://www.quartz-scheduler.org/documentation/quartz-2.3.0/tutorials/tutorial-lesson-05.html) — the vocabulary for misfire policies that interviewers with JVM backgrounds will recognize instantly.
