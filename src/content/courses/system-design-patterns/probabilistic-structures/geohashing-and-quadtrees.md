---
title: "Geohashing & Quadtrees"
description: "Spatial indexing on 1D infrastructure: geohash bit-interleaving, quadtree subdivision, and the S2/H3 cell systems behind 'nearby'."
order: 5
status: complete
chapterType: pattern
difficulty: intermediate
tags: [geohashing, quadtree, spatial-index, s2, h3, proximity]
companies: [Uber, Google, Zomato, Tinder, Elastic]
---

## What & Why

"Find drivers within 2 km" or "restaurants near me" is a **range query in two
dimensions**, and a plain B-tree index on `(lat, lng)` cannot serve it. A
composite index sorts by `lat` first, so it can narrow latitude to a band but
then must scan every longitude in that band — the second dimension is useless.
Two points that are geographically adjacent can sit arbitrarily far apart in a
`(lat, lng)` sort order. You need a structure that maps **2D proximity to 1D
locality**: nearby points should land near each other in whatever linear index
your database already knows how to range-scan.

Two families solve this. **Geohashing** encodes a lat/lng pair into a single
sortable string whose *shared prefixes imply spatial proximity* — so a normal
B-tree or a Redis sorted set suddenly supports region queries. **Quadtrees**
recursively subdivide space, adapting resolution to point density so dense
downtowns get fine cells and empty oceans stay coarse. Modern systems layer
richer cell systems — Google **S2** and Uber **H3** — on the same core idea.

This chapter is the *index-mechanics* companion to the full
[proximity-service design](/courses/system-design/search-and-discovery/design-a-proximity-service/);
that chapter builds the end-to-end system, this one goes deep on the structures
themselves so you can defend the index choice under follow-up.

> **Interview tip:** State the core problem in one line — "2D range query, and a
> B-tree only indexes one dimension well" — before naming any structure. It
> shows you understand *why* spatial indexes exist, not just their names.

## How It Works

### Geohash: interleaving bits into a sortable string

A geohash is built by **bit-interleaving**. Recursively bisect longitude
(`[-180, 180]`) and latitude (`[-90, 90]`): each bisection emits one bit — `1`
if the point is in the upper half, `0` in the lower. Interleave the two streams
(longitude bit, latitude bit, longitude bit, …) and you get a single bit string
that zig-zags down a **Z-order (Morton) curve** covering the plane. Group the
bits into 5-bit chunks and base32-encode each chunk into a character.

The magic property: **a shared prefix means a shared bounding box.** `gcpv` is a
box; every point whose geohash starts with `gcpv` is inside it. Longer prefix →
smaller box → finer precision.

```mermaid
flowchart TB
  P["Point: lat 37.7749, lng -122.4194"] --> A["Bisect lng: is -122.4 in upper half of [-180,180]? → 0"]
  A --> B["Bisect lat: upper half of [-90,90]? → 1"]
  B --> C["Interleave lng,lat,lng,lat... bits"]
  C --> D["Group into 5-bit chunks"]
  D --> E["Base32 encode → '9q8yy'"]
  E --> F["Store as string key in B-tree / Redis ZSET"]
```

| Geohash length | Cell width × height (approx) |
|---|---|
| 3 chars | ~156 km × 156 km |
| 4 chars | ~39 km × 20 km |
| 5 chars | ~4.9 km × 4.9 km |
| 6 chars | ~1.2 km × 0.6 km |
| 7 chars | ~153 m × 153 m |

To query "within radius R," pick the precision whose cell is ~R across, compute
the geohash of the center, and range-scan the index for that prefix
(`WHERE geohash LIKE '9q8yy%'` or a Redis `ZRANGEBYLEX`).

> **Pitfall — the boundary discontinuity:** Two points meters apart across a cell
> edge can have *completely different* geohash prefixes (the Z-curve "jumps" at
> boundaries). A naive single-prefix query silently misses neighbors just over
> the line. **Fix:** always query the center cell **plus its 8 neighbors** (N,
> NE, E, SE, S, SW, W, NW), union the results, then filter by true haversine
> distance. This "8 extra cells" gotcha is the single most common geohash
> interview trap.

### Quadtree: density-adaptive subdivision

A quadtree covers a region with a single root cell and **splits any cell into 4
quadrants (NW, NE, SW, SE) once it holds more than a capacity threshold of
points.** Sparse regions stay one big cell; dense regions recurse deep. This is
the opposite trade-off from a fixed geohash grid: quadtrees *adapt* to data
distribution instead of imposing a uniform grid.

