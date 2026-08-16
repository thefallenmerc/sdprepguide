---
title: "Graceful Degradation & Feature Flags"
description: "Degradation ladders, criticality classification, and feature flags as the control plane for shedding non-essential work under stress."
order: 5
status: complete
chapterType: pattern
difficulty: intermediate
tags: [graceful-degradation, feature-flags, kill-switch, degradation-ladder, dark-launch]
companies: [Facebook, Netflix, Flipkart, LaunchDarkly, Amazon]
---

## What & Why

When a dependency slows down or a traffic surge hits, you have two choices: return an error, or **return something worse but still useful.** Graceful degradation is the discipline of always having a "worse but working" mode to fall back to, so that the failure of a non-essential component never becomes the failure of the whole product.

The insight that makes this a senior-level topic: **not all functionality is equally important, and treating it as if it were is what turns a small failure into a total outage.** If your product page refuses to render because the recommendations service timed out, you have let a nice-to-have take down a must-have. The recommendation strip going blank is invisible to most users; the whole page 500-ing loses the sale.

Feature flags are the **control plane** that makes degradation operable. The fastest mitigation in an incident is not a deploy — deploys take minutes and can themselves fail — it is flipping a **config value already live in production.** A flag turns off the expensive recommendation query, switches checkout to read-only, or rolls a bad feature back to 0% in seconds. Degradation defines *what* worse-but-working looks like; flags are *how* you switch into it.

> **Interview tip:** Whenever you propose a dependency in a design (recommendations, personalization, fraud scoring, reviews), pre-empt the interviewer: "and if that service is down, the page degrades to [specific fallback] via a kill switch, so it never blocks checkout." Naming the fallback and the switch together signals operational maturity.

## How It Works

### The degradation ladder

Degradation is not binary (up/down); it is a **ladder of progressively reduced service levels.** You descend the ladder as pressure increases and climb back up as it eases.

```mermaid
flowchart TD
  L0[Full service<br/>all features live] --> L1[Reduced<br/>drop nice-to-haves]
  L1 --> L2[Read-only<br/>disable writes/personalization]
  L2 --> L3[Static<br/>cached/default content only]
  L3 --> L4[Maintenance page<br/>last resort]
  L4 -.recovery.-> L0
```

- **Full** — everything works.
- **Reduced** — shed the cheap-to-lose features: recommendations, "customers also bought," live inventory counts, rich personalization. Core browse-and-buy still works.
- **Read-only** — disable expensive writes and personalization; serve cached and default content. Users can browse but some interactions are frozen.
- **Static** — serve pre-rendered or default content from the edge/CDN; the origin may be under severe stress or partially down.
- **Maintenance page** — the last resort, and the only rung that is a real outage. The entire point of the ladder is to *never reach here* for a partial failure.

### Worked example: an e-commerce product page

Consider a product detail page under stress. Each component has an independent fallback, so failures are contained:

| Component | Criticality | Healthy | Degraded fallback |
|---|---|---|---|
| Product name, price, image | Must-have | Live from catalog service | Serve from cache; if cache miss, block (this is the one thing that must work) |
| "Add to cart" / checkout | Must-have | Live | Queue writes / read-only messaging; never remove the button silently |
| Inventory count | Important | Live "3 left" | Show "In stock" without exact count, or hide the counter |
| Recommendations strip | Nice-to-have | Personalized ML ranking | Static popular-items list, then empty strip |
| Reviews & ratings | Nice-to-have | Live from reviews service | Cached snapshot, then hide the section |
| Recently viewed | Nice-to-have | Personalized | Hide entirely |

The rule: **each nice-to-have component fails independently to its own fallback, and the must-have core is protected behind cache and kill switches.** A reviews-service outage hides the reviews section — it does not 500 the page.

> **Pitfall:** Degradation must be *visible in your metrics*, or it hides real failures. If the recommendations strip silently falls back to empty for 30% of requests and no metric moves, you have a broken service running degraded for weeks and nobody knows. Emit a metric (or dimension) for "served degraded" on every fallback path, and alert on the degradation *rate*, not just hard errors.

### Criticality classification

Before you can build a ladder you must classify every request path as **must-have vs. nice-to-have** — a product decision as much as an engineering one, and doing it up front is what lets automated degradation act fast.

