---
title: "Design Uber"
description: "Ride hailing end-to-end: write-heavy driver location ingest, in-memory H3 matching, offer cascades, trip state machines, surge, and degraded-mode dispatch."
order: 5
status: complete
chapterType: problem
difficulty: advanced
tags: [geospatial, matching, location-ingest, state-machine, dispatch]
companies: [Uber, Lyft, Ola, Grab, Bolt, Amazon]
---

## Problem Statement

Design a ride-hailing platform: a rider requests a trip, the system finds nearby drivers, offers them the job, and then shepherds the trip through its lifecycle — all while millions of driver phones stream GPS pings.

This prompt is really **three systems with opposite characteristics welded together**, and the interview is won by naming that early:

1. **Location ingestion** — brutally write-heavy, loss-tolerant, eventually consistent.
2. **Matching/dispatch** — a low-latency geo query plus a distributed *reservation* problem (one driver must not be given to two riders).
3. **Trip management** — low volume, transactional, must never lose or fork state.

Applying one architecture to all three is the classic failure mode. Each gets its own storage, consistency model, and failure story.

## Functional Requirements

- Rider requests a ride with pickup + destination; receives an upfront price and ETA quote before confirming.
- System finds nearby available drivers, offers the trip (drivers can accept/decline), and matches within seconds.
- Both apps show live state: driver approaching on the map, trip progress, ETA updates.
- Trip lifecycle is tracked end-to-end: matched → arriving → in progress → completed, with cancellation paths on both sides.
- Surge pricing adjusts quotes per area based on real-time supply/demand.
- Payments are triggered at trip completion but the payment rails themselves are out of scope — hand off to the [payment system chapter](/courses/system-design/commerce-and-transactions/design-a-payment-system/). Ratings, pooling (UberPool), and Eats are also out of scope.

## Non-Functional Requirements

- **Match latency:** rider sees "driver found" in < 15 s p95; the candidate-search step itself in < 1 s.
- **Ingest scale:** every online driver pings every ~4 s, sustained, globally — the system's headline write load.
- **Consistency split:** trip state is CP — never lost, never forked (a trip must not be simultaneously "cancelled" and "in progress"). Location data is AP — dropping 1 in 50 pings is invisible to users.
- **Regional isolation:** an outage in one city's dispatch must not take down other cities. City/region is the natural shard key for everything.
- **Both endpoints are flaky mobile clients** — every protocol must survive drivers in tunnels and riders on elevators.

## Capacity Estimation

Work top-down from trips and drivers:

- **25M trips/day** globally → 25M / 86,400 ≈ **~290 ride requests/sec average**, ~1.5–3K/s at global peak (Friday-night peaks are per-city, so regional sharding absorbs most of it).
- **3M drivers online at peak** (roughly 1M on-trip, 2M open). One ping per 4 s → 3M / 4 = **750K location writes/sec**. Riders on active trips also stream (~250K/s) → **~1M location writes/sec peak**. This — not matching — is the number that shapes the architecture.
- **Ingress bandwidth:** ping ≈ 100 B (driver_id, lat, lng, heading, speed, ts, accuracy) → 1M × 100 B = **~100 MB/s** — fine for a horizontally scaled gateway tier, fatal for any design that does one SQL write per ping.
- **Geo index memory:** only *open* drivers are searchable: 2M × ~50 B (driver_id, H3 cell, status, last_seen) ≈ **100 MB**. The entire live-driver index for the planet fits in one machine's RAM — it's sharded by city for isolation and blast radius, not for size.
- **Raw location retention:** 100 MB/s ≈ **8.6 TB/day** raw. Keep 24–48 h in Kafka for replay/debug, then downsample each trip's trace to a simplified polyline (Douglas-Peucker, ~5 KB/trip): 25M × 5 KB = **125 GB/day durable** — a 70× reduction.
- **Trip records:** 25M/day × ~2 KB = **50 GB/day**, ~18 TB/year — a sharded OLTP store handles this comfortably.

