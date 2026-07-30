---
title: "Design Food Delivery (DoorDash / Swiggy)"
description: "Three-sided marketplace logistics: order FSM across customer, restaurant, and courier; dispatch with food-ready prediction; live tracking and composed ETAs."
order: 7
status: complete
chapterType: problem
difficulty: intermediate
tags: [logistics, matching, geospatial, order-orchestration, marketplace]
companies: [DoorDash, Swiggy, Zomato, Uber, Deliveroo]
---

## Problem Statement

Design DoorDash/Swiggy: customers order from nearby restaurants, restaurants accept and cook, couriers ("dashers") pick up and deliver, and everyone watches live state. Structurally this is Uber's matching + Amazon's checkout + a **three-party state machine where any side can fail independently** — the restaurant never accepts, the courier abandons mid-route, the customer's payment declines after food is cooking.

The staff-level signal is recognizing what makes it *not* Uber: in ride-hailing, supply (driver) and demand (rider) meet at one point in time and space. Here a third party — the kitchen — injects an uncertain **food-ready time** between order and pickup, and the core optimization is landing the courier at the restaurant *when the food is ready*: early wastes courier time, late delivers cold food.

## Functional Requirements

- **Discovery**: browse restaurants by location with menus, prices, ETA estimates; restaurant open/closed and item availability must be near-truthful.
- **Ordering**: place order, pay (delegate to [Design a Payment System](/courses/system-design/commerce-and-transactions/design-a-payment-system/)); restaurant accepts/rejects with a prep-time estimate.
- **Dispatch**: assign a courier per order (batching two orders per courier as an extension); courier can accept/decline offers.
- **Tracking**: live order status + courier location for the customer; task lists for restaurant and courier apps.
- **Lifecycle completion**: delivered confirmation, cancellations/refunds per stage, ratings named but not deep-dived.

Out of scope: search ranking/recommendations, courier onboarding/payroll, restaurant menu-management tooling.

## Non-Functional Requirements

- **Order placement**: highly reliable (this is the revenue transaction) — target 99.99%, idempotent submission.
- **Assignment latency**: courier assigned within ~30 s of restaurant acceptance (or earlier, speculatively).
- **Tracking freshness**: courier location to customer every 3–5 s; status transitions push within ~1 s.
- **Consistency split**: browse/menus eventually consistent (minutes-stale tolerable except availability); order state transitions durable, ordered, and audited per order.
- **Peak shape**: demand is two sharp meal-time spikes daily — capacity planning is about the dinner peak, roughly 10× the 3 PM trough.

## Capacity Estimation

Assume 5 M orders/day in a large market, delivery duration ~40 min end-to-end.

**Order traffic — the spike shape is the point**

```
Average          = 5M / 86,400            ≈ 58 orders/s
Dinner peak      : ~30% of daily orders land in a 2-hour window
                 = 1.5M / 7,200           ≈ 210 orders/s  (~4× average, ~10× trough)
Each order       ≈ 15–20 state-change events × 3 parties
                 → ~4K events/s through the bus at peak
Notifications    ≈ 10 pushes/order        → ~2K pushes/s peak
```

**Concurrent orders and tracking fan-out**

```
Concurrent orders at peak = 210/s × 2,400 s (40 min) ≈ 500K in flight
→ ~500K customer WebSocket/SSE connections just for tracking
Location fan-out: 500K orders × 1 update / 4 s ≈ 125K messages/s outbound
```

**Courier location ingest**

```
Active couriers at peak ≈ 300K, pinging every 4 s
→ 75K location writes/s — never touches a relational DB; lands in an
  in-memory geo index (Redis GEO / H3-bucketed store), TTL ~30 s
```

**Catalog**

```
500K restaurants × ~100 menu items × 2 KB ≈ 100 GB of menu documents
Hot cities' menus fully cached; browse QPS ≈ 20× order QPS ≈ 4K/s peak
against cache/CDN
```

## API Design

