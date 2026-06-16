---
title: "Timeouts & Deadline Propagation"
description: "Setting timeouts that add up: per-hop budgets, deadline propagation in gRPC, and hung-request hygiene."
order: 3
status: stub
chapterType: pattern
difficulty: intermediate
tags: [timeouts, deadlines, grpc, latency-budget]
companies: [Google, Uber, Slack, CRED]
---

## What & Why

- A request with no timeout holds a thread/connection forever; timeouts are the base layer of resilience.
- Deadline propagation: pass the remaining budget downstream so work is abandoned the moment the caller stops caring.

## How It Works

- Setting values from latency percentiles (p99 + margin), not guesses; connect vs read vs total timeouts.
- gRPC deadlines and context cancellation: each hop computes remaining time, cancels children on expiry.
- Cleaning up abandoned work: cancellation tokens, request-scoped contexts.

## Variations & Alternatives

- Static per-service timeouts vs propagated deadlines vs adaptive timeouts.
- Server-side deadline rejection (fail immediately if remaining budget < expected cost).

## Where It Shows Up in Interviews

- Multi-hop microservice chains: "your API promises 500ms; how do you divide it across 4 calls?"
- Debugging scenarios: threads exhausted by a slow downstream.

## Trade-offs & Failure Modes

- Timeout too short: spurious failures and retry load; too long: resource exhaustion during brownouts.
- Mismatched layers (LB timeout < app timeout) causing retried-but-still-running work.

## Interview Follow-up Questions

- 5-8 pushes: timeout vs SLA relationship, handling clock skew in deadlines, canceling DB queries, timeout on queues (message TTL).

## Resources

- Google SRE workbook on deadline propagation, gRPC deadline docs, "Crash-only" and timeout-tuning posts (Marc Brooker), Envoy timeout configuration guide.
