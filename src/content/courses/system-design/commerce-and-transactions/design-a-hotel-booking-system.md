---
title: "Design a Hotel Booking System"
description: "Booking.com-style reservations: date-range inventory on room types, search-availability joins, holds, controlled overbooking, and channel sync."
order: 5
status: complete
chapterType: problem
difficulty: intermediate
tags: [booking, inventory, date-ranges, concurrency, caching]
companies: [Booking.com, Airbnb, MakeMyTrip, Expedia, Agoda]
---

## Problem Statement

Design a Booking.com-style system: search hotels by location and dates, view room availability and prices, and book a room for a date range — with no accidental double-bookings.

This is [Ticketmaster](/courses/system-design/commerce-and-transactions/design-ticketmaster/)'s cousin with a crucial twist: Ticketmaster sells *individual named seats* for *one instant in time*, so contention concentrates on single rows during an on-sale. Hotels sell *room types* — "a Deluxe King, any of the 30 identical ones" — across a *date range*, so the unit of inventory is `(room_type, date)` counters and a booking must atomically claim a contiguous run of them. That reshapes the data model, the transaction, and where contention lives. A second signature theme: hotels deliberately oversell as business policy, so the system must distinguish *controlled* overbooking from *accidental* double-booking.

## Functional Requirements

- **Search**: by city/geo + check-in + check-out + guest count; returns hotels with an available room type and total price for the stay.
- **Availability & rates**: per hotel, per room type, per night; rate plans (refundable vs non-refundable, member rates) with a pricing calendar.
- **Book**: two-phase UX — quote/hold, then confirm with payment (delegate money movement to [Design a Payment System](/courses/system-design/commerce-and-transactions/design-a-payment-system/)).
- **Cancel / modify**: policy windows (free until D-2, etc.); modification = cancel + rebook under the hood, named as an extension.
- **Channel sync**: hotels also sell through their own front desks and other OTAs via channel managers — external inventory changes flow in.

Out of scope: reviews, loyalty programs, flight/package bundling, payouts to hotels.

## Non-Functional Requirements

- **No double-booking beyond policy**: the confirm path is strongly consistent — serializable claim of every night in the range, all-or-nothing.
- **Search may lie slightly**: availability shown in search can be seconds-to-minutes stale; the booking transaction is the backstop that makes staleness safe.
- **Read/write asymmetry**: look-to-book ≈ 500:1 — scale the search plane independently of the booking plane.
- **Latency**: search p99 < 500 ms including availability; booking confirm < 2 s.
- **Durability & audit**: a confirmed booking is never lost; every inventory mutation is attributable (guest booking, hotelier close-out, channel update).

## Capacity Estimation

Assume 1 M properties, average 5 room types each, 365-day booking horizon.

**Inventory matrix**

```
Rows   = 1M hotels × 5 room types × 365 days ≈ 1.8B (room_type, date) rows
Row    ≈ 64 B (ids, total, booked, price)    → ~120 GB total
```

120 GB is the punchline: the *entire world's* nightly inventory fits on a handful of shards, or even one beefy Postgres primary with replicas. This problem is contention-and-correctness bound, not volume bound.

**Traffic**

```
Bookings = 1M/day ≈ 12/s average; evening peak ~5× → 60/s
Searches = 500 × bookings = 500M/day ≈ 6K/s average → 30K/s peak
Each search touches ~50 candidate hotels × ~7 nights = ~350 availability
lookups → 30K/s × 350 = ~10M availability checks/s if done naively against
the DB — which is why a precomputed availability index/cache is mandatory.
```

**Booking write cost**

```
7-night stay = 7 conditional counter updates + 1 booking row + 1 payment auth
60 bookings/s × ~9 statements ≈ 540 writes/s — trivial for the DB;
the risk is lock contention on popular (room_type, date) rows, not throughput.
```

## API Design

```
GET  /search?city=&checkin=&checkout=&guests=      → hotels + fromPrice (index-served)
GET  /hotels/{id}/availability?checkin=&checkout=  → per room type: nightly availability + rate plans (fresher read)
POST /holds     {roomTypeId, checkin, checkout, ratePlanId}
                → { holdId, quotedPrice, expiresAt }        # TTL ~10 min
POST /bookings  {holdId, guestInfo, paymentToken}           # Idempotency-Key header REQUIRED
                → { bookingId, status: CONFIRMED }
POST /bookings/{id}/cancel                                  → refund per policy
```

The hold is a *soft* reservation: it decrements availability so two guests aren't both promised the last room, and its TTL guarantees abandoned checkouts self-heal. Confirm converts hold → booking atomically; the quoted price is honored for the hold's lifetime.

