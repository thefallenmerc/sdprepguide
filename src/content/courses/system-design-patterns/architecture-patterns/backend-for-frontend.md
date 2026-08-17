---
title: "Backend-for-Frontend"
description: "One aggregation backend per client experience: over/under-fetching, BFF vs generic API gateway vs GraphQL, team ownership, and the mini-monolith trap."
order: 6
status: complete
chapterType: pattern
difficulty: intermediate
tags: [bff, api-gateway, aggregation, mobile, graphql]
companies: [SoundCloud, Netflix, Spotify, Myntra, Amazon]
---

## What & Why

Start with the problem the pattern exists to kill. You have one general-purpose REST API, and three consumers pulling on it: a desktop web app, an iOS app, and an Android app — plus, eventually, a partner integration. The web team wants a dense dashboard with twelve fields per row. The mobile team wants three fields, on a cellular link, in a single round trip, because the phone is on a train and every request costs battery and a 200ms RTT. The partner wants a stable, versioned contract that never changes shape underneath them.

A single API cannot be excellent for all four at once, so it becomes mediocre for each:

- **Over-fetching**: the mobile client downloads a 40-field user object to render an avatar and a name. Bytes over the air, JSON to parse, memory on a cheap Android device.
- **Under-fetching / chattiness**: the mobile home screen needs user + cart + recommendations + notifications, so it makes four sequential HTTPS calls, each paying a fresh RTT. On a 3G tail this is the difference between a screen that paints in 400ms and one that takes two seconds.
- **Client-specific shaping on the client**: date formatting, field flattening, and stitching four responses together happen in Swift *and* Kotlin *and* TypeScript — the same logic written three times, drifting three ways.
- **Coupled release cadence**: the mobile team wants to add a field, but the shared API is owned by a platform team with its own backlog, so a one-line UI change waits two sprints.

The **Backend-for-Frontend (BFF)** pattern — named by Sam Newman from SoundCloud's experience — puts a thin server-side backend *per client experience*. The iOS app talks to the iOS BFF; the web app talks to the web BFF. Each BFF fans out to the shared domain services, aggregates the results, and returns a payload shaped exactly for the screen that asked. Crucially, the client team **owns its BFF**: the API evolves with the UI, in the same PR, on the same release train, with no cross-team negotiation per screen.

```mermaid
flowchart TB
  W[Web app] --> WB[Web BFF]
  I[iOS app] --> IB[Mobile BFF]
  A[Android app] --> IB
  P[Partner] --> PB[Public API BFF]
  WB --> US[users-svc]
  WB --> OS[orders-svc]
  IB --> US
  IB --> OS
  IB --> RS[reco-svc]
  PB --> OS
  PB --> US
```

The move is subtle but decisive: you are trading one API that everyone fights over for several small APIs, each with a single client and a single owner. The BFF is not a new tier of business logic — it is a **translation and composition layer** that adapts stable domain services into client-shaped experiences.

> **Interview tip:** Say the ownership line out loud — "the mobile team owns the mobile BFF." Interviewers testing for staff-level thinking want to hear that the BFF is a *team-topology* decision as much as a technical one. A BFF owned by a central platform team is just a gateway with extra steps.

## How It Works

A BFF does four jobs, and being able to name them cleanly is what separates "I've heard of BFF" from "I've run one."

**1. Aggregation / composition (scatter-gather).** The BFF receives one request for a screen, fans out to N domain services in parallel, and stitches the responses into one payload. The discipline here is *parallel* fan-out with *per-call* timeouts and graceful degradation — a slow recommendations service should not block the whole home screen.

```mermaid
sequenceDiagram
  participant App as iOS App
  participant BFF as Mobile BFF
  participant U as users-svc
  participant O as orders-svc
  participant R as reco-svc
  App->>BFF: GET /home
  par parallel fan-out
    BFF->>U: getProfile(uid)
    BFF->>O: getActiveOrders(uid)
    BFF->>R: getRecos(uid)
  end
  U-->>BFF: profile
  O-->>BFF: orders
  R-->>BFF: (timeout 150ms → [])
  BFF-->>App: screen-shaped JSON (recos empty, rest present)
```

**2. Client-shaped payloads.** The BFF returns exactly the fields the screen renders, in the structure it renders them — flattened, renamed, pre-formatted, pre-paginated. The mobile home response might be 2KB where the raw service objects sum to 40KB. This is where over- and under-fetching both die.

**3. Protocol and format translation.** REST/JSON outward to the client; gRPC or Thrift inward to the domain services. HTTP/2 or Protobuf where the client can't speak it. The BFF is the seam where "what the app can do" meets "what the backend prefers."

**4. Per-client auth, versioning, and cross-cutting concerns.** Each BFF handles its own token exchange (mobile OAuth refresh flows differ from web session cookies), its own API versioning tied to app-store release lag (you cannot force-update an old iOS app, so the mobile BFF must serve `v3` and `v5` clients simultaneously), and its own client-specific caching.

