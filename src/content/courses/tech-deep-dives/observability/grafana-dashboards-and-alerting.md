---
title: "Grafana Dashboards & Alerting"
description: "Dashboards that answer questions, alerts that page on symptoms, the RED/USE methods, Grafana-managed alerting, and the single-pane-of-glass over metrics, logs, and traces."
order: 2
status: complete
chapterType: concept
difficulty: intermediate
tags: [grafana, dashboards, alerting, slo, red-method]
companies: [Grafana Labs, Uber, Shopify, Zalando, Reddit]
---

## What & Why

A dashboard nobody opens during an incident is decoration. An alert that pages on the wrong thing is worse than no alert — it trains people to ignore the pager. Grafana is where the raw signals from [Prometheus](/courses/tech-deep-dives/observability/prometheus-architecture/), logs, and traces become something a sleep-deprived on-call engineer can reason with at 3am. Interviewers reach for this chapter with two questions that separate operators from tourists: **"How do you know the system is healthy?"** and **"What wakes you up at night?"**

Grafana is a **visualization and alerting layer, not a database**. It queries data sources — Prometheus, Loki (logs), Tempo (traces), Postgres, CloudWatch, dozens more — and renders them. That neutrality is the whole point: it is the single pane of glass over every backend, so you learn one query-and-panel workflow regardless of where the data lives.

The senior mindset this chapter builds: **dashboards answer specific questions; alerts fire on user-visible symptoms; both are organized by a method (RED or USE) so they scale past the first three services.**

## How It Works

### Data sources, panels, queries, variables

The Grafana object hierarchy:

- **Data source** — a configured backend connection (e.g. a Prometheus at `http://prometheus:9090`). Provisioned as YAML in production, not clicked in.
- **Panel** — one visualization (time series, stat, gauge, table, heatmap, logs). Each panel runs one or more **queries** against a data source. A panel querying Prometheus contains PromQL like `sum by (route) (rate(http_requests_total[5m]))`.
- **Dashboard** — a grid of panels, usually one dashboard per service or per concern.
- **Template variables** — dashboard-level dropdowns (`$service`, `$instance`, `$env`) that rewrite the queries. One dashboard with a `$service` variable replaces fifty near-identical copies. Variables can be static, or query-driven (`label_values(http_requests_total, service)` populates the dropdown from live data).

```mermaid
flowchart LR
  subgraph Sources
    P[(Prometheus<br/>metrics)]
    L[(Loki<br/>logs)]
    T[(Tempo<br/>traces)]
  end
  P --> G[Grafana]
  L --> G
  T --> G
  G --> D1[Service RED dashboard]
  G --> D2[Node USE dashboard]
  G --> AL[Grafana-managed alerts]
  AL --> CP[Contact points<br/>Slack / PagerDuty / webhook]
```

### Dashboard design: RED and USE

Two methods keep dashboards principled instead of a junk drawer of graphs.

**RED — for request-driven services** (APIs, RPC handlers). Per service, three signals:

| Signal | Meaning | PromQL |
|--------|---------|--------|
| **Rate** | Requests per second | `sum(rate(http_requests_total[5m]))` |
| **Errors** | Failed requests per second / ratio | `sum(rate(http_requests_total{status=~"5.."}[5m]))` |
| **Duration** | Latency distribution (p50/p95/p99) | `histogram_quantile(0.99, sum by (le) (rate(http_request_duration_seconds_bucket[5m])))` |

**USE — for resources** (CPU, disk, queues, connection pools). Per resource, three signals:

| Signal | Meaning | Example |
|--------|---------|---------|
| **Utilization** | % time busy | CPU %, disk IO util |
| **Saturation** | Queued/waiting work | run-queue length, queue depth |
| **Errors** | Error events | disk read errors, dropped packets |

RED tells you the *service* is unhappy; USE tells you *which resource* is the reason. A good incident dashboard puts a service's RED row on top and the USE rows for its dependencies (DB, cache, queue) below, so the eye travels symptom → cause.

> **Interview tip:** When asked "design a dashboard for this system," don't list random graphs. Say: "RED per service — rate, errors, p99 latency — with a service template variable; USE for the shared resources underneath; top row is the SLO burn." That one sentence signals you've done this in production.

### Alerting: rules, contact points, notification policies

Grafana has two coexisting alerting worlds; know both.

- **Prometheus/Alertmanager-native alerting** — rules live in Prometheus config, routing in Alertmanager (covered in the Prometheus chapter).
- **Grafana-managed alerting** — rules, evaluation, and routing all live inside Grafana, which can alert across *any* data source (even ones without their own alerting, like a SQL database). The pieces:

  - **Alert rule** — a query + condition + evaluation interval, plus a **`for`** duration. The rule only fires after the condition holds continuously for `for` (e.g. "error ratio > 2% for 5m"), which debounces transient blips.
  - **Contact points** — the *how*: Slack, PagerDuty, email, OpsGenie, webhook.
  - **Notification policies** — a routing tree that matches alert **labels** to contact points, with grouping, timing, and mute timings. This is Grafana's equivalent of Alertmanager routing: `team=payments` → payments PagerDuty; `severity=ticket` → Jira webhook.
  - **Silences / mute timings** — suppress known noise (deploys, maintenance windows).