```mermaid
flowchart TB
  Root["Root cell (whole city)"] --> NW["NW (sparse) — leaf"]
  Root --> NE["NE (dense) — split"]
  Root --> SW["SW (sparse) — leaf"]
  Root --> SE["SE (medium) — split"]
  NE --> NE1[NW leaf]
  NE --> NE2[NE leaf]
  NE --> NE3[SW leaf]
  NE --> NE4[SE leaf]
```

**Nearest / range query:** descend to the leaf containing the query point,
collect its points, then walk up and into sibling cells whose bounding boxes
intersect the search radius. Because depth tracks density, you touch few nodes
even in a hot downtown.

### S2 cells and H3 hexagons

Both geohash and quadtree assume a flat plane and produce rectangular cells,
which distort near the poles and have non-uniform neighbor distances. Two
production systems fix this:

- **Google S2** projects the sphere onto the six faces of a cube and lays a
  Hilbert curve over each face. Cells are (near-)equal-area quadrilaterals with
  a 64-bit **cell ID** whose numeric range nesting gives hierarchical
  containment — ideal for region covering and multi-resolution indexing.
- **Uber H3** tiles the globe with **hexagons** (plus 12 pentagons to close the
  sphere). Hexagons have a crucial property for movement modeling: **all 6
  neighbors are equidistant from the center.** Squares have 4 edge-neighbors at
  distance `d` and 4 corner-neighbors at `d√2` — ambiguous adjacency. Uniform
  neighbor distance makes H3 ideal for ETA smoothing, surge-pricing zones, and
  flow/traffic aggregation where "adjacent cell" must mean one consistent step.

| Property | Geohash | Quadtree | S2 | H3 |
|---|---|---|---|---|
| Cell shape | Rectangle | Square | Spherical quad | Hexagon |
| Grid type | Fixed, uniform | Adaptive to density | Fixed, hierarchical | Fixed, hierarchical |
| Space-filling curve | Z-order (Morton) | (implicit) | Hilbert | (H3 index) |
| Neighbor distance | Non-uniform (4+4) | Non-uniform | Non-uniform | **Uniform (6)** |
| Pole/edge distortion | High | Moderate | Low (spherical) | Low (spherical) |
| Boundary discontinuity | Yes (Z-curve jumps) | At cell edges | Reduced (Hilbert) | Reduced |
| Prefix-in-string query | **Yes** (killer feature) | No | No (numeric range) | No |
| Best for | Cheap DB/Redis indexing | Static, skewed density | Region covering | Movement / flow modeling |

### Range and nearest queries on each

- **Geohash:** prefix range-scan (center + 8 neighbors) then haversine filter.
- **Quadtree:** descend to leaf, expand to intersecting siblings within radius.
- **S2:** compute a *covering* — the minimal set of cells at mixed levels that
  tiles the query region — then range-scan each cell ID interval.
- **H3:** `gridDisk(center, k)` returns the center plus all hexagons within `k`
  rings; scan those buckets.

## Variations & Alternatives

- **R-trees** (PostGIS default via GiST) index arbitrary bounding boxes, not
  just points — the right tool for polygons, roads, and overlapping extents.
- **k-d trees** partition on alternating dimensions; excellent for *static*
  point sets and nearest-neighbor, poor under heavy churn (no cheap rebalancing).
- **Redis GEO** commands (`GEOADD`, `GEOSEARCH`) are geohash-on-a-sorted-set
  under the hood — a 52-bit geohash integer is the ZSET score.
- **Elasticsearch `geo_point`** uses a BKD-tree (a disk-friendly, bulk-loaded
  k-d-tree variant) since v6; older versions used geohash prefixes.

## Where It Shows Up in Interviews

- **Design Uber / Lyft / DoorDash / Yelp / Tinder "nearby."** The spatial index
  is the central decision; expect to defend geohash vs quadtree vs H3.
- **Static vs high-churn data.** A great signal: *restaurants* (static, skewed
  density) favor a **quadtree** or S2; *drivers* (millions of moving points)
  favor **geohash buckets** or **H3 cells** you can update by moving a point
  between buckets in `O(1)` rather than restructuring a tree.
- **Update-rate math.** 1M drivers pinging every 4 s ≈ 250K writes/s to the
  spatial index — this is why moving objects go into bucket structures (cheap
  reassignment), not quadtrees (which would rebalance constantly).
- **Sharding key.** "Shard by geohash prefix vs by city?" Prefix sharding load-
  balances but splits hot metros awkwardly; city sharding is intuitive but
  creates hot shards for dense cities.

## Trade-offs & Failure Modes

