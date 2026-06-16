---
title: "Backend-for-Frontend"
description: "One aggregation backend per client experience: BFFs vs generic API gateways vs GraphQL."
order: 6
status: stub
chapterType: pattern
difficulty: intermediate
tags: [bff, api-gateway, aggregation, mobile]
companies: [SoundCloud, Netflix, Spotify, Myntra]
---

## What & Why

- A dedicated backend per client type (mobile BFF, web BFF) that aggregates downstream services into screen-shaped responses.
- Solves the general-purpose-API problem: mobile needs 1 round trip and small payloads, web needs something else.

## How It Works

- BFF responsibilities: fan-out to services, response shaping, client-version handling, edge auth.
- Ownership model: the frontend team owns its BFF — API evolves with the UI, no cross-team negotiation per screen.
- Placement: behind the gateway, in front of domain services; scatter-gather with per-call timeouts and partial responses.

## Variations & Alternatives

- GraphQL as "one BFF to rule them all" (with federation); generic API gateway aggregation; server-driven UI as the extreme.
- One BFF per platform vs per experience (TV vs mobile vs partner API).

## Where It Shows Up in Interviews

- Mobile-heavy designs (feed screens hitting 6 services), API design rounds discussing versioning per client.
- "Where does aggregation live?" in any microservices HLD.

## Trade-offs & Failure Modes

- Code duplication across BFFs; BFF as a mini-monolith if domain logic leaks in.
- Fan-out latency amplification and partial-failure UX decisions.

## Interview Follow-up Questions

- 5-8 pushes: BFF vs GraphQL federation, keeping domain logic out, handling partial downstream failure, N+1 fan-out control.

## Resources

- Sam Newman's BFF article (SoundCloud origins), Netflix API federation posts, Spotify server-driven UI talks, Phil Calçado on BFF evolution.