```
GET  /restaurants?lat=&lng=&cuisine=          → ranked nearby list + quoted ETA
GET  /restaurants/{id}/menu                   → cached menu with availability flags
POST /orders {cartItems, address, paymentToken}   # Idempotency-Key REQUIRED
     → { orderId, status: PLACED }
GET  /orders/{id}                             → FSM state + timeline + courier position
WS   /orders/{id}/stream                      → status + location pushes to customer

# Restaurant app
POST /restaurant/orders/{id}/accept {prepMinutes} | /reject {reason}
POST /restaurant/orders/{id}/ready

# Courier app
POST /courier/location {lat, lng, heading}        # every 4s while active
POST /courier/offers/{id}/accept | /decline       # offer expires in ~20s
POST /courier/orders/{id}/pickup | /delivered
```

> **Interview tip:** Model dispatch as *offers with expiry*, not silent assignment. Couriers are humans who decline, time out, or vanish — an offer FSM (`OFFERED → ACCEPTED | DECLINED | EXPIRED`) with automatic re-offer is what makes the marketplace self-healing.

## Data Model

**Order** — the spine — with a three-party FSM and per-transition audit:

```sql
orders(id, customer_id, restaurant_id, courier_id NULL, status,
       total_cents, idempotency_key UNIQUE, created_at)
order_events(order_id, seq, from_status, to_status, actor,  -- customer|restaurant|courier|system
             at, metadata)          -- append-only; the timeline UI and disputes read this
order_items(order_id, item_id, qty, price_cents_snapshot)   -- price snapshotted at order time
```

**Dispatch & geo**: courier live state in memory — `courier_id → (H3 cell, status, current_orders)` — indexed by H3 cell for "idle couriers near restaurant X" in O(ring of cells). Offers are short-lived rows with TTL.

**Catalog**: restaurant + menu documents (document store, heavy cache), with a small *volatile* overlay — open/closed, item 86'd ("out of stock"), current prep-time load — kept separately in a KV store so a sold-out flag doesn't invalidate a 2 KB cached menu doc.

Shard orders by `order_id` (uniform), with an index/GSI on `customer_id` and `restaurant_id` for their respective views. Per-order event ordering comes from the `seq` counter guarded by conditional writes — see the FSM deep dive.

## High-Level Design

```mermaid
flowchart LR
  CA[Customer app] --> GW[API Gateway]
  RA[Restaurant tablet] --> GW
  DA[Courier app] --> GW
  GW --> CAT[Catalog Service]
  GW --> ORD[Order Service]
  GW --> LOC[Location Ingest]
  CAT --> MC[(Menu cache + volatile overlay)]
  ORD --> ODB[(Orders DB)]
  ORD -- outbox --> BUS[[Event Bus - Kafka]]
  LOC --> GEO[(H3 geo index, in-memory)]
  BUS --> DSP[Dispatch Service]
  DSP --> GEO
  DSP --> ETA[ETA / prep-time models]
  DSP --> DA
  BUS --> TRK[Tracking Fan-out]
  TRK --> CA
  BUS --> NOTIF[Notifications]
  BUS --> ANA[Analytics / ML feature store]
```

The **event bus is the spine**: every FSM transition is published (transactional outbox), and dispatch, tracking, notifications, and ML features are all consumers. This is what lets three independently flaky parties stay coordinated — each side's app reconciles against the event-derived truth on reconnect.

The order lifecycle FSM, with the actor who drives each edge:

```mermaid
flowchart TD
  P[PLACED - customer, payment authorized] --> A[ACCEPTED - restaurant, prep est]
  P -->|restaurant timeout / reject| C1[CANCELLED - auto-refund]
  A --> PR[PREPARING]
  PR --> CAS[COURIER_ASSIGNED - dispatch offer accepted]
  A -.speculative dispatch.-> CAS
  CAS --> RDY[READY - restaurant marks food up]
  RDY --> PU[PICKED_UP - courier at store]
  CAS -->|courier abandons| RD[RE-DISPATCH]
  RD --> CAS
  PU --> DLV[DELIVERED - courier confirms, payment captured]
  PU -->|courier offline / abandon| EX[EXCEPTION - support flow]
  A -->|no courier found in T| C2[CANCELLED - refund + apology credit]
```