- **Must-have (critical path):** browse, cart, checkout, auth, payment. Strongest resilience (replication, [bulkheads](/courses/system-design-patterns/resilience-and-reliability/bulkhead-pattern/), caching); the *last* to be shed.
- **Nice-to-have (enhancement path):** recommendations, personalization, reviews, badges, analytics beacons. The *first* to be shed; each needs a defined fallback.

Facebook's "Defcon"-style levers are the canonical example: predefined tiers of features turned off in a set order under load, so operators or automation shed from the bottom of the ladder without improvising during an incident.

### Automatic vs. operator-triggered degradation

```mermaid
flowchart LR
  M[Signals:<br/>p99 latency,<br/>error rate,<br/>queue depth] --> A{Threshold<br/>crossed?}
  A -->|Yes| AUTO[Automatic:<br/>flip degradation flag,<br/>shed nice-to-haves]
  OP[Operator judgment:<br/>incident, event,<br/>known-bad deploy] --> MAN[Manual:<br/>flip kill switch]
  AUTO --> FLAGS[(Flag control plane)]
  MAN --> FLAGS
  FLAGS --> APP[Application<br/>evaluates flags]
```

- **Automatic** degradation reacts to signals — p99 latency, error rate, queue depth, [load-shedding](/courses/system-design-patterns/load-balancing-and-traffic/backpressure-and-load-shedding/) thresholds — and sheds features without a human in the loop. Fast, but needs good thresholds and hysteresis to avoid flapping.
- **Operator-triggered** degradation is a human flipping a kill switch during a known incident, a viral event, or after a bad deploy. Slower to trigger but uses judgment automation lacks.

Both act through the same **flag control plane**, which is why flags and degradation are one topic: the ladder is a set of flags, flipped by machines or by people.

### Feature flags as the control plane

A feature flag is a runtime conditional whose value comes from configuration, not code. Four common shapes:

| Flag type | Purpose | Example |
|---|---|---|
| **Kill switch** | Instantly disable a feature/dependency | Turn off recommendations under load |
| **Percentage rollout** | Ship to N% of traffic | New checkout to 5%, watch metrics, ramp |
| **Targeting rule** | Enable for a cohort | Beta users, one region, internal staff |
| **Ops / config flag** | Tune behavior live | Cache TTL, timeout, batch size |

### Flag system architecture

The architecture is what separates a toy flag (a boolean in a config file) from a production control plane. The critical property: **flag evaluation must be fast and must survive the flag service being down.**

```mermaid
flowchart LR
  UI[Flag dashboard] --> SVC[Flag service<br/>+ rules store]
  SVC -- streaming updates --> SDK1[App instance<br/>SDK + local cache]
  SVC -- streaming updates --> SDK2[App instance<br/>SDK + local cache]
  SDK1 --> EVAL1[In-memory<br/>evaluation]
  SDK2 --> EVAL2[In-memory<br/>evaluation]
  SDK1 -. fail-static defaults .-> EVAL1
```

- **Evaluation SDK, in-process.** Flags are evaluated *inside the application* against locally-held rules, so a flag check is an in-memory lookup — nanoseconds, no network hop on the request path. You never call the flag service synchronously to serve a request.
- **Local cache + streaming updates.** The SDK holds the current rule set in memory and receives updates via a streaming connection (SSE/websocket) or short polling. A flag change propagates to all instances in ~seconds without a deploy.
- **Fail-static when the flag service is down.** This is the most important design decision and a favorite interview probe. If the flag service is unreachable, the SDK must **keep serving its last-known cached values**, and if it has never bootstrapped, fall back to **code-defined defaults baked into the release.** The flag system must never become a new single point of failure — a flag outage must not take down the app. New flags should default to the *safe* state (usually "feature off").

> **Deep dive — the fail-static contract.** LaunchDarkly, Unleash, and OpenFeature-based SDKs all implement this: (1) evaluate against an in-memory store, never a synchronous remote call; (2) on startup, bootstrap from a local file/cache if the service is unreachable; (3) supply a hard-coded default at every call site as the ultimate fallback. The mental model: the flag service is a *convenience for changing values*, not a *dependency for reading them*.

