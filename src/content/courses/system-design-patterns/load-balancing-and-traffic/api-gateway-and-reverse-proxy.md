---
title: "API Gateway & Reverse Proxy"
description: "The front door of a service system: what a reverse proxy does, what makes a gateway more than a proxy, gateway vs LB vs mesh boundaries, HA, and the god-gateway anti-pattern."
order: 5
status: complete
chapterType: pattern
difficulty: intermediate
tags: [api-gateway, reverse-proxy, nginx, envoy, kong, bff, edge]
companies: [Netflix, Kong, AWS, Cloudflare, Zomato]
---

## What & Why

A **reverse proxy** is a server that accepts client requests and forwards them to backend servers, presenting itself as the origin. That one seat in the topology — between the internet and your services — turns out to be the most valuable real estate in the system, because anything placed there applies to *all* traffic without touching a single service.

What a plain reverse proxy earns you at that seat:

- **TLS termination**: certificates, ciphers, and TLS 1.3 handshakes handled once, at the edge; backends speak plaintext or lightweight mTLS internally.
- **Connection management & buffering**: the proxy absorbs slow mobile clients (slowloris-style trickle uploads) and shields backends with pooled, keep-alive upstream connections — a Ruby/Python worker is only occupied for the milliseconds the request actually needs.
- **Compression**: gzip/brotli encoding done at the edge, once.
- **Caching**: static assets and cacheable API responses served without touching the origin.
- **A stable public surface**: backends can move, split, and rename behind an unchanging hostname.

An **API gateway** is a reverse proxy *plus API management* — it understands not just HTTP, but *your API*: routes as API operations, callers as identities with quotas, versions, and consumer-specific shaping:

- **AuthN/Z offload**: validate JWTs or OAuth introspection at the edge; forward trusted identity headers so services don't each reimplement token validation.
- **Rate limiting & quotas**: per-key, per-plan enforcement ([algorithms chapter](/courses/system-design-patterns/load-balancing-and-traffic/rate-limiting-algorithms/)).
- **Request/response transformation**: header injection, payload mapping, protocol translation (REST outside, gRPC inside).
- **Aggregation / BFF**: composing several service calls into one client-shaped response.
- **Versioning & canary routing**: `/v2/` to the new service, 5% of traffic to the canary, header-based routing for internal testers.

The reason to centralize is the alternative: every one of 40 services independently implementing token validation, TLS config, and rate limiting — 40 chances to get security wrong, 40 places to rotate a certificate.

> **Interview tip:** Interviewers who see a "Gateway" box on your diagram will ask what it *does*. Have the pipeline answer ready (see below) — "it routes requests" is the answer that gets probed; "it terminates TLS, validates JWTs, enforces per-key limits, and routes with canary rules, and here's the order" is the one that doesn't.

## How It Works

The request pipeline through a gateway is a fixed sequence of filters, and the *order* is the design:

```mermaid
flowchart LR
  C[Client] -->|HTTPS| G
  subgraph G["API Gateway"]
    direction LR
    T[TLS<br/>termination] --> AU[AuthN<br/>JWT / introspect] --> RL[Rate limit<br/>per key/plan] --> RT[Route match<br/>path/host/header] --> TR[Transform<br/>headers, payload]
  end
  TR -->|"pooled connections, identity headers"| S1[users-svc]
  TR --> S2[orders-svc]
  TR -->|"5% canary"| S3[orders-svc v2]
```

Cheap rejection comes first: authentication before rate limiting is debatable (you want to throttle *before* expensive auth for anonymous abuse, but limit *per-identity* after auth — real gateways often run an IP-level limit pre-auth and a key-level limit post-auth). Route match resolves the upstream cluster; transformation adapts the request; then upstream proxying reuses pooled connections with retries and per-route timeouts.

**Identity handoff** is the subtle part: after the gateway validates a JWT, services must trust the forwarded identity (e.g. an `X-User-Id` header or a re-signed internal token). That trust only holds if services are unreachable except through the gateway — network policy or internal mTLS must enforce it, otherwise anyone who can hit a service directly can forge the header.

