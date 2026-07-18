---
title: "Design a Proximity Service"
description: "Yelp/Uber-style nearby search: why naive lat/lng indexes fail, geohash vs quadtree vs S2, Redis GEO, and moving-object updates."
order: 2
status: complete
chapterType: problem
difficulty: intermediate
tags: [geohash, quadtree, geospatial, redis]
companies: [Uber, Yelp, Google, Swiggy]
---

## Problem Statement

Design a service that answers "what's near me?": given a user's latitude/longitude and a radius, return nearby businesses (Yelp, Google Maps "restaurants near me") or nearby drivers (Uber, Swiggy). The static-business version is the core question; the moving-object version is the staff-level extension.

The heart of this problem is a single insight the interviewer is fishing for: **B-tree databases index one dimension at a time, but proximity is inherently two-dimensional.** Every real design is a scheme for flattening 2D space into 1D keys — geohash, quadtree, S2 — and the interview is a tour of those schemes and their edge cases.

## Functional Requirements

- `search(lat, lng, radius)` → businesses within the radius, sorted by distance; radius selectable (0.5–20 km).
- Return enough to render results: name, category, rating, distance.
- CRUD for businesses (owners add/update/delete); changes may take up to ~1 day to appear in search — say this relaxation out loud, it simplifies everything.
- Filter by category/rating (secondary; design so it composes).
- Out of scope for v1: turn-by-turn ETA, "sort by relevance" ML ranking, moving objects (covered in deep dives).

## Non-Functional Requirements

- **Low read latency:** p99 < 200 ms end-to-end for search; the geo lookup itself should be < 20 ms.
- **Read-heavy:** search QPS exceeds business-update QPS by ~1000×. Optimize reads; batch writes.
- **Density variance is the defining NFR:** Manhattan has ~10K businesses/km²; rural Montana has ~0. Any fixed-size grid is wrong somewhere. The design must state how it handles both.
- **Availability over consistency** — stale-by-hours business data is fine; eventual consistency everywhere.

## Capacity Estimation

Show the arithmetic:

- **100M DAU**, average 5 searches/user/day → 500M searches/day.
- 500M / 86,400 ≈ **~5,800 QPS average**; with a 5× peak factor (lunch/dinner spikes are real for this workload) → **~29K QPS peak**.
- **200M businesses.** Updates: assume 1% of businesses change something daily → 2M writes/day ≈ **~23 writes/sec** — genuinely negligible, which justifies the read-optimized architecture.
- **Storage.** Business record ≈ 1 KB (name, address, category, rating, hours) → 200M × 1 KB = **200 GB** for the business table — small; fits a single Postgres primary with read replicas, sharding is for QPS not size.
- **Geo index size.** Per entry: geohash string (~8 bytes) + business ID (8 bytes) + overhead ≈ 30–50 bytes → 200M × 40 B ≈ **~8 GB**. The entire geo index fits in one Redis instance's memory with room to spare — a key observation that keeps the design simple.
- **Result payload:** 20 results × 1 KB = 20 KB/response → 29K QPS × 20 KB ≈ **~580 MB/s peak egress**, fine behind a CDN-less API tier but worth caching popular cells.

## API Design

```
GET /v1/search/nearby?lat=12.9716&lng=77.5946&radius=5000&category=restaurant&limit=20
→ 200 OK
{
  "total": 84,
  "businesses": [
    {"id": "b_9f2c", "name": "Truffles", "lat": 12.9721, "lng": 77.6001,
     "distanceMeters": 612, "rating": 4.5, "category": "restaurant"}
  ]
}

GET    /v1/businesses/{id}          # full detail page
POST   /v1/businesses               # owner creates (auth required)
PUT    /v1/businesses/{id}
DELETE /v1/businesses/{id}
```

Notes: GET with query params keeps searches cacheable; pagination via `limit` + cursor; the search response returns *summaries* — the detail page is a separate, heavily-cached endpoint so the search path stays lean.

## Data Model

Two tables with different jobs:

```sql
-- Source of truth (Postgres, sharded by business_id if ever needed)
CREATE TABLE business (
  id BIGINT PRIMARY KEY,
  name TEXT, category TEXT, rating REAL,
  lat DOUBLE PRECISION, lng DOUBLE PRECISION,
  address TEXT, updated_at TIMESTAMPTZ
);

-- Derived geo index: the ONLY thing the search path touches first
CREATE TABLE geo_index (
  geohash VARCHAR(12),      -- e.g. 'tdr1w0xg'
  business_id BIGINT,
  PRIMARY KEY (geohash, business_id)
);
```

