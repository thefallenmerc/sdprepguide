---
title: "Retries, Backoff & Jitter"
description: "Retrying without causing outages: exponential backoff math, the AWS jitter analysis, retry budgets, hedged requests, and the 27x amplification trap."
order: 2
status: complete
chapterType: pattern
difficulty: intermediate
tags: [retries, exponential-backoff, jitter, retry-budget, idempotency, hedging]
companies: [AWS, Google, Stripe, Twitter, Ola]
---

## What & Why

A retry is the simplest resilience tool there is: the call failed, try again. Most failures in distributed systems are *transient* — a dropped packet, a GC pause, a deploy briefly taking an instance out — and a single retry converts them into invisible non-events. A service with 99.9% per-request success and one independent retry reaches ~99.9999%.

But retries have a brutal dual nature: **they add load exactly when the system is least able to absorb it.** A dependency fails *because it's overloaded*; every client responds by sending more traffic; the overload deepens; more requests fail; more retries are sent. This feedback loop — the **retry storm** — is how a 30-second blip becomes a multi-hour outage. Google's SRE book and half the public postmortems in the industry (AWS DynamoDB 2015, Slack Jan 2021) feature retries as the amplifier that turned a spark into a fire.

So the pattern is not "retry" — it's *disciplined* retry: only for the right errors, only for [idempotent](/courses/system-design-patterns/consensus-and-coordination/idempotency/) operations, spaced with exponential backoff, decorrelated with jitter, capped by a budget, and bounded by the caller's deadline.

> **Interview tip:** Saying "we'll retry with exponential backoff **and jitter**, and the operation is idempotent because…" unprompted is one of the cheapest strong signals in a system-design interview. Interviewers listen for the jitter and the idempotency; most candidates say only "retry".

## How It Works

### Prerequisite: is the retry safe at all?

A retry re-executes the request — so the operation must be [idempotent](/courses/system-design-patterns/consensus-and-coordination/idempotency/), or you create duplicates. The nasty case is the **ambiguous failure**: a timeout doesn't mean the request failed, it means *you don't know* — the server may have processed it after you gave up. Retrying `POST /charge` after a timeout without an idempotency key is how customers get double-billed. Reads and idempotent writes (`PUT` with full state, deletes, key-carrying POSTs à la Stripe) are safe; everything else must be made safe before it may be retried.

And not every failure deserves a retry:

| Response | Retry? | Why |
|---|---|---|
| Connection error, 503, 429* | Yes (with backoff; honor `Retry-After`) | Transient by definition; *429 only within your budget — it literally means "stop sending so much" |
| Timeout | Yes, if idempotent | Ambiguous outcome — the request may have succeeded |
| 500 | Cautiously, once or twice | Might be transient; might be deterministic — a retry re-triggers the same bug |
| 400, 404, 422, 401/403 | **No** | Deterministic client/business failures — the same request yields the same answer; retrying is pure waste |
| Business failures (insufficient funds, out of stock) | **No** | Not an infrastructure problem; surface to the caller |

> **Pitfall:** Retrying 4xx is worse than useless — it burns latency budget and load, and it hides real bugs behind "eventual success" that never comes. Classify errors as *retriable vs non-retriable* explicitly in your client; never blanket-retry on "not 200".

### The amplification math: why layers multiply