### Flag hygiene

Flags are debt the moment you create them. Without hygiene you accumulate hundreds of stale flags with unknown interactions — a maintenance and correctness nightmare.

- **Lifecycle & cleanup.** Every flag needs an owner and an expected removal date. Temporary rollout flags should be deleted once the feature is 100% shipped and stable; leaving them creates dead conditional branches.
- **Testing flag combinations.** N boolean flags create 2^N possible states; you cannot test them all, so test the combinations that actually ship together and keep flags independent to limit interaction. Long-lived kill switches must be tested in both states — an untested "off" path is a fallback that will fail the moment you need it.
- **Auditing & governance.** Flag changes are production changes: log who flipped what and when, and gate high-blast-radius flags (checkout kill switch) behind approvals.

### Degraded-mode testing in prod (dark launches)

A fallback path you never exercise is a fallback that does not work — the same lesson as [chaos engineering](/courses/system-design-patterns/resilience-and-reliability/chaos-engineering/). Test degraded mode *in production, regularly*:

- **Dark launch** — deploy the degraded path and send it real production traffic *without showing users the result* (shadow it and compare), validating behavior at real scale before going live.
- **Scheduled degradation drills** — flip a kill switch in a low-traffic window to confirm the fallback renders and the metrics reflect it.
- **Percentage-based canary of the degraded path** — serve the fallback to 1% of traffic continuously so it stays warm and regressions surface immediately.

## Variations & Alternatives

- **Static vs. dynamic fallbacks.** A static fallback serves fixed default data (a hardcoded "popular items" list); a dynamic fallback serves stale-but-real data (stale-while-revalidate). Static never depends on the failing system; dynamic is fresher but assumes the cache is healthy.
- **Degradation vs. load shedding.** [Load shedding](/courses/system-design-patterns/load-balancing-and-traffic/backpressure-and-load-shedding/) *rejects* work at the edge to protect the system; degradation *serves less* work to protect the experience. Complementary — shed what you cannot serve, degrade what you can.
- **Feature flags vs. deploy-based rollout.** Flags decouple *release* from *deploy* so you can dark-launch, ramp, and instantly roll back without a pipeline. Config-based mitigation is seconds; deploy-based is minutes — a decisive gap during an incident.
- **Build vs. buy the flag platform.** Homegrown flags (a config table + cache) are fine at small scale; LaunchDarkly/Unleash/Flagsmith and the vendor-neutral OpenFeature standard add targeting, streaming, audit, and SDKs with the fail-static contract built in.

## Where It Shows Up in Interviews

- **Flash-sale / spike designs:** "traffic is 10× the projection — what do you turn off?" The expected answer is a degradation ladder with a criticality classification and kill switches, not "add more servers."
- **"What happens when the recommendation service dies?"** — the direct probe for graceful degradation. Strong answer: independent per-component fallback, kill switch, metric on the degraded rate.
- **Rollout & incident-response questions:** "how do you ship risky changes safely / roll back fast?" — percentage rollouts and kill switches decoupled from deploys.
- **Reliability rounds tied to [multi-region active-active](/courses/system-design/staff-level-dimensions/multi-region-active-active/) and [circuit breakers](/courses/system-design-patterns/resilience-and-reliability/circuit-breaker/):** the fallback a tripped breaker routes to *is* graceful degradation.

## Trade-offs & Failure Modes

- **Flag debt.** Hundreds of stale flags with unknown interactions become a correctness and cognitive-load nightmare. Mitigate with owners, expiry dates, and ruthless cleanup.
- **The flag service as a new SPOF.** If flag evaluation depends on a reachable service, you have coupled every request to that service's uptime. Fail-static evaluation (local cache + code defaults) is mandatory, not optional.
- **Silent degradation hiding real failures.** If degraded mode is not surfaced in metrics, a broken dependency runs degraded indefinitely and unnoticed. Always emit and alert on the degradation rate.
- **Untested fallback paths.** A kill switch's "off" branch or a fallback renderer that is never exercised will fail exactly when you flip it in an incident. Dark launches and scheduled drills keep the cold path warm.
- **Flapping automated degradation.** Naive thresholds cause the ladder to oscillate up and down, thrashing the user experience. Use hysteresis and cool-down windows.