```mermaid
flowchart TD
  R[Alert rule<br/>query + condition + for] -->|fires| S{State}
  S -->|Pending → Firing| NP[Notification policy<br/>match on labels]
  NP -->|team=payments| PD[PagerDuty]
  NP -->|severity=ticket| WH[Jira webhook]
  NP -->|group by alertname| SL[Slack]
```

### Symptom vs cause: what to actually page on

The governing principle from Google's SRE practice: **page on symptoms, ticket on causes.**

- **Page** (wake a human) on user-visible symptoms: elevated error ratio, p99 latency past your SLO, "checkout success rate below 99%." These map directly to your SLOs — see [SLIs, SLOs & error budgets](/courses/system-design-patterns/resilience-and-reliability/slis-slos-and-error-budgets/).
- **Ticket** (file for business hours) on causes that aren't yet hurting users: disk 70% full, one replica unhealthy, cache hit rate drifting. These are early warnings, not emergencies.

The most senior version of this is **multi-window, multi-burn-rate SLO alerting**. Instead of "error rate > 2%," you alert on how fast you're burning the error budget, using two windows simultaneously:

- A **fast burn** (e.g. 14.4× budget consumption over 1h *and* 5m) pages immediately — you'll exhaust a month's budget in ~2 days.
- A **slow burn** (e.g. 3× over 6h *and* 30m) files a ticket — a real but gradual leak.

The two-window requirement (both a long and a short window must trip) suppresses single-spike false alarms while still catching sustained burns fast. This is the alert an interviewer wants to hear you describe.

## Variations & Alternatives

**Dashboards-as-code vs click-ops.** Clicking together a dashboard is fine for exploration; it's a liability in production because it's unversioned and un-reviewable. Mature shops define dashboards as **JSON models**, generate them with **Grafonnet (jsonnet)** or Terraform's Grafana provider, and **provision** them from a Git repo in CI. Alert rules and data sources are provisioned the same way. The interview point: dashboards and alerts are *config*, and config belongs in version control with review.

**Grafana Alerting vs classic Alertmanager vs Grafana OnCall.** Grafana-managed alerting unifies rules across data sources in one UI; classic Prometheus+Alertmanager keeps alerting close to the metrics and is battle-tested for pure-Prometheus shops. **Grafana OnCall** (and PagerDuty/Opsgenie) sit *downstream* as the escalation/scheduling layer — who gets paged, escalation chains, on-call rotations — which alerting itself doesn't handle.

**All-in-one platforms.** Datadog, New Relic, and Honeycomb bundle collection, storage, dashboards, and alerting behind one agent and bill per host/series/event. The trade-off is classic build-vs-buy: less operational toil and instant correlation across signals, versus cost that scales with cardinality and vendor lock-in. Grafana's counter-play is the **LGTM stack** (Loki, Grafana, Tempo, Mimir) — open source, self-hostable, one pane over all three signals.

**The single pane of glass.** Grafana's strategic feature is cross-signal correlation: click a spike on a metrics panel → jump to the logs for that time range in Loki → click a slow request's **exemplar** to open its trace in Tempo. Metrics tell you *something* is wrong, logs tell you *what*, traces tell you *where*. Wiring the three together in one Grafana is the modern "observability" answer, not three disconnected tools.

## Where It Shows Up in Interviews

- **"You've deployed the design — how do you know it's healthy?"** — RED per service, USE per resource, SLO burn on top. This chapter is the script.
- **"What wakes you up at 3am?"** — the symptom-vs-cause answer, ideally landing on multi-burn-rate SLO alerts.
- **SRE-flavored rounds** lean hard on SLI/SLO/error-budget vocabulary and expect you to connect an alert to a budget, not a raw threshold.
- **"Show me the one dashboard you'd want during an incident."** — a design exercise where the RED-on-top / USE-below structure is the winning answer.

## Trade-offs & Failure Modes

> **Pitfall:** **Alert fatigue is a system-killer, not an annoyance.** Cause-based paging (every disk-space warning, every flapping replica) buries the one page that matters and trains on-call to swipe it away. Every page must be actionable and tied to a user-visible symptom. If an alert fires and the response is "yeah, that's normal," delete it or downgrade it to a ticket.

