---
title: "Monolith to Microservices Migration"
description: "The strangler fig in practice: extraction order, database decomposition, CDC vs dual-writes, Conway's law, and knowing when not to migrate at all."
order: 2
status: complete
chapterType: concept
difficulty: advanced
tags: [migration, microservices, strangler-fig, cdc, sagas, conways-law]
companies: [Amazon, Atlassian, Shopify, Uber, Walmart, Segment]
---

## What & Why

Staff interviews love this question because it can't be answered with architecture alone. A migration happens on a live system, with real traffic, a finite engineering budget, and an org chart that fights back. It tests judgment under constraint — exactly what staff engineers are paid for.

**The honest opening: when NOT to migrate.** The strongest candidates start here.

Valid reasons to decompose:

- **Team scaling:** 200+ engineers on one deployable means lock-step releases, merge trains, and a change-failure blast radius of "everything." Independent deploys are the single biggest real payoff.
- **Independent scaling and isolation:** one component needs 50x the compute (media transcoding) or a different availability tier (payments) than the rest.
- **Divergent technology needs:** an ML inference path that genuinely shouldn't live in the Rails process.

Invalid (but common) reasons: "microservices are best practice," résumé-driven design, hoping a rewrite fixes a code-quality problem (it relocates it), or performance (a function call is ~100 ns; a service call is ~1–10 ms plus failure modes — decomposition makes latency *worse*).

The counterexamples are load-bearing: **Shopify** runs one of the world's largest commerce platforms as a *modular monolith* — enforced module boundaries in one deployable. **Segment** famously migrated to microservices and then back ("Goodbye Microservices"), because 100+ services for one team multiplied operational load without buying autonomy. And **Amazon Prime Video** merged a serverless microservices pipeline back into a monolith for a 90% cost cut. Cite one of these and you've established judgment before drawing a single box.

> **Interview tip:** Frame the payoff precisely: microservices buy *organizational* scaling (deploy independence, ownership) at the price of *technical* complexity (network calls, partial failure, distributed data). If the org problem doesn't exist, don't pay the technical price. See [/courses/system-design-patterns/architecture-patterns/monolith-vs-microservices/](/courses/system-design-patterns/architecture-patterns/monolith-vs-microservices/).

One more reframe the interviewer is waiting for: **the code split is the easy part; the database is the real migration.** Extracting a service that still reads the monolith's tables has extracted nothing.

## How It Works

### The strangler fig, step by step

Named by Martin Fowler after the vine that grows around a tree until the tree is gone: put a routing facade in front, extract one capability at a time behind it, and let the monolith shrink in place. No big-bang cutover, reversible at every step.

```mermaid
flowchart LR
  subgraph Before
    C1[Clients] --> M1[Monolith + single DB]
  end
```

```mermaid
flowchart LR
  subgraph During
    C2[Clients] --> G[API gateway / facade]
    G -->|/orders/*| OS[Orders service]
    OS --> ODB[(Orders DB)]
    G -->|everything else| M2[Shrinking monolith]
    M2 --> MDB[(Monolith DB)]
    M2 -. sync events .-> OS
  end
  subgraph After
    C3[Clients] --> G2[Gateway]
    G2 --> S1[Orders] & S2[Catalog] & S3[Users]
    S1 --> D1[(DB)]
    S2 --> D2[(DB)]
    S3 --> D3[(DB)]
  end
```

Per-capability loop:

1. **Facade first.** Route 100% of traffic through a gateway/reverse proxy while it still all goes to the monolith. Zero behavior change, but you now own the dial — see [/courses/system-design-patterns/load-balancing-and-traffic/api-gateway-and-reverse-proxy/](/courses/system-design-patterns/load-balancing-and-traffic/api-gateway-and-reverse-proxy/).
2. **Carve the seam in code.** Use branch-by-abstraction: put an interface in front of the capability inside the monolith, so callers stop touching its internals.
3. **Build the service, sync its data** (next section).
4. **Prove it with a parallel run.** Shadow (mirror) traffic to the new service, diff its responses against the monolith's, and burn down mismatches. GitHub's Scientist library is the named tool here.
5. **Cut over incrementally.** 1% → 10% → 100% at the gateway, with instant rollback by flipping the route back.
6. **Delete the old path.** Unfinished deletions are how you get two systems forever.

### Decomposition strategy: where to cut

Cut along **domain seams (bounded contexts)**, not technical layers. "Orders," "Catalog," "Payments" are services; "the DAO layer" is not — layer-wise cuts make every user action a cross-service call.

