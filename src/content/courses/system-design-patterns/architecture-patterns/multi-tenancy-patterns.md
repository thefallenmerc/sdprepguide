---
title: "Multi-Tenancy Patterns"
description: "Silo, pool, and bridge models: isolating tenants across compute and data, controlling noisy neighbors, and avoiding cross-tenant leaks."
order: 8
status: complete
chapterType: pattern
difficulty: advanced
tags: [multi-tenancy, saas, isolation, noisy-neighbor, row-level-security]
companies: [Salesforce, Atlassian, Freshworks, AWS, Shopify]
---

## What & Why

A tenant is a customer — a company, a workspace, an account — whose users and
data must stay logically separate from every other customer's, even when they
share the same servers and databases. Multi-tenancy is the discipline of serving
many tenants from shared infrastructure.

The whole field is a tension between two forces:

- **SaaS economics.** Running a separate stack per customer costs N times as
  much and scales operationally like N businesses. Sharing infrastructure is
  what makes a $20/month plan viable. Salesforce, Slack, Shopify, and Atlassian
  are all fundamentally shared-infrastructure bets.
- **The isolation customers demand.** Enterprises want a guarantee that their
  data cannot be seen by another tenant, that a neighbor's traffic spike can't
  slow them down, and increasingly that their data lives in a specific region.

Every decision in this chapter is a point on the line between "cheapest and most
shared" and "most isolated and most expensive." The AWS SaaS Factory vocabulary
— **silo**, **pool**, **bridge** — is the standard way to name those points, and
it's what interviewers expect you to reach for.

> **Interview tip:** When asked to "design a SaaS X," the isolation model is the
> first big architectural fork — say so explicitly and reason about it before
> touching APIs or schemas. Committing to pool-vs-silo up front frames the whole
> rest of the design.

## How It Works

### The isolation spectrum

```mermaid
flowchart LR
  subgraph Silo["SILO — stack per tenant"]
    A1[App A] --> DB1[(DB A)]
    A2[App B] --> DB2[(DB B)]
  end
  subgraph Bridge["BRIDGE — shared app, DB/schema per tenant"]
    B[Shared App] --> S1[(Schema A)]
    B --> S2[(Schema B)]
  end
  subgraph Pool["POOL — shared everything + tenant_id"]
    C[Shared App] --> CDB[("Shared DB\nrow.tenant_id")]
  end
```

| Dimension | Silo (stack/DB per tenant) | Bridge (shared compute, DB or schema per tenant) | Pool (shared DB, `tenant_id` + RLS) |
| --- | --- | --- | --- |
| Isolation | Strongest — physical/logical separation | Medium — data separated, compute shared | Weakest — logical only, one query away from a leak |
| Cost per tenant | Highest (N× infra) | Medium | Lowest (true sharing) |
| Blast radius of a bug | One tenant | Compute-wide, data isolated | Everyone at once |
| Noisy-neighbor risk | None (dedicated) | Compute-level | High — shared everything |
| Migrations / schema change | N deploys, staggered | Per-DB/schema, fan-out | One migration hits all tenants |
| Per-tenant backup/restore | Trivial (restore the DB) | Straightforward | Hard — must extract rows |
| Onboarding a tenant | Slow (provision a stack) | Medium | Instant (insert a row) |
| Density / scale ceiling | Low (hundreds) | Medium (thousands) | High (millions) |

Most large SaaS platforms don't pick one — they run a **hybrid**: pool the long
tail of small tenants for density, silo the whale enterprise tenants for
isolation and to bound blast radius. More on that in Variations.

### Data isolation options, concretely

- **Separate database per tenant (silo/bridge).** Cleanest isolation and
  per-tenant backup/restore, but connection-pool pressure and migration fan-out
  grow with tenant count. Good for hundreds-to-low-thousands of tenants.
- **Separate schema per tenant (bridge).** One database, one schema namespace
  per tenant. Cheaper than separate DBs, still gives clean logical separation
  and per-tenant dumps — but thousands of schemas strain the catalog and
  migrations still fan out.
- **Shared schema, shared tables + `tenant_id` (pool).** Every row carries a
  `tenant_id`; every query filters on it. Maximum density, but the isolation now
  lives entirely in your query discipline — which is exactly where leaks happen.

### The `tenant_id`-everywhere discipline

In a pooled model, tenant isolation is *your code's responsibility*, and the
failure mode is catastrophic: one `WHERE` clause missing its `tenant_id` and
Tenant A sees Tenant B's data. Defense is layered:

1. **Resolve tenant at the edge.** Extract the tenant from the authenticated
   principal (JWT claim, subdomain, API key) — never from a client-supplied body
   field. Put it in an immutable request context.
2. **Propagate it through every call.** The tenant context rides every service
   hop and every query. Losing it mid-request (a background job, an async
   handler, a cache lookup) is a classic leak vector.
3. **Enforce at the database, not just the app.** Application-level filtering is
   necessary but not sufficient — one forgotten clause defeats it. Push a hard
   backstop into the database with **Row-Level Security (RLS)**.

```mermaid
sequenceDiagram
  participant U as User (Tenant A)
  participant GW as API Gateway
  participant Svc as Service
  participant DB as Postgres (RLS on)
  U->>GW: request + JWT(tenant=A)
  GW->>Svc: ctx.tenant = A (from token)
  Svc->>DB: SET app.tenant_id = 'A'; SELECT * FROM orders
  Note over DB: RLS policy: tenant_id = current_setting('app.tenant_id')
  DB-->>Svc: only Tenant A rows (even if WHERE forgotten)
```

With Postgres RLS you attach a policy like
`USING (tenant_id = current_setting('app.tenant_id')::uuid)` to each tenant-scoped
table and set the session variable from the resolved tenant. Now even a query
that *forgets* the tenant filter returns only the current tenant's rows. RLS is
the seatbelt; application filtering is defensive driving. You want both.

> **Pitfall:** The cross-tenant data leak is the nightmare scenario of pooled
> multi-tenancy — it's a P0 security incident, a breach-disclosure event, and
> often a contract-terminating one. Treat "could this code path ever run without
> a tenant filter?" as a review gate. RLS with `FORCE ROW LEVEL SECURITY` (so
> even the table owner is subject to it) plus fail-closed context resolution is
> the standard belt-and-suspenders.

### Noisy-neighbor control

In pool and bridge models, one tenant's load can starve everyone else — the
"noisy neighbor." Mitigations, roughly in order of reach:

- **Per-tenant quotas and rate limits.** Cap requests/sec, concurrent jobs,
  storage, and row counts *per tenant*, not just globally. A global limit lets
  one tenant consume the whole budget.
- **Fair scheduling.** Weighted fair queuing or per-tenant work queues so a
  tenant dumping a million-row import doesn't block interactive traffic. Isolate
  bulk/async work from the request path.
- **Connection and resource caps.** Bound the DB connections, memory, and CPU a
  single tenant's requests can hold so one runaway can't exhaust the pool.
- **Promote big tenants out of the pool.** When a tenant is large enough that no
  quota keeps them from disrupting neighbors, move them to their own cell or silo
  (see below). This is where isolation model and scaling strategy meet.

### Per-tenant scaling and the largest-tenant problem

Tenant size in SaaS is power-law distributed: a few tenants are orders of
magnitude larger than the median. That breaks naive pooling in two ways — a
whale generates disproportionate load (noisy neighbor at the extreme), and a
whale's data may not fit comfortably alongside everyone else's on one shard.

The standard answer is to make the **tenant the sharding key** and then handle
outliers specially:

- Shard the pool by `tenant_id` so a tenant's data is co-located and small
  tenants pack densely. See
  [sharding strategies](/courses/system-design-patterns/partitioning-and-replication/sharding-strategies/)
  for hash-vs-range trade-offs and hot-shard avoidance.
- For a tenant too big for one shard, either give them a **dedicated shard/cell**
  or, if a single tenant's own data is huge, shard *within* that tenant. This is
  the point where multi-tenancy converges with
  [cell-based architecture](/courses/system-design-patterns/architecture-patterns/cell-based-architecture/):
  assign tenants to cells, keep whales in their own cells, and bound the blast
  radius of any failure to a subset of tenants.

> **Deep dive:** Cell-based tenancy is how you turn "everyone at once" blast
> radius back into "one cell's tenants." You partition the fleet into independent
> cells (each a full stack + data), route each tenant to a cell, and never let a
> tenant span cells for routine traffic. A bad deploy or a poison query is
> contained to one cell; you deploy cell-by-cell; and whales get dedicated cells.
> It's the pragmatic bridge between pool economics and silo isolation.

## Variations & Alternatives

- **Hybrid / tiered isolation (the common end state).** Free and small tenants
  pooled for density; enterprise tenants siloed or given dedicated cells for
  isolation guarantees you can sell. Salesforce, Atlassian, and most mature SaaS
  land here rather than at a pure model.