**Aggregation and the BFF pattern**: a mobile home screen needing user + orders + recommendations makes one gateway call, and the gateway (or a dedicated [Backend-for-Frontend](/courses/system-design-patterns/architecture-patterns/backend-for-frontend/)) fans out in parallel and stitches the response. Rule of thumb: generic composition can live in gateway config; anything with client-specific *logic* belongs in a BFF service owned by the client team — not in the shared gateway.

### Gateway vs load balancer vs service mesh

This table is the "what layer does what" clarity interviewers are fishing for:

| Concern | Load balancer (L4/L7) | API gateway | Service mesh |
|---|---|---|---|
| Traffic direction | North-south (edge) | North-south (edge) | East-west (service-to-service) |
| Operates on | Connections / generic HTTP | *Your API*: operations, consumers, plans | Every internal call |
| AuthN/Z | No (TLS at most) | JWT/OAuth validation, API keys | mTLS service identity (SPIFFE) |
| Rate limiting | Rarely, coarse | Per-consumer, per-plan | Per-service policies |
| Transformation/aggregation | No | Yes | No |
| Typical software | ALB/NLB, HAProxy, [L4 vs L7](/courses/system-design-patterns/load-balancing-and-traffic/l4-vs-l7-load-balancing/) | Kong, Apigee, AWS API GW, Envoy Gateway | Istio/Linkerd sidecars + control plane |
| Deployed as | Shared appliance/managed pairs | Horizontally scaled stateless tier | Proxy per pod |

They compose rather than compete: a typical production path is *LB → gateway fleet → (mesh sidecars) → services*. The LB spreads traffic across gateway instances; the gateway applies API policy; the mesh governs internal hops ([Sidecar & Service Mesh](/courses/system-design-patterns/architecture-patterns/sidecar-and-service-mesh/)).

### Deployment shapes: one gateway or many?

A single shared gateway maximizes reuse and minimizes ops — until it becomes the **god gateway**: every team's routes, plugins, and "just one small transformation" in one config, deployed by one bottleneck team, where any team's bad change is everyone's outage. The staff-level alternatives:

- **Gateway-per-domain** (per business area or per team): payments traffic enters through the payments gateway. Smaller blast radius, team ownership, at the cost of N gateways to patch and keep consistent.
- **BFF per client type** (mobile/web/partner): client-shaped composition lives in team-owned BFFs; the shared gateway shrinks back to pure cross-cutting policy.
- **Shared data plane, federated config**: one gateway fleet, but per-team route configs merged with validation (the Kubernetes Gateway API model: platform team owns `Gateway`, app teams own `HTTPRoute`s). Often the best of both.

## Variations & Alternatives

- **Micro-gateway / edge sidecar**: a thin policy proxy deployed per team or per service (Envoy with a small filter set), pushing gateway function outward — effectively the federated model taken to its limit.
- **Serverless gateways**: AWS API Gateway + Lambda authorizers — zero-ops, pay-per-request, tight Lambda/IAM integration, but per-request pricing and (historically) added latency at high scale versus running your own Envoy/Kong fleet; a common real-world migration is API GW → ALB+Envoy once volume makes per-request pricing dominate.
- **GraphQL federation** as the aggregation alternative: instead of the gateway composing REST calls, a federated GraphQL layer (Apollo Router) composes subgraphs. It replaces the *aggregation* role, not the policy role — you still want TLS, auth, and limiting in front of it.
- **No gateway at all**: a monolith or a two-service system needs only a reverse proxy/LB. Introducing Kong for a monolith is résumé-driven architecture; say so in interviews when the problem is small.

### Real options

| Option | What it is | Strengths | Watch out for |
|---|---|---|---|
| **nginx** | The classic reverse proxy | Ubiquitous, fast, battle-tested; fine gateway-lite via Lua/njs | API-management features are DIY; config reloads, not dynamic APIs |
| **Envoy** | Modern L7 proxy, xDS-native | Dynamic config, first-class observability, gRPC, canary; the data plane under Istio/Ambassador/Gloo | You assemble the management layer yourself (or adopt Envoy Gateway) |
| **Kong** | Gateway on nginx/OpenResty | Rich plugin ecosystem (auth, limiting, transforms), DB-less declarative mode | Plugin sprawl becomes the god-gateway config problem; enterprise features gated |
| **AWS API Gateway / cloud-managed** | Fully managed gateway | Zero ops, IAM/Lambda/WAF integration, built-in throttling | Per-request cost at scale, vendor lock-in, less control over the data plane |

