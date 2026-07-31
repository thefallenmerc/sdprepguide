---
title: "Design Ticketmaster"
description: "Ticket sales under extreme contention: seat holds with TTLs vs optimistic checkout, virtual waiting rooms, and the exactly-one-seat-sold invariant."
order: 1
status: complete
chapterType: problem
difficulty: intermediate
tags: [concurrency, locking, waiting-room, inventory, idempotency]
companies: [Ticketmaster, BookMyShow, Amazon, Stripe, Flipkart]
---

## Problem Statement

Sell exactly 50,000 seats to exactly 50,000 people when 10 million fans arrive in the same second. Every seat is unique inventory: seat 14C sold twice is a refund, a support ticket, and a headline. The system is a commerce flow wrapped around two hard distributed-systems problems: **contention control** (who gets seat 14C when 400 people click it) and **admission control** (how do you keep 10M arrivals from melting the database that owns the answer).

The interviewer is probing whether you can (1) pick a serialization point for inventory and defend it, (2) design the hold → pay → confirm lifecycle so crashes and timeouts never double-sell, and (3) shape a spiky load into a flat one with a waiting room instead of buying 100× hardware.

## Functional Requirements

- Browse events and interactive seat maps; see near-real-time availability.
- Hold selected seats for a bounded window (e.g. 8 minutes) while checking out.
- Purchase held seats with an external payment provider; receive tickets.
- Holds expire automatically and seats return to the pool; users can release early.
- Out of scope (say so): secondary/resale market, dynamic seat recommendations, waitlists — name them as extensions.

## Non-Functional Requirements

- **Consistency over availability for inventory writes**: a seat is sold at most once, ever, even across crashes. CP behavior on the seat table is acceptable and expected.
- **Survive 100× spikes**: on-sale traffic is not "high load", it is a step function. Browsing must stay up even when buying is queued.
- Seat-map reads may be seconds stale; the hold is the authoritative check.
- Purchase p99 < 2 s excluding payment-provider latency; hold acquisition p99 < 500 ms *for admitted users*.
- Fairness and bot resistance at admission.

## Capacity Estimation

Model a Taylor-Swift-scale on-sale rather than a daily average — averages are useless here.

**Demand at T+0:**

- 10M fans, 80% arrive in the first 60 s → 8M arrivals / 60 s ≈ **133K arrivals/sec** hitting the front door.
- Each browsing user polls the seat map every ~3 s → if all were admitted: 8M / 3 ≈ **2.7M seat-map reads/sec**. This is why the map must be served from cache/CDN, never the inventory DB.

**Supply-side math (what the DB can actually do):**

- 50K seats, average order = 2 seats → ~25K successful orders total.
- A single-row conditional update (hold) with commit costs ~2–5 ms of lock+fsync on a hot partition → a well-tuned Postgres primary sustains ~3–5K such writes/sec; budget **2K holds/sec** with headroom.
- Admitted users generate ~2 hold attempts + ~5 map reads each → **admission rate ≈ 1,000 users/sec** keeps the write path under 2K holds/sec.
- At 1K admits/sec with ~50% purchase conversion, 25K orders complete in ≈ 25K / 500 ≈ **50 s of effective selling** — the event sells out in minutes while the DB never sees the 133K/s wave. That gap (133K arriving vs 1K admitted) *is* the waiting room's job.

**Storage:** 50K seats × ~200 B/row = **10 MB** per event; 10K events ≈ 100 MB. Inventory is tiny — the problem is contention, not volume. Orders: 25K × 1 KB = 25 MB/event. Waiting-room queue state: 10M tokens × 100 B = **1 GB** in Redis — fine.

## API Design

```http
GET  /events/{eventId}/seatmap            # CDN/cache-served, versioned, staleness OK
POST /events/{eventId}/holds              # body: {seatIds[], holdToken?}  → 201 {holdId, expiresAt}
POST /holds/{holdId}/purchase             # header: Idempotency-Key → 202 {orderId, status}
DELETE /holds/{holdId}                    # early release
GET  /orders/{orderId}                    # poll purchase status
POST /waiting-room/{eventId}/join         # → {queueToken, position?}
GET  /waiting-room/{eventId}/status       # poll (or SSE/WebSocket push) → {admitted, accessToken}
```

