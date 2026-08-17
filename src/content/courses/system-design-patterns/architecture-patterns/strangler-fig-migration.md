---
title: "Strangler Fig Migration"
description: "Incrementally replacing a legacy system behind a routing facade: choosing seams, the interception layer, data migration, parallel-run verification, per-slice rollback, and why big-bang rewrites fail."
order: 5
status: complete
chapterType: pattern
difficulty: intermediate
tags: [strangler-fig, migration, legacy, incremental-rewrite, facade, cutover]
companies: [Shopify, Monzo, Airbnb, Amazon, ICICI-Bank]
---

## What & Why

The strangler fig is a plant that grows around a host tree, gradually encasing it until the original tree dies and the fig stands in its place, hollow where the host used to be. Martin Fowler borrowed the image for the safest way to replace a legacy system: **wrap it in a facade, peel off one capability at a time to a new implementation, route each slice's traffic to the new system once it's proven, and retire the old core only when nothing routes to it anymore.**

The point is *incrementalism under a control point*. Instead of building a replacement in a two-year dark project and flipping everything at once (a "big-bang rewrite"), you ship the migration in dozens of small, independently reversible steps, each of which delivers value and can be rolled back on its own. The legacy system shrinks slice by slice while continuing to serve everything not yet migrated.

The alternative — big-bang rewrite — fails often enough to be an interview cautionary tale. It asks a team to reproduce years of accreted, undocumented behavior perfectly, in parallel with a moving target (the legacy system keeps changing), with no value delivered until a single terrifying cutover. Strangler fig converts that one enormous risk into many small managed ones.

> **Interview tip:** When asked to "migrate this monolith with zero downtime," name the pattern and immediately give the three moves: **facade to intercept, route slice-by-slice, retire the old core last.** Then say what you'd strangle first. That sequence is the answer interviewers are listening for.

This chapter is the *mechanism* companion to the broader [monolith-to-microservices migration](/courses/system-design/staff-level-dimensions/monolith-to-microservices-migration/) chapter — that one covers the org, decomposition, and staff-level judgment; this one drills into how the strangler machinery actually works.

## How It Works

### Before, during, after

The migration has three shapes over time. Before, all traffic hits the legacy system. During, a facade sits in front and splits traffic — some routes to the new services, the rest still to legacy. After, the facade routes everything to new services and the legacy system is dark and can be deleted.

```mermaid
flowchart TB
  subgraph Before
    C1[Clients] --> L1[Legacy monolith]
  end
  subgraph During
    C2[Clients] --> F[Facade / router]
    F -->|migrated slices| N2[New services]
    F -->|everything else| L2[Legacy monolith]
  end
  subgraph After
    C3[Clients] --> F3[Facade] --> N3[New services]
    F3 -. retired .-x L3[Legacy]
  end
```

The facade is the linchpin: it lets clients keep a stable interface while the implementation behind it migrates piece by piece. Clients ideally never know a migration is happening.

### Choosing seams to strangle first

The order matters enormously. You want early slices that build confidence and de-risk the machinery without betting the business. Pick along two axes: **value** (does moving it help?) and **risk** (what happens if it breaks?).

| Candidate | Strangle early? | Why |
|---|---|---|
| Leaf feature, few dependencies (e.g. "email preferences") | **Yes, first** | Proves the facade + deploy pipeline with low blast radius |
| Read-only, high-traffic endpoint | Yes, early | Real load exercises routing/observability; reads are easy to shadow and roll back |
| High-value, isolated bounded context (e.g. "shipping rates") | Yes | Delivers business value while boundaries are clean |
| Deeply entangled core write path (e.g. "checkout" + shared DB) | Later | Needs data migration and dual-write; do it once the pattern is trusted |
| Rarely-changed, working, boring subsystem | **Maybe never** | If it's stable and cheap to run, migrating it may be pure cost |

