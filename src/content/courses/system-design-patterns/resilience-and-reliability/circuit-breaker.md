---
title: "Circuit Breaker"
description: "The closed/open/half-open state machine: trip criteria, half-open probes, fallback design, and how breakers compose with retries and timeouts."
order: 1
status: complete
chapterType: pattern
difficulty: intermediate
tags: [circuit-breaker, fault-tolerance, cascading-failure, resilience4j, envoy]
companies: [Netflix, Amazon, PayPal, Shopify, Myntra]
---

## What & Why

A circuit breaker sits between a caller and a dependency and answers one question before every call: *is this dependency worth calling right now?* When the dependency is healthy, the breaker is invisible. When the dependency starts failing, the breaker **trips** and rejects calls instantly — no network round-trip, no timeout wait — until a controlled probe shows the dependency has recovered.

The name is the electrical metaphor taken literally: when current (errors) exceeds a safe threshold, the circuit opens and stops the flow before the wiring (your thread pools, connection pools, and upstream callers) burns.

Why this matters more than it first appears:

- **A failing dependency is usually a *slow* dependency.** Hard errors are cheap — a `connection refused` returns in microseconds. The dangerous mode is the dependency that accepts connections and then takes 30 seconds to fail. Every caller thread parks for the full timeout, pools drain, and the caller itself becomes unhealthy. The breaker converts slow failures into fast failures.
- **It stops cascading failure.** Without a breaker, A's threads exhaust waiting on B, then A's callers exhaust waiting on A. One sick service takes down the graph. The breaker is the firewall between blast-radius zones.
- **It gives the dependency room to recover.** A struggling service being hammered by every caller (each retrying — see [Retries, Backoff & Jitter](/courses/system-design-patterns/resilience-and-reliability/retries-backoff-and-jitter/)) can never dig itself out. Open breakers shed that load, which is often the difference between a 2-minute brownout and a 2-hour outage.

> **Interview tip:** When an interviewer says "service B starts timing out — what happens to service A?", they are testing whether you see the resource-exhaustion chain, not whether you can name the pattern. Walk the chain first (threads park → pool drains → A's latency explodes → A's callers park), *then* introduce the breaker as the fix.

## How It Works

### The state machine, precisely

```mermaid
stateDiagram-v2
    [*] --> Closed
    Closed --> Open : failure threshold exceeded\n(over rolling window,\nmin volume met)
    Open --> HalfOpen : cool-down timer expires\n(e.g. 30s)
    HalfOpen --> Closed : probe calls succeed
    HalfOpen --> Open : any/enough probes fail\n(timer resets)
    Closed --> Closed : calls pass through,\noutcomes recorded
    Open --> Open : calls rejected instantly\n(fallback served)
```

- **Closed** — normal operation. Every call passes through; the breaker records each outcome (success, failure, duration) in a rolling window. When the window says the dependency is unhealthy, transition to Open.
- **Open** — every call is rejected immediately with a distinct error (e.g. `CallNotPermittedException`) or a fallback response. No traffic reaches the dependency. A cool-down timer runs (typically 10–60s).
- **Half-Open** — the recovery gate. When the timer expires, the breaker lets a *limited* number of real requests through as probes. If they succeed, close; if they fail, re-open and restart the timer. Half-open is what makes the breaker self-healing instead of requiring an operator to reset it.

### Trip criteria: what should flip Closed → Open

This is where most real-world breaker configs go wrong. Three signal families, usually combined:

| Criterion | How it works | Strengths | Weaknesses |
|---|---|---|---|
| **Consecutive failures** | Trip after N failures in a row (e.g. 5) | Trivial to implement, no window state | One interleaved success resets it; noisy at low traffic; ignores partial degradation |
| **Error rate over window** | Trip when >X% of calls in a rolling window fail (e.g. 50% over 10s or last 100 calls) | Robust to interleaving; matches "the dependency is mostly broken" intuition | Needs a minimum-volume guard; window sizing is a tuning knob |
| **Slow-call rate** | Trip when >X% of calls exceed a duration threshold (e.g. 60% slower than 2s) | Catches the *dangerous* failure mode — brownouts where nothing errors but everything is slow | Requires a sensible "slow" threshold, which needs latency data |

Two guards every serious config includes:

1. **Minimum volume.** An error-rate threshold of 50% must not trip on 1 failure out of 2 calls. Require, say, ≥20 calls in the window before the rate is evaluated. Without this, low-traffic endpoints flap constantly.
2. **Slow-call detection alongside errors.** Resilience4j exposes both `failureRateThreshold` and `slowCallRateThreshold` for exactly this reason — a dependency at 100% success but 10× latency is failing, just politely.

