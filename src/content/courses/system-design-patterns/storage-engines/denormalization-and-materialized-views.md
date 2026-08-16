---
title: "Denormalization & Materialized Views"
description: "The read-optimization ladder: denormalized copies, DB-native materialized views, CQRS read models, and incremental view maintenance — plus keeping every copy honest."
order: 9
status: complete
chapterType: pattern
difficulty: intermediate
tags: [denormalization, materialized-views, read-models, fan-out, cqrs, cdc]
companies: [Twitter, Instagram, Materialize, Netflix, Stripe]
---

## What & Why

Normalization, in one paragraph: store every fact exactly once, in the table where it canonically belongs, and reconstruct anything else with joins. This optimizes for **writes and integrity** — an update touches one row, and there is no second copy to drift out of sync. Third normal form is the default for a reason: it makes inconsistency structurally impossible.

The problem is that reads at scale want the opposite shape. A timeline page, a product listing with seller name and review count, a dashboard tile — each is a query joining and aggregating across many tables, executed millions of times against data that changed only a handful of times. Paying the join and aggregation cost **per read** when you could pay it **per write** is backwards once reads outnumber writes by 100:1 or more, and once p99 latency budgets (say, 200ms for a feed) can't absorb a five-table join under load.

**Denormalization is the deliberate reintroduction of redundancy to move work from read time to write time.** A materialized view is the same trade institutionalized: a stored, refreshable query result the database (or your application) keeps for you. The famous instance: Twitter's fan-out-on-write home timeline is nothing but a materialized view per user — the query "latest tweets from everyone I follow" precomputed into a Redis list, updated on every tweet instead of executed on every page load.

Every rung of this pattern is governed by one law: **every copy needs an update path, and every update path you forget is a permanent inconsistency.** The entire design discipline is choosing copies whose update paths you can actually maintain.

> **Interview tip:** Frame denormalization as *moving a join across the read/write boundary*, not as "NoSQL-style duplication." Interviewers at senior loops want to hear the cost model — reads × join cost versus writes × fan-out cost — stated before any specific technique.

## How It Works

Think of the pattern as a ladder, each rung adding machinery in exchange for fresher, cheaper, or more scalable reads.

```mermaid
flowchart TD
  A["Rung 0: Normalized + query-time joins<br/>(one copy, reads pay)"] --> B["Rung 1: Denormalized copies in-row<br/>(duplicated attributes, counter caches)"]
  B --> C["Rung 2: DB-native materialized views<br/>(stored query results, refresh strategies)"]
  C --> D["Rung 3: Application-maintained read models<br/>(CQRS: events project into read stores)"]
  D --> E["Rung 4: Incremental view maintenance engines<br/>(Materialize, Flink: deltas, not recomputes)"]
```

### Rung 1: Denormalized copies

The simplest forms live inside your existing tables:

- **Duplicated attributes:** store `author_name` on the `posts` row so listing posts never joins `users`. Update path: when a user renames, update every post — or accept staleness, or version the name.
- **Counter caches:** `like_count` on the post instead of `COUNT(*)` over likes. Update path: increment/decrement in the same transaction (or async with reconciliation).
- **Precomputed fan-out:** write each new item into every consumer's read list at publish time. This is **fan-out on write as denormalization** — the timeline case, covered end-to-end (including the celebrity/hot-user hybrid) in [Design a News Feed](/courses/system-design/social-and-feeds/design-a-news-feed/). The cost model in brief: fan-out-on-write pays `followers × write` per tweet to make reads O(1); fan-out-on-read pays a scatter-gather per page load; the hybrid fans out for normal users and merges celebrity posts at read time, because 100M-follower fan-outs are neither affordable nor timely.

### Rung 2: Database-native materialized views

A materialized view is `CREATE MATERIALIZED VIEW mv AS SELECT ...` — the engine stores the result rows and (crucially) you can index them. The design axis is the **refresh strategy**:

| Strategy | Mechanism | Staleness | Write-path cost | Example |
|---|---|---|---|---|
| **Eager (synchronous)** | Triggers/internal maintenance update the view inside the writing transaction | Zero | Every write pays view maintenance; joins in triggers can be heavy | Oracle `ON COMMIT` materialized views; SQL Server indexed views |
| **Lazy / deferred (full refresh)** | Recompute the whole query on demand or on schedule | Up to the refresh interval | Zero on writes; periodic full recompute (O(base data)) | Postgres `REFRESH MATERIALIZED VIEW [CONCURRENTLY]` via cron |
| **Incremental** | Apply only the delta implied by each change | Seconds or less | Proportional to changed rows, not base size | Timescale continuous aggregates; Oracle fast refresh + materialized view logs; Materialize |