- `POST /holds` requires a valid waiting-room `accessToken` during on-sales; it is the single authoritative availability check.
- `POST /holds/{holdId}/purchase` carries a client [idempotency key](/courses/system-design-patterns/consensus-and-coordination/idempotency/) so a timed-out purchase can be retried without double-charging.
- Seat-map responses carry a `version`; the client shows optimistic UI and handles `409 SEAT_TAKEN` on hold.

## Data Model

Relational, because inventory needs row-level constraints and single-statement conditional updates:

```sql
CREATE TABLE seats (
  seat_id      BIGINT PRIMARY KEY,
  event_id     BIGINT NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('available','held','sold')),
  hold_id      UUID,          -- owner of the current hold (also the fencing token)
  hold_expires TIMESTAMPTZ,
  version      BIGINT NOT NULL DEFAULT 0
);
CREATE INDEX ON seats (event_id, status);

CREATE TABLE holds  (hold_id UUID PK, user_id, seat_ids, state, expires_at);
CREATE TABLE orders (order_id UUID PK, hold_id, user_id, amount, state,
                     idempotency_key UNIQUE, payment_intent_id);
```

Status transitions: `available → held` (conditional update), `held → sold` (confirm), `held → available` (TTL expiry or release). `sold` is terminal — there is deliberately no edge out of it except an offline refund workflow. General-admission sections use a quantity counter row instead of per-seat rows (see Trade-offs).

## High-Level Design

```mermaid
flowchart LR
  U[10M fans] --> WR[Virtual waiting room<br/>Redis queue + admit rate]
  WR -->|~1K users/sec + accessToken| GW[API gateway]
  U -->|seat-map reads| CDN[CDN / seat-map cache<br/>2–5 s staleness]
  GW --> SS[Seat service]
  SS --> DB[(Inventory DB<br/>Postgres, partitioned by event)]
  GW --> OS[Order service]
  OS --> PSP[Payment provider]
  SS -->|expiry sweeper| DB
  DB -->|CDC / invalidation| CDN
```

The **hold** is the single serialization point — one conditional statement:

```sql
UPDATE seats SET status='held', hold_id=$hold, hold_expires=now()+'8 min'
WHERE seat_id = ANY($seats) AND event_id=$e
  AND (status='available' OR (status='held' AND hold_expires < now()));
-- if rowcount < len($seats): roll back, return 409 with the losing seats
```

The full lifecycle, including the two failure paths interviewers always ask about:

```mermaid
sequenceDiagram
  participant C as Client
  participant S as Seat service
  participant O as Order service
  participant P as Payment provider
  C->>S: POST /holds (seats)
  S->>S: conditional UPDATE available→held (TTL 8m)
  S-->>C: 201 holdId, expiresAt
  C->>O: POST purchase (Idempotency-Key)
  O->>S: validate + extend hold (grace window)
  O->>P: authorize card
  alt payment succeeds in time
    P-->>O: authorized
    O->>S: confirm(holdId) — held→sold iff hold_id matches
    O->>P: capture
    O-->>C: order confirmed
  else hold expired before confirm
    O->>P: void authorization
    O-->>C: 409 hold expired, seats released
  else client/PSP timeout
    C->>O: retry with same Idempotency-Key
    O-->>C: replayed original outcome (no second charge)
  end
```

A background **sweeper** flips expired holds back to `available` (the conditional update also lazily reclaims them, so the sweeper is best-effort). The waiting room issues signed queue tokens, holds users in a Redis-backed queue, and admits at a controlled rate driven by live DB health signals.

## Deep Dives & Bottlenecks

### Seat holds: pessimistic-with-TTL vs optimistic version check

| Dimension | Pessimistic hold + TTL | Optimistic (version check at pay time) |
|---|---|---|
| User experience | Seat is *yours* during checkout | Seat can vanish at payment — rage-inducing under contention |
| Inventory utilization | Seats sit idle up to TTL per abandoned cart | No idle inventory |
| Contention behavior | Contention resolved once, at hold | Contention re-fought at confirm; wasted payment auths |
| Failure handling | Needs TTL + sweeper + fencing | Simpler: one compare-and-swap `WHERE version=$v` |
| Best for | Assigned seating, on-sales (Ticketmaster) | Low-contention or fungible inventory (hotel room *types*, GA) |