> **Interview tip:** Say why dates are *half-open*: a stay `[checkin, checkout)` consumes the nights of check-in through checkout−1. A guest leaving on the 10th and one arriving on the 10th share no night — get this wrong and every adjacent pair of bookings falsely conflicts.

## Data Model

The central modeling debate — know both sides:

| Model | Shape | Availability check | Claim | Weakness |
|---|---|---|---|---|
| **Counter per (room_type, date)** | `avail(room_type_id, date, total, booked)` | Read N rows, all `booked < total` | Transactionally increment N rows with predicate | Coarse: can't tell *which* physical room; N-row lock footprint |
| **Booking rows + overlap check** | One row per booking with `[checkin, checkout)` range | Query overlapping bookings, compare count vs capacity | Insert guarded by exclusion constraint / serializable check | Check cost grows with booking density; harder to cache |

Counters win for OTA-scale systems: O(nights) reads, natural fit for a cache, and overbooking policy is one line (`booked < total + oversell_allowance`). Postgres fans should still name `EXCLUDE USING gist (room_id WITH =, stay WITH &&)` — exclusion constraints on ranges are the elegant per-physical-room variant used when you *do* assign specific rooms (small chains, homestays like Airbnb where each listing is capacity 1).

```sql
avail(room_type_id, date, total_rooms, booked_count, oversell_allowance)
  PK (room_type_id, date)                       -- shard by hotel_id
rate(room_type_id, rate_plan_id, date, price_cents, currency, cancellation_policy)
booking(id, hotel_id, room_type_id, guest_id, checkin, checkout,
        status, total_cents, idempotency_key UNIQUE, created_at)
hold(id, room_type_id, checkin, checkout, expires_at, status)
```

Shard everything by `hotel_id`: a booking touches exactly one hotel, so the multi-night claim stays a **single-shard local transaction** — no distributed transaction needed. Search is served by a separate denormalized geo index (hotel location, amenities, min-price, availability bitmap per room type).

## High-Level Design

Two planes joined by events — an authoritative booking plane and a disposable, rebuildable search plane:

```mermaid
flowchart LR
  U[Client] --> GW[API Gateway]
  GW --> S[Search Service]
  GW --> B[Booking Service]
  S --> GEO[(Geo + availability index)]
  S --> AC[(Availability cache - bitmaps)]
  B --> BDB[(Booking DB - sharded by hotel)]
  B -- outbox events --> K[[Event Bus]]
  K --> AC
  K --> GEO
  K --> N[Notifications]
  CM[Channel Managers - hotel PMS, other OTAs] --> CS[Channel Sync Service]
  CS --> B
  P[Payment Service] --- B
```

**Search path.** Geo query (geohash/S2 cells) narrows to candidate hotels; the availability join runs against a cache of per-`(room_type)` **bitmaps** — 365 bits ≈ 46 B per room type covering a year, so all 5 M room types fit in ~250 MB of RAM replicated on every search node. "Available for `[d1, d2)`" = AND a 7-bit window — nanoseconds. The cache is updated by booking events and rebuilt from the DB on drift.

**Booking path** with holds:

```mermaid
sequenceDiagram
  participant G as Guest
  participant B as Booking Service
  participant D as Booking DB
  participant P as Payment
  participant K as Event Bus
  G->>B: POST /holds (7 nights)
  B->>D: TX: UPDATE 7 avail rows SET booked=booked+1<br/>WHERE booked < total + oversell_allowance
  alt any row fails predicate
    D-->>B: 0 rows — rollback ALL
    B-->>G: 409 sold out (search was stale)
  else all 7 succeed
    D-->>B: commit; hold row (expires 10m)
    B-->>G: holdId + quoted price
    G->>B: POST /bookings (holdId, Idempotency-Key)
    B->>P: authorize(amount, same key)
    P-->>B: authId
    B->>D: TX: hold → booking CONFIRMED
    B->>K: BookingConfirmed event → cache/index update
    B-->>G: bookingId
  end
```

The all-or-nothing multi-night claim is one ACID transaction on one shard — this is why partial failure ("got Tuesday but not Wednesday") is *impossible by construction*, a sentence worth saying verbatim. Expired holds are released by a sweeper incrementing availability back and emitting events.

## Deep Dives & Bottlenecks

### Availability cache invalidation

The search plane's staleness budget is a product decision made explicit. Three refresh mechanisms layered:

1. **Event-driven**: `BookingConfirmed`/`Cancelled`/`ChannelUpdate` events update bitmaps within ~1 s — the workhorse.
2. **Anti-entropy**: periodic diff of bitmap vs DB counters per hotel (cheap: 120 GB scanned incrementally) repairs lost events.
3. **Booking-time backstop**: the conditional `UPDATE ... WHERE booked < total` predicate rejects stale wins, so cache lies cost a 409, never a double-booking.

Measure the lie rate: `search_said_available → hold returned 409` as a ratio. Under ~0.5% nobody notices; a spike means event lag — see [cache invalidation and consistency](/courses/system-design-patterns/caching-and-cdn/cache-invalidation-and-consistency/).

> **Pitfall:** Invalidate-then-recompute on every event for a *hot* hotel (a city-wide conference) causes stampeding recomputes. Apply the delta to the bitmap directly (idempotent set/clear of bits) instead of invalidating — deltas are commutative here because the DB is the arbiter anyway.

### Overbooking as a strategy, not a bug

Hotels historically no-show at 5–15%, so selling 102 rooms of a 100-room block is rational revenue management. Model it as `oversell_allowance` per `(room_type, date)` set by a revenue system — the *same* conditional predicate enforces it, so "controlled oversell" and "no accidental double-book" are one mechanism with two parameters. On walk-night collisions, an ops workflow "walks" the guest (comped upgrade or partner hotel). Contrast with Ticketmaster: you cannot oversell seat 14C, which is exactly why its model is per-seat rows and this one is counters.

### Idempotent booking vs double-charge

The double-submit on flaky hotel Wi-Fi is the canonical incident. Defenses in depth: `idempotency_key UNIQUE` on the booking row (second insert returns the first booking); the *same* key forwarded to payment authorization so a retried confirm cannot re-auth; and a reconciliation job sweeping `auth exists but no CONFIRMED booking` (void the auth) and the inverse (alert). The hold's fixed quoted price means retries can't straddle a price change.

> **Deep dive:** Rate plans multiply inventory *logically*, not physically: refundable and non-refundable rates for the same Deluxe King draw from one `avail` counter but different `rate` rows. Revenue systems close cheap rate plans on high-demand dates while rooms remain sellable at higher rates — so "sold out" in search may mean "sold out at the rate you filtered for," a distinction the availability API must expose.

### Cancellation and modification

Cancellation reverses the claim: transaction sets `CANCELLED`, decrements the nights' `booked` counters, triggers refund per rate-plan policy — then events restore search availability (this is how last-room availability *reappears*, and why event lag here is lost revenue). Modification is cancel + rebook executed as one saga with the new claim attempted **before** the old release when possible, so the guest never ends up with zero rooms; if the new range is unavailable, the original booking is untouched.

### Date boundaries and timezones

Nights are keyed by the **hotel's local calendar date**, never UTC. A Tokyo hotel's "March 3" starts 9 hours before UTC's; storing UTC timestamps and truncating to dates silently shifts inventory by a day for half the world. Rules: store `DATE` (not timestamp) for stay ranges; compute "can still cancel free until 18:00 day-before-arrival" in the property's IANA timezone; beware DST — a "day" in the pricing calendar is a calendar day, not 24 h. Also enforce `checkout > checkin` and a max stay length (30 nights) to bound lock footprints.

### Channel manager sync

Hotels' own PMSs and other OTAs mutate the same physical rooms. Inbound updates (often batchy XML/webhooks) set `total_rooms` or close out dates; outbound, your bookings push to the channel manager. This is **eventual consistency with a partner you don't control**: sequence-number updates per `(room_type, date)` to reject out-of-order applies, treat inbound "total < booked" as an overbook alert (walk workflow), and reconcile nightly. Design stance: your counters are authoritative for what *you* sold; the channel manager is authoritative for what *exists* — never let a sync silently cancel a confirmed guest.

## Trade-offs

| Decision | Option A | Option B | Call |
|---|---|---|---|
| Inventory model | Counters per (room_type, date): O(nights) ops, cache-friendly, coarse | Booking-row overlap (exclusion constraints): exact, per-room, heavier checks | Counters for OTA scale; overlap rows when rooms are individually distinguishable |
| Search freshness | Sync read-through to DB: fresh, couples planes, melts under 30K/s | Event-updated bitmap cache: ~1 s lag, independent scaling | Cache + booking-time backstop; measure the lie rate |
| Hold design | No holds — book directly: fewer states, races at payment | TTL holds: honest UX, sweeper complexity | Holds; a 10-min TTL matches payment-entry time |
| Locking style | Pessimistic `SELECT FOR UPDATE` on nights | Optimistic conditional update, retry on conflict | Conditional update — contention is rare per (room_type, date); see [optimistic vs pessimistic locking](/courses/system-design-patterns/concurrency-patterns/optimistic-vs-pessimistic-locking/) |
| Oversell | Never: simple, forfeits revenue, still walks guests on ops errors | Policy allowance: revenue-optimal, needs walk workflow | Allowance, set per property by revenue management |