**Placement.** A BFF sits *behind* the shared edge gateway and *in front of* the domain services. The gateway still does the concerns that are genuinely universal — TLS termination, coarse rate limiting, DDoS absorption, IP allow-lists — and then routes to the correct BFF. See the [API Gateway & Reverse Proxy](/courses/system-design-patterns/load-balancing-and-traffic/api-gateway-and-reverse-proxy/) chapter for that boundary; the rule of thumb is *generic composition can live in gateway config, but anything with client-specific logic belongs in a BFF service owned by the client team.*

> **Deep dive:** Fan-out amplifies latency and failure. If a screen calls 6 services in parallel, tail latency is governed by the *slowest* of the 6 — with independent p99s, the probability that at least one call is slow rises fast. Budget aggressively: per-call timeouts well under the screen's total budget, hedged requests for critical calls, and a rendered-partial contract so the client can paint what arrived. The BFF should return `200` with a partial body and per-section status, not a `500` because one non-critical widget timed out.

## Variations & Alternatives

The interview almost always pivots to "why not GraphQL?" Have the comparison ready.

| Dimension | BFF (per-client backend) | Generic API gateway aggregation | GraphQL (single graph + federation) |
|---|---|---|---|
| Payload shaping | Server code, per screen | Config-driven, limited | Client picks fields in the query |
| Who owns it | Each client/frontend team | Central platform team | Shared schema + per-service resolvers |
| Client round trips | 1 per screen | 1 per aggregated route | 1 per screen |
| Custom logic per client | First-class (it's real code) | Weak — config, not code | Lives in resolvers, shared across clients |
| Over/under-fetching | Solved by hand | Partially | Solved by the query language |
| Main risk | Logic duplication across BFFs | God-gateway / no per-client fit | Query cost, N+1 resolvers, schema governance |
| Best fit | Divergent clients (web vs TV vs mobile) | Simple, uniform composition | Many clients over a shared, evolving domain graph |

**GraphQL as "one BFF to rule them all."** A single GraphQL endpoint lets each client select exactly the fields it wants — which is the *client-shaped payload* benefit without writing a backend per client. With **federation** (Apollo Federation, Netflix's DGS), each domain service owns its slice of the graph and a gateway composes them. This is the strongest alternative answer, and the honest framing is: GraphQL solves over/under-fetching at the *query* layer, but it moves the hard problems to schema governance, query-cost control, and the N+1 resolver problem. A BFF is dumber but more controllable — plain HTTP handlers you can read, profile, and cache.

**Server-driven UI** is the extreme end: the BFF returns not just data but the *layout* — a list of typed components the client renders generically (Airbnb's Ghost Platform, Spotify's HubFramework). This maximizes the "ship UI changes without an app release" benefit and maximally couples the BFF to the client's rendering.

**One BFF per platform vs per experience.** The common split is per client *type* — web, mobile, partner-facing public API. But "mobile" can fracture further: a phone BFF and a TV/console BFF (Netflix's original driver) diverge enough to justify separate backends, since a TV's navigation model and a phone's are nothing alike.

## Where It Shows Up in Interviews

- **Mobile-heavy HLDs.** "Design the home feed" where the screen needs 5-6 services. Proposing a mobile BFF that fans out in parallel and returns a screen-shaped payload is the expected senior answer; naming the tail-latency and partial-failure handling is the staff-level one.
- **"Where does aggregation live?"** In any microservices design, the interviewer eventually asks who composes the services. "A BFF per client, behind the gateway" is a crisp answer that also demonstrates you know the gateway is *not* the place for client-specific logic.
- **API design / versioning rounds.** "How do you evolve the API when you can't force old mobile clients to update?" leads straight to per-client versioning owned by the mobile BFF.
- **Org-design and Conway's Law questions.** BFF is frequently the lens for "how do you let frontend teams move fast without a central-API bottleneck?"

## Trade-offs & Failure Modes

> **Pitfall — logic duplication across BFFs.** The same "is this user a premium member" or "compute effective price" logic gets copy-pasted into the web BFF and the mobile BFF, and they drift. The fix is discipline: shared logic belongs in a **domain service or a shared library**, not in each BFF. If you find business rules living in the BFF, they are in the wrong tier. The BFF composes and shapes; it does not *decide*.

> **Pitfall — the BFF becomes a mini-monolith.** Domain logic leaks in, the BFF grows its own database, and now it is a fat middle tier that every downstream change has to route through — you have reinvented the shared-API bottleneck one layer up. Keep BFFs thin and (ideally) stateless: they own no source-of-truth data.

> **Pitfall — too many BFFs.** One BFF per screen, or a BFF for every minor client variant, and you drown in deployment units, on-call rotations, and duplicated boilerplate. Consolidate: one BFF per *meaningfully divergent* experience. Two clients that need nearly the same payload should share one BFF, not fork it.

Other failure modes worth naming:

- **Latency amplification** from fan-out (covered above) — the BFF's p99 is the max of its dependencies' p99s unless you cap timeouts.
- **Partial-failure UX** — you must decide, per section, whether a missing widget degrades gracefully or fails the screen. This is a product decision the BFF encodes.
- **An extra network hop and tier to operate** — more infra, more deploys, more places for a bug. Justified only when clients genuinely diverge; a single web app does not need a BFF.

**Edge and serverless BFFs.** Because a BFF is thin, stateless, and I/O-bound (it mostly awaits downstream calls), it is a natural fit for serverless functions (AWS Lambda) or edge runtimes (Cloudflare Workers, Vercel Edge, Lambda@Edge). Running the BFF at the edge cuts the client↔BFF RTT to near zero and keeps the chatty fan-out on the fast backbone network between the edge POP and the origin services. The trade-offs are the usual serverless ones: cold starts on the request path, per-invocation limits, and downstream connection-pool management from ephemeral functions.

## Interview Follow-up Questions

**1. BFF vs GraphQL federation — when would you pick each?**
GraphQL when you have many clients over a shared, evolving domain graph and want clients to self-serve field selection; you accept the cost of schema governance and query-cost control. BFF when clients diverge sharply (web dashboard vs TV vs partner API) and you want each frontend team to own plain, debuggable HTTP handlers. They're not mutually exclusive — a BFF can call a federated graph internally.

**2. How do you keep domain/business logic out of the BFF?**
Draw the line at *decisions vs shaping*. Anything that decides business outcomes (pricing, entitlements, validation) lives in a domain service; the BFF only composes and reshapes their answers. Enforce it in code review and by giving the BFF no database of record. If two BFFs need the same rule, that rule belongs in a shared service, not copied.

**3. A home screen calls 6 services and one is slow — what happens?**
Parallel fan-out with a per-call timeout below the screen's total budget; the slow call returns empty/cached and the BFF renders a partial `200` with per-section status. Critical sections (the user's own orders) may hedge or hard-fail; non-critical ones (recommendations) degrade silently. Never let one non-essential widget `500` the whole screen.

**4. How do you version a mobile BFF when you can't force app updates?**
The mobile BFF serves multiple client versions simultaneously — it inspects the app version (header or route) and adapts. New fields are additive; breaking changes get a new endpoint version while the old one is kept alive until store analytics show the old app cohort has drained. This is exactly *why* the mobile team owns the mobile BFF: version lifecycle is theirs to manage.

**5. How do you avoid duplicating logic across the web and mobile BFFs?**
Push shared behavior down into domain services or a shared client library; keep only per-client *shaping* in each BFF. Periodically audit for drift. If you see the same non-trivial computation in both, that's a signal it should have been a service call, not BFF code.

**6. Controlling N+1 fan-out inside a BFF?**
When shaping a list of 50 orders, don't call `getUser` 50 times — batch it (a `getUsers(ids)` bulk endpoint) or use a per-request DataLoader-style cache that coalesces and dedups downstream calls within one request. This is the same N+1 problem GraphQL resolvers fight, and the same fix (batching + request-scoped caching) applies.

**7. Isn't a BFF just an API gateway?**
No — a gateway is generic, centrally owned, and config-driven (TLS, routing, rate limits for *all* traffic). A BFF is client-specific, frontend-team-owned, and code-driven (composition and shaping for *one* experience). They compose: gateway at the true edge, BFF behind it per client. Putting client-specific logic in the shared gateway is the god-gateway anti-pattern.

## Resources

- [Sam Newman — Backend For Frontend](https://samnewman.io/patterns/architectural/bff/) — the canonical write-up from the person who named the pattern, with the SoundCloud origin story and the "one per user experience" framing.
- [Phil Calçado — The Back-end for Front-end Pattern (BFF)](https://philcalcado.com/2015/09/18/the_back_end_for_front_end_pattern_bff.html) — the SoundCloud engineering perspective on how BFFs evolved out of a shared-API bottleneck; the best "why we did this" narrative.
- [Netflix Tech Blog — Embracing the Differences: Inside the Netflix API Redesign](https://netflixtechblog.com/embracing-the-differences-inside-the-netflix-api-redesign-15fd8b3dc49d) — the device-specific-adapter approach that predates and motivates BFF thinking for wildly divergent clients (TV, console, phone).
- [Netflix Tech Blog — How Netflix Scales its API with GraphQL Federation](https://netflixtechblog.com/how-netflix-scales-its-api-with-graphql-federation-part-1-ae3557c187e2) — the strongest real-world data point for GraphQL federation as the BFF alternative, and the governance problems it introduces.
- [microservices.io — Backends For Frontends pattern](https://microservices.io/patterns/apigateway.html) — Chris Richardson's concise pattern card with the gateway-vs-BFF boundary spelled out.
- [Microsoft Azure Architecture Center — Backends for Frontends pattern](https://learn.microsoft.com/en-us/azure/architecture/patterns/backends-for-frontends) — vendor-neutral reference with clear "when to use / when not to use" guidance, good for interview recall.
- [Airbnb — A Deep Dive into Airbnb's Server-Driven UI System](https://medium.com/airbnb-engineering/a-deep-dive-into-airbnbs-server-driven-ui-system-842244c5f5) — the server-driven-UI extreme of the BFF idea, where the backend ships layout, not just data.
