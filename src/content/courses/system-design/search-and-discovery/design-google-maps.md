---
title: "Design Google Maps"
description: "Maps at planet scale: tile pyramids and vector tiles, the Dijkstra → A* → contraction hierarchies ladder, GPS probe pipelines, ETA blending, and reroute storms."
order: 6
status: complete
chapterType: problem
difficulty: advanced
tags: [geospatial, routing, tiles, traffic, graphs]
companies: [Google, Uber, Apple, Amazon, Grab, Ola]
---

## Problem Statement

Design a maps product: render the map at any zoom level, compute routes with traffic-aware ETAs between any two points on a continent, and run turn-by-turn navigation that survives bad connectivity and reroutes on deviation.

Three subsystems, again with very different shapes:

1. **Tile serving** — a static-content CDN problem with an enormous but precomputable corpus.
2. **Routing** — a graph-algorithms problem where the interesting question is *precomputation*: raw Dijkstra on a continent takes seconds; production answers in milliseconds because most of the work happened offline.
3. **Traffic/ETA** — a streaming pipeline turning noisy GPS probes from phones into per-road-segment speeds that feed back into routing.

Interviewers usually want one slice deep. Routing is the meatiest; this chapter builds all three but spends its depth there.

## Functional Requirements

- Render the map at zoom levels 0–21 on web and mobile (pan/zoom, labels, styling, satellite layer out of scope for v1).
- Compute route + ETA between two points for driving mode; walking/transit named as extensions.
- Turn-by-turn navigation: maneuver instructions, live ETA updates, automatic reroute when the driver deviates.
- Live traffic overlay (colored segments) derived from real user movement.
- Geocoding/place search is acknowledged and scoped out — it's a [search/typeahead problem](/courses/system-design/search-and-discovery/design-typeahead-autocomplete/), not a maps problem.

## Non-Functional Requirements

- **Route latency:** < 500 ms server-side for continent-scale queries; ETA refresh during navigation every ~30 s.
- **Tile latency:** perceived-instant pan/zoom → tiles must be CDN-cacheable with very high hit ratios; the origin must survive cache misses on cold regions.
- **ETA accuracy is a product metric** (e.g., p50 error < 5%): track predicted vs. actual per trip and hold releases to it.
- **Navigation must tolerate disconnection:** a client in a 2-minute dead zone keeps navigating from locally cached route + geometry.
- **Freshness split:** base map data can be days old; traffic must be < 2 minutes old; road *closures* are the urgent subset of map edits.

## Capacity Estimation

**Tile pyramid.** Zoom level `z` covers the world in `4^z` tiles (each zoom quarters every tile). Total tiles for z0–21:

- Σ 4^z for z = 0..21 ≈ 4^22 / 3 ≈ **6 × 10¹² tiles**.
- Naive raster storage at ~15 KB/tile → 6 × 10¹² × 15 KB ≈ **90 PB** — this number is the argument, so show it.
- Reality check: ~70% of tiles are open ocean (bytes of solid color), and deep zooms (19–21) only matter over the ~5% of land that's urban. Render deep zooms on demand + cache, store dense pyramids only where there's data → **single-digit PB** for raster.
- **Vector tiles collapse this**: ship compressed geometry + attributes once (planet vector dataset ≈ **~100 GB**, roughly OSM-planet scale) and let the client render any zoom/style. The pyramid becomes a styling problem, not a storage problem.

**Tile QPS.** 1B DAU, a session pulls ~50 tiles, ~2 sessions/day → 100B tile requests/day ≈ **1.2M QPS average**. With 95%+ CDN hit ratio the origin sees < 60K QPS — the design goal is *keeping* that hit ratio (stable URLs, versioned tiles, long TTLs).