> **Interview tip:** Say "the write path is 1M pings/sec but the read path is only ~3K matches/sec" out loud. That asymmetry — ingest ≫ query — is the justification for an in-memory, rebuildable index fed by a firehose, and interviewers are listening for it.

## API Design

```
# Driver side
POST /v1/drivers/me/locations          # batched: [{lat,lng,heading,ts}, ...]
POST /v1/offers/{offer_id}/accept      # idempotent; 409 if offer expired/taken
POST /v1/offers/{offer_id}/decline
PUT  /v1/drivers/me/status             # {status: "online" | "offline"}

# Rider side
POST /v1/rides                         # {pickup, destination, product} → quote + ride_id
POST /v1/rides/{id}/confirm            # accept the quote, start matching
GET  /v1/rides/{id}                    # state-machine snapshot (poll fallback)
POST /v1/rides/{id}/cancel
```

Notes:

- Location updates are **batched** client-side (send 3–5 pings per HTTP/2 or gRPC call) — cuts connection overhead ~4× at the cost of a few seconds of staleness for off-trip drivers.
- Offers and live tracking flow over a **persistent bidirectional channel** (gRPC stream or WebSocket) held by a stateful gateway; `GET /rides/{id}` exists as the reconnect/poll fallback, not the primary path.
- Quote-then-confirm is two calls on purpose: the quote pins a price (surge included) with a short TTL, so the price the rider saw is the price charged.

## Data Model

Three stores with different jobs:

```sql
-- System of record: trips (sharded by city_id, then trip_id)
CREATE TABLE trips (
  trip_id      UUID PRIMARY KEY,
  city_id      INT NOT NULL,
  rider_id     BIGINT, driver_id BIGINT,
  state        TEXT NOT NULL,          -- FSM below
  version      INT NOT NULL,           -- optimistic CAS on every transition
  pickup       GEOGRAPHY, destination GEOGRAPHY,
  quoted_price NUMERIC, surge_multiplier REAL,
  created_at   TIMESTAMPTZ, updated_at TIMESTAMPTZ
);

CREATE TABLE trip_events (              -- append-only audit of every transition
  trip_id UUID, seq INT, from_state TEXT, to_state TEXT,
  actor TEXT, ts TIMESTAMPTZ,
  PRIMARY KEY (trip_id, seq)
);
```

- **Live driver index (in-memory, per-city):** `h3_cell(res 8, ~0.7 km²) → set of {driver_id, lat, lng, status, last_seen}` plus a reverse map `driver_id → cell` for O(1) moves. Deliberately **not durable** — it's rebuilt in seconds from the ping stream after a restart, because every driver re-announces within 4 s. Durability here would only buy you stale data.
- **Driver reservation:** `driver_id → {status: open | offered | on_trip, offer_id, lease_expiry}` with atomic compare-and-set — this tiny map is what makes matching correct (deep dive below).
- Why H3 over raw geohash: hex cells have uniform neighbor distance and clean k-ring expansion for "widen the search." The full geohash/quadtree/H3 comparison lives in the [proximity service chapter](/courses/system-design/search-and-discovery/design-a-proximity-service/) — reference it rather than re-deriving it in the interview.

## High-Level Design

```mermaid
flowchart LR
  D[Driver apps] -->|pings /4s| GW[Location gateway]
  GW --> K[(Kafka: locations)]
  K --> IDX[Live driver index\nH3 cells, in-memory,\nsharded by city]
  K --> HIST[(Trip trace store\ndownsampled polylines)]
  K --> SURGE[Surge service\nper-cell supply/demand]
  R[Rider app] -->|request ride| API[Ride API]
  API --> M[Matching service]
  M -->|k-ring query| IDX
  M -->|ETA rank| ETA[Routing/ETA service]
  M -->|offer via push| D
  M --> T[Trip service + FSM]
  T --> DB[(Trips DB, sharded by city)]
  T -->|on COMPLETED| PAY[Payment system]
  SURGE --> API
```

