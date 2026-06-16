---
title: "Minimum Spanning Trees"
description: "Kruskal with union-find and Prim with a heap: Min Cost to Connect All Points, and the cut-property argument for why greedy works."
order: 5
status: stub
chapterType: concept
difficulty: advanced
tags: [graphs, mst, kruskal, prim]
---

## What & Why

- Connect all nodes at minimum total edge cost — the abstraction behind network wiring, clustering, and "connect all points" problems
- MST is greedy that provably works: the cut property is the exchange argument made geometric

## How It Works

- Kruskal: sort edges ascending, add unless union-find says cycle — O(E log E)
- Prim: grow one tree with a min-heap of frontier edges — O(E log V), better for dense graphs
- The cut property: the lightest edge crossing any cut is in some MST — the two-sentence proof sketch

## Variations & Alternatives

- Min Cost to Connect All Points: complete graph on coordinates — Prim's O(V²) array version beats heap versions here
- Connecting Cities With Minimum Cost, Optimize Water Distribution in a Village (virtual node trick)
- MST vs shortest-path tree: the classic confusion, with an example where they differ

## Where It Shows Up in Interviews

- Min Cost to Connect All Points as the standard direct ask
- Design-flavored rephrasing: minimum cabling/piping cost between facilities

## Trade-offs & Failure Modes

- Kruskal on dense complete graphs: E = V² edges to sort — Prim-with-array wins
- Disconnected input: MST doesn't exist — detect and report rather than returning a partial answer

## Interview Follow-up Questions

- "Kruskal or Prim for 1000 points in a plane — which and why?"
- "Is the MST unique? What condition on edge weights guarantees it?"

## Resources

- Cut-property proofs with visual cuts
- Editorials comparing Prim variants on Min Cost to Connect All Points