Live tracking reuses the machinery from [Design Uber](/courses/system-design/search-and-discovery/design-uber/) and [Design a Proximity Service](/courses/system-design/search-and-discovery/design-a-proximity-service/): couriers write to the geo index; the tracking fan-out service subscribes each customer's connection to *their* courier only — a 1:1 fan-out (unlike Uber's map of many cars), so the cost is connection count (~500 K), not fan-out amplification. Locations are smoothed/map-matched before display.

## Deep Dives & Bottlenecks

### Dispatch: immediate-greedy vs windowed batching

Greedy ("nearest idle courier the moment an order is accepted") is simple and fast but globally poor: it burns your only nearby courier on order A when order B, arriving 20 s later next door, needed them more.

Production systems (DoorDash's DeepRed, Swiggy's assignment engine) run **windowed batch optimization**: accumulate orders and available couriers for a short window (~10–30 s), then solve a bipartite assignment (Hungarian algorithm / min-cost flow) with edge costs combining travel time to restaurant, predicted food-ready time, courier's current load, and delivery deadline. The window adds bounded latency but lifts marketplace-wide efficiency; solve per city-region cell to keep the matrix small.

**Food-ready-time prediction is the real objective.** The cost function targets `courier_arrival ≈ food_ready`: arrive early and the courier idles unpaid (supply waste); arrive late and food sits cooling (the cold-food problem). Prep time is predicted per restaurant × basket size × current kitchen load, continuously corrected by the restaurant's "ready" signals. This enables **speculative dispatch** — assigning a courier *before* the kitchen finishes, sized to the prediction confidence.

> **Deep dive:** Batching two orders on one courier is the same math with a constraint: allowed only when the detour keeps both deliveries inside their promise windows and the second pickup doesn't cool the first bag. Batching rate is a *lever* — raise it when courier supply is tight (accept slightly worse delivery times to serve everyone), lower it when supply is flush.

### The three-party FSM under partial failure

Each edge has a timeout and a compensation — enumerate the ugly ones:

| Failure | Detection | Compensation |
|---|---|---|
| Restaurant never accepts | Accept-timeout (2–5 min) | Auto-cancel, void payment auth, notify customer with alternatives |
| Restaurant accepts, no courier found | Dispatch retries exhausted / supply score low | Cancel + refund + credit; **pay the restaurant** for cooked food — a real P&L line |
| Courier accepts, never picks up | Geofence + inactivity timer | Re-dispatch; strike on courier; prep already done so speed matters |
| Courier offline after pickup | Location heartbeat lost > N min | Customer sees last-known + "looking into it"; support workflow; refund/redelivery if truly lost |
| Customer payment capture fails at delivery | Capture error post-`DELIVERED` | Deliver anyway (food is theirs), dunning/retry async — never hold food hostage |

Concurrency guard: transitions are conditional writes (`UPDATE orders SET status='PICKED_UP' WHERE id=? AND status='READY'`) so a late-arriving "courier abandoned" event can't overwrite `DELIVERED`. Out-of-order events from three flaky mobile networks make this non-optional — this is the [saga pattern](/courses/system-design-patterns/consensus-and-coordination/saga-pattern/) with human participants.

> **Pitfall:** Trusting event arrival order across three mobile networks. A courier's `pickup` event can reach the server *after* the restaurant's tablet reports a later state, and naive last-write-wins corrupts the FSM. Validate every transition against the allowed-edge table and reject (or park for reconciliation) anything else — the `order_events.seq` log is what makes disputes debuggable.

### Restaurant availability and menu sync