The compound key `(geohash, business_id)` is the whole trick: a B-tree can now answer "all businesses whose geohash starts with `tdr1w`" as a plain **range scan** — the 2D problem has become a 1D prefix query. In production the geo_index usually lives in Redis (sorted set or GEO type) rather than SQL, rebuilt/updated from the business table via CDC.

## High-Level Design

First, why the naive approaches fail — walk this ladder in the interview:

**Naive 1: full scan.** `WHERE distance(lat,lng,:lat,:lng) < r` computes haversine for 200M rows per query. Dead on arrival.

**Naive 2: two B-tree indexes.** Index `lat` and `lng` separately, intersect `lat BETWEEN…` with `lng BETWEEN…`. Each 1D slice at Manhattan latitudes matches millions of rows *worldwide* (everything in that latitude band from Portugal to Japan); the intersection is small but computing it isn't. B-trees compose badly across dimensions — this is the "why we need spatial indexes" punchline.

```mermaid
flowchart LR
  subgraph "2D → 1D encodings"
    A[Naive lat/lng\n2 separate B-trees\n✗ huge 1D slices] 
    B[Geohash\nstatic grid, prefix = containment\n✓ simple, ✗ fixed cell size]
    C[Quadtree\nsplit cells on density\n✓ adaptive, ✗ in-memory, rebuilds]
    D[S2 / H3\nspace-filling curve / hex grid\n✓ no polar distortion, ✓ edge-friendly]
  end
  A --> B --> C --> D
```

**Geohash.** Interleave the bits of latitude and longitude binary searches, base32-encode: each added character subdivides the cell 32×, and — crucially — **a shared prefix implies spatial containment**. Precision table (memorize rows 4–6):

| Length | Cell width × height | Good for |
|---|---|---|
| 4 | 39 km × 19.5 km | city |
| 5 | 4.9 km × 4.9 km | ~5 km radius search |
| 6 | 1.2 km × 0.6 km | neighborhood |
| 7 | 153 m × 153 m | street |
| 8 | 38 m × 19 m | building |

Search algorithm: map the radius to a precision (5 km → length-5), compute the user's cell, and query it. Two edge problems, both mandatory to mention:

1. **Neighbor cells:** a user near a cell edge has nearby businesses in the adjacent cell — always fetch the cell **plus its 8 neighbors** (9 range queries, or 9 members of a Redis pipeline), then filter by true haversine distance.
2. **Boundary discontinuity:** two points meters apart can have *no shared prefix at all* (cells on opposite sides of a major bit boundary, worst at the equator/meridian). Prefix similarity implies closeness, but closeness does not imply prefix similarity — the 8-neighbor fetch is the fix, not string similarity.

**Quadtree.** Recursively split the world into 4 quadrants; split a leaf only when it exceeds ~100 businesses. Dense Manhattan becomes deep, tiny leaves; Montana stays one giant leaf — **the tree adapts to density automatically**, which is exactly the NFR geohash's fixed grid fumbles. Cost: it's an in-memory pointer structure (~200M × tens of bytes ≈ a few GB — fits on one box, replicate for reads), it needs rebuild-or-rebalance on updates, and leaf-neighbor search is more code than string prefixes. Total nodes ≈ 200M/100 leaves × 4/3 ≈ ~2.7M internal+leaf nodes — cheap; the point is operational complexity, not size.

**S2 (Google) / H3 (Uber).** Project the sphere onto cube faces (S2) or hexagons (H3) and index via a Hilbert space-filling curve. Wins: no polar distortion, cells at 30+ levels, and **region covering** (express an arbitrary circle as a union of a few cells at mixed levels — better than the crude 9-cell fetch). Uber built H3 because hexagons have uniform neighbor distances, which matters for surge-pricing gradients. In the interview: name them, state why they exist, don't pretend to derive them.

**Redis GEO** is geohash productized: `GEOADD businesses 77.59 12.97 b_9f2c` stores members in a sorted set scored by a 52-bit geohash; `GEOSEARCH businesses FROMLONLAT 77.59 12.97 BYRADIUS 5 km ASC COUNT 20` does the cell + neighbor + haversine-filter dance internally. For our 8 GB index this is the pragmatic serving choice.

The assembled system:

```mermaid
flowchart TB
  U[Client] --> LB[Load balancer]
  LB --> S[Search service\nstateless]
  LB --> W[Business service\nCRUD]
  S --> RC[(Redis GEO cluster\ngeo index, ~8 GB)]
  S --> BC[(Redis: business\nsummary cache)]
  S --> DB[(Postgres replicas)]
  W --> DBP[(Postgres primary)]
  DBP -->|CDC / daily job| RC
  DBP --> DB
```

Read path as a sequence:

```mermaid
sequenceDiagram
  participant C as Client
  participant S as Search service
  participant G as Redis GEO
  participant B as Business cache/DB
  C->>S: GET /nearby?lat,lng,r=5km
  S->>S: radius → precision 5, compute cell + 8 neighbors
  S->>G: GEOSEARCH (9 cells, pipelined)
  G-->>S: candidate IDs + distances
  S->>S: haversine filter, sort, take top 20
  S->>B: MGET business summaries (fallback: DB)
  B-->>S: hydrated records
  S-->>C: 200 OK (20 results, 612m…4.8km)
```

> **Interview tip:** Frame the whole section as one sentence — "every geospatial index is a strategy for turning 2D proximity into 1D key locality" — then present geohash, quadtree, and S2 as three answers with different density/complexity trade-offs. That framing is what separates a memorized design from an understood one.

## Deep Dives & Bottlenecks

**Moving objects — the Uber/Swiggy extension.** Flip the workload: 1M active drivers × 1 update/4 s = **250K writes/sec**, dwarfing reads. The static design inverts:

- **Don't write locations to disk.** Driver positions are ephemeral (worthless after ~30 s); keep them in **in-memory grids** — Redis GEO or a sharded in-process map keyed by cell, entries with a TTL so vanished drivers self-expire.
- An update is `remove from old cell, add to new cell` — O(1) per ping; shard grids by city/region since matching never crosses cities.
- Reads ("drivers near rider") use the same cell + neighbors query against the live grid.
- Durability is deliberately sacrificed: on a node loss you lose 30 s of pings and drivers re-populate on the next heartbeat. Persist only *trip* events, not raw pings (Uber's actual posture; H3 cells also feed their supply/demand surge computation).

> **Deep dive:** At 250K writes/sec, even Redis single-threaded per shard becomes the ceiling (~100K+ ops/s/shard) — so shard the grid by geographic region, which also aligns failure domains with cities: a Mumbai shard dying degrades Mumbai only. This "shard by geography because the query never crosses it" argument is the staff-level line.

**Cell hotspots: Manhattan vs desert.** Uniform geohash cells mean one length-5 cell in Manhattan holds 50K businesses while a desert cell holds 0 — a range scan returning 50K candidates to haversine-filter blows the latency budget. Fixes: (a) **query denser cells at finer precision** (use length-6/7 in dense areas — an adaptive precision map, which is quadtree thinking bolted onto geohash); (b) cap + paginate candidates with distance-ordered retrieval (`GEOSEARCH … ASC COUNT n` does this); (c) pre-rank within hot cells so the scan short-circuits.

**Caching by geohash cell.** Cache key = `(geohash5, category)` → result list, TTL minutes-to-hours. Everyone standing in the same cell asking "restaurants near me" hits the same key, so hit rates in dense areas are excellent — and dense areas are precisely where the queries are. Quantify: if the top 10K cells serve 60% of traffic, 10K × 20 KB = 200 MB of cache absorbs 60% of load. Invalidate lazily; business data staleness tolerance (hours) makes this legal.

**Thundering herd on a stadium.** A concert ends; one cell's cache expires under 10K concurrent identical queries. Use request coalescing (singleflight) at the search service so one Redis miss repopulates the key for everyone.

**Geo index rebuild & consistency.** The Redis index is derived data. Rebuild it nightly from Postgres (CDC stream for intra-day updates); on Redis loss, replay the rebuild — RPO is fine because the source of truth never lived there. Never let the geo index become the only home of any fact.

> **Pitfall:** Returning results ranked purely by geohash/cell order instead of true distance. Cell membership is a *candidate filter*; you must haversine-compute and re-sort, or a business 4.9 km away in your cell outranks one 200 m away in the neighbor cell. Interviewers probe this exact bug.

## Trade-offs

| Dimension | Geohash (+ Redis GEO) | Quadtree | S2 / H3 |
|---|---|---|---|
| 2D→1D scheme | Bit-interleaved static grid, prefix = containment | Density-driven recursive split | Hilbert curve on sphere projection |
| Density adaptation | ✗ fixed cell size (mitigate with adaptive precision) | ✓ automatic — the headline feature | ✓ multi-level region covering |
| Implementation | Trivial; Redis gives it for free | In-memory structure you own: build, rebalance, replicate | Import the library (s2geometry/h3); non-trivial internals |
| Updates | O(1) key insert/delete | Leaf splits/merges; periodic rebuild typical | O(1) cell reassignment |
| Edge behavior | 8-neighbor fetch; boundary prefix discontinuity | Leaf-neighbor traversal (pointer chasing) | Uniform hex neighbors (H3); covering avoids the crude 9-cell fetch |
| Distortion at poles | Severe (lat/lng grid) | Inherits projection choice | ✓ designed away |
| Pick when | Default choice; read-heavy nearby search at almost any scale | Extreme density variance and you control the serving process | Global scale, geo-analytics, ride-matching (Uber uses H3) |

Second-order trade-offs to voice: **derived index vs source of truth** (Redis geo index is disposable/rebuildable — simple, but introduces staleness); **precision choice** (finer cells = fewer false candidates but more cells per query); **ephemeral driver state** (losing 30 s of pings buys you out of 250K durable writes/sec).

## Interview Follow-up Questions

1. **"Why can't I just index lat and lng and intersect?"** — Each 1D index selects a planet-spanning band (all points in a latitude range, every longitude). Both bands are huge, only their intersection is small, and B-trees can't skip to the intersection — you pay for a giant scan. Spatial indexes exist to make the 2D locality visible to a 1D structure.

2. **"Two points are 10 m apart but share no geohash prefix. How does your search still find both?"** — Cell-boundary discontinuity. The query always fetches the user's cell plus its 8 neighbors, then filters by true distance — so prefix mismatch across a boundary never loses a result.

3. **"Radius is 500 m in Manhattan but 20 km in Montana — one precision can't fit both."** — Map radius → precision per request (20 km → length 4, 500 m → length 6/7), and additionally hold an adaptive precision map that queries finer in known-dense cells to cap candidate counts.

4. **"How do you extend this to 1M drivers updating every 4 seconds?"** — Invert to write-optimized: ephemeral in-memory grids keyed by cell with TTL'd entries, sharded by city, no disk writes for pings, durability only for trip events. 250K/s of O(1) memory ops across regional shards is comfortable.

5. **"Redis geo cluster goes down — what breaks?"** — Nearby search degrades (serve stale cell-cache entries, then fail with a friendly error); CRUD and detail pages are untouched because Postgres is the source of truth. Recovery = rebuild the index from Postgres; nothing is lost because the index never held authoritative data.

6. **"Why does Uber use hexagons (H3) instead of squares?"** — A hexagon's 6 neighbors are all edge-adjacent at equal center distances; squares have 4 near + 4 diagonal neighbors at √2 distance, which distorts gradient computations like surge pricing and supply smoothing. Uniform adjacency also simplifies k-ring expansion.

7. **"How would you add 'open now' and rating ≥ 4 filters without a second system?"** — Filter after the geo candidate fetch: hydrate candidates from the business cache and apply predicates in the service. Only if hot cells return tens of thousands of candidates do you push filters into the index (e.g., per-category geo keys like `geo:restaurant`), trading key multiplication for scan size.

8. **"Estimate the geo index memory and justify one Redis instance vs a cluster."** — 200M entries × ~40 B ≈ 8 GB: fits one instance's RAM easily, but peak 29K QPS × 9 cell queries needs replicas for throughput and a failover story — so a small replicated cluster for availability, not for capacity. Showing that distinction (sharding for QPS vs for size) is the point of the question.

## Resources

- [Uber Engineering — H3: Uber's Hexagonal Hierarchical Spatial Index](https://www.uber.com/blog/h3/) — the canonical explanation of why hexagons beat squares for ride-matching and surge; directly answers follow-up #6.
- [Redis GEO commands documentation](https://redis.io/docs/latest/commands/geosearch/) — read `GEOSEARCH`/`GEOADD` semantics so you can say precisely what Redis does (52-bit geohash in a sorted set) instead of hand-waving.
- [ByteByteGo / Alex Xu — Proximity Service (System Design Interview vol. 2, ch. 1)](https://bytebytego.com/courses/system-design-interview/proximity-service) — the standard interview treatment; strong on the geohash-vs-quadtree comparison.
- [S2 Geometry: Cell hierarchy and region covering](https://s2geometry.io/devguide/s2cell_hierarchy) — how space-filling-curve indexes express arbitrary regions as cell unions; skim to speak credibly about S2.
- [Geohash — the original explanation (Wikipedia)](https://en.wikipedia.org/wiki/Geohash) — bit-interleaving mechanics and the precision table; the boundary-discontinuity caveat is documented here.
- [PostGIS spatial indexing docs (GiST/R-tree)](https://postgis.net/workshops/postgis-intro/indexing.html) — the "just use the database's spatial index" alternative; know when PostGIS + GiST is the honest simpler answer at moderate scale.
- [Uber Engineering — scaling Uber's real-time market platform](https://www.uber.com/blog/scaling-ridesharing-marketplace/) — background on the dispatch/marketplace systems that consume driver-location grids; useful color for the moving-objects deep dive.