## Interview Follow-up Questions

**Q: How do you decide what to degrade first?**
A: Classify every request path as must-have (browse, cart, checkout, auth) vs. nice-to-have (recommendations, reviews, personalization). Shed from the bottom of the ladder — nice-to-haves first, each to a pre-defined fallback — and protect the critical path with caching, bulkheads, and kill switches so it is the last thing to go.

**Q: What happens when the feature-flag service itself is down?**
A: Nothing user-visible should happen. SDKs evaluate flags against an in-memory local cache, so a flag-service outage just freezes flags at their last-known values. On cold start with no cache, evaluation falls back to code-defined defaults (usually the safe "feature off" state). The flag service must never be a synchronous dependency on the request path.

**Q: Automatic or operator-triggered degradation — which do you use?**
A: Both, through the same flag control plane. Automatic degradation reacts to signals (p99, error rate, queue depth) fast, with hysteresis to avoid flapping. Operator-triggered kill switches use human judgment for incidents automation can't classify. Automation handles the common, well-understood pressure; operators handle the novel.

**Q: How do you test degraded paths so they actually work when needed?**
A: Exercise them in production continuously: dark-launch the fallback with shadow traffic, serve the degraded path to a small canary percentage so it stays warm, and run scheduled degradation drills flipping kill switches in low-traffic windows. A fallback that's never run is a fallback that will fail.

**Q: How do you keep flag evaluation from adding latency?**
A: Evaluate in-process against a locally-cached rule set — an in-memory lookup, not a network call. The SDK receives updates asynchronously via streaming or polling, so the request path never waits on the flag service.

**Q: How do you avoid flag debt?**
A: Give every flag an owner and a removal date, distinguish short-lived rollout flags (delete after 100% ship) from long-lived kill switches (keep, but test both states), audit changes, and periodically sweep for stale flags. Keep flags independent to limit the 2^N combination explosion.

**Q: What's the difference between graceful degradation and load shedding?**
A: Load shedding rejects requests at the edge to protect the system's capacity; graceful degradation accepts the request but serves a reduced experience to protect the user outcome. They compose: shed what you can't serve, degrade what you can, so a spike produces slower/simpler service rather than a wall of errors.

**Q: Default-on or default-off for a new flag during a flag-service outage?**
A: Default to the *safe* state, which for a new, unproven feature is off — so if the flag service is unreachable at bootstrap, the app runs the known-good path. Kill switches for existing features default to the current stable behavior. The default at each call site is the last line of defense and should always fail toward safety.

## Resources

- **[Martin Fowler — Feature Toggles (Feature Flags)](https://martinfowler.com/articles/feature-toggles.html)** — the canonical taxonomy (release, ops, experiment, permission toggles) and the lifecycle/hygiene discipline; the vocabulary interviewers expect.
- **[Facebook: Configerator / "Holistic Configuration Management"](https://research.facebook.com/publications/holistic-configuration-management-at-facebook/)** — how a config control plane pushes changes to a fleet in seconds, the substrate behind Defcon-style degradation levers.
- **[Google SRE Book — Handling Overload (Chapter 21)](https://sre.google/sre-book/handling-overload/)** — graceful degradation and load shedding under overload, with criticality and the "serve degraded, not errors" principle.
- **[LaunchDarkly — How feature flags work / SDK evaluation](https://docs.launchdarkly.com/sdk/concepts/client-side-server-side)** — the in-process evaluation + streaming + fail-static architecture spelled out by the market leader.
- **[Unleash architecture documentation](https://docs.getunleash.io/understanding-unleash/the-anatomy-of-unleash)** — an open-source flag system's design; good for understanding local evaluation and offline fallback without a vendor lens.
- **[OpenFeature specification](https://openfeature.dev/specification/)** — the vendor-neutral CNCF standard for flag evaluation, including default-value and error-handling semantics (the fail-static contract).
- **[Netflix Tech Blog — Fault Tolerance in a High Volume, Distributed System (Hystrix)](https://netflixtechblog.com/fault-tolerance-in-a-high-volume-distributed-system-91ab4faae74a)** — how circuit-breaker fallbacks feed directly into graceful degradation at scale.