The staff heuristic: **decide data ownership first.** A service boundary is really a data-ownership boundary; if you can't name which service owns a table, you haven't found a seam. Good seams have: low coupling to the rest (few shared tables, few cross-calls), clear single ownership, and ideally high change-rate (so independence pays quickly).

**Sequencing:** extract *leaf* services first — capabilities with few inbound dependencies from the rest of the monolith (notifications, PDF generation, search indexing). They're low-risk practice that builds the platform muscle (CI/CD, observability, on-call) before you attempt the scary core (orders, billing). First extraction should optimize for *learning*, not impact.

### The shared-database problem

Two services sharing one schema are one service with extra network hops: schema changes still couple every "service," and you've built the distributed monolith. Data extraction is a sequence:

```mermaid
sequenceDiagram
  participant M as Monolith
  participant MDB as Monolith DB
  participant CDC as CDC pipeline (Debezium/Kafka)
  participant S as New service
  participant SDB as Service DB
  Note over M,SDB: Phase 1 - replicate out
  M->>MDB: writes (source of truth)
  MDB->>CDC: binlog/WAL events
  CDC->>SDB: apply changes (transform to new schema)
  Note over M,SDB: Phase 2 - cut reads over
  S->>SDB: serve reads (verify parity vs MDB first)
  Note over M,SDB: Phase 3 - cut writes over (flag flip)
  S->>SDB: writes (new source of truth)
  SDB-->>MDB: reverse sync while rollback window open
  Note over M,SDB: Phase 4 - drop old tables
```

Steps in words: **identify the seam's tables → break foreign keys** (cross-boundary FKs become API calls or accepted eventual consistency) **→ replicate data out → cut reads over → cut writes over → drop the old tables.** Reads before writes, always — reads are verifiable and reversible.

**Sync options compared:**

| Approach | Mechanics | Consistency risk | When |
|---|---|---|---|
| Dual-write (app writes both DBs) | App code writes old + new in one request | High: no atomicity across two DBs — one write succeeds, the other fails, stores drift silently; needs reconciliation jobs | Avoid as primary strategy; acceptable briefly with idempotent writes + continuous diffing |
| CDC / outbox | Tail the source DB's log (Debezium) or an outbox table; replay into the new store | Low: ordered, replayable, exactly the committed truth; lag is visible and measurable | The default answer — see [/courses/system-design-patterns/messaging-and-eda/change-data-capture/](/courses/system-design-patterns/messaging-and-eda/change-data-capture/) and [/courses/system-design-patterns/consensus-and-coordination/outbox-pattern-and-transactional-messaging/](/courses/system-design-patterns/consensus-and-coordination/outbox-pattern-and-transactional-messaging/) |
| Big-bang cutover | Downtime window: freeze writes, copy, flip | None during freeze — but the freeze is the cost | When downtime is buyable (internal tools, low-traffic windows) — cheapest if you can afford it |

> **Pitfall:** Dual-writes are the classic trap. The app cannot atomically commit to two databases (that's a distributed transaction you don't have — see [/courses/system-design-patterns/consensus-and-coordination/two-phase-and-three-phase-commit/](/courses/system-design-patterns/consensus-and-coordination/two-phase-and-three-phase-commit/)). Under partial failure the stores diverge with no error anyone sees. If you must dual-write, make writes idempotent, run a continuous reconciliation differ, and treat the old store as truth until cutover. The clean answer is "single write + CDC," where the source's commit log *is* the ordering.

### The org dimension

**Conway's law is a design input, not trivia:** your architecture will mirror your communication structure, so reorganize teams *toward* the target service boundaries (stream-aligned teams owning services end-to-end, a platform team owning the paved road — the Team Topologies vocabulary) or the migration will silently redraw itself along the existing org chart. A migration plan without an ownership plan is a fantasy. Also budget honestly: strangler migrations at scale take *years* and run alongside feature work; leadership signs up for a marathon or shouldn't start.

## Variations & Alternatives