- **Geohash boundary discontinuity** (the 8-neighbor gotcha) and **non-uniform
  cell size by latitude** — a "5-char cell" is wider near the equator than near
  the poles.
- **Quadtree churn:** moving objects force cells to split and merge constantly;
  a driver crossing a boundary can trigger restructuring. Quadtrees shine for
  *static* skewed data, struggle with high write rates.
- **Hot cells:** a dense downtown puts millions of points in one cell/bucket —
  you get a hot partition regardless of structure. Mitigate with finer precision
  in dense areas (quadtree does this naturally; geohash needs variable
  precision) or secondary sharding within the cell. This is the spatial cousin
  of the general
  [hot-partition problem](/courses/system-design-patterns/partitioning-and-replication/anti-entropy-and-merkle-trees/).
- **Precision mismatch:** choose too coarse a geohash and every query scans a
  huge cell; too fine and a small radius spans dozens of cells, inflating the
  neighbor union.

> **Deep dive:** For "drivers near me," a common production design is a Redis
> GEO / geohash-bucket layer for live positions (cheap `O(1)` bucket moves on
> each ping) plus an H3 index for aggregate analytics (surge zones, heatmaps)
> where uniform hex neighbors matter. Different structures for the read path and
> the analytics path over the same points.

## Interview Follow-up Questions

1. **Why can't a B-tree on `(lat, lng)` answer "within 2 km"?** It sorts by
   latitude first, so it narrows a latitude band but must scan all longitudes in
   it — the second dimension gives no locality. You need a 1D encoding that
   preserves 2D proximity (geohash, S2 cell ID) or a spatial tree.

2. **A query misses points just across a cell edge — why, and how do you fix
   it?** The Z-order curve is discontinuous at boundaries, so neighbors can have
   unrelated prefixes. Query the center cell **plus its 8 neighbors**, union,
   then filter by exact haversine distance.

3. **How do you choose geohash precision for a radius R?** Pick the precision
   whose cell dimension is roughly R (e.g. ~5 km → 5 chars). Too coarse
   over-scans; too fine forces many neighbor cells. Then always add the 8
   neighbors and distance-filter.

4. **Why hexagons (H3) instead of squares?** All 6 hexagon neighbors are
   equidistant from the center; squares mix edge-neighbors (`d`) and
   corner-neighbors (`d√2`), giving ambiguous adjacency. Uniform neighbor
   distance matters for ETA smoothing, surge zones, and flow aggregation.

5. **Static restaurants vs moving drivers — same index?** No. Restaurants are
   static and density-skewed → quadtree or S2. Drivers are high-churn → geohash
   or H3 buckets where a position update is an `O(1)` bucket reassignment, not a
   tree restructure.

6. **Update-rate math for 1M drivers pinging every 4 s?** ~250K writes/s. That
   write volume rules out quadtree rebalancing; use bucket structures (Redis GEO
   / H3) where updates are cheap key moves.

7. **Shard by geohash prefix or by city?** Prefix sharding spreads load evenly
   but can split a dense metro across shards awkwardly and still leaves hot
   prefixes; city sharding is intuitive but creates permanently hot shards for
   large cities. Often: shard by region, then sub-shard hot cells by finer
   precision.

8. **How does Redis GEO store locations?** As a sorted set whose score is a
   52-bit integer geohash of the point; `GEOSEARCH` decodes the range and
   distance-filters. It is geohash-on-a-ZSET, reusing the skip-list ordered
   index.

## Resources

- **Uber Engineering, "H3: Uber's Hexagonal Hierarchical Spatial Index"** — the
  definitive "why hexagons" argument with the neighbor-distance motivation.
- **Google S2 Geometry library docs (`s2geometry.io`)** — cube projection,
  Hilbert curve, cell IDs, and region covering; the reference for hierarchical
  spherical cells.
- **Redis GEO command internals (`GEOADD` / `GEOSEARCH` docs + source)** —
  shows geohash-as-ZSET-score in a real system you can reason about end to end.
- **"Geohash" by Gustavo Niemeyer (original spec) + movable-type.co.uk geohash
  and haversine pages** — the encoding and the exact distance/neighbor math.
- **Elasticsearch `geo_point` / BKD-tree documentation** — how a modern search
  engine indexes points at scale and why it moved off geohash prefixes.
- **PostGIS GiST / R-tree indexing docs** — the polygon-and-bounding-box
  alternative to point-only spatial indexes.
- **ByteByteGo / "Design a Proximity Service" write-ups** — connects these
  structures to the full system; pairs with this site's
  [proximity-service chapter](/courses/system-design/search-and-discovery/design-a-proximity-service/).