**Routing QPS.** ~500M route requests/day → ~6K QPS average, **~30K QPS peak** at 5× commute peaks. Each query touching only a few hundred nodes (post-CH) makes this cheap; the same graph servers also serve ETA refreshes for active navigators (bigger: 100M navigators × 1 refresh/30 s ≈ **3.3M light-weight ETA checks/sec** — mostly re-evaluating the current route's cost, not full searches).

**Road graph size.** Planet: ~500M nodes (intersections) and ~1B directed edges after simplification. At ~30 B/edge (endpoints, length, class, speed profile ref) + CH shortcuts (~2× edge count) → **~80–100 GB** — fits in RAM on one large box, so routing servers are **replicated whole per continent, not partitioned**. Say this: it removes an entire class of distributed-graph pain.

**Probe ingestion.** 100M concurrently navigating devices × 1 ping / 4 s = **25M probe points/sec**, ~100 B each → **2.5 GB/s** into the traffic pipeline. Like Uber's ping firehose, this is lossy-tolerant: aggregate per segment, drop excess.

> **Interview tip:** The two headline numbers are 90 PB naive-raster (justifies vector tiles + on-demand rendering) and "planet graph fits in ~100 GB RAM" (justifies replicate-not-partition routing). Land both and the rest of the design follows.

## API Design

```
GET /v1/tiles/{layer}/{z}/{x}/{y}?v={dataset_version}   # CDN-cached; immutable per version
GET /v1/route?origin=lat,lng&dest=lat,lng&mode=driving&depart_at=now
  → { polyline, distance_m, duration_s, duration_in_traffic_s,
      maneuvers: [...], route_token }

# Navigation session (bidirectional stream / long-poll fallback)
POST /v1/nav/sessions            # {route_token} → session with full geometry + maneuvers
  ↑ client streams: position fixes
  ↓ server streams: eta_update | traffic_delta | reroute {new polyline}
```

- Tile URLs embed a **dataset version** → immutable objects, infinite CDN TTL, atomic map updates by version flip (deep dive below).
- `route_token` encodes the chosen route so the nav session, ETA refreshes, and reroutes all reference the same path without resending geometry.
- The session response front-loads **everything needed to navigate offline**: full polyline, maneuver list, and geometry for a corridor around the route.

## Data Model

**Road network = weighted directed graph:**

```
Node { id, lat, lng }                         # intersections
Edge { id, from, to, geometry_ref, length_m,
       road_class, speed_profile_id,          # historical speeds by time-of-week
       live_speed_kmh?, restrictions }        # turn restrictions, one-way, tolls
Shortcut { from, to, cost, unpacks_to: [edge_ids] }   # CH precompute output
```

Edge cost is **time-dependent**: `cost(edge, t) = length / speed(edge, t)` where `speed` blends a historical profile (per 15-min bucket of the week) with a live override when fresh probes exist.

**Tile store:** vector tiles keyed `(layer, z, x, y, version)` in object storage behind the CDN; styles ship separately to clients. Raster fallback rendered on demand for legacy clients.

**Traffic store:** per-edge ring buffer of recent speed observations + the current smoothed live speed; published as (a) routing-weight deltas and (b) a traffic overlay tile layer.

## High-Level Design

```mermaid
flowchart LR
  subgraph Serving
    C[Client] -->|tiles| CDN[CDN] --> TS[Tile origin\nversioned vector tiles]
    C -->|route / nav session| RT[Routing service\nCH graph in RAM,\nreplicated per continent]
  end
  subgraph Offline pipeline
    SRC[Map data: surveys,\nimagery, edits] --> BLD[Graph + tile builder] -->|dataset vN| TS
    BLD -->|graph vN + CH precompute| RT
  end
  subgraph Traffic pipeline
    P[GPS probes 25M/s] --> MM[Map matcher\nHMM/Viterbi onto edges]
    MM --> AGG[Per-edge speed aggregation]
    AGG -->|live weights| RT
    AGG -->|traffic tiles| TS
    AGG --> HIST[(Historical speed profiles\nper edge × time-of-week)]
    HIST --> RT
  end
```

**The routing ladder** — walk it explicitly, it's the heart of the interview:

1. **Dijkstra.** Correct, but explores a disc of the graph around the origin: a 1,000 km query settles tens of millions of nodes → seconds. Fine for a city, dead at continent scale.
2. **A\*.** A goal-directed heuristic (straight-line distance / max speed) turns the disc into an ellipse — maybe 5–10× fewer nodes. Landmark heuristics ("ALT") help more, but interactive continent routing is still out of reach.
3. **Contraction Hierarchies (CH).** The production answer. Offline, order all nodes by "importance" (roughly: how much through-traffic they carry) and *contract* them bottom-up — remove each node, adding **shortcut edges** that preserve shortest-path distances through it. Online, run a **bidirectional Dijkstra that only ever goes upward** in the hierarchy from both ends; the searches meet near the top (motorways). Each side settles a few hundred nodes → **< 1 ms** for cross-continent queries, ~10⁵× faster than Dijkstra. Shortcuts are then unpacked into the real edge sequence for display.

Why it works, in one line for the interviewer: *long shortest paths inevitably funnel through a tiny set of important roads, and CH precomputes exactly that funnel structure.*

The catch: CH bakes edge weights in at precompute time — tension with live traffic. The fix is **Customizable Contraction Hierarchies (CCH)**: split the work into a slow topology-only phase (hours, runs per map release) and a fast *customization* phase that re-applies fresh edge weights to the fixed shortcut structure in seconds-to-minutes — so traffic updates don't require re-contraction.

| Approach | Precompute | Query (continent) | Live-traffic friendly? |
|---|---|---|---|
| Dijkstra | none | seconds–minutes | yes (weights read at query time) |
| A* (+ landmarks) | minutes | ~100s of ms – s | yes |
| CH | hours | **< 1 ms** | no — weights baked in |
| CCH | hours (topology) + minutes (weights) | ~ms | **yes** — re-customize every few minutes |
| Hub labels | very heavy, big storage | ~µs (distance only) | no |

**ETA prediction** layers on top of routing: the graph search uses blended weights (`live speed` where probes are fresh, decaying into the `historical profile` for the parts of the route you'll reach in 20+ minutes — traffic *now* on a segment you reach in an hour is noise). Google's published refinement is a graph-neural-network model over "supersegments" that predicts near-future traffic propagation rather than assuming current speeds persist — mention it as the ML icing, not the cake.

**Live traffic ingestion:** probes are noisy (GPS drift puts points in buildings and on parallel roads), so raw fixes are **map-matched** onto edges with an HMM — emission probability from GPS-to-road distance, transition probability from route plausibility between consecutive fixes, Viterbi decode picks the most likely edge sequence. Matched speeds are aggregated per edge (trimmed mean over a sliding window, minimum k probes for anonymity and significance) and published as weight deltas.

**Incremental rerouting:** the client owns deviation detection — it map-matches its own GPS against the active polyline and triggers a reroute after N consecutive off-route fixes (~10–20 s of divergence, avoiding false positives from GPS noise at underpasses).

```mermaid
sequenceDiagram
  participant C as Nav client
  participant R as Routing service
  participant T as Traffic service
  C->>C: GPS fixes drift off polyline (3 consecutive)
  C->>R: reroute(route_token, current pos)
  R->>T: fresh weights for corridor
  R->>R: CCH query: pos → dest (<1 ms)
  R-->>C: new polyline + maneuvers + ETA
  Note over C: seamless swap; old route discarded
  C->>C: network drops for 2 min
  C->>C: keep navigating cached route,<br/>dead-reckon ETA locally
  C->>R: on reconnect: resync ETA
```

## Deep Dives & Bottlenecks

**Map updates and versioning without downtime.** Roads change constantly; you cannot mutate a live graph mid-query, and tiles must stay consistent with routing (a road on the map that routing doesn't know about is a support ticket). Treat every map release as an **immutable dataset version**: the offline builder produces `graph_vN` + `tiles_vN` + CH topology together; routing replicas load vN alongside vN-1 (memory headroom for two graphs, or rolling swap across the replica fleet), then a version flip makes vN authoritative; tile URLs carry `v=N` so CDN caches never serve mixed versions. **Closures can't wait days for a release** — they ride the *traffic* channel instead: set the edge's live weight to ∞ at customization time, which blocks routing through it within minutes without touching topology.

**Reroute storms.** A highway closure at rush hour sends thousands of navigators off-route within the same minute, and every reroute is a fresh graph query — a 50–100× regional spike. Defenses: reroutes are CCH queries (cheap even in a spike), per-region admission control with jittered client retry, and **shared-fate batching** — reroutes computed once per (closed segment, destination-cluster) and server-pushed, rather than once per user. Fast closure customization also shrinks the storm: the sooner *new* queries avoid the segment, the fewer navigators ever reach it.

**Offline maps.** A downloaded region = vector tiles + that region's routing subgraph with its own small CH — which is why packs are per-city/country, and why offline routes can differ from online ones (no live traffic; cross-region routing needs stitching via boundary nodes). ETAs fall back to historical profiles bundled in the pack. The nav-session design above (front-loaded route + corridor) means *temporary* offline needs no pack at all.

**Multi-modal transit routing.** Transit breaks the CH model: the graph is **time-dependent by schedule** (an edge "exists" only when a bus departs) and the objective is multi-criteria (arrival time *and* transfers). Production systems abandon graph-search-with-shortcuts for schedule-array algorithms — **RAPTOR** scans routes by number of transfers directly over timetable arrays — optionally combined with walking/driving legs at station access points. The interview point: *say that CH assumptions (static scalar weights) don't transfer, and name the algorithm family that replaces them.*

**Lane-level guidance data volume.** Standard-definition graphs cost ~30 B/edge; lane-level (HD) data — lane geometries at ~10 cm accuracy, lane connectivity, markings, curbs — runs **1–2 orders of magnitude more bytes per road-km** (planet-scale HD estimates land in tens-of-TB vs ~100 GB SD). Consequences: HD data cannot live in the routing graph (routing stays SD; lane guidance is a *rendering/guidance overlay* streamed only for the active route corridor), and freshness is harder (lane markings change with every repaving) — which is why fleets crowdsource HD updates from car cameras rather than survey vehicles.

> **Pitfall:** Proposing to "shard the road graph across machines and run distributed Dijkstra" — partition-boundary edges make distributed shortest-path far harder and slower than the real answer: the weighted planet graph is only ~100 GB, so replicate it whole and spend your cleverness on precomputation instead.

> **Deep dive:** CH node ordering is itself the hard research problem — a bad contraction order explodes shortcut counts. Nested dissection orderings (used by CCH) partition the graph recursively and contract separator nodes last, which is what makes weight-only re-customization fast.

## Trade-offs

| Decision | Option A | Option B | Call |
|---|---|---|---|
| Tiles | Raster: dumb clients, huge storage, restyle = re-render world | Vector: ~100 GB planet, client styling, offline-friendly; needs GPU client | Vector for apps; raster rendered on demand as fallback |
| Routing speed vs freshness | CH: <1 ms but static weights | Time-dependent A*: fresh but 100s of ms and hot CPU | CCH hybrid — static topology, minutes-fresh weights |
| Graph distribution | Partition across machines | Replicate whole per continent (~100 GB RAM) | Replicate; distributed shortest-path is self-inflicted pain |
| Traffic recency in ETA | Use live speeds for entire route | Blend: live now → historical for far-future segments | Blend; current traffic 200 km ahead is noise by arrival |
| Reroute trigger | Server detects deviation from streamed fixes | Client detects locally, requests reroute | Client — works through dropouts, halves detection latency |
| Closures | Wait for next map release | Push as ∞-weight via traffic customization channel | Traffic channel; topology releases stay slow and safe |

## Interview Follow-up Questions

**"Traffic changed on 100K road segments — how do routes reflect it without a full re-precompute?"** Separate topology from weights: CCH keeps the contraction/shortcut structure fixed and re-runs only the customization phase over new edge weights — seconds to minutes for a continent — so traffic refreshes every few minutes while full contraction only runs per map release.

**"How does the client stay navigating through a 2-minute network dropout?"** The nav session front-loaded the full polyline, maneuver list, and corridor geometry; the client map-matches its own GPS locally, fires maneuvers, and dead-reckons ETA from cached speed profiles. Only a *deviation* during the dropout degrades experience — and even then, an offline regional pack can compute a fallback route on device.

**"Estimate storage for pre-rendered raster tiles at z0–21 and defend the vector switch."** Σ4^z ≈ 4^22/3 ≈ 6×10¹² tiles × 15 KB ≈ 90 PB naive; ocean/empty tiles and on-demand deep zooms cut it to single-digit PB. Vector tiles replace the pyramid with ~100 GB of geometry rendered client-side — storage, bandwidth, styling agility, and offline support all improve at the cost of client GPU rendering.

**"Why is Dijkstra unusable here, and what exactly does CH precompute?"** Dijkstra settles every node closer than the destination — tens of millions for a long query. CH precomputes an importance ordering plus shortcut edges that preserve shortest distances through contracted nodes; queries become two upward bidirectional searches that meet near the hierarchy top after a few hundred settled nodes.

**"GPS says the car is in a building — how do probes become per-road speeds?"** HMM map-matching: candidate edges near each fix get emission probabilities by distance, transitions score route plausibility between consecutive fixes, and Viterbi decodes the most likely edge sequence. Speeds from matched traces are aggregated per edge with trimmed means and a minimum probe count for significance and anonymity.

**"Your ETA uses current traffic, but the trip takes 2 hours — what's wrong?"** Current speeds on segments reached in hour two are stale by arrival. Blend live speeds (near-term segments) into historical time-of-week profiles evaluated at *predicted arrival time* per segment — time-dependent costs — with learned models (e.g., GNN traffic propagation) improving the near-future part.

**"A bridge closes at 8 a.m. — trace everything that happens."** Probe speeds collapse / an authority feed flags the closure → edge weight set to ∞ in the next customization cycle (minutes) → new route queries avoid it; navigators currently crossing toward it deviate or get server-pushed reroutes, absorbed via batching by (segment, destination-cluster) and admission control; the map *tile* showing the closure follows via a traffic-overlay update, and the permanent edit lands in the next dataset version.

**"How would you extend this to transit?"** Not with CH — transit edges are schedule-dependent and objectives are multi-criteria. Switch to timetable algorithms (RAPTOR: round-based scans by transfer count), model access/egress legs with the road graph, and return Pareto-optimal (arrival, transfers) options.

## Resources

- [Contraction Hierarchies: Faster and Simpler Hierarchical Routing in Road Networks (Geisberger et al.)](https://algo2.iti.kit.edu/schultes/hwy/contract.pdf) — the original CH paper; short and readable, and the single best source for the "why milliseconds" story.
- [Route Planning in Transportation Networks (Bast et al., survey)](https://arxiv.org/abs/1504.05140) — the definitive survey of the whole ladder: Dijkstra, ALT, CH, CCH, hub labels, and transit (RAPTOR) with measured trade-offs.
- [Traffic Prediction with Advanced Graph Neural Networks (DeepMind × Google Maps)](https://deepmind.google/discover/blog/traffic-prediction-with-advanced-graph-neural-networks/) — how Google actually blends learned traffic propagation into ETAs via supersegments.
- [Hidden Markov Map Matching Through Noise and Sparseness (Newson & Krumm, Microsoft Research)](https://www.microsoft.com/en-us/research/publication/hidden-markov-map-matching-noise-sparseness/) — the standard HMM/Viterbi map-matching approach the probe pipeline is built on.
- [OSRM — Open Source Routing Machine](https://github.com/Project-OSRM/osrm-backend) — a production-quality CH implementation over OpenStreetMap; reading its docs makes precompute-vs-query concrete.
- [Valhalla routing engine](https://github.com/valhalla/valhalla) — the contrasting design: tiled, dynamic-costing routing without global CH — useful for arguing the flexibility side of the trade-off.
- [Mapbox Vector Tile Specification](https://github.com/mapbox/vector-tile-spec) — the de-facto standard for what's inside a vector tile and why it's so compact.
- [Round-Based Public Transit Routing — RAPTOR (Delling et al., Microsoft Research)](https://www.microsoft.com/en-us/research/publication/round-based-public-transit-routing/) — the transit algorithm to name when CH assumptions break.