**The dispatch flow** — request to accepted offer:

```mermaid
sequenceDiagram
  participant R as Rider
  participant M as Matcher
  participant I as Driver index
  participant D1 as Driver A
  participant D2 as Driver B
  R->>M: confirm ride (quoted)
  M->>I: query pickup cell + k-ring(1..2)
  I-->>M: 40 candidates
  M->>M: rank by ETA (not distance), filter reserved
  M->>D1: offer (reserve A, 15s lease)
  D1-->>M: decline (or timeout)
  Note over M: release A's reservation
  M->>D2: offer (reserve B, 15s lease)
  D2-->>M: accept
  M->>M: CAS B: offered → on_trip
  M-->>R: matched — driver B, ETA 4 min
```

Key decisions to narrate:

- **Kafka between gateway and consumers** decouples the 1M/s firehose from every downstream: the index, trip traces, and surge all consume the same stream at their own pace. Backpressure drops the oldest pings first — correct for location data, where only the newest fix matters.
- **Ranking is by predicted ETA, not straight-line distance** — a driver 500 m away across a river is worse than one 2 km away on the same road. The matcher calls the routing service for the top ~10 candidates only (see the [Google Maps chapter](/courses/system-design/search-and-discovery/design-google-maps/) for how ETAs are computed).
- **Sequential offer cascade with short leases** rather than broadcasting to all candidates: slower in the worst case, but no thundering-accept race and no drivers learning to ignore spammy offers. Hybrid: offer to top-1, then top-3 in parallel after the first timeout.
- **Trip service is the single writer for trip state.** Matcher, driver app, and rider app all *request* transitions; only the trip service applies them, with CAS on `version`.

**Trip state machine** — the transactional core:

```mermaid
stateDiagram-v2
  [*] --> REQUESTED
  REQUESTED --> MATCHING: rider confirms quote
  MATCHING --> OFFERED: offer sent
  OFFERED --> MATCHING: decline / 15s timeout
  OFFERED --> EN_ROUTE: driver accepts
  EN_ROUTE --> ARRIVED: driver at pickup
  ARRIVED --> IN_PROGRESS: trip started
  IN_PROGRESS --> COMPLETED: driver ends trip
  COMPLETED --> [*]
  MATCHING --> CANCELLED: rider cancels / no drivers
  EN_ROUTE --> CANCELLED: either side cancels
  ARRIVED --> CANCELLED: rider no-show
```

Every transition is validated against the current state (an `accept` arriving after `CANCELLED` gets a 409, not a silent overwrite), applied with `UPDATE ... WHERE version = :v`, and appended to `trip_events`. Client retries carry an idempotency key so a double-tapped "end trip" completes once.

## Deep Dives & Bottlenecks

**Two riders, one driver — matching correctness.** The race: two matchers in the same city both rank driver 42 first. Fix: reservation with a lease. Offering is an atomic CAS `open → offered(offer_id, expiry=now+15s)` on the driver-status map; a second matcher's CAS fails and it moves to its next candidate. Accept is CAS `offered(offer_id) → on_trip` — checking the *offer_id* catches the stale-accept case where the lease expired and the driver was re-offered elsewhere. Leases (not locks) mean a crashed matcher can never strand a driver: expiry returns them to the pool automatically.

**Hot cells and airport queues.** An airport at midnight is a worst case twice over: hundreds of drivers in one H3 cell (candidate lists explode) and arrival order that drivers care about deeply. Nearest-driver matching at an airport is also perceived as unfair — a driver who waited 40 minutes loses to one who just dropped off at the terminal. The production answer is a **virtual FIFO queue**: drivers entering a geofenced airport zone join an explicit queue; dispatch pops from the head instead of querying the geo index. This converts a hot geo cell into an ordinary queue, restores fairness, and lets the app show drivers their queue position — which itself reduces churn and repositioning traffic.