- **Modular monolith first:** enforce module boundaries *in-process* (Shopify's "componentization" with tooling like Packwerk) — you get ownership and boundary clarity without the network tax, and modules with proven boundaries become trivially extractable later. Often the terminal state, not a waypoint.
- **Branch-by-abstraction:** the in-code seam technique — interface in front, two implementations behind a flag, delete the old one. The micro-scale strangler.
- **Parallel run / shadow traffic:** run old and new concurrently, diff outputs on live traffic before trusting the new path. The verification tool for both code and data cutover.
- **Extract-by-data-ownership vs extract-by-team-boundary:** ideally identical (Conway). When they conflict, fixing team boundaries first beats shipping an architecture the org can't own.
- **CQRS-style read extraction:** peel off read paths (search, reporting) into services fed by CDC while writes stay in the monolith — big wins with low transactional risk. See [/courses/system-design-patterns/messaging-and-eda/cqrs/](/courses/system-design-patterns/messaging-and-eda/cqrs/).
- **The reverse migration:** consolidating over-fragmented services back into coarser ones (Segment, Prime Video). Knowing when N services should become N/5 is the same skill in reverse.

## Where It Shows Up in Interviews

- **Direct prompts:** "We have a Rails monolith, 500 engineers, deploys take a day — plan the migration." The evaluation is your *sequencing and risk management*, not the end-state diagram.
- **Hidden versions:** any "redesign X" where X already serves production traffic. Zero-downtime migration is implied; candidates who design the target but not the transition miss the staff bar.
- **Sequencing probes:** "what do you extract first and why?" Expected: a leaf/clear-seam service to build muscle — explicitly *not* the hardest or most valuable one first.
- **Data probes:** "how do you split the database without downtime?" — this is where CDC, parity checking, and read-before-write cutover earn their keep.
- **Judgment probes:** "should this company migrate at all?" Sometimes the correct full answer is "no — modular monolith plus extracting the one component with divergent scaling needs."
- Related chapters: [/courses/system-design-patterns/architecture-patterns/strangler-fig-migration/](/courses/system-design-patterns/architecture-patterns/strangler-fig-migration/) for the pattern in isolation, and [/courses/system-design/interview-foundations/communicating-trade-offs/](/courses/system-design/interview-foundations/communicating-trade-offs/) for how to narrate the judgment calls.

## Trade-offs & Failure Modes

**The distributed monolith** — the worst of both worlds: network latency and partial failure, *plus* lock-step coupling. Warning signs to name:

| Symptom | What it reveals |
|---|---|
| Services must deploy together / in order | Boundaries don't match change patterns |
| Shared database or shared ORM models | No real ownership; schema still couples everyone |
| One user action fans out to 5+ synchronous calls | Seams cut through a domain, not around it |
| Changing one feature means PRs in 4 repos | Boundary in the wrong place |
| A single service's failure cascades everywhere | Sync coupling with no bulkheads or circuit breakers |

**Transactions break at every extracted boundary.** What was one ACID commit (`order + payment + inventory`) becomes a saga: local transactions plus compensations (refund, restock), and states that were impossible before — paid-but-not-reserved — now exist and need explicit handling, idempotency, and DLQs. Name what breaks *before* the interviewer asks. See [/courses/system-design-patterns/consensus-and-coordination/saga-pattern/](/courses/system-design-patterns/consensus-and-coordination/saga-pattern/) and [/courses/system-design-patterns/consensus-and-coordination/idempotency/](/courses/system-design-patterns/consensus-and-coordination/idempotency/).

**Latency budget explosion.** In-process call ~100 ns; cross-service call ~1–5 ms in-AZ (more cross-AZ). A page that made 30 internal calls sequentially now spends 30–150 ms on the network alone, and availability multiplies down (five 99.9% services in series ≈ 99.5%). Mitigations: coarser APIs, parallel fan-out, caching, async where possible — but the honest answer is "chatty boundaries are wrong boundaries."

**Migration fatigue: the half-migrated steady state.** The most dangerous outcome isn't failure — it's stopping halfway: every engineer now needs both systems in their head, every incident spans both, and the org pays monolith costs *plus* microservice costs indefinitely. Defenses: time-boxed phases with kill criteria ("if the orders extraction isn't serving 100% of reads by Q3, we roll back and reassess"), deletion as the definition of done, and a standing decision on who funds the long tail.

**Rollback strategy at each phase** — the staff-level differentiator:

- *Facade phase:* rollback = route flip. Seconds.
- *Read cutover:* rollback = point reads back at the monolith DB. Safe as long as writes never moved.
- *Write cutover:* the only genuinely hard rollback — keep a **reverse CDC stream** (new DB → old schema) alive during the rollback window so the old store stays current enough to flip back to.
- *Post table-drop:* no rollback; that's why dropping tables is last and gated on weeks of clean parity metrics.

> **Deep dive:** Parity checking is the underrated workhorse. During any dual-existence window, run a continuous differ: sample rows from both stores, compare field-by-field (modulo transform rules), publish a mismatch-rate metric, and gate each cutover step on it (e.g. < 0.01% sustained for 7 days). Without this you are asserting correctness; with it you are measuring it — the difference between hoping and knowing.

## Interview Follow-up Questions

**"You're mid-migration and the dual-written stores disagree on 0.1% of rows — what now?"**
First, stop the bleeding: declare the old store the single source of truth and demote the new one to shadow. Classify mismatches (transform bugs vs lost writes vs ordering races) by sampling; fix the write path — usually by replacing dual-writes with CDC from the old store; then backfill/repair the new store from truth and re-enter cutover only after the differ shows sustained parity. Never reconcile "toward the newest value" blindly — that launders lost writes.

**"Which service do you extract first from an e-commerce monolith, and why?"**
Something leaf-shaped with a clean seam and low blast radius — notifications or search indexing: few inbound dependencies, obvious data ownership, tolerant of eventual consistency, and failure degrades rather than breaks checkout. The goal of extraction #1 is to build the paved road (CI/CD, observability, on-call, CDC tooling) cheaply. Explicitly *not* orders or payments first.

**"Leadership asks for the migration's end date — how do you answer?"**
Refuse the single date; offer a milestone plan with value at every step: facade live (month 1), first leaf service at 100% (quarter 1), then a per-capability cadence with re-estimation after the first two extractions calibrate velocity. Attach kill criteria per phase so "stop and keep the modular monolith" is a plannable outcome, not a failure. The honest framing: each milestone independently pays for itself, so no cliff-edge bet.

**"How do you handle a transaction that used to span orders and inventory in one commit?"**
Choreographed or orchestrated saga: order service commits locally and emits `OrderPlaced` via outbox; inventory reserves and emits success/failure; failure triggers the compensation (cancel order, notify). Accept and design for the new intermediate states, make every step idempotent (retries will happen), and add a reconciliation sweep for stuck sagas. If the business truly cannot tolerate the intermediate state, that's evidence the boundary is wrong — keep those tables in one service.

**"How do you know you're building a distributed monolith?"**
Measure it: deploy-coupling (fraction of releases requiring multi-service coordination), shared-schema count, sync fan-out per request, and cross-repo PR correlation. If services can't release independently, boundaries have failed regardless of how the diagram looks. The fix is usually merging wrongly-split services back and re-cutting along data ownership.

**"The new service needs data the monolith still owns — call the monolith, or copy the data?"**
Default: a coarse, versioned API on the monolith (facade over the seam) to keep one source of truth. Copy via CDC only when latency/coupling force it, and then declare it a *read replica with an owner and staleness SLO*, never a second writable truth. What you must never do is let the new service reach into the monolith's tables directly — that freezes the schema forever.

**"When would you recommend stopping the migration entirely?"**
When measured payoff stalls: extractions no longer reduce deploy coupling or incident blast radius, remaining seams are all through the transactional core, and the platform tax (per-service infra + on-call) exceeds the autonomy gained. Then the right end-state is a modular monolith core plus the handful of genuinely independent services already extracted — Segment's retrospective is the citable precedent.

## Resources

- [Strangler Fig Application — Martin Fowler](https://martinfowler.com/bliki/StranglerFigApplication.html) — the two-page origin of the pattern; know it because your interviewer does.
- [Branch By Abstraction — Martin Fowler](https://www.martinfowler.com/bliki/BranchByAbstraction.html) — the in-code seam technique the strangler depends on.
- [Monolith to Microservices — Sam Newman (book site)](https://samnewman.io/books/monolith-to-microservices/) — the definitive treatment of database decomposition patterns (tables-splitting, sync options, saga adoption); chapters 3–4 are the interview gold.
- [Deconstructing the Monolith — Shopify Engineering](https://shopify.engineering/deconstructing-monolith-designing-software-maximizes-developer-productivity) — the modular-monolith counterexample with real tooling (components, enforced boundaries).
- [Goodbye Microservices — Segment](https://segment.com/blog/goodbye-microservices/) — the honest retreat story; citing it proves you know decomposition can overshoot.
- [Scaling Amazon Prime Video (Prime Video Tech blog, 2023)](https://www.primevideotech.com/video-streaming/scaling-up-the-prime-video-audio-video-monitoring-service-and-reducing-costs-by-90) — the famous serverless-microservices-to-monolith consolidation and its 90% cost reduction.
- [Debezium documentation](https://debezium.io/documentation/) — the reference CDC implementation; skim the architecture page so "CDC" is a concrete mechanism in your answers, not a buzzword.
- [Team Topologies — Skelton & Pais (key concepts)](https://teamtopologies.com/key-concepts) — stream-aligned/platform team vocabulary for the Conway's-law half of the answer.
