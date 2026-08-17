---
title: "Monolith vs Microservices"
description: "The honest comparison: deployment independence, team autonomy, and fault isolation vs the operational and data-consistency taxes nobody budgets."
order: 1
status: complete
chapterType: pattern
difficulty: intermediate
tags: [microservices, monolith, modular-monolith, service-boundaries, conways-law]
companies: [Amazon, Shopify, Netflix, Razorpay, Uber]
---

## What & Why

The microservices-vs-monolith question is the most over-decided architecture debate in the industry, and the honest answer is almost never the one the candidate leads with. Microservices are frequently pitched as "the way real companies build software." They are not a maturity level you graduate to. They are a specific trade: you give up cheap, reliable in-process function calls and swap them for expensive, fallible network calls. In exchange you buy the ability to deploy, scale, and staff parts of the system independently. Whether that trade is worth it depends almost entirely on your organization, not your technology.

The most important reframing for a senior interview: **microservices are an organizational pattern first and a technical one second.** Conway's Law says systems mirror the communication structure of the teams that build them. Microservices are the deliberate application of that law — you draw service boundaries to match team boundaries so that teams can move without coordinating. If you have one team of eight engineers, splitting into twelve services doesn't buy you autonomy; there's no one to be autonomous *from*. It just buys you distributed-systems homework.

> **Interview tip:** When asked "monolith or microservices?", never answer the technology question first. Ask "how many teams, and where's the deployment pain?" The interviewer is testing whether you reach for microservices reflexively or reason from org scale and concrete pain.

The goal of this chapter is to give you the real axes of the decision so you can defend a position, and to name the costs that get quietly externalized onto the on-call rotation. Migration between the two is a large enough topic that it has its own chapter — see [Monolith to Microservices Migration](/courses/system-design/staff-level-dimensions/monolith-to-microservices-migration/) for the strangler-fig mechanics. This chapter is about the *decision*, not the *move*.

## How It Works

### The real axes of the decision

Strip away the hype and the decision reduces to five axes. A strong answer walks these explicitly rather than treating "microservices" as a single knob.

| Axis | Monolith | Microservices | Who wins |
| --- | --- | --- | --- |
| **Deployment independence** | One build, one deploy; a risky change blocks everyone's release | Each service ships on its own cadence | Micro (at team scale) |
| **Team autonomy** | Shared codebase, shared merge queue, coordinated releases | Teams own service + data + pipeline end to end | Micro (at team scale) |
| **Fault isolation** | A memory leak or infinite loop can take down the whole process | A crashing service is contained *if* callers degrade gracefully | Micro (with discipline) |
| **Independent scaling** | Scale the whole app to feed the one hot endpoint | Scale only the checkout service on Black Friday | Micro |
| **Operational complexity** | One process, one log stream, one debugger, local reproduction | N services, distributed tracing, network partitions, per-service pipelines | **Mono, decisively** |
| **Data consistency** | ACID transactions across all your data for free | Sagas, eventual consistency, no cross-service joins | **Mono, decisively** |
| **End-to-end latency** | In-process calls (~nanoseconds) | Network hops (~milliseconds) that compound across a call graph | Mono |

Notice the pattern: microservices win the *organizational and scaling* axes; monoliths win the *operational and correctness* axes. If your pain is "we can't deploy without coordinating six teams," microservices help. If your pain is "queries are slow" or "we have a bug," microservices make it worse.

### Service boundary heuristics

If you do split, *where* you cut determines whether you get microservices or a distributed monolith. The heuristics that actually work:

- **Bounded contexts (Domain-Driven Design):** cut along business capabilities — Payments, Inventory, Notifications — not technical layers. A "database service" and a "business-logic service" that must deploy together is a split down the wrong seam.
- **Data ownership per service:** each service owns its data and exposes it only through its API. The **database-per-service** rule is the real boundary. If two services share a table, they are one service wearing a costume.
- **The "would they change together?" test:** if two candidate services always ship in the same PR, the boundary is fictional. Boundaries should follow the axes of *independent change*.

### What you must build to run them

The monolith gives you a lot for free that microservices force you to rebuild as infrastructure:

```mermaid
flowchart TB
  subgraph Mono["Monolith: mostly free"]
    M1[In-process calls]
    M2[ACID transactions]
    M3[Single deploy pipeline]
    M4[Stack-trace debugging]
  end
  subgraph Micro["Microservices: you must build these"]
    S1[Service discovery]
    S2[Distributed tracing]
    S3[CI/CD per service]
    S4[Contract testing]
    S5[Sagas / outbox for consistency]
    S6[Centralized config + secrets]
  end
```

