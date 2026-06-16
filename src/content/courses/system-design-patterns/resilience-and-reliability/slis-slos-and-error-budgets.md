---
title: "SLIs, SLOs & Error Budgets"
description: "Measuring reliability as a product feature: choosing SLIs, setting SLOs, and spending error budgets."
order: 8
status: stub
chapterType: pattern
difficulty: intermediate
tags: [slo, sli, error-budget, sre]
companies: [Google, Datadog, Swiggy, Salesforce]
---

## What & Why

- SLI = the measurement (good events / total), SLO = the target, SLA = the contract with penalties.
- Error budgets turn "how reliable should we be?" into an engineering resource you spend on velocity.

## How It Works

- Choosing SLIs: availability, latency (p99 < threshold), correctness, freshness — measured at the user, not the server.
- Budget math: 99.9% monthly ≈ 43.8 minutes; burn-rate alerting (fast + slow windows) instead of threshold paging.
- Policy: budget exhausted → feature freeze / reliability sprint.

## Variations & Alternatives

- Request-based vs windows-based SLOs; per-endpoint vs journey-level (checkout flow) SLOs.
- Nine-counting alternatives: user-minutes impacted, "good minutes" for streaming.

## Where It Shows Up in Interviews

- Non-functional requirements framing: quoting an SLO instead of "highly available" signals seniority.
- SRE/platform interviews: designing the alerting strategy for a service.

## Trade-offs & Failure Modes

- Vanity SLOs measured at the LB missing client-side pain; too many SLOs diluting focus.
- 100% targets destroying velocity; gaming metrics with retries-that-hide-errors.

## Interview Follow-up Questions

- 5-8 pushes: SLO for an async pipeline, multi-window burn rates, dependency SLO math (your SLO vs your DB's), negotiating SLAs from SLOs.

## Resources

- Google SRE book SLO chapters + workbook "Implementing SLOs", "The Calculus of Service Availability" (ACM Queue), Datadog/Nobl9 SLO guides.