## Where It Shows Up in Interviews

- **Almost every HLD** starts with clients hitting an edge box. Expect: "what exactly does your gateway do?", "in what order?", and "what happens if it goes down?"
- **"Where does authentication happen?"** The expected answer: gateway validates the token once, forwards trusted identity internally, and the network prevents gateway bypass — plus knowing when zero-trust orgs re-verify per service (defense in depth via mesh mTLS + service-level authz).
- **Gateway vs LB vs mesh boundaries** — the table above, verbatim. Confusing a gateway with a mesh (or claiming the mesh handles external client auth) is a common mid-level tell.
- **The monolith-risk discussion**: "your gateway config is 40 teams' routes — what goes wrong?" tests whether you know the god-gateway failure mode and federation as the fix.
- **Latency accounting**: "you added a gateway; what did it cost?" — see the budget below.

## Trade-offs & Failure Modes

**The gateway is a SPOF by position — engineer it out of being one.** Every request crosses it, so: run a horizontally scaled, *stateless* fleet (externalize rate-limit counters to Redis, sessions to tokens) behind an L4 LB with health checks; deploy across ≥3 AZs; overprovision for zonal loss (N+1 per zone). Because it's stateless, gateway HA is a solved problem — *if* nobody sneaks state in.

**Latency budget of the hop.** An in-region proxy hop costs roughly 0.5–2ms (TCP/TLS handled by pooled keep-alive upstream connections); the *policy work* costs more — JWT signature verification ~0.1–1ms, a networked rate-limit check to Redis ~0.5–1ms, OAuth *introspection* a full network round-trip (which is why gateways cache introspection results or prefer self-contained JWTs). Budget ~2–5ms p50 for a full pipeline; on a 100ms API that's noise, on a 5ms internal call it's 50% — one reason east-west traffic goes through sidecars, not back out through the gateway.

**Config pushes have global blast radius.** The most common gateway outage is not hardware — it's a bad route or plugin config deployed everywhere at once. Mitigations: treat gateway config as code (review + CI validation), canary config rollouts (push to 1 instance → 5% → fleet), automatic rollback on error-rate spike, and per-team config isolation so one team's syntax error can't poison the merged config.

**Shared fate and noisy neighbors.** One team's unbounded 50MB-response aggregation route can exhaust gateway memory for everyone. Per-route timeouts, body-size limits, and connection pools per upstream are mandatory hygiene, and per-team gateways are the structural fix.

> **Pitfall:** Business logic creep is the death spiral: "just add a field mapping" → "just call the pricing service for this route" → the gateway is a monolith that every team must coordinate deploys through. The line to hold: the gateway may know about *protocols, identities, and routes* — never about *domain concepts*. The moment a change to the orders domain requires a gateway deploy, the logic is in the wrong place; move it to a BFF or the owning service.

> **Deep dive:** Retries at the gateway are a loaded gun. A gateway that retries POSTs on timeout can double-charge a customer (the first request may have succeeded); a gateway retrying against an overloaded backend amplifies the overload. Rules: retry only idempotent methods (or require [idempotency keys](/courses/system-design-patterns/consensus-and-coordination/idempotency/)), cap retries with a [retry budget, and always jitter](/courses/system-design-patterns/resilience-and-reliability/retries-backoff-and-jitter/); pair with per-upstream [circuit breakers](/courses/system-design-patterns/resilience-and-reliability/circuit-breaker/) so a dying service sheds load instead of receiving 3x traffic.

## Interview Follow-up Questions

**Q: Your gateway went down — what's the blast radius, and how do you design so this can't happen?**
A: By position it's 100% of external traffic, so the design goal is making "the gateway" a stateless fleet, not a box: N instances across 3 AZs behind an L4 LB with health checks, no local state (counters in Redis, no sticky sessions), N+1 capacity per zone, and config canaried so a bad push can't take the fleet down simultaneously.