The heuristic: **start with a leaf, low-risk, ideally read-heavy slice to prove the mechanism, then work toward the valuable-but-contained contexts, and leave the tangled core for when you've earned confidence.** Seams follow bounded contexts — cut where the domain already has a natural boundary, not through the middle of a transaction.

> **Pitfall:** Strangling the hardest, most entangled subsystem first ("let's tackle checkout to prove we can"). You hit every unsolved problem — data migration, dual-write consistency, distributed transactions — before you've validated the routing and rollback machinery. Prove the machine on something safe first.

### The interception layer

The facade is the **control point** for the whole migration, and where you place it determines what you can intercept:

- **HTTP reverse proxy / API gateway:** route by path, header, or client at the edge. The most common placement — see [API gateway and reverse proxy](/courses/system-design-patterns/load-balancing-and-traffic/api-gateway-and-reverse-proxy/) for the routing mechanics. Good when slices map to URL paths.
- **In-process branch-by-abstraction:** introduce an interface inside the monolith, ship two implementations (legacy call vs new-service call) behind it, and flip with a flag. Used when the seam is a method call, not an HTTP route, so an external proxy can't see it.
- **Event interception:** tap the message/event stream so the new system can consume the same events the legacy one does, building its state in parallel before it serves any traffic.
- **Data-layer interception (CDC):** the new system reads a change stream off the legacy database — covered under data migration below.

The routing rule itself should be **flag-driven and fine-grained**: route by slice, and within a slice by percentage or cohort, so you can ramp 1% → 10% → 100% and halt instantly. Feature flags make each flip a config change, not a deploy — the difference between a 5-second rollback and a 30-minute one. (See [graceful degradation and feature flags](/courses/system-design-patterns/resilience-and-reliability/graceful-degradation-and-feature-flags/).)

### Data migration alongside

The routing is the easy half. The hard half is that both systems often need the same data during the overlap, and a slice that owns writes can't just flip. Three approaches, usually combined:

- **Dual-write:** the app writes to both old and new stores on every mutation. Simple to reason about, but the two writes aren't atomic — a crash between them drifts the stores, so you need reconciliation. Best for short overlaps.
- **Change data capture (CDC):** the new store subscribes to the legacy DB's change log and stays continuously in sync, without touching legacy write paths. This is the low-coupling favorite for building the new store's state before cutover — see [change data capture](/courses/system-design-patterns/messaging-and-eda/change-data-capture/) for the log-tailing mechanics and pitfalls.
- **Backfill + sync:** bulk-copy historical data once, then keep it current with CDC or dual-write for the delta until cutover.

The typical write-path cutover sequence: **backfill history → turn on CDC/dual-write to stay current → shadow reads to verify parity → flip reads to the new store → flip writes to the new store (legacy now a follower or off) → decommission.** Reads move before writes because a wrong read is recoverable; a wrong write corrupts data.

```mermaid
flowchart LR
  App[App writes] --> L[(Legacy DB)]
  L -->|CDC stream| K[(Change log)]
  K --> S[Sync worker]
  S --> N[(New store)]
  N -. shadow reads for parity .-> V{Compare}
  L -. live reads .-> V
```

### Verification: parallel-run and shadow comparison

Before a slice takes real traffic, prove it produces the same answers. **Parallel-run (shadow traffic):** send each live request to *both* the legacy and new implementations, serve the legacy response to the user, and compare the two responses off to the side. Discrepancies surface real behavioral gaps — the undocumented edge cases that a big-bang rewrite would ship straight to production. GitHub's `Scientist` library formalized exactly this: run the new code path in the shadow, return the old result, log mismatches. Only when the mismatch rate is acceptably low do you flip.

> **Deep dive:** Shadowing has to handle side effects. A read-only slice shadows cleanly; a slice with writes or external calls must run the new path in a mode that suppresses or sandboxes side effects (no duplicate charge, no double email), or you compare only the *decision* the code would make rather than executing it. This is why read-heavy slices are the easiest to migrate first — their shadow is free of side-effect hazards.