Retries compound **multiplicatively** through a call chain. Three layers, each retrying 3 times (1 initial + 2 retries... let's use "3 attempts" for clean math):

```mermaid
flowchart LR
  U[Client\n3 attempts] -->|3x| A[API gateway\n3 attempts each] -->|9x| B[Service\n3 attempts each] -->|27x| D[(Struggling\ndatabase)]
  style D fill:#7f1d1d,color:#fff
```

The database is already unhealthy — that's why calls are failing — and it now receives **27× the intended load**: 3 × 3 × 3 attempts for a single user action. Add client-side JavaScript that also retries and a user who hits refresh, and you're past 100×. This is the single most important number in this chapter: **worst-case load = ∏(attempts per layer)**.

The fix is architectural, not per-call: **retry at (mostly) one layer** — usually the layer closest to the failure, which has the most context — and let deeper layers fail fast upward. If multiple layers must retry, keep per-layer attempts at 2 and enforce budgets (below).

### Exponential backoff

Waiting a fixed 100ms between attempts keeps hammering a struggling dependency at a constant rate. Exponential backoff spreads attempts out so the dependency gets recovery room:

```
delay(n) = min(cap, base × 2ⁿ)      e.g. base=100ms, cap=30s
attempt:  1      2      3      4      5
delay:    100ms  200ms  400ms  800ms  1.6s ...
```

The cap matters — uncapped exponentials reach absurd waits — and the total across attempts must fit inside the caller's overall [deadline](/courses/system-design-patterns/resilience-and-reliability/timeouts-and-deadline-propagation/).

### Jitter: decorrelating the herd

Pure exponential backoff has a fatal flaw under *correlated* failure: when a dependency blips, thousands of clients fail **at the same instant** and then — following the same deterministic schedule — retry at the same instants. Load arrives in synchronized waves: spike, silence, spike. Each wave can re-topple the recovering service (the thundering herd).

Jitter randomizes the delays so the waves smear into a flat, absorbable trickle. Marc Brooker's AWS analysis simulated the variants against a contended resource, measuring total work and time-to-completion:

| Variant | Formula | Behavior |
|---|---|---|
| No jitter | `min(cap, base·2ⁿ)` | Synchronized spikes; worst contention |
| **Full jitter** | `random(0, min(cap, base·2ⁿ))` | Best spread; near-optimal total work; AWS SDK default choice |
| Equal jitter | `d/2 + random(0, d/2)` where `d = min(cap, base·2ⁿ)` | Guarantees a minimum wait; slightly more clustered than full |
| Decorrelated jitter | `min(cap, random(base, prev_delay × 3))` | Delay derived from *previous* delay, not attempt count; competitive with full jitter, spreads even more over long contests |

The headline result: **full jitter dramatically reduces both total calls and completion time** versus no jitter, and the "loss" of sometimes retrying very quickly is more than paid for by decorrelation. Default answer in an interview: *capped exponential backoff with full jitter*.

> **Deep dive:** Jitter helps beyond retries — apply it to anything synchronized across a fleet: cache TTLs, cron schedules, health-check intervals, circuit-breaker cool-downs, token refreshes. Synchronization is an emergent property of identical deterministic clients; jitter is the general antidote.

### Retry budgets: capping fleet-wide amplification

Per-request retry counts don't bound *aggregate* retry load: 3 attempts per request means up to 200% extra traffic when everything fails at once. A **retry budget** caps the *ratio* of retries to regular requests fleet-wide.

The canonical implementation is Finagle's (Twitter) **token bucket**: every regular request deposits a fraction of a token (say 0.1); each retry withdraws a full token. The steady-state effect: retries can never exceed ~10% of normal traffic. When the dependency is healthy, occasional retries always find tokens. When it melts down, the bucket empties and further failures return immediately without retrying — the fleet automatically degrades from "retry politely" to "fail fast", which is exactly the behavior you want during an incident. gRPC's service config and Envoy's `retry_budget` (default 20%) implement the same idea; Google SRE recommends the equivalent rule of thumb (cap retries at ~10% of upstream volume).

Budgets and [circuit breakers](/courses/system-design-patterns/resilience-and-reliability/circuit-breaker/) overlap but differ: a breaker is a binary per-dependency switch with explicit recovery probing; a budget is a continuous proportional valve. Mature stacks use both — breaker decides *if* to call, backoff+budget decide *when and how much* to retry.

### Server-guided retries

The server knows its own health better than any client heuristic. Let it steer:

- **`Retry-After` header** (with 429/503): the server names the earliest useful retry time — clients should treat it as a *floor* and still jitter above it, or every rejected client returns at the same second, recreating the herd.
- **Retriable vs non-retriable error codes:** gRPC distinguishes `UNAVAILABLE` (retry) from `FAILED_PRECONDITION`/`INVALID_ARGUMENT` (don't); design REST errors with the same contract.
- **Load-shedding responses:** a server under pressure returning cheap early 429s (see [backpressure and load shedding](/courses/system-design-patterns/load-balancing-and-traffic/backpressure-and-load-shedding/)) plus client budgets forms a closed control loop that stabilizes instead of spiraling.

### Hedged requests: retries for tail latency, not failures

A different tool that looks like a retry: instead of waiting for failure, send a **second copy** of the request to a *different replica* when the first hasn't answered within, say, the p95 latency; take whichever responds first and cancel the loser. This is "The Tail at Scale" (Dean & Barroso): because tail latency is usually caused by *server-local* hiccups (GC, contention), a duplicate on another replica very likely returns fast. Google measured a benchmark where hedging at p95 cut p999 latency from 1,800ms to 74ms — for ~2% extra load (only ~5% of requests are ever hedged, and cancellation reclaims most duplicated work).

| | Retry | Hedge |
|---|---|---|
| Trigger | Failure/timeout | Slowness (delay ≥ p95-ish) |
| Goal | Availability | Tail latency |
| When sent | After the first attempt *ends* | While the first attempt is *still running* |
| Extra load | Only on failures (bursty, correlated) | Small constant (~capped %) |
| Requirement | Idempotency | Idempotency **and** multiple equivalent replicas; cancellation support |

Hedging is superb for read-heavy, replica-backed paths (storage reads, search fan-outs) and wrong for overloaded systems — hedging *adds* load, so disable it under pressure (tie it to the retry budget).

### Deadlines bound everything

No retry (or hedge) may start if the remaining [deadline](/courses/system-design-patterns/resilience-and-reliability/timeouts-and-deadline-propagation/) can't accommodate it: if the caller's budget has 150ms left and the p50 of the call is 200ms, the retry is guaranteed-wasted work — fail now. Practically: compute `remaining = deadline - now` before each attempt, skip the attempt if `remaining < expected_latency + backoff_delay`, and propagate the shrunken deadline downstream so lower layers don't retry into a void either.

## Variations & Alternatives

- **Client-side vs queue-mediated retries.** For async work, don't sleep-and-retry in the consumer — use the queue's redelivery with per-message attempt counts, exponential redelivery delay, and a **dead-letter queue** after N attempts. The DLQ converts infinite retry loops into inspectable failures.
- **Retry storms vs poison pills.** A message that deterministically crashes its consumer ("poison pill") will be redelivered forever without a DLQ, burning the consumer fleet.
- **Proxy/mesh-level retries.** Envoy/Istio can retry transparently with budgets and per-try timeouts — convenient and uniform, but beware *stacking* with application-level retries (that's the 27× diagram hiding in your infra config). Pick one owner per hop.
- **Adaptive retries.** AWS SDKs' "adaptive" mode adds a client-side token bucket plus congestion-style rate limiting — retries throttle themselves based on observed throttling from the service.
- **No retry at all.** For non-idempotent operations without keys, for user-interactive flows where a fast error beats a slow maybe, and for anything behind an already-open circuit breaker.

## Where It Shows Up in Interviews

- **Every external call in every design.** The moment you draw an arrow to a payment gateway, a third-party API, or a database, the implicit question is "and when that fails?" — the strong answer bundles timeout + bounded jittered retries + idempotency key + breaker.
- **Postmortem-style prompts:** "the dependency recovered but the site stayed down for an hour — why?" (retry storm + synchronized backoff + no budget; also cache stampede for extra credit).
- **Amplification math on the whiteboard:** interviewers at AWS/Google explicitly probe "what's the worst-case request multiplication in your design?" — be able to multiply attempts across layers on the spot.
- **Queue-based designs:** redelivery policy, max attempts, DLQ, and poison-pill handling are the async mirror of this chapter and a standard follow-up.

## Trade-offs & Failure Modes

- **Retry amplification through layers** — the 27× problem. Multiplicative, invisible in code review (each layer looks reasonable alone), and it fires precisely during incidents. Audit the whole chain; retry at one layer.
- **Duplicate side effects** — retrying ambiguous failures of non-idempotent writes double-charges, double-ships, double-emails. Idempotency keys are the prerequisite, not an optimization.
- **Synchronized retry waves** — backoff without jitter turns a fleet into a battering ram with a metronome.
- **Wasted work on succeeded-but-timed-out requests** — the server finishes the original *and* every retry; under load this multiplies useful work done for one answer. Deadline propagation and server-side dedup (idempotency layer) mitigate it.
- **Retries hiding chronic failure** — a 5% deterministic error rate silently "fixed" by retries becomes invisible until load rises and the retry tax explodes. Track *attempt* rate and first-attempt success rate, not just final success rate.
- **Latency cost** — 3 attempts × 1s timeout + backoff can hold a user for 4–5 seconds to eventually fail. Budget total retry time against the user-facing SLA, not per-attempt.
- **429 retried like a 503** — retrying "please stop" as if it were "temporarily broken" defeats the server's self-protection; honor `Retry-After` and the budget.

## Interview Follow-up Questions

**Q: Which layer of a multi-tier system should own retries?**
A: Principally one layer — usually the one with the most context about the failure and the operation's idempotency, typically the immediate caller of the flaky dependency. Everything above it should fail fast (or retry at most once with a budget). The anti-pattern is every layer retrying "to be safe", which multiplies attempts geometrically.

**Q: Compute the worst-case load amplification for: browser (3 attempts) → gateway (2) → service (3) → DB.**
A: 3 × 2 × 3 = 18 attempts hitting the DB per user action, versus 1 in the happy path — an 18× surge against an already-failing database. That's why per-layer counts stay ≤2 and budgets cap the aggregate ratio.

**Q: Full vs equal vs decorrelated jitter — what would you pick and why?**
A: Full jitter (`random(0, capped_exponential)`) as the default: the AWS simulations show it near-minimizes both total calls and completion time by maximally decorrelating clients. Equal jitter only if you must guarantee a minimum wait; decorrelated jitter is a fine alternative with similar performance. The only wrong answer is no jitter.

**Q: How does a retry budget work, and why is it better than a per-request max?**
A: Token bucket: each regular request deposits ~0.1 token, each retry costs 1 — so fleet-wide retries can't exceed ~10% of live traffic. A per-request max (say 3) still allows 200% extra load when *everything* fails simultaneously; the budget bounds the aggregate, and its exhaustion automatically switches the fleet to fail-fast during a meltdown, which is when you want retries gone anyway.

**Q: When do hedged requests beat retries?**
A: When the enemy is tail latency, not failure: replica-backed idempotent reads where a slow response is usually a server-local hiccup. Hedge after ~p95 delay, cancel the loser, cap hedges at a few percent of traffic. Don't hedge into an overloaded system — hedging adds load, retries-after-failure at least wait for capacity signals.

**Q: The request timed out — did it fail?**
A: Unknown — that's the ambiguous-failure problem. The server may have completed it after you stopped waiting. So a timeout is only retriable if the operation is idempotent (naturally, or via an idempotency key that lets the server dedupe). This is why "we retry timeouts" and "we have idempotency keys" must be the same sentence.

**Q: When do you give up, and what happens to the failed work?**
A: When the deadline is exhausted, attempts hit the cap, or the budget is empty — whichever comes first. Synchronous flows surface a clear error (with `Retry-After` if known). Async flows move the message to a DLQ after N redeliveries, with alerting and a replay tool; a DLQ turns retry exhaustion from data loss into a triage queue.

**Q: How do server-guided retries fit in?**
A: The server returns machine-readable guidance: retriable vs non-retriable codes, and `Retry-After` on 429/503. Clients treat `Retry-After` as a floor and add jitter on top. Combined with server-side load shedding, this forms a feedback loop: the server sheds cheaply and names a comeback time; clients spread themselves across it.

## Resources

- [AWS Architecture Blog — Exponential Backoff and Jitter (Marc Brooker)](https://aws.amazon.com/blogs/architecture/exponential-backoff-and-jitter/) — *the* jitter analysis: simulations comparing none/full/equal/decorrelated, with the graphs worth memorizing. The single highest-value read for this chapter.
- [Marc Brooker — Timeouts, retries, and backoff with jitter (AWS Builders' Library)](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/) — the operational follow-up: retries as "selfish" load, layering guidance, and token-bucket throttling as implemented in AWS SDKs.
- [Google SRE Book — Addressing Cascading Failures](https://sre.google/sre-book/addressing-cascading-failures/) — retry amplification, the ~10%-of-volume retry cap, per-request budgets, and why fail-fast beats queueing during overload; the definitive postmortem-grade treatment.
- [Finagle User's Guide — Retries (retry budgets)](https://twitter.github.io/finagle/guide/Clients.html#retries) — the original production retry-budget implementation (deposit/withdraw token bucket) that gRPC and Envoy later mirrored.
- [Stripe — Designing robust and predictable APIs with idempotency](https://stripe.com/blog/idempotency) — the canonical write-up of idempotency keys as the precondition for safe retries of payments; pairs directly with the ambiguous-timeout problem.
- [Dean & Barroso — The Tail at Scale (CACM, 2013)](https://research.google/pubs/the-tail-at-scale/) — hedged and tied requests, with the 1,800ms→74ms p999 result; the paper behind "duplicate, don't wait" for tail latency.
- [Envoy docs — Retry semantics and budgets](https://www.envoyproxy.io/docs/envoy/latest/intro/arch_overview/http/http_routing#arch-overview-http-routing-retry) — what mesh-level retries actually do (per-try timeouts, budgets, host selection), and what you must reconcile with app-level retries to avoid stacking.
