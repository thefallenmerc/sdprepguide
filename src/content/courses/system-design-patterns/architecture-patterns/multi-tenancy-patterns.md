---
title: "Multi-Tenancy Patterns"
description: "Silo, pool, and bridge models: isolating tenants across compute, data, and noisy-neighbor control."
order: 8
status: stub
chapterType: pattern
difficulty: advanced
tags: [multi-tenancy, saas, isolation, noisy-neighbor]
companies: [Salesforce, Atlassian, Freshworks, AWS]
---

## What & Why

- One deployment serving many customers: the economics of SaaS vs the isolation customers demand.
- The spectrum: silo (stack per tenant) → bridge (shared compute, DB per tenant) → pool (shared everything + tenant_id).

## How It Works

- Data isolation options: separate DBs, separate schemas, shared tables with tenant_id + row-level security (Postgres RLS).
- Tenant context propagation: resolve at auth, carry through every call and query; tenant-scoped encryption keys.
- Noisy-neighbor control: per-tenant rate limits, fair queuing, tiering big tenants into their own cells/silos.

## Variations & Alternatives

- Hybrid tiering: pooled free tier, siloed enterprise tier (the common end state).
- Cell-based tenancy assignment; regional residency requirements (data must stay in-country).

## Where It Shows Up in Interviews

- "Design a SaaS CRM/analytics platform" — the isolation-model choice is the first big fork.
- Follow-ups: tenant migration between tiers, per-tenant backup/restore, compliance walls.

## Trade-offs & Failure Modes

- Pool: cheapest but one bug leaks data across tenants; migrations touch everyone at once.
- Silo: clean isolation but N× cost and fleet-wide upgrade pain.

## Interview Follow-up Questions

- 5-8 pushes: enforcing tenant_id at the DB layer, restoring one tenant from a pooled backup, hot-tenant mitigation, cross-tenant analytics safely.

## Resources

- AWS SaaS Lens whitepaper (silo/pool/bridge), Salesforce multi-tenant architecture paper, Postgres RLS docs, Atlassian cloud tenancy posts.