### Rollback per slice

The property that makes strangler fig safe is that **every slice is independently reversible**. Because the router flips one slice at a time via a flag, and the legacy implementation is still present and warm until you delete it, rolling back a bad slice is flipping its flag back — seconds, not a redeploy, and it touches only that slice. Contrast the big-bang cutover, whose only rollback is "restore everything to the pre-migration state," a maneuver so painful teams push through breakage rather than attempt it. Keep the legacy path alive until a slice has soaked in production; deleting it is the *last* step, not part of the cutover.

### When to stop

You do not have to strangle everything. Once the valuable, high-change, or scaling-constrained slices are migrated, the remaining 20% is often stable, low-traffic, boring code that works. Migrating it delivers little and costs real effort and risk. A legitimate end state is **the new system handling everything that mattered, with a shrunken legacy core kept alive behind the facade for the long tail** — or retired only when its running cost finally exceeds the cost of moving the last slices. "When to stop" is a cost decision; the [cost-aware architecture](/courses/system-design/staff-level-dimensions/cost-aware-architecture/) framing applies directly.

## Variations & Alternatives

- **Branch-by-abstraction:** the in-process strangler — an abstraction layer inside the codebase with old and new implementations swapped behind a flag. For when the seam isn't an HTTP boundary.
- **Parallel-run with reconciliation:** keep both systems fully live and continuously reconcile their outputs (common in finance/ledgers) before trusting the new one — the paranoid, high-stakes variant of shadowing.
- **Event-interception strangler:** the new system subscribes to the legacy event stream and gradually takes over producing those events, useful in event-driven architectures.
- **The anti-pattern — the strangler that never finishes:** the overlap becomes permanent. Both systems run forever, you pay double infrastructure and carry the sync complexity indefinitely, and the org loses the will to finish. A migration without a committed end date and a shrinking-legacy metric tends to stall here.

## Where It Shows Up in Interviews

- **"Migrate this monolith to services with zero downtime":** the strangler fig is the expected framework — facade, slice ordering, data migration, per-slice rollback.
- **"Change the database (vendor/schema) under live traffic":** the same moves at the data layer — dual-write/CDC, shadow reads, read-then-write cutover.
- **"How would you replace a legacy payments/core system?":** tests whether you sequence low-risk-first and know parallel-run verification, not just the happy path.
- **"Why not just rewrite it?":** a direct probe for the big-bang failure modes and the incremental alternative.

## Trade-offs & Failure Modes

- **Long dual-running period:** for the overlap you run and pay for both systems, and carry the sync machinery. Mitigate by keeping slices small and cutting over quickly so no slice lingers in overlap.
- **Consistency drift:** dual-write without atomicity, or CDC lag, drifts the two stores. You need reconciliation jobs and a parity metric, and you must read-before-write-cutover so drift surfaces as a stale read, not corrupt data.
- **Facade complexity:** the router must bridge both systems' auth, session, and error semantics; it becomes a critical, high-traffic component that can itself fail. Keep it thin and well-tested.
- **Behavioral parity gaps:** the legacy system's undocumented quirks are the real spec. Shadow comparison is how you find them before users do; skipping it is how big-bang rewrites ship regressions.
- **The stall:** without an explicit finish line and a metric tracking legacy shrinkage, the migration loses momentum at 60–80% and the overlap becomes permanent.
- **Rollback illusion:** if you delete the legacy path too early "to clean up," you lose the cheap per-slice rollback. Keep it warm through the soak.

## Interview Follow-up Questions

**"Which capability do you strangle first, and why?"**
A leaf, low-risk, ideally read-heavy slice — something like notification preferences or a read-only lookup. The goal of the first slice isn't business value, it's to prove the facade, deploy pipeline, observability, and rollback with minimal blast radius. Once the machine is trusted, move to valuable-but-contained bounded contexts, and leave the entangled core write paths for last.

