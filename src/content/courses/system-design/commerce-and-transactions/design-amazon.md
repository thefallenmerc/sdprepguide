---
title: "Design Amazon (E-commerce Platform)"
description: "Marketplace end-to-end: service decomposition, Dynamo-style carts, saga-orchestrated checkout, inventory policy, and Prime-Day elasticity."
order: 4
status: complete
chapterType: problem
difficulty: intermediate
tags: [e-commerce, microservices, inventory, checkout, saga]
companies: [Amazon, Flipkart, Walmart, Shopify, Meesho]
---

## Problem Statement

Design an e-commerce marketplace: customers browse a catalog, manage a cart, check out with payment, and track orders through fulfillment. This is a *breadth* prompt — the interviewer is testing whether you can decompose a large domain into services with the right consistency model per service, then go deep on the two hard spots: checkout orchestration and inventory under contention.

The historical anchor matters: Amazon's 2004 holiday outages of its Oracle-backed cart are literally why Dynamo (and the entire AP-database lineage: DynamoDB, Cassandra, Riak) exists. Knowing *why* the cart demands write availability while checkout demands strong consistency is the difference between reciting boxes and demonstrating judgment.

## Functional Requirements

- **Browse & search**: product pages, category browse, keyword search with filters.
- **Cart**: add/remove/update items; persists across devices and sessions; guest carts merge on login.
- **Checkout**: single confirmation click produces exactly one order, charged exactly once.
- **Orders**: status tracking (placed → paid → shipped → delivered), order history, cancellation before shipment.
- **Inventory**: sellable quantity per SKU; customers should rarely buy what we cannot ship.

**Explicitly out of scope** (say this out loud): reviews, recommendations, seller onboarding/tooling, returns/refund workflows, last-mile logistics. Payments are delegated to a payment service — go deep in [Design a Payment System](/courses/system-design/commerce-and-transactions/design-a-payment-system/).

## Non-Functional Requirements