For assigned seats under an on-sale spike, pessimistic-with-TTL wins: the fight happens once at hold time, before anyone types a card number. Optimistic wins when contention is rare and holding inventory idle is the bigger cost — that's the [hotel booking](/courses/system-design/commerce-and-transactions/design-a-hotel-booking-system/) regime. Note this "pessimistic" hold is still implemented as an atomic conditional update, not a long-held DB lock — never hold a row lock across user think-time. See [optimistic vs pessimistic locking](/courses/system-design-patterns/concurrency-patterns/optimistic-vs-pessimistic-locking/).

### The exactly-one-seat-sold invariant under crashes

The dangerous window: payment authorized, confirm not yet durable, and the TTL fires — the sweeper releases the seat, another user holds and buys it, then the first confirm arrives. Defenses, layered:

1. **Grace period**: order service *extends* the hold (e.g. +2 min) before calling the PSP, so expiry can't race a normally-slow authorization.
2. **Fencing on confirm**: confirm executes `UPDATE seats SET status='sold' WHERE seat_id=… AND status='held' AND hold_id=$myHold`. A stale confirm whose hold was reclaimed matches zero rows → void the payment auth, apologize. The `hold_id` acts as a [fencing token](/courses/system-design-patterns/consensus-and-coordination/distributed-locks-and-fencing-tokens/): a newer hold always beats a zombie process holding an old one.
3. **Idempotent confirm**: confirm keyed by order ID; re-running it after a crash is a no-op with the same outcome, so recovery is "just retry". Auth-then-capture ordering means a failed confirm costs a voided auth, never a charged customer without a seat.

> **Pitfall:** implementing holds as a Redis `SETNX` lock with the DB as a follower. If Redis and the DB disagree after a failover, you double-sell. Keep hold state *in the inventory row itself* — one system of record, one conditional update, no cross-store consistency problem.

### Virtual waiting room

Everything upstream of admission must be stateless and cheap: users `join`, get a signed queue token, and poll a status endpoint served from Redis/CDN. An **admission controller** releases `accessTokens` at a target rate (start at the computed 1K/s), adjusted live by DB p99 and hold error rate — effectively a token bucket with feedback, a cousin of load shedding in [graceful degradation](/courses/system-design-patterns/resilience-and-reliability/graceful-degradation-and-feature-flags/). Fairness choice: FIFO by join time rewards early arrival but also rewards bots that join at T−0 with 10K connections; a **randomized lottery over everyone present in the first window** is what large on-sales actually use, because it removes the incentive to hammer the join endpoint.

> **Deep dive:** admission rate is a control loop, not a constant. Signal on (a) inventory-DB write p99, (b) hold-conflict rate, (c) payment-provider error rate. If hold conflicts spike, admitted users are fighting over a dwindling map — slow admissions and push fresh availability, or you burn goodwill on users who queue 40 minutes to see an empty map.

### Bots

Layered, none sufficient alone: proof-of-work or CAPTCHA at queue join; one queue token per authenticated account + payment-method fingerprint; device/TLS fingerprinting and IP-reputation scoring feeding the lottery weight (suspected bots aren't blocked — they're deprioritized, which avoids an arms race signal); per-account purchase limits enforced as a DB constraint at confirm (the only unforgeable point).

### Seat-map staleness

Serving 2.7M reads/sec of truth is pointless — serve a cached map invalidated via CDC from the inventory DB (2–5 s staleness), render optimistic UI, and treat `409` on hold as the correction mechanism. During the last 5% of inventory, flip clients to "pick section, we assign best-available" to stop 100K users racing for 200 green dots.

## Trade-offs

| Decision | Chose | Over | Because |
|---|---|---|---|
| Hold strategy | Pessimistic + TTL | Optimistic CAS at pay | Contention resolved pre-payment; UX predictable under spikes |
| Inventory store | Relational rows | Eventually-consistent KV | Need atomic multi-row conditional updates + constraints |
| GA sections | Quantity counter (sharded if hot) | Per-seat rows | No identity per unit; counter decrement scales better |
| Admission | Lottery window | Pure FIFO | Removes bot incentive to flood the join instant |
| Seat map | Cached, seconds stale | Strongly consistent reads | Hold is the real check; truth-at-read buys nothing but load |
| Payment | Auth → confirm → capture | Capture immediately | A failed confirm becomes a void, not a refund |