**"How do you verify the new implementation matches the old before flipping traffic?"**
Parallel-run/shadowing: send live requests to both, serve the legacy response, and compare the new one off to the side (GitHub's Scientist pattern). Drive the flip on the observed mismatch rate. Read-only slices shadow cleanly; write slices must suppress or sandbox side effects and compare decisions rather than double-executing them.

**"How do you handle writes during a data-layer cutover?"**
Migrate reads before writes. Backfill history, keep the new store current with CDC or dual-write, shadow-read for parity, flip reads, then flip writes with the legacy store demoted to a follower you can fail back to. A wrong read is recoverable; a wrong write corrupts data, so writes cut over last and only after reads have been trusted in production.

**"Dual-write vs CDC for keeping the two stores in sync — which and when?"**
CDC when you want low coupling and no changes to legacy write paths — the new store tails the legacy change log and stays current; best for building state ahead of cutover. Dual-write when the app can own both writes and the overlap is short, accepting that the two writes aren't atomic and need reconciliation. In practice: backfill + CDC to converge, dual-write briefly around the actual flip.

**"How is rollback different from a big-bang rewrite's rollback?"**
Here rollback is per-slice and near-instant: flip that slice's flag back to legacy, which is still warm. Blast radius is one slice, and other migrated slices are unaffected. A big-bang's only rollback is restoring the entire system to its pre-cutover state — so expensive and disruptive that teams push through breakage instead, which is exactly why big-bang cutovers are dangerous.

**"When do you stop — do you migrate everything?"**
No. Once the high-value, high-change, and scaling-constrained slices are moved, the remaining stable, low-traffic code often isn't worth the risk and effort. A valid end state is the new system owning everything that matters with a shrunken legacy core kept behind the facade, retired only when its running cost exceeds the cost of moving the last slices. It's a cost decision, not a completeness one.

**"What makes the facade risky, and how do you keep it safe?"**
It carries all traffic and must reconcile both systems' auth, session, and error semantics, so a bug there is a full outage. Keep it thin (route and translate, no business logic), make routing flag-driven so changes are config not deploys, and give it its own health checks and canary. It's the one component whose failure isn't slice-local, so it gets the most testing.

**"Your migration has stalled at 70% for a year — what happened and what do you do?"**
Classic never-finishing strangler: the remaining slices are the hard entangled ones, the overlap cost feels tolerable, and priorities drifted. Fix it with an explicit finish line, a tracked legacy-shrinkage metric with owner accountability, and a decision on the long tail — either commit to the hard cutovers or formally accept keeping a small legacy core and stop pretending it's temporary.

## Resources

- [Martin Fowler — "StranglerFigApplication"](https://martinfowler.com/bliki/StranglerFigApplication.html) — the origin of the metaphor and the pattern; short, canonical, the source everyone cites.
- [Sam Newman — "Monolith to Microservices" (migration patterns)](https://samnewman.io/books/monolith-to-microservices/) — the definitive treatment of strangler, branch-by-abstraction, and data decomposition, with concrete cutover mechanics.
- [Shopify Engineering — "Deconstructing the Monolith" / componentization](https://shopify.engineering/deconstructing-monolith-designing-software-maximize-developer-productivity) — a large-scale, real-world account of strangling a Rails monolith into components while shipping continuously.
- [GitHub — "Scientist" (refactoring with confidence)](https://github.blog/2016-02-03-scientist/) — the shadow-comparison / parallel-run technique made concrete, the practical answer to "how do I verify parity before flipping."
- [Monzo — "Building a modern bank backend" and microservices posts](https://monzo.com/blog/2016/09/19/building-a-modern-bank-backend) — how a bank incrementally built and migrated services under live financial traffic, strong on verification and safety.
- [Martin Fowler — "BranchByAbstraction"](https://martinfowler.com/bliki/BranchByAbstraction.html) — the in-process variant of the strangler for seams that aren't HTTP boundaries; the complement to the facade approach.
