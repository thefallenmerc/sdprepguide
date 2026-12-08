---
title: "Eulerian Paths & Hierholzer’s Algorithm"
description: "Consume every edge once with degree checks, postorder construction, and explicit handling of duplicate tickets."
order: 9
status: complete
chapterType: pattern
difficulty: advanced
tags: [graphs, eulerian-path, hierholzer, stacks]
updated: 2026-12-08
---

## What & Why

“Use every ticket exactly once” is an **edge traversal** problem. An Eulerian trail uses each edge once while allowing repeated vertices. A Hamiltonian path visits each vertex once; confusing them can turn a linear construction into unnecessary exponential backtracking.

## How It Works

### Check feasibility before constructing a route

Ignore isolated vertices when checking connectivity.

| Graph | Degree requirement | Start |
|---|---|---|
| Undirected circuit | Every degree even | Any vertex with an edge |
| Undirected open trail | Exactly two odd-degree vertices | Either odd vertex |
| Directed circuit | in-degree equals out-degree everywhere | Any vertex with an outgoing edge |
| Directed open trail | One vertex has out-in=1, one has in-out=1; all others balance | The out-in=1 vertex |

In each row, all vertices incident to edges must belong to one connected component of the **underlying undirected graph**. Together with the corresponding degree condition, that is sufficient. Degree counts alone do not connect separate cycles. If a problem prescribes a start, it must match the open-trail start or lie in the edge-containing component for a circuit.

### Directed iterative implementation

Contract: vertices are integers in `[0,n)`, n is positive, and duplicate edges are separate tickets. For an edgeless graph return `[0]`; return `None` if no trail exists. Endpoint validity is assumed.

```python
def eulerian_trail(n, edges):
    adj = [[] for _ in range(n)]
    indeg = [0] * n
    outdeg = [0] * n
    for u, v in edges:
        adj[u].append(v)
        outdeg[u] += 1
        indeg[v] += 1
    starts = [u for u in range(n) if outdeg[u] - indeg[u] == 1]
    ends = [u for u in range(n) if indeg[u] - outdeg[u] == 1]
    if any(abs(outdeg[u] - indeg[u]) > 1 for u in range(n)):
        return None
    if (len(starts), len(ends)) not in ((0, 0), (1, 1)):
        return None
    start = starts[0] if starts else next(
        (u for u in range(n) if outdeg[u]), 0
    )
    stack = [start]
    reverse_route = []
    while stack:
        u = stack[-1]
        if adj[u]:
            stack.append(adj[u].pop())
        else:
            reverse_route.append(stack.pop())
    if len(reverse_route) != len(edges) + 1:
        return None  # a separate edge-containing component was not reached
    return reverse_route[::-1]
```

Use a list rather than a set: duplicate tickets must survive. The adjacency structure is copied from edges, so the caller's input is unchanged. With the degree checks above, verifying that the route contains E+1 vertices also checks that all edges were consumed in the same traversal.

### Why build the route on the way back?

Keep extending the current walk while unused outgoing edges exist. When a vertex runs out, fix it at the end of the remaining route and backtrack. This splices closed detours into the walk rather than incorrectly committing to a dead end as the beginning of the answer. Reverse the completion order to obtain the trail.

Example: edges `0→1, 1→0, 0→2`. If traversal first uses 0→2, it reaches a dead end. Vertex 2 is appended to the reversed result; the stack returns to 0 and consumes 0→1→0. Reversal yields `0,1,0,2`, using every edge exactly once.

Each edge is removed once and each stack entry is pushed/popped once: O(V+E) time, O(V+E) total auxiliary space including adjacency and route.

## Variations & Alternatives

For undirected graphs, store the same edge ID at both endpoints and keep `used[eid]`; skip its second appearance. Without IDs, parallel edges and self-loops are easy to consume incorrectly.

For lexicographically smallest directed itineraries, process smallest destinations first (for example, reverse-sort adjacency lists and pop from the end), still appending on backtracking. Sorting adds O(E log E) in the worst case. A forward greedy route that commits immediately to the smallest destination can get stranded.

## Where It Shows Up in Interviews

Reconstruct Itinerary (LC 332) and Valid Arrangement of Pairs (LC 2097) are canonical triggers. In an itinerary task, confirm whether the required start and existence of a valid route are guaranteed.

### Exercises

1. Construct a trail for `0→1, 1→0, 0→2` and state its forced start/end.
2. Explain why two disjoint directed cycles pass the degree test but fail the implementation's final length check.
3. For edges `0→1, 0→1, 1→0`, predict the route length and explain why a set is wrong.

### Answer sketches

1. `0,1,0,2`. Vertex 0 has one excess outgoing edge; vertex 2 has one excess incoming edge.
2. Every vertex balances, but starting in one component consumes only its cycle. The returned list has fewer than E+1 vertices, so the result is rejected.
3. Four vertices: `0,1,0,1`. The two 0→1 edges are distinct uses. Deduplicating them changes both degree balance and the task.

## Trade-offs & Failure Modes

- An E+1 length check without degree checks is not a general proof of a valid trail.
- Visiting a vertex once is the wrong rule; mark edges as consumed.
- Preorder emission produces the wrong route when detours need splicing.
- Edgeless graphs and fixed starting vertices need explicit API behavior.

## Interview Follow-up Questions

**Is the result unique?** Generally no; ordering outgoing edges selects among valid routes.

**Why iterative traversal?** An Eulerian route can have E edges even with few vertices; an explicit stack avoids recursive call-depth limits.

**Why is this easier than Hamiltonian path?** Edge degree balance supports local cycle splicing. Requiring each vertex exactly once removes that freedom.

## Resources

- [Competitive Programmer's Handbook](https://cses.fi/book/book.pdf) — Eulerian paths and graph algorithms.
- [CSES — Teleporters Path](https://cses.fi/problemset/task/1693/) — directed route construction with specified endpoints.