## Interview Follow-up Questions

**"Two guests book the last room for overlapping but different ranges — trace both transactions."**
Guest A claims `[Mon, Thu)`, B claims `[Wed, Sat)`; they collide only on Wed. Both run conditional updates; whichever commits Wed's row first wins its whole range, the other's Wed predicate returns 0 rows and the *entire* transaction rolls back — B gets a 409 with alternatives, never a partial stay. Atomicity across the range is the invariant; who wins is arbitrary.

**"Search said available, booking says sold out — how often is acceptable, and how do you measure?"**
It's a tunable product metric, not a bug class: instrument `hold_409s / holds` and per-hotel event lag. Sub-0.5% globally is typical; a localized spike (one hot hotel during a conference) is expected and handled by suggesting alternatives at 409 time. Driving it to zero would require synchronous search reads against the booking DB — you'd pay 10M checks/s for freshness nobody can perceive.

**"How does a cancellation propagate to search, and how fast must it?"**
Cancel transaction → outbox event → bitmap delta, target < 1–2 s. Speed matters asymmetrically: slow *removal* of availability causes harmless 409s, but slow *restoration* hides a sellable room — pure revenue loss, worst on sold-out nights where that room is the only one. Anti-entropy sweeps catch dropped events.

**"Why can't this be Ticketmaster's design with each room-night as a 'seat'?"**
It can — 1.8 B seat rows — but it buys the wrong properties: guests don't pick physical room 412, so per-unit rows add row-count and lock breadth (7 specific rows vs 7 counters) with no UX gain, and make counter-style oversell policy awkward. Room *assignment* is a check-in-time concern owned by the hotel's PMS, not the booking system.

**"Hotel's channel manager reports 3 rooms sold externally, but you show 1 left — now what?"**
Apply the inbound update; `booked > total + allowance` flips the night into overbook-alert state: stop selling it immediately, and open the walk workflow for the excess guests (rebook/upgrade/partner placement, prioritized by loyalty tier and price). You cannot prevent this — the hotel double-sold on a channel you don't control — so the design goal is detection latency and a rehearsed remediation path, not prevention.

**"Where do you need serializability, and where is read-committed fine?"**
Only the claim/release of `avail` counters needs serializable *effect* — achieved by conditional single-statement updates (atomic read-modify-write) rather than an elevated isolation level, sidestepping [MVCC](/courses/system-design-patterns/storage-engines/transaction-isolation-and-mvcc/) write-skew. Everything else — search, browse, booking history, rate reads — is read-committed on replicas.

**"How would you handle a city-wide event (Diwali in Jaipur, F1 weekend) hammering one shard?"**
Hotel-sharding concentrates that city's hotels on few shards, but the *write* rate is still bounded by real rooms sold (~thousands/day) — the pressure is search reads, absorbed by the replicated bitmap cache, and hold churn, absorbed by rate-limiting holds per user. If a single mega-property is hot, its counters are still one-row-per-night — vertical headroom plus hold queueing covers it; this never reaches Ticketmaster-style seat-map contention.

## Resources

- [Avoiding Double Payments in a Distributed Payments System — Airbnb Engineering](https://medium.com/airbnb-engineering/avoiding-double-payments-in-a-distributed-payments-system-2981f6b070bb) — the idempotency-key architecture this chapter's confirm path assumes, from a booking marketplace that lived it.
- [Scaling Airbnb's Payment Platform — Airbnb Engineering](https://medium.com/airbnb-engineering/scaling-airbnbs-payment-platform-43ebfc99b324) — how the payment leg of a booking evolves from monolith call to orchestrated service.
- [PostgreSQL Range Types & Exclusion Constraints (official docs)](https://www.postgresql.org/docs/current/rangetypes.html) — the `EXCLUDE USING gist` pattern for overlap-free per-room bookings; know it even if you choose counters.
- [ByteByteGo: Hotel Reservation System](https://bytebytego.com/courses/system-design-interview/hotel-reservation-system) — Alex Xu's treatment of the same problem; good for comparing counter-based inventory notation.
- [Implementing Stripe-like Idempotency Keys in Postgres — brandur.org](https://brandur.org/idempotency-keys) — concrete schema and transaction pseudocode for the idempotent confirm endpoint.
- [Expedia Group Technology blog](https://medium.com/expedia-group-tech) — real OTA engineering: search, caching, and rate-shopping posts from a company running this exact domain.