**Dispatch fairness vs. ETA optimization.** Pure greedy nearest-ETA matching degrades the marketplace: the same well-positioned drivers get every job, and a rider requested 2 s earlier can steal the only nearby driver from a rider who then waits 15 minutes. Uber's dispatch (DISCO lineage) does **windowed batch matching**: buffer requests for a few seconds, then solve a small assignment problem (Hungarian-style bipartite matching) minimizing *total* wait across the batch, optionally weighted by driver idle time. Trade-off to state explicitly: a 2–5 s added latency for every rider buys a large reduction in worst-case wait and better driver earnings distribution.

**Surge pricing without oscillation.** The surge service consumes the same Kafka stream, maintaining per-cell (H3 res ~7) counters: open drivers vs. requests + open-app "intent" over a sliding window. Multiplier = smoothed function of demand/supply. Two stabilizers matter: **hysteresis/smoothing** (EMA over minutes, minimum dwell time at a level) so the multiplier doesn't flap and cause quote whiplash, and **quote pinning** — surge applies at quote time and is honored at confirm, so riders are never re-priced mid-flow. Surge is deliberately eventually consistent; a 30-second-stale multiplier is fine.

**Both-mobile consistency.** Driver's phone dies mid-trip: the trip service keeps the FSM in `IN_PROGRESS`; the rider's map shows the last known position with a growing staleness indicator. After a heartbeat timeout (~90 s) the system flags the trip for support/safety flow rather than auto-cancelling — the car is almost certainly still driving. When the phone reconnects, the app **resyncs from the server FSM, not local state**: server state always wins, and queued client events (e.g., an offline "arrived" tap) are replayed as proposed transitions that the FSM accepts or rejects. This is why the single-writer + versioned-CAS design exists.

**Degraded mode: the matcher is down.** Location ingest, live tracking, and in-progress trips must keep working when matching fails — architecture already separates them, say so. For matching itself: fail city-by-city (regional shards), let riders queue requests with honest "high demand" messaging rather than erroring, and keep a **degraded matcher** path: skip ETA ranking and batch optimization, do plain nearest-in-cell greedy assignment straight off the index. A worse match beats no match. The index itself rebuilds from the ping stream in seconds, so index-node failure is a non-event.

> **Pitfall:** Making the geo index durable (e.g., writing every ping to Redis-with-AOF or Cassandra) is the most common candidate mistake. It burns your write budget to persist data that is stale in 4 seconds and fully reconstructible from the stream. Durability belongs to trips, not locations.

> **Deep dive:** Uber's early dispatch stack (Ringpop) used a SWIM gossip ring to shard the driver index across nodes with consistent hashing — worth name-dropping when asked "how do you shard the in-memory index within a mega-city?"

## Trade-offs

| Decision | Option A | Option B | Call |
|---|---|---|---|
| Geo index | H3/S2 cells in memory — O(1) updates, k-ring search, rebuildable | PostGIS/Redis GEO — durable, rich queries, but per-ping writes at 1M/s | A. Moving objects at this write rate demand memory; durability adds cost for negative value |
| Offer strategy | Sequential cascade — clean, fair, worst case slow (N × 15 s) | Broadcast to N — fast, but accept races, offer spam, ignored notifications | Sequential with parallel fan-out escalation after first timeout |
| Matching policy | Greedy nearest-ETA per request — minimal latency | Windowed batch assignment — +2–5 s latency, better global wait times and fairness | Batch; the latency is invisible next to a 15 s offer timeout |
| Trip state | Single-writer FSM with CAS + event log — serialized, auditable | Multi-writer last-write-wins — simpler, forks state under concurrent cancel/accept | FSM; forked trip state is a money- and safety-level bug |
| Client channel | Persistent stream (gRPC/WebSocket) — instant offers, needs stateful gateways | Polling — stateless, but 4 s poll ≈ missed 15 s offer windows | Stream, with poll as reconnect fallback |
| Location transport | Batched pings every 4 s | Per-ping calls (1 s) — 4× connections and battery | Batch off-trip; tighter cadence only during active trips |

