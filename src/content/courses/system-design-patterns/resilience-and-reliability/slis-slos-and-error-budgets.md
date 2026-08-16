---
title: "SLIs, SLOs & Error Budgets"
description: "The reliability contract: choosing user-centric SLIs, setting SLO targets, error-budget math, and multi-window multi-burn-rate alerting."
order: 8
status: complete
chapterType: pattern
difficulty: intermediate
tags: [slo, sli, error-budget, burn-rate, sre]
companies: [Google, Datadog, Swiggy, Salesforce, Stripe]
---

## What & Why

"Highly available" is not a requirement — it is a wish. SLIs, SLOs, and error budgets are the machinery that turns reliability from a feeling into a number you can measure, target, alert on, and *spend*.

Three terms, kept distinct because interviewers conflate them on purpose to see if you can pull them apart:

- **SLI — Service Level Indicator.** The *measurement*: a ratio of good events to total events, expressed as a percentage. "The proportion of HTTP requests served in under 300 ms." An SLI is a fact about the last N minutes of traffic.
- **SLO — Service Level Objective.** The *internal target* for that SLI over a window. "99.9% of requests under 300 ms, measured over 28 days." An SLO is a promise the team makes to itself and its dependents.
- **SLA — Service Level Agreement.** The *external contract* with customers, with financial penalties (credits, refunds) when breached. "99.5% or we credit 10% of your monthly bill." An SLA is a promise with a lawyer attached.

The load-bearing insight is the **error budget**: `100% − SLO`. If your SLO is 99.9%, then 0.1% of requests are *allowed* to fail — not a defect, a budget. While budget remains you ship fast, run risky migrations, push on Fridays; when it's exhausted you stop shipping and fix reliability. The error budget converts the eternal Dev-vs-SRE argument ("ship faster" vs "stop breaking things") into an accounting question with a shared, objective answer.

> **Interview tip:** When asked for non-functional requirements, never say "it should be highly available." Say "99.95% availability measured as the fraction of successful checkout requests over 28 days, which is a 21-minute monthly error budget." Quantifying an NFR — and knowing the budget it implies — is one of the cleanest seniority signals you can send in the first five minutes.

## How It Works

### Choosing SLIs: the user-journey principle

The most common mistake is measuring what's easy (CPU, server-side 500 count) instead of what the user feels. The guiding rule: **an SLI should measure a user completing a journey, and move when — and only when — users are unhappy.**

Good SLIs cluster into a few families:

| SLI family | What it measures | Example |
|---|---|---|
| **Availability** | Fraction of valid requests that succeed | `successful requests / valid requests` for `POST /checkout` |
| **Latency** | Fraction of requests faster than a threshold | `requests < 300 ms / total requests` (a *ratio*, not a raw p99) |
| **Quality / correctness** | Fraction of responses that are correct or full-fidelity | search results returned un-degraded, not from a stale fallback |
| **Freshness** | Fraction of data younger than a threshold | fraction of pipeline rows < 5 min old |
| **Coverage / completeness** | Fraction of expected work actually processed | batch records processed / records submitted |

Vanity metrics look like SLIs but fail the "moves with user pain" test:

| Vanity metric | Why it lies | User-centric replacement |
|---|---|---|
| Server-side CPU / memory | High CPU with happy users is fine; a wedged event loop at 5% CPU is an outage | Request success + latency ratio |
| Raw p99 latency number | A single number with no target and no "good/total" framing; hard to budget against | Fraction of requests under a latency bound |
| Load-balancer 5xx rate | Misses client-side failures, timeouts before the LB, and app errors returned as 200 | Success measured as close to the user as feasible |
| "Uptime" (server responds to ping) | The server pings fine while every real request 500s | Success of *real* user requests |

Two refinements that separate seniors from mid-levels:

- **Latency SLIs must be threshold ratios, not raw percentiles.** "p99 < 300 ms" cannot be averaged, summed across services, or turned into a budget. "The fraction of requests under 300 ms is ≥ 99%" can. Keep *two* latency SLIs — a tight median bound (300 ms) and a looser tail bound (1 s) — so a few slow requests don't blow the SLO but a total stall does.
- **Measure as close to the user as you can afford.** Server-side is cheap but misses the network, CDN, and client. RUM or edge synthetics catch pain the server never sees, at the cost of attribution (they include the user's flaky Wi-Fi). Most teams run server-side SLIs for the budget and RUM as a diagnostic.

> **Pitfall:** Counting the wrong events as "valid." A 400 from a malformed client request is the service working correctly — it must not count against availability. A 401 on an expired token, likewise. Only 5xx, timeouts, and dependency failures are *your* fault. Budgeting on total-including-4xx traffic means users with bad input can trip your alerts.

### Setting the SLO target: why 100% is the wrong answer

100% is not a target; it is a trap. The cost of each additional "nine" grows roughly an order of magnitude — redundant everything, multi-region failover, change freezes — while the *user-perceptible* benefit shrinks toward zero, because the user's own device, ISP, and Wi-Fi already fail more often than a well-run 99.9% service. Past a point you're buying nines the user can't perceive and can't receive through their own 99% network anyway.

So the SLO is set **just tight enough that users are happy, and no tighter** — the deliberate room to fail *is* the velocity you buy back. This is the direct link to [cost-aware architecture](/courses/system-design/staff-level-dimensions/cost-aware-architecture/): every nine is a line item, and the right SLO is a business decision about how much reliability is worth paying for, not an engineering maximization.

The "nines" and what they cost you as downtime budget:

| SLO | Downtime / 30 days | Downtime / year | Roughly what it takes |
|---|---|---|---|
| 99% ("two nines") | 7.2 hours | 3.65 days | Single region, best-effort |
| 99.9% ("three nines") | **43.2 minutes** | 8.77 hours | Redundancy, health checks, fast rollback |
| 99.95% | 21.6 minutes | 4.38 hours | Multi-AZ, automated failover |
| 99.99% ("four nines") | 4.32 minutes | 52.6 minutes | Multi-region, no human in the recovery loop |
| 99.999% ("five nines") | 26 seconds | 5.26 minutes | Rarely justified outside infra/payments rails |

The practical way to *pick* a number: look at recent history. If the service has quietly delivered 99.92% for six months with no complaints, don't set 99.99% (instant, meaningless violation) — set 99.9%, which you can defend, and tighten later if user-pain data justifies it.

### Error-budget math, worked

Take **99.9% over 28 days** (the common SRE window — always a whole number of weeks so weekday/weekend traffic mix is constant).

```
Total minutes in 28 days = 28 × 24 × 60 = 40,320 minutes
Error budget            = (1 − 0.999) × 40,320 = 0.001 × 40,320
                        = 40.32 minutes of "fully down" equivalent per 28 days
```

For a common 30-day month at 99.9%: `0.001 × 43,200 = 43.2 minutes`. That is the number to have memorized.

But budget is better reasoned about in **events**, not minutes, because a partial outage (5% of requests failing) burns budget slower than a total one. If you serve **10,000,000 requests** in the window at a 99.9% SLO:

```
Budgeted failures = 0.001 × 10,000,000 = 10,000 failed requests
```

That request-based budget is what burn-rate alerting consumes.

### Burn rate: the key idea

**Burn rate** is how fast you are spending the budget, expressed as a multiple of the "sustainable" rate.

- Burn rate **1×** = you are consuming budget exactly fast enough to spend it all, evenly, over the entire window. Fine.
- Burn rate **10×** = you will exhaust the *whole* 28-day budget in 2.8 days if it continues.
- Burn rate **N×** = budget exhausted in `window / N`.

Concretely: with a 99.9% SLO, the sustainable error rate is 0.1%. If your current error rate is 1%, that's a **10× burn rate**. The formula:

```
burn_rate = (observed error rate) / (1 − SLO)
          = (errors / total in the alert window) / error_budget_fraction
```

Time to exhaustion: `budget_window / burn_rate`. A 14.4× burn over a 28-day window empties it in `28 days / 14.4 ≈ 46.7 hours`... but you would not wait that long to page — which is exactly what multi-window alerting fixes.

### Multi-window, multi-burn-rate alerting

Naive alerting ("page when error rate > 0.1% in the last 5 minutes") is broken in both directions: it pages on a harmless 30-second blip, and a slow leak that never crosses the threshold in any 5-minute window drains the whole budget while you sleep. You want to be paged **fast for fast burns** and **eventually for slow burns**, without false pages. The Google SRE recipe uses two burn-rate alerts, each guarded by *two* time windows.

| Alert | Burn rate | Long window | Short window | Budget consumed to fire | Meaning |
|---|---|---|---|---|---|
| **Fast burn** | 14.4× | 1 hour | 5 min | ~2% of 28-day budget in 1h | Page now — a real, sharp outage |
| **Slow burn** | 6× (or 3×) | 6 hours | 30 min | ~5–10% over 6h | Ticket / page — a sustained leak |

The clean way to state the threshold: **alert when the observed error rate exceeds `burn_rate × (1 − SLO)`**. For the 14.4× fast-burn alert at a 99.9% SLO, fire when the error rate over the window exceeds `14.4 × 0.001 = 1.44%`; for the 6× slow-burn alert, `6 × 0.001 = 0.6%`.

The **two windows per alert** are the trick that kills false positives and hanging alerts. The **long window** (1h) sets sensitivity — enough data that a 1.44% reading is statistically real, not 3 unlucky requests. The **short window** (5m) is the **reset condition**: the alert fires only if the short window is *also* over threshold, so the instant the incident ends it drops below threshold and the alert clears within minutes instead of smoldering for the rest of the hour. Both hot means "bad for a while (1h) AND still bad right now (5m)."

```mermaid
flowchart TD
    E[Request outcomes<br/>success / failure] --> SLI[Compute SLI ratio<br/>good / valid]
    SLI --> W1[1h error rate]
    SLI --> W2[5m error rate]
    SLI --> W3[6h error rate]
    SLI --> W4[30m error rate]
    W1 -->|> 14.4x threshold| F1{AND}
    W2 -->|> 14.4x threshold| F1
    F1 -->|both hot| PAGE[Page: fast burn]
    W3 -->|> 6x threshold| F2{AND}
    W4 -->|> 6x threshold| F2
    F2 -->|both hot| TICKET[Ticket / soft page: slow burn]
```

> **Deep dive:** Why 14.4 specifically? It is engineered so the fast-burn alert fires after consuming exactly 2% of a 30-day budget in 1 hour: `0.02 × 30 days / (1h) = 0.02 × 720h / 1h = 14.4`. The whole point is to detect a real outage while ~98% of your budget is still intact — you keep enough budget to survive the *response* to the incident.

### Error-budget policy: what happens when it runs out

An error budget with no policy attached is a vanity dashboard. The **error-budget policy** is a written, pre-agreed org contract — signed by both engineering and product — that specifies what changes when the budget state changes. A typical policy:

- **Budget healthy (> 0):** normal operations. Ship features, run experiments, take reasonable risks.
- **Budget exhausted (≤ 0):** a **feature freeze**. All non-reliability work stops. The team's next sprint is a reliability sprint — no new features merge until the service is back inside SLO and enough budget has regenerated.
- **Repeated exhaustion:** escalate. Re-examine whether the SLO is wrong (too tight for the architecture), whether the dependency chain needs work, or whether staffing/on-call is the problem.

The power of the policy is that the decision to stop shipping is made *in advance and in the abstract*, when nobody is angry. During the incident, there is nothing to argue about — the budget is spent, the freeze is automatic, product already agreed. That pre-commitment is the entire organizational value of the mechanism.

### SLAs vs SLOs: keep a buffer

Your **external SLA** should always be *looser* than your **internal SLO**, and the gap is deliberate safety margin.

| | SLO (internal) | SLA (external) |
|---|---|---|
| Audience | Your team + internal dependents | Paying customers |
| Consequence of breach | Feature freeze, reliability sprint | Financial penalty (service credits) |
| Typical target | 99.95% | 99.9% |
| Purpose | Early warning; drives engineering behavior | Contractual floor; drives refunds |

If you promise customers 99.9% (SLA) but run your team to 99.95% (SLO), you burn your *internal* budget and trigger a freeze **before** you ever get near breaching the customer contract. The buffer means you fix the problem on your own terms instead of writing refund checks. Never set your SLO equal to your SLA — you would have zero early-warning margin.

## Variations & Alternatives

- **Request-based vs windows-based SLOs.** *Request-based* (good/total requests) is natural for high-traffic APIs. *Windows-based ("good minutes")* — count a minute good if it met a bar, then good-minutes/total-minutes — suits streaming, batch, and low-traffic services where a single request ratio is noisy.
- **Per-endpoint vs journey-level SLOs.** A service-wide number hides that `/checkout` is dying while `/health` is fine. Journey-level SLOs (the checkout flow across 4 services) match what the user cares about, at the cost of more instrumentation and cross-team ownership.
- **Alternative currencies.** Instead of nines, track **user-minutes impacted** (blast radius × duration) — easier for non-engineers ("this incident hurt 40,000 user-minutes").
- **SLOs on async pipelines.** Availability alone is meaningless; add **freshness** (fraction processed within the deadline) and **coverage** (fraction of submitted work eventually processed) as first-class SLIs.

## Where It Shows Up in Interviews

- **Quantifying NFRs.** The moment you're asked "what are the non-functional requirements," reaching for a specific SLO with its error budget marks you as senior. It also *scopes the whole design* — 99.99% forces multi-region and automated failover; 99.9% does not.
- **"How would you alert on this service?"** — SRE and platform loops love this. The strong answer is multi-window multi-burn-rate, not "alert when errors > threshold." Explain the two-window reset trick.
- **Dependency math.** "Your service calls three dependencies each at 99.9%. What's your ceiling?" Serial dependencies multiply: `0.999³ ≈ 0.997`, i.e. 99.7% — *worse* than any single dependency. This forces the conversation toward caching, fallbacks, and [circuit breakers](/courses/system-design-patterns/resilience-and-reliability/circuit-breaker/) to decouple your SLO from theirs.
- **Cost trade-offs.** Tying the SLO to spend (the cost-of-nines curve) shows you think like an owner, not just an engineer.

## Trade-offs & Failure Modes

- **Vanity SLIs measured too far from the user.** LB-level success looks great while the CDN or client is on fire — the SLI passes, the users churn.
- **Too many SLOs.** Twenty SLOs is zero SLOs — nobody knows which page matters and every deploy trips something. Pick the two or three journeys that define the product.
- **SLO too tight → chronic freeze.** Set 99.99% on a single-region service and you live in permanent violation; the policy loses credibility and gets ignored — worse than no SLO.
- **SLO too loose → invisible pain.** Set 99% on a payments API and you can be down 7 hours a month "within SLO" while customers scream. The number must reflect real user tolerance.
- **Gaming the metric.** Hide failures behind retries so the *final* response succeeds and the SLI looks clean while p99 quietly triples. Keep a latency SLI *alongside* availability — a service at 100% success but 10× latency is failing politely. (See [retries, backoff & jitter](/courses/system-design-patterns/resilience-and-reliability/retries-backoff-and-jitter/) for how retries can mask the budget.)
- **Alerting on the SLI instead of the burn rate.** Paging on "error rate > 0.1% right now" floods on-call with blips and misses slow leaks. Burn rate over dual windows is the fix.

## Interview Follow-up Questions

**1. Design an SLO for an asynchronous data pipeline. Availability isn't enough — what else?**
Availability (jobs completing without error) plus **freshness** (fraction of output rows younger than the deadline, e.g. 99% < 5 min old) and **coverage** (fraction of submitted records eventually processed). Use a windows-based "good minutes" formulation because per-record ratios are noisy at batch boundaries.

**2. Walk me through the 14.4× / 1h / 5m fast-burn alert. Why two windows and why that number?**
The long (1h) window sets sensitivity with enough data to be statistically real; the short (5m) window is a reset condition so the alert clears within minutes of recovery instead of smoldering for the hour. 14.4× fires after consuming ~2% of a 30-day budget in one hour (`0.02 × 720h/1h = 14.4`), leaving ~98% intact to survive the response.

**3. Your service is 99.95%; it depends on a database at 99.9% with no cache. What's your realistic SLO ceiling?**
You can't be more available than a hard dependency you call on every request: your ceiling is ~99.9%, dragged lower by any other failure source. To claim 99.95% you must *decouple* from the DB — read-through cache, graceful degradation, or a circuit breaker with a fallback — otherwise you're promising reliability you don't control.

**4. Product wants to ship on Friday but the error budget is exhausted. What actually happens?**
The pre-agreed error-budget policy decides, not a real-time argument: exhausted → freeze, so the feature waits until the service is back in SLO. The value is that product signed that policy weeks ago in the calm. If it keeps happening, the SLO or the architecture needs revisiting.

**5. How do you set the initial SLO target for a brand-new service with no history?**
Start from user tolerance and a conservative guess (often 99.9%), ship it as *provisional*, and measure for a few weeks before tightening or loosening. An aspirational 99.99% on day one with no data means immediate, meaningless violation.

**6. What's the difference between your SLA and your SLO, and how big should the gap be?**
The SLA is the external contract with financial penalties; the SLO is the tighter internal target that triggers engineering action first. Keep the SLO meaningfully stricter (e.g. 99.95% behind a 99.9% SLA) so you freeze and fix *before* breaching the customer contract and owing credits. Zero gap means zero early warning.

**7. A team "improved" their SLO by adding retries everywhere. Is the service more reliable?**
Not necessarily — possibly less. Retries make the *availability* SLI look better by eventually succeeding, while inflating tail latency and adding load that can push a struggling dependency over the edge. Pair the availability SLO with a latency SLO; the latency number exposes the reliability that retries are hiding.

**8. How would you report SLO health to leadership without drowning them in graphs?**
A single "budget remaining" figure per key journey ("checkout: 62% of this month's budget left"), a trend line, and the top incidents that consumed it. Leadership needs to know whether we can keep shipping or must slow down — that's the budget-remaining number, not raw p99 charts.

## Resources

- **[Google SRE Book — "Service Level Objectives" (Ch. 4)](https://sre.google/sre-book/service-level-objectives/)** — the canonical definition of SLI/SLO/SLA and the "don't target 100%" argument. Start here.
- **[The SRE Workbook — "Implementing SLOs" (Ch. 2)](https://sre.google/workbook/implementing-slos/)** — the practical build-out: choosing SLIs, the error-budget policy template, and worked SLO examples.
- **[The SRE Workbook — "Alerting on SLOs" (Ch. 5)](https://sre.google/workbook/alerting-on-slos/)** — the definitive treatment of multi-window multi-burn-rate alerting, including where the 14.4× and 6× numbers come from. Essential for the alerting question.
- **["The Calculus of Service Availability" — ACM Queue (Treynor et al.)](https://queue.acm.org/detail.cfm?id=3096459)** — how dependency SLOs compose, and why your SLO can't exceed your critical dependencies'. The math behind the "99.9% × 99.9%" interview question.
- **[Datadog — "SLOs, error budgets, and burn rate" guide](https://docs.datadoghq.com/service_management/service_level_objectives/)** — a concrete, tool-grounded view of computing SLIs from real telemetry and configuring burn-rate monitors.
- **[Nobl9 / "The Art of SLOs" (Google training workshop)](https://sre.google/resources/practices-and-processes/art-of-slos/)** — a hands-on workshop deck for picking SLIs on a sample service; great for building intuition before an SRE loop.
- **[Alex Ewerlöf — "The Error Budget"](https://medium.com/@alexewerlof)** — accessible write-ups that translate the SRE-book math into day-to-day engineering decisions and policy wording.
</content>
</invoke>
