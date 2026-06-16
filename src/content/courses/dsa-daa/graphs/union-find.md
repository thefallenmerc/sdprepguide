---
title: "Union-Find (Path Compression, Union by Rank)"
description: "Disjoint set union in ~20 lines: near-O(1) amortized connectivity, Number of Provinces, Redundant Connection, and Accounts Merge."
order: 3
status: stub
chapterType: concept
difficulty: intermediate
tags: [union-find, disjoint-set, graphs, connectivity]
---

## What & Why

- Incremental connectivity ("are these connected? merge these") without traversing anything — DSU answers in near-constant amortized time
- The recognition cue: edges arrive over time, or you only care about components, not paths

## How It Works

- Parent array, find with path compression, union by rank/size — the complete ~20-line implementation
- Why the combination gives O(α(n)) amortized — inverse Ackermann, "effectively constant," and how to say that credibly
- Component counting: start with n, decrement on each successful union (Number of Provinces)

## Variations & Alternatives

- Redundant Connection: the first edge whose endpoints are already connected closes a cycle
- Accounts Merge and Similar String Groups: union over non-graph entities via index mapping
- When BFS/DFS is better: static graphs needing actual paths; when DSU wins: Number of Islands II's incremental adds

## Where It Shows Up in Interviews

- Number of Provinces, Graph Valid Tree (n-1 edges + fully connected), Most Stones Removed
- As Kruskal's engine in MST questions — the cross-module dependency

## Trade-offs & Failure Modes

- No un-union: DSU can't remove edges — offline reversal tricks as the escape hatch to mention
- Rank vs size vs neither: skipping union-by-rank silently degrades adversarial cases

## Interview Follow-up Questions

- "What's the complexity of find, and what does amortized mean here?"
- "Why can't union-find handle edge deletions, and what would you do instead?"

## Resources

- Visualizations of path compression flattening trees over successive finds
- DSU application catalogs: connectivity, cycle detection, Kruskal, grid problems