> **Pitfall:** Counting the wrong things as failures. A 404 or a validation 400 is the dependency working correctly; only 5xx, timeouts, and connection errors should count toward the trip threshold. A breaker that trips because users submitted bad input is a self-inflicted outage.

### Half-open probe strategies

- **Single probe:** allow exactly 1 request; its outcome decides. Cheapest, but one unlucky request re-opens a healthy breaker.
- **Bounded concurrent probes:** allow N (e.g. 5–10) requests and evaluate their success rate — Resilience4j's `permittedNumberOfCallsInHalfOpenState`. More statistically sound.
- **Gradual ramp:** admit an increasing fraction of traffic (1% → 5% → 25% → 100%) as successes accumulate. This is effectively what Envoy's outlier detection does by ejecting/re-admitting hosts, and what you want for very high-traffic paths.

The classic half-open failure is the **thundering probe**: many caller *instances* each hold their own breaker, all cool-downs expire around the same time, and the recovering dependency gets a synchronized wave of probes that knocks it back over. Fix: jitter the cool-down duration per instance, and keep half-open admission bounded.

### Granularity: per-endpoint vs per-host

- **Per-dependency (coarse):** one breaker for all calls to "payment-service". Simple, but one broken endpoint (`/refunds`) blackholes healthy ones (`/charges`).
- **Per-endpoint:** breaker keyed by (service, route). This is the right default for application-level breakers — failures are usually route-specific (one bad query, one broken downstream of *their* own).
- **Per-host:** breaker keyed by backend instance — this is Envoy's **outlier detection**: eject the one bad host from the load-balancing pool, keep sending to the rest. Complements, not replaces, per-endpoint logic.

### Fallback design: what does "open" return?

Tripping the breaker is the easy half; deciding what the caller gets instead is the design work. In descending order of user experience:

1. **Cached/stale response** — serve the last known good value (product details from 5 minutes ago). Ideal for read paths; pairs with "serve-stale-on-error" cache policies.
2. **Default/static response** — empty recommendations list, generic shipping estimate. The feature degrades; the page still renders. Netflix's canonical example: personalized rows fall back to popular titles.
3. **Degraded-mode behavior** — queue the write for later instead of executing it synchronously (requires the operation be safely deferrable and [idempotent](/courses/system-design-patterns/consensus-and-coordination/idempotency/)).
4. **Fast explicit error** — a clear 503 with `Retry-After`. The *floor*, not a cop-out: an instant, honest failure is far better than a 30-second timeout, and it lets upstream callers apply their own fallbacks.

> **Deep dive:** Fallbacks must be cheap and reliable, or they become a second failure mode. A fallback that calls another service can fail too (wrap it in its own breaker), and a fallback cache that everyone hits simultaneously when the breaker opens is a thundering-herd risk. Netflix's Hystrix postmortems repeatedly flagged "fallback path was never exercised until the outage, and it was broken" — test fallbacks in production via chaos experiments (Netflix literally does this with Chaos Monkey/FIT).

### Composition: breaker + retry + timeout

The resilience stack has a canonical ordering. Reading from the caller outward-in:

```mermaid
flowchart LR
  A[Caller] --> BH[Bulkhead / concurrency limit]
  BH --> CB[Circuit breaker]
  CB --> RT[Retry with backoff + jitter]
  RT --> TO[Timeout per attempt]
  TO --> D[(Dependency)]
```

- **Timeout innermost** (per attempt): every individual attempt gets its own [deadline](/courses/system-design-patterns/resilience-and-reliability/timeouts-and-deadline-propagation/); a retry must not inherit a half-consumed timeout.
- **Retry wraps timeout:** each retry is a fresh attempt with a fresh per-attempt timeout, all bounded by the overall deadline.
- **Breaker wraps retry:** the breaker sees the *final* outcome of the retried call. Order matters: if the breaker were inside the retry loop, a retry burst could both distort the breaker's stats and hammer an open breaker's fallback path. Breaker decides **if** we call at all; retry decides **how persistently**; timeout decides **how long** each try may take.
- **Bulkhead outermost:** a concurrency cap ensures that even a closed breaker with slow calls can't consume every thread. This is Resilience4j's decorator order and Hystrix's built-in model (Hystrix bundled the bulkhead as per-dependency thread pools).

Breakers protect the *caller*; they are complementary to server-side [backpressure and load shedding](/courses/system-design-patterns/load-balancing-and-traffic/backpressure-and-load-shedding/), which protect the *callee*. A well-defended system has both.

### Distributed state vs per-instance breakers

Should 200 instances of service A share one breaker state (in Redis, say) so they trip together? Almost always **no**:

- Per-instance breakers converge fast anyway — if the dependency is truly down, every instance's own window fills with failures within seconds.
- Shared state adds a dependency (the coordination store) to your *failure path* — the worst possible place for a new dependency. Redis being slow now delays every guarded call.
- Per-instance state is also *more correct* under partial failure: if only instances in one AZ can't reach the dependency, only they should trip.

The legitimate shared variant is control-plane–driven: Envoy sidecars keep local state but a mesh control plane can push global "panic" config. State stays local; coordination is advisory.

### Monitoring: breaker state is a first-class signal

Treat breaker transitions as operational telemetry, not an implementation detail:

- **Emit state-change events** (closed→open especially) as metrics and alerts. A breaker opening is often your *earliest* outage signal — before error-rate alerts fire, because the breaker's rolling window reacts in seconds.
- **Dashboard the rejection rate** (calls short-circuited / total). A breaker stuck open for an hour with nobody noticing means users have been on the degraded path for an hour.
- **Watch for flapping** (open↔half-open cycling), which indicates a marginal dependency or a mis-tuned threshold. Hystrix shipped a real-time dashboard for exactly this; Resilience4j exposes Micrometer metrics; Envoy emits `outlier_detection.ejections_active`.

## Variations & Alternatives

- **Library-level breakers** — Resilience4j (Java, the Hystrix successor), Polly (.NET), gobreaker/failsafe (Go), opossum (Node). In-process, per-endpoint granularity, rich fallback hooks.
- **Mesh/proxy-level: Envoy outlier detection** — passive health checking that ejects misbehaving *hosts* (consecutive 5xx, success-rate outliers) from the LB pool for a backoff period. Language-agnostic and per-host, but it can't express business fallbacks — you still want application-level handling of the resulting errors.
- **Hystrix → Resilience4j evolution** — Netflix's Hystrix (2011) defined the pattern in industry: breaker + bulkhead thread pools + fallbacks + dashboard. Netflix put it in maintenance mode in 2018, explicitly moving toward **adaptive concurrency limits** (their concurrency-limits library, inspired by TCP congestion control: infer the dependency's capacity from latency gradients rather than fixed thresholds). Resilience4j carried the breaker forward as a lightweight, functional, non-threadpool design.
- **Adaptive concurrency / load shedding as alternatives** — instead of a binary open/closed decision, continuously limit in-flight requests to what the dependency demonstrably sustains. Smoother than a breaker for brownouts; breakers remain better for hard-down dependencies and for expressing explicit fallbacks. See [backpressure and load shedding](/courses/system-design-patterns/load-balancing-and-traffic/backpressure-and-load-shedding/).
- **Manual/forced states** — production-grade breakers support forced-open (kill switch for a dependency you *know* is bad) and forced-closed (during controlled testing). Cheap to add, invaluable during incidents.

## Where It Shows Up in Interviews

- **Any microservices design with a synchronous dependency chain.** "What happens when the recommendation service goes down?" — the expected answer names timeout + breaker + fallback, in that order, unprompted.
- **Third-party integrations:** payment gateways (Stripe/Razorpay outage — do checkouts hang or fail fast into a "try again later" queue?), shipping-rate APIs, KYC providers. Interviewers love these because you can't fix the third party, only your response to it.
- **Cascading-failure postmortem scenarios:** "latency in one service took down the whole site — walk me through why and how you'd prevent it." Breaker + bulkhead + [retry discipline](/courses/system-design-patterns/resilience-and-reliability/retries-backoff-and-jitter/) is the canonical trio.
- **Staff-level differentiation:** discussing trip-criteria statistics (minimum volume, slow-call rate), fallback testing, and why per-instance state beats distributed state separates "read the pattern" from "operated the pattern".

## Trade-offs & Failure Modes

- **Threshold tuning is a two-sided error.** Too sensitive → the breaker trips on routine blips and *causes* availability loss (users see fallbacks while the dependency was fine). Too lax → it never trips before the caller's pools are already gone. Start from measured baselines: trip threshold well above normal error rate, window long enough to be statistically meaningful, short enough to react in seconds.
- **Coarse granularity hides the culprit.** One breaker over a whole service means a single bad route blackholes every route, and your metrics can't tell you which one tripped it.
- **Half-open probe storms** re-kill recovering dependencies when many instances probe simultaneously — jitter the cool-down.
- **Broken fallbacks discovered during the outage.** The fallback path gets 0.01% of traffic normally and 100% during an incident; untested, it's often the real outage. Exercise it continuously (chaos testing, dark traffic).
- **Breakers mask chronic problems.** A breaker that opens for 5 minutes every day is "handling" a failing dependency that someone should actually fix. Alert on transitions, review flapping breakers.
- **Wrong failure classification** (counting 4xx, or *not* counting timeouts) makes the breaker either trigger-happy or blind. Timeouts must count as failures — they're the expensive kind.
- **False confidence without bulkheads.** A closed breaker with 2-second calls at high concurrency still exhausts threads; the breaker only reacts *after* the window fills. Pair with concurrency limits.

