---
title: "Grafana Dashboards & Alerting"
description: "Dashboards that answer questions, alerts that page on symptoms, and the RED/USE methods that organize both."
order: 2
status: stub
chapterType: concept
difficulty: beginner
tags: [grafana, dashboards, alerting, slo]
---

## What & Why

- Dashboards and alerts are the operational face of every design — interviewers probe "what do you page on?" to test judgment, not tooling.
- Grafana is the neutral pane of glass over Prometheus, Loki, traces, and everything else.

## How It Works

- Dashboard building blocks: data sources, panels, template variables (per-service/per-instance reuse), rows for RED (rate/errors/duration) per service and USE (utilization/saturation/errors) per resource.
- Alerting pipeline: alert rules (in Prometheus or Grafana), `for` durations to debounce, labels routing through Alertmanager — grouping, inhibition, silences, receivers (Slack/PagerDuty).
- Symptom-vs-cause alerting: page on SLO burn (error rate, latency), ticket on causes (disk filling); multi-window multi-burn-rate SLO alerts in outline.

## Variations & Alternatives

- Dashboards-as-code (JSON/Terraform/jsonnet) vs click-ops; provisioning in CI.
- Grafana OnCall/Alerting vs classic Alertmanager; Datadog-style all-in-one comparison.

## Where It Shows Up in Interviews

- "You've deployed the design — how do you know it's healthy?" and "what wakes you at 3am?" — this chapter is the script.
- SRE-flavored rounds: SLI/SLO/error-budget vocabulary.

## Trade-offs & Failure Modes

- Alert fatigue from cause-based paging; thresholds without `for` flapping.
- Dashboard sprawl: 40 unmaintained dashboards vs one per service with a contract.
- Averages hiding tail pain — percentiles or nothing.

## Interview Follow-up Questions

- Why page on error-budget burn rate instead of raw error count?
- Design the one dashboard you'd want during an incident for this system.
- How does Alertmanager stop 200 pod alerts becoming 200 pages?

## Resources

- Curated links: Google SRE book alerting chapters, RED method (Weaveworks), USE method (Brendan Gregg), Grafana provisioning docs.
