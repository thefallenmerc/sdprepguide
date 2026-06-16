---
title: "API Gateway & Reverse Proxy"
description: "The front door of a microservice system: routing, authn/z, TLS, rate limiting, and the gateway-vs-mesh boundary."
order: 5
status: stub
chapterType: pattern
difficulty: intermediate
tags: [api-gateway, reverse-proxy, kong, nginx, bff]
companies: [Netflix, Kong, AWS, Zomato]
---

## What & Why

- Reverse proxy vs API gateway: same seat in the topology, different job — a gateway is a reverse proxy plus API-aware policy (auth, quotas, transformation, versioning)
- Why centralize cross-cutting concerns: every service re-implementing auth, TLS, and rate limiting is the alternative
- The lineup: nginx/HAProxy/Envoy as proxies; Kong, Apigee, AWS API Gateway, Zuul as gateways

## How It Works

- The request pipeline: TLS termination → authentication (JWT/OAuth introspection) → rate limit check → route match → transform → upstream proxying with pooled connections
- Routing and composition: path/host/header routing, API versioning strategies, response aggregation for mobile clients
- Deployment shapes: edge gateway per domain, gateway-per-team, and the Backend-for-Frontend (BFF) pattern for divergent clients

## Variations & Alternatives

- Gateway vs service mesh: north-south vs east-west traffic — why you typically run both, and where the boundary sits
- Micro-gateway/sidecar-at-edge models; serverless gateways (API Gateway + Lambda authorizers)
- GraphQL gateways/federation as an API-composition alternative

## Where It Shows Up in Interviews

- Nearly every microservices HLD draws one — interviewers probe what it actually does beyond "routes requests"
- "Where does authentication happen?" — gateway-validated JWT + trusted internal headers vs per-service checks
- The gateway-as-monolith-risk discussion: keeping business logic out of it

## Trade-offs & Failure Modes

- The gateway is on every request path: its latency, capacity, and deploys are everyone's problem
- Shared-fate outages from bad plugin/config pushes (global blast radius) — canaried config rollouts as mitigation
- Overgrown gateways accumulating business logic and becoming the new monolith; team-ownership bottlenecks

## Interview Follow-up Questions

- 5-7 pushes: gateway vs mesh responsibilities, JWT validation placement, BFF justification, surviving a gateway bad deploy
- Each with a 1-3 sentence model answer

## Resources

- Netflix Zuul posts (the canonical gateway story), Kong/Envoy gateway architecture docs
- microservices.io API-gateway and BFF pattern pages, and an AWS API Gateway design guide