## Interview Follow-up Questions

**Q: Per-endpoint or per-host breakers — which do you deploy?**
A: Both, at different layers. Per-endpoint at the application level (failures are usually route-specific, and that's where fallback logic lives), per-host at the proxy level via Envoy outlier detection (eject the one bad instance from the pool). They solve different failure shapes.

**Q: How do you choose the rolling window size and threshold?**
A: From data, not vibes: the window must contain enough calls for the error rate to be meaningful (enforce a minimum-volume count, e.g. ≥20), and short enough to react within seconds — 10s time-based or last-100-calls count-based are common defaults. Set the failure threshold several multiples above the baseline error rate (e.g. baseline 0.5% → trip at 25–50%), and add a slow-call threshold at roughly your per-attempt timeout minus margin.

**Q: How do circuit breakers and retries interact? What's the right order?**
A: Breaker outside, retry inside, per-attempt timeout innermost. The breaker records the final retried outcome and decides *if* future calls happen; retries decide *how many attempts* within one logical call. Also: an open breaker should not be retried against on a tight loop — treat `CircuitOpen` as non-retryable within that call and rely on the breaker's own half-open recovery.

**Q: Would you share breaker state across instances via Redis?**
A: No — it adds a coordination dependency to the failure path, and per-instance breakers converge within seconds anyway when a dependency is genuinely down. Per-instance state also handles partial failures (one AZ affected) correctly. If fleet-wide coordination is needed, do it via control-plane config push (forced-open), keeping the data path local.

**Q: What should an open breaker return for a write operation, like a payment?**
A: Never a silent default. Options: fail fast with an explicit retriable error and `Retry-After`; or accept-and-queue the operation for async execution if the business flow tolerates it — which requires an [idempotency key](/courses/system-design-patterns/consensus-and-coordination/idempotency/) so the eventual execution (and any client retry) is exactly-once in effect. For payments specifically, "fail fast and tell the user" usually beats "maybe-charged" ambiguity.

**Q: How do you test that breakers and fallbacks actually work in production?**
A: Chaos engineering: inject faults (latency, errors) into the dependency path — Netflix's FIT/Chaos Monkey approach, or Envoy fault injection — and verify the breaker trips, the fallback serves, and dashboards/alerts fire. Also keep forced-open switches so you can exercise the fallback path on demand during game days.

**Q: When would you *not* use a circuit breaker?**
A: For async, queue-mediated work (the queue already decouples you — apply consumer-side backoff instead), for in-process calls, and for dependencies where every call is business-critical with no acceptable fallback and low volume — there, a tight timeout plus bounded retries may be the whole story. Breakers earn their complexity on high-volume synchronous edges.

## Resources

- [Martin Fowler — CircuitBreaker (bliki)](https://martinfowler.com/bliki/CircuitBreaker.html) — the canonical short write-up of the state machine; the diagrams interviewers expect you to reproduce.
- [Resilience4j documentation — CircuitBreaker](https://resilience4j.readme.io/docs/circuitbreaker) — the best concrete reference for real knobs: sliding windows, minimum calls, slow-call rate, half-open permits. Reading one production-grade config teaches more than most blog posts.
- [Netflix Tech Blog — Making the Netflix API More Resilient / Hystrix](https://netflixtechblog.com/making-the-netflix-api-more-resilient-a8ec62159c2d) — the origin story: breakers, bulkhead thread pools, and fallbacks at Netflix scale, with real dashboard screenshots.
- [Netflix Tech Blog — Performance Under Load (adaptive concurrency limits)](https://netflixtechblog.medium.com/performance-under-load-3e6fa9a60581) — why Netflix moved beyond static Hystrix thresholds to TCP-congestion-style adaptive limits; the "what came after the breaker" story.
- [Envoy docs — Outlier detection](https://www.envoyproxy.io/docs/envoy/latest/intro/arch_overview/upstream/outlier) — how mesh-level per-host ejection works (consecutive 5xx, success-rate outliers); the modern infrastructure-layer incarnation of the pattern.
- [Google SRE Book — Handling Overload](https://sre.google/sre-book/handling-overload/) — client-side throttling and rejection strategy from the callee's perspective; pairs the breaker with the server-side view.
- [Michael Nygard — *Release It!* (2nd ed.)](https://pragprog.com/titles/mnee2/release-it-second-edition/) — the book that introduced the pattern to software, with the stability-pattern catalog (breaker, bulkhead, timeout) and war stories that make the failure modes concrete.