> **Interview tip:** say the CAP position out loud early: "inventory writes are CP — I will queue or reject buyers before I ever risk double-selling; browsing is AP and stale." Interviewers reward the explicit asymmetry.

## Interview Follow-up Questions

**"Two users click seat 14C within 5 ms — trace both requests."** Both issue the conditional `UPDATE … WHERE status='available'`. The DB serializes them on the row lock: the first flips it to `held` (rowcount 1, gets the hold); the second's predicate no longer matches (rowcount 0) → transaction rolls back, `409 SEAT_TAKEN`. No application locking needed — the row is the lock.

**"A user's hold expires while their card is authorizing — who wins?"** The grace-period extension before the PSP call makes this rare. If it still happens, the sweeper reclaimed the seat: the fenced confirm (`WHERE hold_id=$mine`) matches zero rows, we void the auth and return the seat's new truth. The later holder wins; the earlier user is never charged (auth voided, not captured).

**"How does the waiting room set its admission rate?"** Derive the ceiling from the write path (holds/sec the DB sustains ÷ hold attempts per admitted user), then run it as a feedback loop on DB p99 and hold-conflict rate. Start conservative (~1K/s in our math), ramp while healthy, cut on the first saturation signal.

**"Your process crashes after payment auth but before confirm."** The idempotency record for the order exists with state `authorizing` and the `payment_intent_id`. On recovery (or client retry with the same key), reconcile: query the PSP for the auth outcome, then run the fenced idempotent confirm. Every step is retryable-or-compensatable (void the auth), so no state is unrecoverable.

**"Why not shard the seats table to get more write throughput?"** Partitioning by event already isolates on-sales; within one event, 50K seats spread across many rows, so there's no single hot row (unlike a GA counter). The bottleneck is aggregate commit throughput, which the waiting room caps by design — capacity math showed 2K holds/sec suffices to sell out in minutes. Sharding one event's seats would buy little and complicate multi-seat atomic holds.

**"How would you add dynamic pricing?"** Price on the *offer*, not the seat row: a pricing service versions price books; the hold response snapshots `{priceVersion, amount}` and confirm validates the snapshot hasn't expired. Never reprice a held seat — repricing inside an 8-minute hold is a lawsuit and a trust killer. Demand signals (queue length, sell-through rate) feed the next price version, applied only to not-yet-held inventory.

**"What if the payment provider is down mid-on-sale?"** Keep holds alive and degrade: extend TTLs, queue purchase intents in `pending_payment` state, and drain via retry with backoff when the PSP recovers — a mini [saga](/courses/system-design-patterns/consensus-and-coordination/saga-pattern/) with the void/release compensation. Optionally fail over to a second PSP for new authorizations. Crucially, admission slows but holds are honored — never release seats because *your* payment path is sick.

**"How do you test the double-sell invariant?"** Property-based load test: replay N concurrent buyers against one event, assert `SELECT seat_id FROM seats WHERE status='sold'` has no duplicates and equals confirmed orders, while a chaos layer kills the order service mid-confirm and fires TTLs early. This invariant is cheap to assert continuously in prod, too (a reconciliation query).

## Resources

- [Hello Interview: Design Ticketmaster](https://www.hellointerview.com/learn/system-design/problem-breakdowns/ticketmaster) — the best free walkthrough of this exact problem, with the hold-TTL flow spelled out at interview depth.
- [Martin Kleppmann: How to do distributed locking](https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html) — the fencing-token argument, which is exactly why confirm must check `hold_id`, not trust a lock.
- [Cloudflare: How Waiting Room works](https://blog.cloudflare.com/cloudflare-waiting-room/) — a production virtual waiting room's admission and state design, transferable almost verbatim.
- [AWS Virtual Waiting Room solution](https://aws.amazon.com/solutions/implementations/virtual-waiting-room-on-aws/) — reference architecture with concrete quotas and queue mechanics worth stealing numbers from.
- [Stripe: Designing robust and predictable APIs with idempotency](https://stripe.com/blog/idempotency) — the canonical treatment of the idempotency key your purchase endpoint depends on.
- [Redis: Distributed locks pattern](https://redis.io/docs/latest/develop/use/patterns/distributed-locks/) — read it to understand Redlock, then be able to argue why inventory state belongs in the DB row instead.