## Interview Follow-up Questions

**"How do you stop two concurrent requests from matching the same driver?"** Atomic reservation with a lease: offering a driver is a CAS on their status entry (`open → offered` with offer_id and 15 s expiry); the losing matcher's CAS fails and it cascades to the next candidate. Accept validates the offer_id, so a stale accept after lease expiry is rejected.

**"A driver's phone dies mid-trip — what does the rider see and what does the trip service do?"** The FSM stays `IN_PROGRESS`; the rider sees last-known position marked stale. After a heartbeat timeout the trip is escalated to a safety/support flow — never auto-cancelled, because the physical trip is likely continuing. On reconnect the driver app resyncs from server state and replays queued events through the FSM.

**"Why keep the geo index in memory and rebuildable rather than durable?"** The data has a 4-second half-life and full reconstruction takes one ping interval — every online driver re-reports within 4 s. Persisting 1M writes/s would dominate infrastructure cost to protect data that's worthless the moment it's written. Durability budget goes to trip state instead.

**"Your matcher assigns the nearest driver — why might that be the wrong objective?"** Greedy per-request matching optimizes one rider at the expense of the marketplace: it creates 15-minute worst cases next door to 1-minute matches and concentrates earnings on lucky drivers. Windowed batch assignment minimizes total/percentile wait and can weight driver idle time — a few seconds of buffering for a much better distribution.

**"How does surge avoid a feedback loop where the price itself swings demand and oscillates?"** Smooth inputs (EMA of supply/demand over minutes), quantize multipliers with hysteresis and minimum dwell time, and pin the multiplier at quote time. Slow, sticky price movement plus honored quotes damps the loop.

**"The airport has 400 idle drivers in one cell — what breaks and what do you do?"** Candidate ranking cost explodes and FIFO fairness disappears (fresh arrivals beat 40-minute waiters). Geofence the airport into a virtual queue: entering drivers enqueue, dispatch pops the head, the geo index is bypassed entirely inside the zone.

**"How is exactly-once trip completion enforced when the driver double-taps 'end trip' on flaky reception?"** Idempotency key on the request plus FSM validation: the first request transitions `IN_PROGRESS → COMPLETED` via versioned CAS and fires the payment handoff once; the retry matches the idempotency key (or fails the state check) and returns the same result without a second charge.

**"What still works when the matching service is completely down?"** Everything except new matches: ingest, live tracking, in-progress trip transitions, and payments are on separate paths. Matching degrades city-by-city; requests queue with honest messaging, and a fallback greedy nearest-in-cell matcher can run without the ETA and batching layers.

## Resources

- [H3: Uber's Hexagonal Hierarchical Spatial Index](https://www.uber.com/blog/h3/) — the primary source for why hexagons beat squares for driver indexing and k-ring search.
- [Scaling Uber's Real-time Market Platform (Matt Ranney, InfoQ)](https://www.infoq.com/presentations/uber-market-platform/) — the canonical DISCO dispatch talk: supply/demand services, geo-sharding, and offer flow from the team that built it.
- [Ringpop — Scalable, Fault-tolerant Application-layer Sharding](https://www.uber.com/blog/ringpop-open-source-nodejs-library/) — how Uber sharded in-memory dispatch state with SWIM gossip + consistent hashing.
- [DeepETA: How Uber Predicts Arrival Times](https://www.uber.com/blog/deepeta-how-uber-predicts-arrival-times/) — the routing-engine-plus-ML residual architecture behind the ETAs the matcher ranks on.
- [Matchmaking in Lyft Line (Part 1)](https://eng.lyft.com/matchmaking-in-lyft-line-9c2635fe62c4) — Lyft's engineering series on batching and assignment trade-offs in real matching.
- [Designing Schemaless, Uber's Trip Datastore](https://www.uber.com/blog/schemaless-part-one-mysql-datastore/) — how the append-only, sharded trip store (the CP side of this design) was actually built.
