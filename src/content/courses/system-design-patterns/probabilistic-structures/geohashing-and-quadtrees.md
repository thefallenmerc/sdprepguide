---
title: "Geohashing & Quadtrees"
description: "Indexing 2D space for proximity search: geohash prefixes, quadtrees, and the structures behind 'nearby'."
order: 5
status: stub
chapterType: pattern
difficulty: intermediate
tags: [geohashing, quadtree, spatial-index, proximity]
companies: [Uber, Google, Zomato, Tinder]
---

## What & Why

- "Find drivers/restaurants within 2 km" can't be answered by a B-tree on (lat, lng) — you need a spatial encoding.
- Geohash turns 2D into sortable 1D strings; quadtrees adapt resolution to density.

## How It Works

- Geohash: interleave lat/lng bits, base32-encode; shared prefixes ≈ nearby cells; precision table (5 chars ≈ 4.9 km cell).
- Neighbor-cell search to fix boundary misses; storing geohash in Redis sorted sets / DB index.
- Quadtrees: recursive 4-way splits when a cell exceeds capacity — dense cities get fine cells, oceans stay coarse.

## Variations & Alternatives

- S2 (Google, spherical cells) and H3 (Uber, hexagons) — why hexagons for movement/ETA smoothing.
- R-trees in PostGIS; k-d trees for static point sets.

## Where It Shows Up in Interviews

- Design Uber/Yelp/Tinder nearby: the core index decision, plus live driver location updates.
- Follow-up: static data (restaurants → quadtree) vs high-churn data (drivers → geohash buckets).

## Trade-offs & Failure Modes

- Geohash edge discontinuities (equator/meridian neighbors) and non-uniform cell sizes by latitude.
- Quadtree rebalancing under moving objects; hot cells in dense downtowns.

## Interview Follow-up Questions

- 5-8 pushes: choosing precision for a radius, handling cell-boundary queries, sharding by geohash prefix vs city, update rate math for 1M drivers.

## Resources

- Uber H3 announcement post, Google S2 geometry docs, Redis GEO command internals, "Design Yelp" chapters (ByteByteGo/Grokking), PostGIS index docs.
