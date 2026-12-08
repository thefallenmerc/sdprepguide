---
title: "Bridges & Articulation Points"
description: "Use undirected low-links to find single-edge and single-vertex failures, including parallel-edge pitfalls."
order: 8
status: complete
chapterType: pattern
difficulty: advanced
tags: [graphs, low-link, bridges, articulation-points]
updated: 2026-12-08
---

## What & Why

A **bridge** is an edge whose removal increases the number of connected components. An **articulation point** is a vertex whose removal, together with its incident edges, increases that number. Both ask whether a DFS subtree has another connection to the rest of an undirected graph.

Read [DFS fundamentals](/courses/dsa-daa/graphs/bfs-dfs-templates-and-grid-islands/) first. The low-link vocabulary resembles [strongly connected components](/courses/dsa-daa/graphs/strongly-connected-components/), but SCCs are directed and use different stack rules; these algorithms are not interchangeable.

## How It Works

Give every undirected edge a unique ID, and store `(neighbor, edge_id)` in both endpoints' adjacency lists. `disc[u]` is the discovery time. `low[u]` is the smallest discovery time reachable from u's DFS subtree by tree edges followed by at most one back edge.

For a DFS child v of u:

- `low[v] > disc[u]`: edge u-v is a bridge; the subtree cannot return even to u.
- `low[v] >= disc[u]`: a **non-root** u is an articulation point; the subtree cannot reach an ancestor of u without passing through u.
- A DFS **root** is an articulation point only when it has at least two DFS children.

```python
def critical_connections(n, edges):
    adj = [[] for _ in range(n)]
    for eid, (u, v) in enumerate(edges):
        adj[u].append((v, eid))
        adj[v].append((u, eid))
    disc = [-1] * n
    low = [0] * n
    timer = 0
    bridges = []
    cut = set()

    def dfs(u, parent_edge):
        nonlocal timer
        disc[u] = low[u] = timer
        timer += 1
        children = 0
        for v, eid in adj[u]:
            if eid == parent_edge:
                continue
            if disc[v] == -1:
                children += 1
                dfs(v, eid)
                low[u] = min(low[u], low[v])
                if low[v] > disc[u]:
                    bridges.append(eid)
                if parent_edge != -1 and low[v] >= disc[u]:
                    cut.add(u)
            else:
                low[u] = min(low[u], disc[v])
        if parent_edge == -1 and children >= 2:
            cut.add(u)

    for u in range(n):
        if disc[u] == -1:
            dfs(u, -1)
    return bridges, cut
```

Skip the **parent edge**, not every edge to the parent vertex. Two parallel edges connect u and v even after one is deleted; the second must count as a back edge. Self-loops do not become bridges. The outer loop handles disconnected graphs.

The low-link invariant follows by postorder induction: start with u's own discovery time, incorporate back edges using `disc[v]`, then incorporate each completed child using `low[v]`. Each adjacency entry is scanned once. Time O(V+E); adjacency storage O(V+E), with O(V) extra traversal state and recursion stack.

### Worked trace

Take triangle `0-1-2-0` and tail `1-3`. A DFS through 0,1,2 sees the back edge 2-0, carrying discovery time 0 up through the triangle. The leaf 3 has no back edge, so `low[3] > disc[1]`: 1-3 is a bridge. Vertex 1 is an articulation point. Root 0 has only one DFS child in this traversal, so it is not one.

## Variations & Alternatives

To obtain components connected without bridges, identify bridges and then traverse while ignoring them. A DSU supports incremental connectivity but cannot directly answer arbitrary edge deletions. For a tiny graph, recomputing component counts after each deletion is a useful O(E(V+E)) reference implementation.

## Where It Shows Up in Interviews

Critical Connections in a Network (LC 1192), network single-failure analysis, and follow-ups to connected components. “One path between two nodes” is not the same question as “the graph remains connected after any edge failure.”

### Exercises

1. Find bridges and articulation points in a path `0-1-2-3`.
2. Add a second parallel edge between 1 and 2. Which answers change?
3. Run on two disjoint triangles plus an isolated vertex. Explain why a single DFS call is insufficient.

### Answer sketches

1. All three edges are bridges; vertices 1 and 2 are articulation points. The root 0 has one child.
2. Neither copy of 1-2 is a bridge. Edges 0-1 and 2-3 remain bridges; vertices 1 and 2 remain articulation points.
3. No bridges or articulation points. The outer loop must visit all three components; an isolated root has zero children.

## Trade-offs & Failure Modes

- Confusing `>` with `>=` changes the bridge test: a route back to u protects the edge, but does not protect against deleting u.
- Root child count means DFS-tree children, not adjacency-list length.
- Recursive Python DFS can overflow on a long chain. For large inputs, use explicit frames carrying a neighbor iterator and a post-child return step.
- The algorithm models structural connectivity, not capacity, correlated failures, or redundancy across physical failure domains.

## Interview Follow-up Questions

**Why not copy the SCC algorithm?** Directed SCC membership uses stack membership to ignore edges to completed components. Undirected bridges instead distinguish tree edges from back edges and skip exactly the entering edge.

**Can a connected graph have no bridges but have a cut vertex?** Yes: two triangles sharing one vertex. Every edge lies on a cycle, but removing the shared vertex separates the two sides.

**What protects a tree edge?** A back edge from its child subtree to its parent or an ancestor; that gives an alternate route after the tree edge is removed.

## Resources

- [Competitive Programmer's Handbook](https://cses.fi/book/book.pdf) — graph traversal and connectivity background.
- [MIT — DFS lecture materials](https://courses.csail.mit.edu/6.006/fall11/notes.shtml) — discovery structure and traversal reasoning.