- **Cell-based tenant assignment.** Tenants mapped to cells via a routing/lookup
  layer, enabling blast-radius control, staged rollouts, and per-cell capacity
  management — the operational backbone of large SaaS.
- **Regional / data-residency tenancy.** Compliance (GDPR, data-sovereignty
  laws) may require a tenant's data to physically stay in a region. This forces a
  bridge-or-silo-per-region layout and a routing layer that sends a tenant to
  their home region — you cannot pool an EU-resident tenant into a US database.
- **Per-tenant encryption keys.** Even in a pooled store, encrypting each
  tenant's data with a tenant-scoped key (envelope encryption via KMS) adds a
  cryptographic isolation layer and makes offboarding a matter of destroying the
  key ("crypto-shredding").

## Where It Shows Up in Interviews

- **"Design a multi-tenant SaaS CRM / analytics platform."** The isolation-model
  choice is the opening move. Strong candidates lay out silo/pool/bridge,
  recommend a hybrid, and justify it with cost, blast radius, and the customer's
  isolation demands.
- **"How do you guarantee Tenant A never sees Tenant B's data?"** Layered
  defense: tenant resolved from the token, propagated in context, and enforced at
  the DB with RLS as the backstop. Mention that app-level filtering alone is one
  bug away from a breach.
- **"One customer is 100× the size of the rest — what breaks?"** Noisy neighbor
  and hot shard. Answer with per-tenant quotas, fair scheduling, and promoting
  the whale to a dedicated cell/silo; link it to tenant-as-shard-key.