Menus change rarely (cache hard, invalidate on edit) but *availability* changes minute-to-minute: closed early, item 86'd, kitchen slammed. Keep the volatile overlay separate and cheap to update; auto-pause a restaurant when accept-rate or prep-time SLAs degrade (an unresponsive tablet is a de facto closure). The honest move under kitchen overload is **throttling at browse time** — show 55-min ETA or "temporarily unavailable" — rather than accepting orders you'll cancel; accepted-then-cancelled is the single worst-rated customer experience.

### Meal-time thundering herd

The dinner spike is predictable (schedule-based pre-scaling beats reactive autoscaling — see [thundering herd](/courses/system-design-patterns/caching-and-cdn/thundering-herd-and-cache-stampede/)), but a viral promo on one restaurant is not: menu reads hit cache, so the pressure point is *order intake per kitchen*. Enforce per-restaurant admission control (orders/min ≈ kitchen capacity) at the order service — backpressure expressed as longer quoted ETAs upstream in browse.

### ETA composition

The customer-facing ETA is a **sum of stage estimates, re-composed at every transition**:

```
ETA = now → accept  +  prep_remaining  +  courier → restaurant
      +  handoff  +  restaurant → customer (routing + historical)
```

Before acceptance it's mostly priors (wide interval); after pickup it's mostly live routing (tight). Quote conservatively pre-order (under-promise: shown ETA ≈ p70–p80, not p50) and update honestly in-app. Lateness vs the *promised* ETA — not absolute duration — drives refunds and churn, so the promise itself is a tunable business parameter.

### Marketplace balance