Before an org can run microservices sanely it needs [service discovery](/courses/system-design-patterns/load-balancing-and-traffic/service-discovery/), distributed tracing (so a slow request across nine hops is debuggable), a CI/CD pipeline per service, and contract testing so a producer can't silently break a consumer. This is the "platform tax" — real engineering effort that produces zero user-facing features. Companies that adopt microservices without paying it get the costs without the benefits.

### The modular monolith: the underrated answer

The move most senior candidates miss is that the choice isn't binary. A **modular monolith** enforces hard module boundaries — separate packages, no reaching into another module's internals, explicit interfaces, ideally separate schemas per module — inside a single deployable unit. You get most of the code-organization and team-ownership benefits without the network boundary.

Shopify runs one of the largest Rails applications in existence as a deliberately modular monolith, using tooling (Packwerk) to enforce package boundaries and prevent the "big ball of mud." The insight: **the thing that makes a monolith painful at scale isn't that it's one deployable — it's that it's one deployable with no internal boundaries.** Fix the boundaries and you can defer the network split for years, or forever.

> **Deep dive:** The modular monolith is the ideal *pre-migration* state. Clean module boundaries with separate schemas are exactly the seams a strangler-fig migration extracts along. If you're going to split later, building the modular monolith first is not wasted work — it's the cheapest way to discover where the real boundaries are before you make them expensive to move.

## Variations & Alternatives

- **Distributed monolith (the failure mode):** services that must be deployed together, share a database, or fail together. You paid the full network + operational tax and got none of the independence. This is the single most common way microservices adoption goes wrong. Symptom: "we can't deploy service A without also deploying B and C in a specific order."
- **Macroservices / "right-sized services":** a handful of larger services aligned to major domains (5–10 services, not 100). Often the pragmatic endpoint. Not every function needs to be its own deployable.
- **SOA (the ancestor):** service-oriented architecture with an enterprise service bus (ESB) centralized the smarts in the bus. Microservices deliberately inverted this — smart endpoints, dumb pipes — to avoid the ESB becoming a shared bottleneck and a shared team.
- **Serverless functions:** the extreme of decomposition — one function per unit of work. Maximizes independent scaling and deploy granularity; maximizes the coordination, cold-start, and observability problems too.
- **The reversal case:** Amazon Prime Video's monitoring pipeline famously moved *from* a distributed serverless/microservices design *back* to a monolith and cut cost ~90%. The lesson is not "microservices are bad" — it's that for a tight, data-heavy pipeline, the network and orchestration overhead dominated, and consolidating into one process removed it. Right-sizing beats dogma in both directions.

## Where It Shows Up in Interviews

- **"Would you build this as microservices?"** — For a greenfield design with an unstated team size, the strong answer is almost always: *start as a modular monolith, extract services when a specific, named pain appears* (a component that needs independent scaling, a team that needs an independent deploy cadence, a fault domain you must isolate).
- **Org-scaling questions in staff rounds:** "You're at 50 engineers on one codebase and deploys are a nightmare — what do you do?" This is the case where microservices genuinely pay off. Lead with the deploy-coordination pain, not the technology.
- **Trap detection:** interviewers plant the distributed-monolith trap ("all services share one Postgres") to see if you catch that it's not really microservices.
- **Cost-of-consistency questions:** "How does an order update inventory and charge payment across three services?" is really a saga/consistency question in disguise.

## Trade-offs & Failure Modes

The costs nobody budgets for, in the order they hurt:

1. **The network is not reliable.** Every in-process call you convert to a network call gains latency, timeouts, retries, and partial failure. A synchronous chain of five services has the *product* of their availabilities — five services at 99.9% each give you ~99.5% end-to-end. Fault isolation only materializes if callers degrade gracefully; otherwise you've built a distributed system that fails *more* often than the monolith did. This is where the [Bulkhead Pattern](/courses/system-design-patterns/resilience-and-reliability/bulkhead-pattern/) and [Circuit Breaker](/courses/system-design-patterns/resilience-and-reliability/circuit-breaker/) earn their keep.

2. **Data consistency becomes your problem.** You lose cross-service ACID transactions. "Charge the card and decrement inventory" now spans two databases and needs a saga with compensating actions, or an outbox + event stream. There are no distributed joins — a report that touched three tables now touches three APIs. This is the cost that most surprises teams because the monolith made it invisible.