- **"How do you restore just one tenant from a backup?"** Trivial in silo/bridge
  (restore that tenant's DB/schema); hard in pool (you must extract and replay
  that tenant's rows to a point in time) — a great illustration of why isolation
  model drives operability.
- **Compliance follow-ups:** data residency walls, per-tenant deletion for GDPR,
  and cross-tenant analytics done safely.

## Trade-offs & Failure Modes

| Failure mode | Where it bites | Mitigation |
| --- | --- | --- |
| Cross-tenant data leak | Pool (missing `tenant_id`) | RLS backstop, context from token only, fail-closed |
| Noisy neighbor | Pool / bridge | Per-tenant quotas, fair queuing, promote whales |
| Hot shard | Pool with tenant sharding | Dedicated shard/cell for large tenants |
| Migration hits everyone | Pool | Expand/contract migrations, feature flags, staged by cell |
| Migration fan-out | Silo / bridge | Automated, staggered rollout; orchestration |
| Per-tenant restore | Pool | Logical extraction tooling; consider bridge for key tenants |
| Cost blowup | Silo | Reserve silo for tenants who pay for it; pool the rest |

The two poles capture the essential trade-off:

- **Pool is cheapest but fragile.** One logic bug leaks data across tenants; one
  bad migration touches everyone at once; one whale degrades all neighbors. Its
  strengths (density, instant onboarding) and weaknesses (blast radius) are the
  same coin.
- **Silo is clean but expensive.** Physical isolation, trivial per-tenant
  backup/restore and offboarding — but N× the infrastructure cost and fleet-wide
  upgrade pain as every tenant is a stack to patch and deploy.

> **Pitfall:** Schema migrations in a pooled database are a shared-fate event —
> a slow `ALTER TABLE` or a lock can take down every tenant simultaneously. Use
> expand/contract (backward-compatible) migrations, roll out behind flags, and
> in cell-based setups migrate one cell at a time so a bad change is contained.

### Tenant lifecycle: onboarding, offboarding, and export

- **Onboarding.** Pool: insert a tenant row and provision defaults — near
  instant, which is why self-serve SaaS pools. Silo: provision a stack (DB, DNS,
  config) — minutes to hours, usually automated via IaC.
- **Offboarding + GDPR erasure.** When a tenant leaves you must *delete* their
  data (right to erasure), not just deactivate. In silo/bridge, drop the
  DB/schema (or crypto-shred the tenant key). In pool, run tenant-scoped deletes
  across every table — the same discipline that makes leaks dangerous makes
  complete deletion hard, so track every table that carries `tenant_id`.
- **Data export / portability.** GDPR's right to data portability means every
  tenant must be able to get their data out in a machine-readable form. Build a
  per-tenant export path (again trivial with a per-tenant DB, a filtered dump in
  a pool) — and rate-limit it so an export doesn't become a noisy-neighbor event.

## Interview Follow-up Questions

**How do you enforce `tenant_id` at the database layer, not just in the app?**
Row-Level Security. Attach a policy to each tenant-scoped table filtering on a
session variable (`current_setting('app.tenant_id')`) set from the authenticated
tenant, and use `FORCE ROW LEVEL SECURITY` so even the table owner is subject.
Now a query that forgets the tenant filter still returns only the current
tenant's rows — the app filter becomes defense-in-depth, not the sole guard.

**How do you restore a single tenant from a pooled backup?**
It's genuinely hard, and that's the honest answer. A full-DB restore would clobber
everyone, so you restore the backup to a side instance, extract that tenant's
rows across all tables to the target point in time, and replay them — reconciling
foreign keys. If per-tenant restore is a hard requirement, that's an argument for
a bridge (DB/schema per tenant) for the tenants who need it.

**How do you mitigate a hot / noisy tenant?**
Per-tenant rate limits and quotas (not just global), fair or weighted scheduling
so bulk work can't starve interactive traffic, resource caps per tenant, and —
past a threshold — promoting that tenant out of the pool into a dedicated cell or
silo so their load is physically isolated.

**How do you run cross-tenant analytics without risking a leak?**
Don't run it on the live pooled OLTP store. ETL/CDC tenant data into a separate
analytics warehouse where cross-tenant aggregation is intended and access-
controlled, keep raw per-tenant data segregated there too, and expose only
aggregates. Never let an analytics query path share the code that serves tenant
requests, where a missing filter would leak.

**When would you choose silo over pool for a specific tenant?**
When the tenant contractually requires physical isolation or a residency
guarantee, when they're large enough that no quota keeps them from disrupting
neighbors, or when per-tenant backup/restore/erasure SLAs make pooled operability
too costly. Typically enterprise tiers — and they pay for the dedicated cost.

**How do you handle data-residency (GDPR) requirements?**
Route tenants to a home region at onboarding and keep their data physically
there — which rules out pooling residency-bound tenants into a global database.
Practically this means a bridge/silo-per-region topology plus a tenant→region
routing layer, and being careful that backups, logs, and caches also stay
in-region.

**How do you migrate a tenant from a pooled tier to a dedicated one?**
Provision the dedicated stack, do a bulk copy of that tenant's data, then a
cutover: dual-write or freeze-and-replay the delta, flip the tenant's routing
entry, verify, and decommission the pooled rows. The tenant→cell/shard routing
layer is what makes the cutover a config change rather than a code change.

**What's the blast radius of a bad deploy in each model, and how do you shrink
it?** Pool: everyone, immediately. Silo: one tenant. Cell-based: one cell's worth
of tenants. Shrink it by adopting cells and rolling deploys cell-by-cell with
health gates, so a regression is caught in the first cell before it reaches the
rest — turning "all tenants" into "a slice of tenants."

## Resources

- [AWS SaaS Lens (Well-Architected) — tenant isolation](https://docs.aws.amazon.com/wellarchitected/latest/saas-lens/saas-lens.html) —
  the source of the silo/pool/bridge vocabulary and the isolation-model
  trade-offs interviewers expect.
- [AWS SaaS Factory — Tenant Isolation Patterns](https://docs.aws.amazon.com/whitepapers/latest/saas-architecture-fundamentals/tenant-isolation.html) —
  concrete patterns (RLS, IAM-scoped access, silo vs pool) with implementation
  detail, not just theory.
- [Postgres — Row Security Policies (RLS) docs](https://www.postgresql.org/docs/current/ddl-rowsecurity.html) —
  the canonical reference for the database-level enforcement that backstops
  pooled tenancy; read the `FORCE ROW LEVEL SECURITY` and policy sections.
- [Salesforce — The Force.com Multitenant Architecture](https://developer.salesforce.com/wiki/multi_tenant_architecture) —
  a deep look at metadata-driven pooled multi-tenancy at massive scale; the
  reference case for how far pooling can be pushed.
- [Atlassian — Cloud tenant context and data isolation](https://www.atlassian.com/engineering/moving-thousands-of-microservices-to-graphql) —
  real engineering-blog perspective on tenant context propagation across a large
  microservice fleet.
- [Shopify — The Pod architecture / sharding by shop](https://shopify.engineering/a-pods-architecture-to-allow-shopify-to-scale) —
  a production example of cell-per-tenant-group (pods) for isolation and
  scaling, directly relevant to the whale-tenant and blast-radius questions.
- [GDPR — Right to erasure & data portability (Art. 17 & 20)](https://gdpr-info.eu/art-17-gdpr/) —
  the legal basis for the offboarding/export requirements that shape tenant
  lifecycle design.