Three-sided supply-demand: when courier supply is short in a cell, the levers are courier surge bonuses (incentive to reposition — the supply-side mirror of Uber's rider surge), higher delivery fees (demand damping), wider batching, and longer quoted ETAs. A **supply-health score per H3 cell** (idle couriers vs forecast orders, ~10-min horizon) drives all four automatically; forecast is learnable because meal peaks repeat daily.

## Trade-offs

| Decision | Option A | Option B | Call |
|---|---|---|---|
| Dispatch | Greedy immediate: ~0 s added latency, locally optimal | Windowed batch optimization: +10–30 s, globally efficient | Batch windows, sized down when supply is flush |
| Courier assignment timing | After food ready: no wasted trips, food idles | Speculative on prep prediction: cold-food fix, risks wasted dispatch on cancel | Speculative, confidence-weighted |
| Kitchen overload | Accept everything, cancel later: max top-line, worst UX | Throttle honestly with long ETAs: fewer orders, kept promises | Throttle — cancellations churn customers |
| Tracking transport | Polling every 5 s: simple, 500K × QPS waste | WebSocket/SSE push: connection state to manage | Push, with polling fallback on flaky networks |
| Order/courier state store | Single relational DB: easy joins, peak-write ceiling | Orders relational + courier state in-memory geo | Split — 75K/s location writes must never touch the order DB |
| Group order / split payment | Single payer, settle socially: trivial | N payment auths, order proceeds only when all authorize | N auths with a collect-then-place barrier; any decline pauses before the kitchen starts |

## Interview Follow-up Questions

**"The courier app goes offline right after pickup — what does the customer see, and what does dispatch do?"**
The customer keeps last-known location with an honest "location temporarily unavailable" state — never a frozen dot pretending to be live. Dispatch runs a heartbeat timer: after ~3–5 min it pings the courier out-of-band (SMS/call), then opens an exception workflow. Crucially the food is already gone, so re-dispatch doesn't help — this ends in delivery-confirmation-by-customer, refund, or redelivery, which is why `PICKED_UP` is the FSM's point of no return.

**"How do you decide a courier should carry two orders at once, and when does it hurt?"**
Batch when the assignment solver finds a pairing whose combined route keeps both orders inside promise windows — typically same restaurant or same-direction drops. It hurts when the second pickup delays the first delivery beyond its promise (cold food) or when prediction error compounds across two kitchens; that's why batching is gated on prep-time confidence and used aggressively only when courier supply is tight.

**"Where does the ETA number come from at each stage?"**
It's a composed sum re-estimated at every transition: priors on accept-time and prep before acceptance; the restaurant's own estimate plus a per-restaurant load model during prep; live routing after pickup. Each transition collapses one uncertain term into an observed value, so the interval tightens over the order's life — and the pre-order quote is deliberately conservative because lateness against the promise, not raw speed, is what customers punish.

**"Restaurant accepted and cooked, but no courier exists within range — walk the money and the states."**
Order hits dispatch-exhausted after retries and widening radius: FSM → `CANCELLED`, customer auto-refunded plus an apology credit, restaurant compensated for the cooked food (the platform eats it as a marketplace-liquidity cost), and the cell's supply-health score drops — triggering courier surge bonuses so the next order doesn't repeat it. Preventing it upstream is better: browse should already show degraded ETAs or pause the zone when supply-health is red.

**"How does the customer's tracking screen scale to 500K concurrent orders?"**
Per-order 1:1 fan-out through a connection-gateway tier: customers hold WebSocket/SSE connections sharded across gateways; the tracking service consumes courier-location and status streams and routes each update to the one gateway holding that order's connection (a `order_id → gateway` registry). ~125 K msgs/s across dozens of gateways is comfortable; the design mirrors the fan-out tier in [Design a Notification System](/courses/system-design/messaging-and-realtime/design-a-notification-system/).

**"Two devices submit the same cart twice at dinner peak — how is exactly-one order guaranteed?"**
Client-generated idempotency key stored with a unique constraint on the order row: the second insert hits the constraint and returns the first order's id, and the same key flows to payment authorization so retries can't double-auth. Everything downstream (dispatch, notifications) is keyed by order id and conditional on FSM state, so replayed events are no-ops — see [Idempotency](/courses/system-design-patterns/consensus-and-coordination/idempotency/).

**"Why not compute dispatch assignments in the order service synchronously?"**
Assignment is a cross-order optimization — the best courier for this order depends on orders that haven't arrived yet — so it needs its own windowed, region-scoped solver consuming events, not a per-request code path. It also isolates failure: the order is durably `ACCEPTED` even if dispatch is degraded, and dispatch can be re-run, re-tuned, or shadowed with a new model without touching the transaction path.

**"How do group orders with split payment change the design?"**
The cart becomes multi-actor with a barrier: participants add items and each authorizes their share; the order is placed only when all auths succeed (or a timeout drops non-payers' items). The FSM gains a `COLLECTING` pre-state, and any single decline must pause *before* the kitchen starts — otherwise you're cooking food nobody has fully paid for. Settlement stays one capture per participant to keep refunds per-person clean.

## Resources

- [Next-Generation Optimization for Dasher Dispatch at DoorDash](https://careersatdoordash.com/blog/next-generation-optimization-for-dasher-dispatch-at-doordash/) — the DeepRed writeup: windowed assignment, food-ready prediction, and why greedy loses; the closest thing to this chapter's answer key.
- [The Swiggy Delivery Challenge (Part One)](https://bytes.swiggy.com/the-swiggy-delivery-challenge-part-one-6a2abb4f82f6) — India-scale assignment: meal-peak shapes, courier positioning, and batching trade-offs from Swiggy's engineering blog.
- [Managing Supply and Demand Balance Through Machine Learning — DoorDash](https://careersatdoordash.com/blog/managing-supply-and-demand-balance-through-machine-learning/) — the marketplace-balance deep dive: forecasting cell-level supply health and pricing the gap.
- [H3: Uber's Hexagonal Hierarchical Spatial Index](https://www.uber.com/blog/h3/) — the geo-indexing substrate for courier lookup and per-cell supply scoring used throughout this design.
- [DeepETA: How Uber Predicts Arrival Times Using Deep Learning](https://www.uber.com/blog/deepeta-how-uber-predicts-arrival-times/) — production ETA modeling; food delivery adds the prep-time term on top of exactly this.
- [Saga pattern — microservices.io](https://microservices.io/patterns/data/saga.html) — the formal frame for the three-party FSM's compensations and timeouts.