3. **Debugging goes distributed.** A single user request fans out across a call graph. Without distributed tracing you cannot answer "why was this request slow?" You trade the monolith's merge conflicts and deploy trains for the microservice's "which of these nine services dropped the request?" — and the latter needs tooling to even be answerable.

4. **Version skew during rollout.** Because services deploy independently, v1 and v2 of a service run simultaneously, and a v2 consumer may call a v1 producer mid-rollout. Every API change must be backward-compatible for at least one deploy cycle. This discipline is free in a monolith (everything ships together) and mandatory in microservices.

5. **Operational overhead ×N.** N services means N pipelines, N dashboards, N on-call runbooks, N sets of dependencies to patch. The per-service overhead is small; multiplied by 100 it's a platform team.

> **Pitfall:** The most expensive mistake is splitting for *code* reasons ("the codebase is too big") instead of *organizational or scaling* reasons. A large codebase is fixed with modules — a cheap, reversible change. Splitting into services to fix it is expensive and nearly irreversible, and you'll have shipped the network tax to solve a problem that a package boundary would have solved.

## Interview Follow-up Questions

**Q: When should you extract the first service from a monolith?**
When you have a *specific, named* pain: a component that must scale independently (e.g., a CPU-heavy media transcoder), a team that's blocked by the shared deploy cadence, or a fault domain you must isolate. "The codebase is big" is not a reason to add a network boundary — that's a modular-monolith fix.

**Q: What's a distributed monolith and how do you spot one?**
Services that must deploy together, share a database, or fail together. Spot it by asking "can I deploy service A alone, right now, without touching B?" If the answer is no, you have the costs of distribution with none of the independence.

**Q: How do you handle a transaction that spans three services?**
A saga: a sequence of local transactions where each step publishes an event triggering the next, with compensating actions to undo on failure (refund if inventory reservation fails). Use the transactional outbox pattern to publish events atomically with the local commit. Accept eventual consistency and design the UX for it.

**Q: At what team size do microservices start to pay off?**
There's no hard number, but the signal is teams blocking each other on a shared deploy. Below ~15–20 engineers on one product, a modular monolith almost always wins. Amazon's "two-pizza team" heuristic ties a service to a team small enough to feed with two pizzas — the boundary is the team, not a headcount threshold.

**Q: Shared library or duplicate code across services?**
Prefer duplication of small amounts of logic over a shared library that couples deploy cycles — a shared lib update that every service must adopt in lockstep recreates the monolith's coupling. Share genuinely stable, generic infrastructure (a logging client); duplicate business logic that's likely to diverge per service.

**Q: How do you keep independently-deployed services from breaking each other?**
Contract testing (e.g., consumer-driven contracts) so a producer's CI fails if it breaks a consumer's expectations, plus a strict backward-compatibility rule: never remove or repurpose a field in one deploy — add the new, migrate consumers, then remove the old across separate releases.

**Q: Why did Prime Video move back to a monolith, and does that invalidate microservices?**
Their monitoring pipeline was passing large volumes of data between serverless components; the orchestration and inter-component transfer cost dominated. Collapsing it into one process removed that overhead (~90% cost reduction). It doesn't invalidate microservices — it shows that for a tight, high-throughput data path, the distribution tax can exceed the benefit. Right-size to the workload, in both directions.

## Resources

- **Martin Fowler, "MonolithFirst"** — the canonical argument that you should almost always start with a monolith and extract services once you understand the domain. Short, and directly quotable in interviews.
- **Martin Fowler, "Microservices"** — the definitive characteristics list (smart endpoints/dumb pipes, decentralized data, design for failure). The vocabulary interviewers expect you to know.
- **Shopify Engineering, "Deconstructing the Monolith / Under Deconstruction (Packwerk)"** — how one of the largest Rails apps stays a *modular* monolith. The best real-world case for the middle path.
- **Sam Newman, *Building Microservices* (2nd ed.), chapters on boundaries and decomposition** — the practical reference on where and how to cut, including the database-per-service discipline.
- **Amazon Prime Video Tech Blog, "Scaling up the Prime Video audio/video monitoring service and reducing costs by 90%"** — the reversal case study; use it to show you reason from workload, not dogma.
- **"How to break a Monolith into Microservices" — Zhamak Dehghani / ThoughtWorks talks** — on the strangler-fig and finding seams; complements the dedicated [migration chapter](/courses/system-design/staff-level-dimensions/monolith-to-microservices-migration/).