- **Flapping without `for`.** A raw threshold with no `for` duration fires and resolves every evaluation cycle as the metric jitters around the line, spamming the channel. Always debounce with `for` (and prefer burn-rate windows that are inherently smoothed).
- **Dashboard sprawl.** Forty half-broken dashboards nobody trusts is the natural entropy state. The cure is a **contract**: one dashboard per service, a consistent RED/USE layout, provisioned from code, with an owner. During an incident, people need to know *which* dashboard without asking.
- **Averages hide the tail.** An average latency of 80ms can hide a p99 of 4 seconds affecting your biggest customers. **Percentiles or nothing** — and compute them from histograms aggregated across instances, never by averaging per-instance quantiles (which is mathematically meaningless).
- **Grafana is not the source of truth.** It queries live data sources; a data-source outage blanks the dashboards and can silently break Grafana-managed alerts. Alerting on `up`/scrape health (in Prometheus itself) guards against "the monitoring is down and we don't know."
- **Variable-driven queries can explode.** A `$instance=All` on a high-cardinality metric can issue a query that scans millions of series and times out the panel. Scope variables and default to a single service.

## Interview Follow-up Questions

**Q: Why page on error-budget burn rate instead of raw error count or ratio?**
A raw ratio threshold is arbitrary and context-free — 2% might be fine for a batch job and catastrophic for payments. Burn rate ties the alert to the SLO you actually promised: it measures how fast you're consuming the month's allowed unreliability, so a fast burn pages urgently and a slow burn files a ticket. It also self-adjusts to traffic, unlike a fixed count.

**Q: Why does multi-burn-rate alerting use two time windows?**
The long window (e.g. 1h) confirms the burn is sustained; the short window (e.g. 5m) confirms it's *still happening right now* so you don't page on an incident that already resolved. Requiring both to trip filters out single spikes (short window trips, long doesn't) and stale conditions (long trips, short doesn't), cutting false pages sharply while keeping fast detection.

**Q: Design the one dashboard you'd want during an incident for a checkout service.**
Top row: SLO burn-rate and checkout success ratio (the symptom). Second row: RED for checkout — request rate, 5xx ratio, p50/p95/p99 latency. Below: USE for its dependencies — DB connection-pool saturation and query latency, cache hit ratio, payment-gateway error rate, queue depth. A `$env` and `$region` variable up top. The eye reads symptom → which dependency → which resource.

**Q: How does routing stop 200 pod alerts from becoming 200 pages?**
Grouping in the notification policy (or Alertmanager): alerts sharing labels like `alertname` and `service` are batched into a single notification with a count. Inhibition suppresses downstream alerts when a parent condition is firing (cluster-down inhibits per-pod-down). The on-call gets "checkout: 200 pods unhealthy," one page, not two hundred.

**Q: Averages vs percentiles — why can't you average per-instance p99s?**
A percentile is a rank statistic over a distribution; averaging two instances' p99 values has no statistical meaning — the average of two 99th percentiles is not the 99th percentile of the combined population. You must aggregate the raw histogram buckets across instances first (`sum by (le)`), then apply `histogram_quantile`.

**Q: Dashboards-as-code — what does it actually buy you?**
Version history, code review, rollback, and consistency. A dashboard change becomes a PR: reviewable, revertible, and reproducible across environments. It also prevents the "someone edited prod's dashboard and nobody knows what changed" failure, and lets you template one definition across every service instead of maintaining copies by hand.

**Q: When would you buy Datadog instead of running the Grafana/LGTM stack?**
When engineering time is scarcer than money and you value instant cross-signal correlation out of the box over control and cost. Buy early-stage or small-team; the calculus flips when per-host/per-series billing at scale exceeds the cost of running Mimir/Loki/Tempo yourself, or when data-residency and lock-in concerns dominate.

## Resources

- [Google SRE Book — "Monitoring Distributed Systems" & "Alerting on SLOs"](https://sre.google/sre-book/monitoring-distributed-systems/) — the origin of symptom-vs-cause and the golden signals; the alerting-on-SLOs chapter defines multi-burn-rate.
- [Tom Wilkie — "The RED Method"](https://grafana.com/blog/2018/08/02/the-red-method-how-to-instrument-your-services/) — the definitive short read on Rate/Errors/Duration dashboards, from the method's author.
- [Brendan Gregg — "The USE Method"](https://www.brendangregg.com/usemethod.html) — Utilization/Saturation/Errors for resources, with checklists per resource type.
- [Grafana docs — Alerting](https://grafana.com/docs/grafana/latest/alerting/) — rules, contact points, notification policies, and mute timings for Grafana-managed alerting.
- [Grafana docs — Provisioning](https://grafana.com/docs/grafana/latest/administration/provisioning/) — how to define data sources, dashboards, and alerts as version-controlled config.
- [Grafana SRE — Multi-window multi-burn-rate alerting](https://grafana.com/blog/2024/02/09/an-inside-look-at-slo-alerting/) — a practical walkthrough of implementing the SRE-book burn-rate alerts in Grafana.
- [Grafonnet](https://grafana.github.io/grafonnet/) — the jsonnet library for generating dashboards as code.
