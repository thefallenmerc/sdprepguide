---
title: "Cell-Based Architecture"
description: "Blast-radius engineering: partitioning the whole stack into independent cells with routed tenants."
order: 3
status: stub
chapterType: pattern
difficulty: advanced
tags: [cell-based, blast-radius, isolation, shuffle-sharding]
companies: [Amazon, Slack, DoorDash, Roblox]
---

## What & Why

- A cell is a complete, self-contained copy of the service stack serving a subset of customers — failures stay inside one cell.
- Converts "outage for everyone" into "outage for 5% of tenants" and caps the max blast radius by design.

## How It Works

- Cell anatomy: full stack + own data stores; thin global router mapping tenant → cell; cells never call each other.
- Sizing: small enough to test at full load, big enough to amortize overhead; new capacity = new cells, not bigger ones.
- Deployment as waves across cells (one-box → cell 1 → wider), turning deploys into progressive rollouts.

## Variations & Alternatives

- Cells vs AZ/region redundancy (orthogonal), vs shuffle sharding (probabilistic assignment across cells).
- Slack's and DoorDash's cell migrations; AWS internal cell practices.

## Where It Shows Up in Interviews

- Staff-level "how do you limit blast radius at 100M users?" and multi-tenant isolation designs.
- Postmortem-style questions about global outages from shared components.

## Trade-offs & Failure Modes

- The router becomes the critical shared component — it must be tiny and boring.
- Cell migration (rebalancing tenants) is hard; cross-cell features (global search) fight the model.

## Interview Follow-up Questions

- 5-8 pushes: choosing cell size, migrating a hot tenant, what stays global, testing a cell at capacity, cost overhead honesty.

## Resources

- AWS builders' library "Workload isolation using shuffle-sharding" + cell-based whitepaper, Slack cell-based migration post, DoorDash cell architecture post, Roblox cellular infra post.