**Q: Gateway vs service mesh — why run both instead of one?**
A: Different traffic, different concerns: the gateway handles north-south — external identities, API keys, plans, client-shaped composition; the mesh handles east-west — service-to-service mTLS, retries, and routing on every internal hop. A mesh has no concept of your API products; a gateway would add an absurd hairpin to internal calls.

**Q: Where should JWT validation happen — gateway, services, or both?**
A: Baseline: gateway validates signature/expiry/audience once and forwards trusted identity, with network policy preventing gateway bypass. Zero-trust upgrade: services also verify (cheap for self-contained JWTs) or the mesh enforces mTLS identity, so a compromised internal network can't forge headers. Say "gateway for API-level auth, mesh for service identity, service for *authorization* decisions" — authz is domain logic and never belongs in the gateway.

**Q: When is a BFF justified over one shared gateway doing transformations?**
A: When client shaping becomes *logic*: divergent mobile/web payloads, client-specific orchestration, release cadences tied to app versions. A BFF gives the client team ownership and deploy independence; the shared gateway stays thin policy. If all you need is header rewrites and one fan-out, gateway config is fine — a BFF per client "just in case" is premature.

**Q: How do you survive a bad gateway config push?**
A: Assume it will happen and shrink the blast radius: config-as-code with CI validation (route linting, conflict detection), staged rollout (1 instance → 1 AZ → fleet) gated on error-rate/latency SLOs, one-command rollback to last-known-good, and federated per-team configs so a single team's error is scoped. The anti-pattern is a hand-edited global config applied everywhere atomically.

**Q: What does the gateway hop actually cost, and when does it matter?**
A: ~0.5–2ms proxying plus policy work: ~0.1–1ms JWT verification, ~1ms networked rate-limit check; call it 2–5ms p50. Irrelevant for a 100ms public API; prohibitive for sub-10ms internal calls — which is exactly why internal traffic uses local sidecars and never hairpins through the edge gateway.

**Q: Aggregation endpoint fans out to 5 services — how do you keep the slowest one from ruining it?**
A: Parallel fan-out with per-dependency timeouts inside an overall deadline, partial-response semantics for non-critical fragments (render home screen without recommendations), circuit breakers per upstream, and caching for the slow-but-stable fragments. And put this composition in a BFF, not the shared gateway, so its failure tuning is client-owned.

## Resources

- [Netflix Tech Blog — Zuul 2: The Netflix Journey to Asynchronous, Non-Blocking Systems](https://netflixtechblog.com/zuul-2-the-netflix-journey-to-asynchronous-non-blocking-systems-45947377fb5c) — the canonical gateway-at-scale story: filter pipeline, blocking→async migration, and honest numbers on what the rewrite bought.
- [microservices.io — API Gateway / Backends for Frontends](https://microservices.io/patterns/apigateway.html) — Richardson's pattern page; the crispest articulation of gateway vs BFF and when each applies.
- [Envoy docs — Architecture overview](https://www.envoyproxy.io/docs/envoy/latest/intro/arch_overview/arch_overview) — listeners, filter chains, clusters: understanding Envoy's model *is* understanding how modern gateways are built.
- [Sam Newman — Backends For Frontends](https://samnewman.io/patterns/architectural/bff/) — the original BFF write-up, with the SoundCloud lineage and clear guidance on when a shared gateway stops being enough.
- [Kong docs — Kong Gateway architecture](https://docs.konghq.com/gateway/latest/) — a production gateway's plugin ordering, DB-less declarative config, and hybrid control/data-plane split; useful concrete detail for "how would you actually run this."
- [AWS — API Gateway documentation](https://docs.aws.amazon.com/apigateway/latest/developerguide/welcome.html) — the managed-gateway model: usage plans, Lambda authorizers, throttling; read the pricing page too for the cost-at-scale trade-off.
- [Kubernetes Gateway API](https://gateway-api.sigs.k8s.io/) — the federated-ownership config model (Gateway vs HTTPRoute role split) that answers the god-gateway problem structurally.