- **Catalog reads**: highly available, low latency (p99 < 200 ms), eventual consistency acceptable — a price that is 30 s stale is fine; a page that 500s is not.
- **Cart writes**: always accept the write ("always writable" was Dynamo's literal design goal). Losing an add-to-cart costs revenue directly.
- **Checkout**: strongly consistent and exactly-once from the customer's perspective; must survive partial failure of payment or inventory without double-charging or double-ordering.
- **Scale shape**: read:write ratio ~1000:1 page-views to orders; Prime-Day-style events multiply order rate 5–10× over baseline within minutes.
- **Blast radius**: a pricing-service outage must not take down product pages; one tenant/region failing must not take the site global.

## Capacity Estimation

Assume 100 M DAU, each viewing ~10 product pages/day, converting through a ~1000:1 funnel.

**Read path**

```
Page views  = 100M × 10        = 1B/day ≈ 12K views/s average
Peak factor = 3×               → ~36K views/s
Each view fans out to ~5 backend calls (product, price, availability,
images via CDN, reviews stub)  → ~180K backend RPS at peak
```

**Order path**

```
Orders      = 1B views / 1000  = 1M orders/day ≈ 12/s average, ~35/s daily peak
Prime Day   = 10× baseline     → ~350 orders/s sustained, bursts to 1K/s
Each order  ≈ 1 payment auth + 3–5 inventory decrements + ~8 events
```

**Storage**

```
Catalog: 500M SKUs × 5 KB metadata          = 2.5 TB (documents; images on CDN/S3)
Hot set: ~1% of SKUs drive ~90% of traffic  → 5M × 5 KB = 25 GB — fits in a
         single-digit-node Redis/Memcached tier, so cache hit rate can exceed 99%
Orders:  1M/day × 5 KB × 7 yr retention     ≈ 12.8 TB — hot/cold split needed
Carts:   ~200M active carts × 2 KB          = 400 GB in a replicated KV store
```

The asymmetry is the design: ~36K/s of cacheable reads vs ~350/s of transactional writes. Build two different systems and connect them with events.

## API Design

```
GET  /products/{id}                 → product doc (cacheable, ETag)
GET  /search?q=&category=&page=     → search service, eventually consistent
GET  /cart                          → current cart (merged view)
POST /cart/items {sku, qty}         → 200 even during partial outages
POST /checkout                      → { orderId }        (Idempotency-Key header REQUIRED)
GET  /orders/{id}                   → order state + timeline
POST /orders/{id}/cancel            → attempts cancel; success depends on FSM state
```

Internal service contracts:

```
InventoryService.reserve(orderId, [{sku, qty}], ttl=15m) → reservationId | INSUFFICIENT
InventoryService.commit(reservationId) / release(reservationId)
PaymentService.authorize(orderId, amount, idempotencyKey) → authId | DECLINED
PaymentService.capture(authId)   // at shipment, not at order placement
```

> **Interview tip:** Put the idempotency key on `POST /checkout` in your very first API sketch. Interviewers at this level are checking whether idempotency is a reflex or an afterthought — see [Idempotency](/courses/system-design-patterns/consensus-and-coordination/idempotency/).

## Data Model

Each service owns its store — the classic failure mode here is one shared database, which couples every team's schema migrations and lets a cart hot-spot take down checkout.

| Service | Store | Why |
|---|---|---|
| Catalog | Document store (per-SKU docs) + search index (Elasticsearch) | Heterogeneous attributes per category; read-mostly; denormalized for one-fetch page render |
| Cart | Dynamo-style KV, key = `customerId`, multi-master replication | Write availability > consistency; conflicts resolved by merge |
| Inventory | Relational (Postgres/Aurora), row per `(sku, warehouse)` with `available`, `reserved` counters | Needs transactional decrement; contention is per-SKU, not global |
| Orders | Relational, `orders` + append-only `order_events` (state machine + audit history) | FSM transitions must be atomic and auditable |
| Pricing/Promos | Rules store + computed-price cache | Changes hourly, read millions of times — compute once, cache |

Cart conflict resolution is the famous detail: Dynamo used vector clocks and resolved concurrent versions by **union of items** — you may resurrect a deleted item, but you never lose an add. That is a *business* choice encoded in the merge function.

Order FSM: `CREATED → INVENTORY_RESERVED → PAYMENT_AUTHORIZED → CONFIRMED → SHIPPED → DELIVERED`, with `CANCELLED`/`FAILED` edges and a compensation path from every intermediate state. Transitions are rows in `order_events`, making the order's history its source of truth.

## High-Level Design

```mermaid
flowchart LR
  C[Client] --> CDN[CDN - images, static]
  C --> GW[API Gateway]
  GW --> CAT[Catalog Service]
  GW --> SRCH[Search Service]
  GW --> CART[Cart Service]
  GW --> CO[Checkout Orchestrator]
  CAT --> CC[(Catalog cache)]
  CAT --> CDB[(Catalog doc store)]
  SRCH --> ES[(Search index)]
  CART --> KV[(Dynamo-style KV)]
  CO --> INV[Inventory Service]
  CO --> PAY[Payment Service]
  CO --> ORD[Order Service]
  INV --> IDB[(Inventory DB)]
  ORD --> ODB[(Orders DB)]
  ORD -- outbox --> BUS[[Event Bus - Kafka]]
  BUS --> FUL[Fulfillment]
  BUS --> NOTIF[Notifications]
  BUS --> ES
```

Two planes with different physics:

1. **Read plane** (catalog/search/pricing): CDN for assets, edge caching for rendered fragments, a Redis tier in front of the catalog store. Cache-aside with short TTLs plus event-driven invalidation on price/content changes. Availability trick: the product page degrades field-by-field — if pricing is down, serve the last cached price or hide the buy box, never the whole page.

2. **Transaction plane** (checkout): the orchestrator runs a **saga** — the sequence below — because a distributed 2PC transaction across inventory, payment, and orders would couple availability of all three (see [Saga Pattern](/courses/system-design-patterns/consensus-and-coordination/saga-pattern/)).

```mermaid
sequenceDiagram
  participant C as Client
  participant O as Checkout Orchestrator
  participant I as Inventory
  participant P as Payment
  participant R as Order Service
  C->>O: POST /checkout (Idempotency-Key)
  O->>R: create order CREATED
  O->>I: reserve(items, ttl=15m)
  I-->>O: reservationId
  O->>P: authorize(amount, key)
  P-->>O: authId
  O->>R: transition to CONFIRMED
  O->>I: commit(reservationId)
  R-->>C: orderId (via O)
  Note over O,R: On failure at any step: release reservation,<br/>void auth, mark order FAILED — compensations,<br/>not rollbacks
```

Post-purchase is fully asynchronous: `ORDER_CONFIRMED` on the bus (published via the [outbox pattern](/courses/system-design-patterns/consensus-and-coordination/outbox-pattern-and-transactional-messaging/)) drives fulfillment, notifications, search-index updates, and analytics. Payment **capture** happens at shipment — authorize-at-order, capture-at-ship is the industry norm and simplifies cancellations.

## Deep Dives & Bottlenecks

### Checkout saga failure edges

Enumerate them — this is where the interview is won:

- **Reserve fails**: cheap; order → `FAILED`, tell the customer immediately.
- **Authorize fails/declines**: release the reservation (or let its TTL expire as backstop), order → `FAILED`.
- **Authorize *times out***: the dangerous case — payment may have succeeded. Never retry with a fresh key; retry with the *same* idempotency key or query auth status. If truly unknown, park the order in `PENDING_VERIFICATION` and reconcile asynchronously.
- **Orchestrator crashes mid-saga**: saga state is persisted per step; a recovery worker resumes or compensates. Reservation TTLs guarantee inventory is never leaked forever even if compensation itself fails.

> **Pitfall:** Returning a generic 500 on payment timeout causes the customer to click "Place order" again. Without an idempotency key scoped to the checkout attempt, that's a double charge — the single most common real-world e-commerce incident.

### Inventory: reservation vs oversell-and-apologize

| Policy | Mechanism | Pros | Cons | Used for |
|---|---|---|---|---|
| Hard reservation | Decrement `reserved` in a transaction at checkout, TTL release | No oversell; honest UX | Row contention on hot SKUs; abandoned checkouts lock stock | Low-stock, high-value items |
| Oversell & apologize | Decrement optimistically, allow negative, cancel excess orders async | No contention ceiling; max conversion | Cancellation emails, goodwill cost | Deep-stock commodity items |
| Hybrid (real Amazon behavior) | Reserve when `available < threshold`; optimistic otherwise | Best of both | Two code paths | Everything |

For a flash-sale hero SKU, even reservations melt: 100K checkouts contending on one row. Answers: shard the counter across N rows (sum = truth, decrement random shard), or front the DB with a Redis atomic decrement whose grants are asynchronously reconciled — full treatment in [Design a Flash Sale System](/courses/system-design/infrastructure-problems/design-a-flash-sale-system/) and the seat-level variant in [Design Ticketmaster](/courses/system-design/commerce-and-transactions/design-ticketmaster/).

### Order history storage

12.8 TB over 7 years, but 95% of reads hit the last 90 days. Split: recent orders in the transactional store; older orders ETL'd to a wide-column store (DynamoDB/Cassandra) keyed `(customerId, orderDate DESC)` so "my orders" is one partition scan; cold blobs beyond 2 years in object storage behind the same API. The read API federates the tiers invisibly.

### Pricing and promotions engine

Price = f(base, promos, member status, region) — too hot to compute per view and too dynamic to bake into the catalog doc. Pattern: a rules engine computes effective prices, materialized into a price cache keyed `(sku, segment)`; promo changes publish invalidation events. Checkout **recomputes the authoritative price server-side** — the cart's displayed price is a quote, never the charged truth, or you invite client-side price tampering and stale-price disputes.

> **Deep dive:** Cell-based isolation. Amazon partitions customers into *cells* — full vertical stacks (services + data) serving a slice of traffic — so a poison-pill request or bad deploy takes down one cell, not the site, and each cell stays a well-understood, testable size. Combine with per-dependency [circuit breakers](/courses/system-design-patterns/resilience-and-reliability/circuit-breaker/) and static fallbacks (cached "you may also like" instead of live recs). See [Cell-Based Architecture](/courses/system-design-patterns/architecture-patterns/cell-based-architecture/).

### Prime-Day elasticity

The read plane autoscales trivially (stateless + cache). The hard parts: pre-scale the cache tier *before* the event (cold caches at 10× traffic = database stampede — see [thundering herd](/courses/system-design-patterns/caching-and-cdn/thundering-herd-and-cache-stampede/)), pre-provision DB replicas, and put a queue in front of checkout so order intake degrades to "queued, confirm in seconds" instead of erroring when downstream saturates. Load-shed browse traffic before order traffic — orders are the revenue.

## Trade-offs

| Decision | Option A | Option B | Call |
|---|---|---|---|
| Reservation timing | At add-to-cart: guaranteed stock, terrible lockup (carts sit for days) | At checkout: brief contention window, honest availability | Checkout, with a 10–15 min TTL |
| Checkout coordination | Choreography (services react to events) | Orchestration (explicit saga coordinator) | Orchestrator — checkout's failure handling is too stateful to scatter across consumers |
| Cart consistency | Strong (single-leader) — risks write rejection during partitions | Eventual multi-master with merge | Eventual; a resurrected item beats a lost sale |
| Architecture scope | Microservices from day one | Modular monolith → extract on pain | In the interview: present services for clarity, but *say* the decomposition is org-driven ([monolith vs microservices](/courses/system-design-patterns/architecture-patterns/monolith-vs-microservices/)) |
| Payment capture | At order time (simple, refund-heavy) | At shipment (auth first) | Capture at ship — cancellations become auth voids, not refunds |

## Interview Follow-up Questions

**"Payment succeeded but the order-service write failed — what does the customer see, and how do you repair?"**
The saga marks the attempt unresolved; the customer sees "processing your order," never an error-then-silence. A reconciliation worker replays the persisted saga state: either completes the order write (the auth is still valid) or voids the auth and notifies. The invariant: money moves only when an order row explains why, enforced by reconciliation, not by hoping.

**"How does the product page stay up when the pricing service is down?"**
Graceful degradation per fragment: serve the last cached price with a short-stale window, or render the page with the buy box replaced by "check price at checkout." Circuit breakers stop the page-render service from stacking up threads on a dead dependency. Checkout recomputes price authoritatively anyway, so a stale displayed price is a UX blemish, not a correctness bug.

**"Two units left, five concurrent checkouts — who gets them?"**
The first two transactions to commit the conditional decrement (`UPDATE inventory SET available = available - 1 WHERE sku=? AND available >= 1`) win; the other three fail the predicate, their sagas compensate, and the customer gets an immediate "sold out" before payment is touched. Order is whatever the lock queue on that row happens to be — fairness isn't promised, atomicity is.

**"Why not a distributed transaction (2PC) across inventory, payment, and orders instead of a saga?"**
Payment is an external processor that doesn't speak your 2PC protocol, and 2PC holds locks across a network round-trip to your slowest participant — a blocked coordinator freezes inventory rows site-wide. Sagas trade atomicity for availability and make failure handling explicit business logic (compensations), which checkout needs anyway for declines.

**"Guest cart merges with a logged-in cart that was modified on another device — semantics?"**
Union of line items, sum quantities on collision, cap by stock at checkout. Merge is commutative and idempotent, so replays and concurrent merges converge — the same CRDT-ish reasoning as Dynamo's version reconciliation. Deleting an item on device A while device B adds it resurrects it: accepted, because the alternative (losing adds) costs more.

**"How do you keep the search index consistent with the catalog?"**
It's deliberately eventually consistent: catalog writes emit events (via CDC or outbox) that an indexer consumes; lag SLO ~seconds. Guard the edge cases at read time — search results re-check the buy-ability flag from cache so a just-delisted product can't be purchased through a stale search hit.

**"Where are the hot partitions in this design?"**
Hero-SKU inventory rows (shard the counter), celebrity-product catalog cache keys (replicate hot keys across cache nodes), and `customerId`-keyed carts for bot accounts (rate-limit at the gateway). Name the mitigation per hot spot; "add more shards" alone doesn't fix a single hot key — see [rebalancing and hot partitions](/courses/system-design-patterns/partitioning-and-replication/rebalancing-and-hot-partitions/).

## Resources

- [Dynamo: Amazon's Highly Available Key-value Store](https://www.allthingsdistributed.com/2007/10/amazons_dynamo.html) — the paper born from the cart; read §2 for the business rationale of "always writable."
- [A Conversation with Werner Vogels (ACM Queue)](https://queue.acm.org/detail.cfm?id=1142065) — the definitive account of Amazon's service decomposition and "you build it, you run it."
- [Saga pattern — microservices.io](https://microservices.io/patterns/data/saga.html) — the canonical reference for orchestration vs choreography with e-commerce examples.
- [Stripe: Designing robust and predictable APIs with idempotency](https://stripe.com/blog/idempotency) — how idempotency keys actually get implemented on the payment edge of checkout.
- [AWS: Reducing the Scope of Impact with Cell-Based Architecture](https://docs.aws.amazon.com/wellarchitected/latest/reducing-scope-of-impact-with-cell-based-architecture/reducing-scope-of-impact-with-cell-based-architecture.html) — the blast-radius playbook Amazon-scale retail runs on.
- [Shopify Engineering: Deconstructing the Monolith](https://shopify.engineering/deconstructing-monolith-designing-software-maximizes-developer-productivity) — a counterweight: a top-tier e-commerce platform arguing for the modular monolith.
- [Amazon Builders' Library: Timeouts, retries, and backoff with jitter](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/) — the resilience mechanics every service edge in this design needs.