Postgres deserves a call-out because it's the interview default: its materialized views are **manual full refresh only** — no auto-refresh, no incremental maintenance in core. Plain `REFRESH` takes an exclusive lock (readers block); `REFRESH ... CONCURRENTLY` lets reads continue but requires a unique index and does a full recompute plus diff. For a 500GB base table feeding a small aggregate, recomputing everything to update ten rows is the pain that motivates rungs 3 and 4.

### Rung 3: Application-maintained read models (CQRS)

When the view logic outgrows SQL — or the read store should be a *different engine* (Elasticsearch for search, Redis for feeds, Cassandra for scale-out lookups) — the application takes over maintenance. This is CQRS: a write model that validates and records changes, and one or more read models **projected** from those changes, each shaped for exactly one query. The wiring is typically change-driven:

```mermaid
flowchart LR
  W[Write API] --> DB[(Source of truth<br/>Postgres)]
  DB -- "CDC (Debezium)" --> K[Kafka]
  K --> P1[Projector: search] --> ES[(Elasticsearch)]
  K --> P2[Projector: feed] --> R[(Redis timelines)]
  K --> P3[Projector: analytics] --> CH[(ClickHouse)]
  RA[Read APIs] --> ES
  RA --> R
  RA --> CH
```

Change data capture (reading the database's replication log via Debezium or similar) is the load-bearing choice here: unlike dual-writes from application code, the log is ordered, complete, and can't be skipped by a code path that forgot to publish. Every projector is then a consumer that can be replayed. The full pattern — commands, projections, when the complexity is worth it — is deep-dived in [CQRS](/courses/system-design-patterns/messaging-and-eda/cqrs/).

### Rung 4: Incremental view maintenance (IVM)

The frontier rung asks: what if views updated themselves, incrementally, always? The core idea is **delta processing**: for a view `V = Q(D)`, when the base data changes by `ΔD`, compute `ΔV` directly from `ΔD` (plus some maintained state) and apply it — never recompute `Q` from scratch. For a `SUM ... GROUP BY`, the delta of one changed row is a single increment; for joins, a changed left row combines with the maintained state of the right side. This is the differential-dataflow lineage: **Materialize** exposes it as "SQL views over streams that are always fresh," **Flink SQL** as continuous queries producing changelog streams, **RisingWave** and Postgres's `pg_ivm` extension as the same idea in other packaging. The trade: you get sub-second freshness at cost proportional to change rate — but the engine must hold join/aggregation state in memory-ish storage, and not every SQL construct has an efficient delta form (windowed aggregations and `DISTINCT`-heavy queries are the classic offenders).

> **Deep dive:** The unifying insight across rungs 3 and 4 is that *a view is a fold over a change stream*. Postgres's full refresh recomputes the fold from the beginning; a CQRS projector applies the fold event by event; Materialize algebraically differentiates the query so each event's contribution is computed directly. Naming this progression — recompute → replay → differentiate — is a genuinely staff-level synthesis.

## Variations & Alternatives

- **A TTL cache instead.** Often a cache-aside Redis entry with a 60-second TTL delivers the same read latency with a fraction of the machinery — no update paths, staleness bounded by TTL, and self-healing (wrong data expires). Reach for real denormalization only when you need indexability/queryability of the precomputed data, staleness bounds a TTL can't give, or protection from stampedes on expiry. "Have you considered just caching it?" is a question you should ask yourself before the interviewer does.
- **Search indexes and analytics replicas as denormalization.** An Elasticsearch index or a warehouse replica *is* an application-maintained view — same CDC wiring, same staleness and drift concerns. Recognizing them as instances of this pattern lets you reuse the whole playbook.
- **Summary/rollup tables.** The batch ancestor: nightly jobs writing `daily_revenue_by_region`. Still the right answer when staleness of hours is fine — simplest possible update path (recompute the partition).
- **Event-sourced projections.** When the write model *is* an event log, read models are pure folds over it, and rebuilds are trivially "replay from event 0." Strictly stronger rebuild story than CDC-from-state, at the cost of adopting event sourcing itself.
- **Wide-column/NoSQL "denormalize by design."** Cassandra and DynamoDB single-table design bake this pattern into modeling doctrine: one table (or item collection) per query pattern, duplicated data across them, application-maintained consistency. Same trade, declared up front by the data model instead of added later.

## Where It Shows Up in Interviews

- **Feed and timeline designs** — the canonical arena. Fan-out strategy *is* the denormalization discussion; the celebrity problem is its failure mode. ([Design a News Feed](/courses/system-design/social-and-feeds/design-a-news-feed/).)
- **"This query joins five tables at 10K QPS — what do you do?"** — the direct probe. Strong shape: measure and index first; then a cached result; then a materialized/precomputed view with an explicit refresh strategy and staleness bound; state who updates it and what happens when they fail.
- **Dashboards, leaderboards, counters** — unread badges, top-K rankings, like counts: each is a small materialized aggregate, and the follow-up is always about correctness under concurrency and drift.
- **Search-over-transactional-data designs** ("add search to our marketplace") — the answer is a CDC-fed Elasticsearch read model, i.e., rung 3 verbatim.
- **Consistency follow-ups** — "what does the user see between the write and the view update?" Expected vocabulary: staleness window, read-your-own-writes (patch the user's own recent writes over the stale view), monotonic reads, and reconciliation.

## Trade-offs & Failure Modes

- **Staleness windows have user-visible artifacts.** A wrong unread count, a deleted post ghosting in a feed, a price change not yet in search results. The fix is rarely "make it synchronous" — it's *bounding* the window, monitoring it (projector lag metrics), and patching the user's own writes on top of stale views so at least read-your-own-writes holds.
- **Write amplification and the hot-copy problem.** One logical write fanning to N copies multiplies write load and tail latency; the celebrity case (N = 100M followers) makes pure fan-out-on-write unbounded. Answer: hybrid fan-out, and generally choosing *which* copies exist per entity class rather than uniformly.
- **Update anomalies — the drift bug.** The signature failure: one code path updates the base and the copy, another (bulk import, admin tool, migration script) updates only the base. The copy is now *permanently* wrong — no TTL will heal it. Defenses, in order of strength: derive updates from the change log (CDC/events) so there is exactly one update path; forbid direct writes to derived stores; and run **reconciliation jobs** that periodically recompute samples (or checksums) against the source and alert or repair on mismatch. Instagram ran exactly this kind of checker against denormalized counters.
- **Rebuild strategies are part of the design, not an afterthought.** Every derived view will eventually be corrupted (bad deploy, projector bug) or need reshaping (new field). You need a rebuild path: full recompute from source into a *new* table/index with an atomic swap (the Elasticsearch alias-flip pattern); event-log replay from offset 0 into a fresh projection (the event-sourced rebuild — cleanest of all); or backfill-then-tail (snapshot copy, then apply CDC from the snapshot's log position). Budget the rebuild time — replaying two years of events at 10K events/sec is ~2 hours per 630M events; if that's too slow, you need periodic snapshots/checkpoints of projection state.
- **Refresh cost cliffs.** Full-refresh views are fine until the base table grows 10×, and then the hourly refresh takes 70 minutes and never catches up. Incremental maintenance or projector-based rungs are the escape, but each adds an operating system (Kafka, connectors, state stores) that can itself lag, crash, or double-apply — projectors must be **idempotent** because CDC/event delivery is at-least-once.
- **Transactionality gaps.** In-row copies (counter caches) can update atomically with the base; cross-store copies cannot. The moment the read model lives in another system, you've bought eventual consistency and must say so out loud.

**When NOT to denormalize:** write-heavy or write-mostly workloads (you'd amplify the dominant cost); data whose correctness is the product (ledgers, balances, inventory — keep one copy and make reads work harder); query patterns still in flux (every new access pattern demands a new copy with a new update path — premature denormalization ossifies the product); small data (Postgres joins millions of rows in milliseconds — below ~10K QPS and modest data, an index and a join are simpler and *correct by construction*); and teams without the operational maturity to run reconciliation and rebuilds — a drifted copy silently serving wrong data is worse than a slow join.

> **Pitfall:** The most common interview mistake is proposing denormalized copies without naming the update path and failure handling. The second most common is denormalizing everything. Saying "I'd keep the ledger normalized and denormalize only the feed, because the feed tolerates staleness and the ledger doesn't" demonstrates the judgment the pattern actually tests.

## Interview Follow-up Questions

**1. What's your fan-out strategy for a 50M-follower account?**
Hybrid: fan-out-on-write for normal users (bounded, keeps reads O(1)), but flag high-follower accounts as fan-out-on-read — their posts go only to a per-author list, merged into follower timelines at read time. 50M list-inserts per tweet is both too slow (minutes of skew) and too expensive; the merge of a handful of celebrity feeds at read time is cheap. Threshold tuned empirically, ~10K–1M followers in practice.

**2. A projector bug corrupted your read model. Walk me through the rebuild.**
Build a *new* projection alongside the live one — never repair in place. With an event log: replay from offset 0 (or the last good snapshot) with the fixed projector into a fresh table/index. With CDC-from-state: bulk backfill from a source snapshot, then tail the change log from the snapshot's position. Verify with sampled checksums against the source, then atomically swap (alias flip / pointer switch) and keep the old copy briefly for rollback.

**3. Trigger-based sync or CDC — how do you choose?**
Triggers give transactional, zero-lag updates but couple view logic into the write path (latency, failure blast radius, and they only work same-database). CDC decouples: the replication log is ordered and complete, projectors scale and replay independently, and the target can be any store — at the cost of an async lag window and Kafka/Debezium as infrastructure. Same-DB aggregate with strict freshness → trigger (or native incremental view); cross-store or high-volume → CDC, almost always.

**4. What does the user see between their write and the view refresh, and how do you fix the bad cases?**
A staleness window: their own action appears missing (posted comment not in the list, count not bumped). Fix the first-person case with read-your-own-writes — overlay the user's recent writes (from the source or a session buffer) onto the stale view, or route that user's reads to the source briefly. The third-person window is bounded and monitored (projector lag SLO) rather than eliminated.

**5. Why can't Postgres just keep a materialized view up to date, and what are my options when full refresh gets too slow?**
Core Postgres implements only full recompute (`REFRESH`, optionally `CONCURRENTLY`) — there's no built-in incremental maintenance, so refresh cost scales with base size regardless of change size. Options: restructure as an application-maintained summary table updated by triggers or upsert logic; extensions/engines with true IVM (pg_ivm, Timescale continuous aggregates for time-bucketed aggregates); or move the view into a streaming engine (Materialize/Flink) fed by CDC.

**6. How do you keep a like-counter correct under concurrency and failures?**
In-DB: same-transaction atomic increment with the like insert — correct but the row becomes a hotspot at extreme rates, so shard the counter (N sub-counters, sum on read) or batch increments. Async pipeline: make increments idempotent (dedupe by like-event ID) since delivery is at-least-once, and run a reconciliation job comparing counters against `COUNT(*)` on samples, repairing drift. Never expose a counter that has no reconciliation story.

**7. When would you refuse to denormalize?**
When writes dominate, when the data is correctness-critical single-source-of-truth (money, inventory), when query patterns are still churning, or when the scale doesn't demand it — a well-indexed join is correct by construction and needs no update paths, reconciliation, or rebuilds. I'd also refuse if the team can't operate the maintenance machinery: a slow correct query beats a fast wrong one.

**8. How is a search index over your product catalog an instance of this pattern?**
It's an application-maintained materialized view: Elasticsearch stores a denormalized, query-shaped copy of catalog rows, maintained by a CDC-fed projector. All the pattern's obligations apply — staleness bound (indexing lag), idempotent upserts by document ID, drift reconciliation, and rebuild-by-reindex-then-alias-swap. Framing it this way means every design decision has a ready answer.

## Resources

- [Designing Data-Intensive Applications, Chapters 3 & 11–12 (Kleppmann)](https://dataintensive.net/) — derived data as a unifying lens: caches, indexes, and materialized views as consumers of a change log; the intellectual backbone of this chapter.
- [Timelines at Scale — Raffi Krikorian (InfoQ talk)](https://www.infoq.com/presentations/Twitter-Timeline-Scalability/) — the canonical Twitter fan-out-on-write talk with real numbers on write amplification and the celebrity problem.
- [Turning the database inside-out — Martin Kleppmann](https://martin.kleppmann.com/2015/03/04/turning-the-database-inside-out.html) — the argument that materialized views maintained from a log should be the *primary* architecture; the conceptual bridge from rung 2 to rungs 3–4.
- [Postgres docs: REFRESH MATERIALIZED VIEW](https://www.postgresql.org/docs/current/sql-refreshmaterializedview.html) — the exact semantics and locking behavior of `CONCURRENTLY`; short, and precisely the detail interviews probe.
- [Materialize: What is incremental view maintenance?](https://materialize.com/blog/why-use-a-materialized-view/) — an accessible explanation of delta processing and why always-fresh views are possible, from the differential-dataflow team.
- [Debezium documentation](https://debezium.io/documentation/) — the reference for CDC mechanics: snapshots, log positions, at-least-once delivery — everything rung 3 depends on operationally.
- [Instagram Engineering: Sharding & IDs / counter denormalization posts](https://instagram-engineering.com/sharding-ids-at-instagram-1cf5a71e5a5c) — real-world denormalized counters and derived data at feed scale, including the operational reconciliation mindset.
- [Timescale: continuous aggregates docs](https://docs.timescale.com/use-timescale/latest/continuous-aggregates/about-continuous-aggregates/) — a production incremental-materialization implementation you can name in interviews, with clear treatment of the materialized-vs-real-time boundary.
