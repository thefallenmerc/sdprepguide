---
title: "Minimum Spanning Trees"
description: "Kruskal with union-find and Prim with a heap: Min Cost to Connect All Points, and the cut-property argument for why greedy works."
order: 5
status: complete
chapterType: concept
difficulty: advanced
tags: [graphs, mst, kruskal, prim]
companies: [Google, Amazon, Microsoft, Uber, Bloomberg]
---

## What & Why

A **minimum spanning tree** connects all `V` nodes of a weighted undirected graph using `V-1` edges at the lowest possible total cost, with no cycles. It is the abstraction behind network wiring, laying cable or pipe between facilities, and single-linkage clustering. When an interview says "connect all of these at minimum cost" and the connections are undirected, MST is almost always the intended tool.

The headline is that MST is a **greedy algorithm that provably works.** Unlike most greedy heuristics, MST's local choices are globally optimal, and the guarantee is the **cut property** — the exchange argument made geometric. That safety proof is what separates a candidate who "knows Kruskal" from one who can defend it.

| Algorithm | Idea | Data structure | Complexity | Best when |
|-----------|------|----------------|------------|-----------|
| **Kruskal** | sort all edges, add if no cycle | union-find | O(E log E) | sparse graphs; edges given as a list |
| **Prim (heap)** | grow one tree from the frontier | min-heap | O(E log V) | general graphs |
| **Prim (array)** | same, scan for min frontier node | distance array | O(V²) | **dense** graphs (E ≈ V²) |

## How It Works

### The cut property (why greedy is safe)

A **cut** partitions vertices into two non-empty sets. The property: *for any cut, the minimum-weight edge crossing it belongs to some MST* (unique if weights are distinct).

Two-sentence proof sketch: suppose an MST `T` omits the lightest crossing edge `e`. Adding `e` to `T` creates a cycle that must contain another crossing edge `f` with `weight(f) ≥ weight(e)`; swap `f` out for `e` and you get a spanning tree no heavier than `T`. So a tree containing `e` is also minimal — the greedy pick is never a mistake. This is the exchange argument from [greedy-correctness-and-exchange-arguments](/courses/dsa-daa/analysis-and-design/greedy-correctness-and-exchange-arguments/), specialized to cuts.

### Kruskal: sort edges, union if no cycle

Kruskal grows a *forest*, always adding the globally cheapest edge that doesn't close a cycle. The cycle test is exactly a union-find `union` returning `false` — see [union-find](/courses/dsa-daa/graphs/union-find/).

```text
sort edges by weight ascending
dsu = UnionFind(V)
mst_cost = 0; edges_used = 0
for (w, u, v) in edges:
    if dsu.union(u, v):        # returns false if u,v already connected
        mst_cost += w
        edges_used += 1
        if edges_used == V - 1: break
if edges_used < V - 1: report "graph is disconnected — no MST"
```

Sorting dominates: **O(E log E)**. Here each edge is considered once, and DSU makes the cycle check amortized O(α(V)).

```mermaid
flowchart TD
  A["Sort all edges ascending"] --> B{"Next cheapest edge (u,v)"}
  B --> C{"find(u) == find(v)?"}
  C -->|"yes (cycle)"| D["skip edge"]
  C -->|"no"| E["union(u,v); add to MST"]
  D --> F{"used == V-1?"}
  E --> F
  F -->|"no"| B
  F -->|"yes"| G["MST complete"]
```

### Prim: grow one tree with a heap

Prim keeps a single connected tree and repeatedly pulls the cheapest edge crossing from the tree to an outside node.

```text
visited = [false] * V
heap = [(0, start)]            # (edge weight into node, node)
mst_cost = 0; taken = 0
while heap and taken < V:
    w, u = pop_min(heap)
    if visited[u]: continue    # lazy deletion of stale entries
    visited[u] = true
    mst_cost += w; taken += 1
    for (v, wt) in adj[u]:
        if not visited[v]: push(heap, (wt, v))
if taken < V: report "disconnected"
```

With a binary heap this is **O(E log V)**. Note the same lazy-deletion trick used in Dijkstra: skip a popped node if already visited rather than paying for decrease-key.

### Prim's O(V²) array version for dense graphs

When the graph is dense (`E ≈ V²`), the heap's log factor and the churn of stale entries cost more than they save. The array version keeps `minEdge[v]` = cheapest known edge weight connecting `v` to the growing tree, and each round *scans* for the smallest unvisited `minEdge`:

```text
minEdge = [∞]*V; minEdge[0] = 0; inTree = [false]*V
mst_cost = 0
repeat V times:
    u = argmin over v not in tree of minEdge[v]   # O(V) linear scan
    inTree[u] = true; mst_cost += minEdge[u]
    for v not in tree:
        minEdge[v] = min(minEdge[v], weight(u, v)) # relax the frontier
```

`V` rounds × O(V) scan = **O(V²)**, independent of edge count — strictly better than O(E log V) = O(V² log V) on a complete graph. This is the version to write for Min Cost to Connect All Points.

## Variations & Alternatives

- **Min Cost to Connect All Points** builds a *complete* graph on coordinates: every pair is an edge, so `E = V²`. Sorting V² edges for Kruskal is wasteful; **Prim with the O(V²) array version** wins, scanning for the nearest unvisited point each round with no heap overhead.
- **Connecting Cities With Minimum Cost** is Kruskal verbatim on an explicit edge list.
- **Optimize Water Distribution in a Village** uses the **virtual-node trick**: model each well as an edge from a super-source node 0 to the house, then run ordinary MST — the well cost becomes just another candidate edge.
- **MST vs shortest-path tree** is the classic confusion. An MST minimizes *total* edge weight; a shortest-path tree (Dijkstra from a root) minimizes *root-to-node* distance. They differ: on a triangle with edges A–B=1, B–C=1, A–C=3, the MST is {AB, BC} (cost 2), but the shortest-path tree from A keeps A–C=3 because going through B costs 2 < 3 — no wait, it keeps A–B and B–C too here; a cleaner divergence: A–B=2, A–C=2, B–C=3 gives MST cost 4 using {AB, AC}, while a shortest-path tree from B wants the direct B–C=3 edge that the MST rejects. Different objectives, different trees.

> **Note:** MST algorithms need **undirected** graphs. The directed analogue (minimum arborescence) is Chu–Liu/Edmonds' algorithm — worth naming if asked, but rarely implemented in interviews.

## Where It Shows Up in Interviews

- **Min Cost to Connect All Points** (LC 1584): the standard direct ask; complete graph on points, favor Prim-array.
- **Connecting Cities With Minimum Cost** (LC 1135): plain Kruskal on an edge list; report -1 if disconnected.
- **Optimize Water Distribution in a Village** (LC 1168): the virtual-source-node MST transform.
- **Min Cost to Connect All Points** phrased as **minimum cabling/piping between facilities** — the same problem wearing a systems-design costume.
- **Find Critical and Pseudo-Critical Edges in MST** (LC 1489): advanced — run Kruskal excluding/forcing each edge to classify it; tests deep MST understanding.
- **Number of Operations to Make Network Connected** (LC 1319): counts spare edges vs components — an MST-flavored connectivity count.

## Trade-offs & Failure Modes

- **Kruskal on dense complete graphs.** `E = V²` edges to sort is O(V² log V); Prim-with-array is O(V²) and simpler here. Choosing Kruskal for Min Cost to Connect All Points is a common misstep.
- **Disconnected input.** If fewer than `V-1` edges get added, no spanning tree exists. Detect this (`edges_used < V-1`) and report it rather than silently returning a partial forest's cost.
- **Forgetting the cycle check in Kruskal.** Adding an edge without the DSU test builds cycles and blows the `V-1` invariant.
- **Lazy-deletion omission in Prim.** Without the `if visited[u]: continue` guard, stale heap entries get re-processed and cost double-counted.
- **Assuming MST is unique.** With duplicate edge weights there can be several MSTs of equal cost; code that "returns the MST" must not assume determinism.

## Interview Follow-up Questions

**"Kruskal or Prim for 1000 points in a plane — which and why?"**
Points in a plane form a complete graph, `E ≈ V² = 10⁶` edges. I'd use **Prim with the O(V²) array** implementation: it avoids building and sorting a million edges and has no heap overhead. Kruskal would pay O(V² log V) just to sort.

**"Is the MST unique? What condition guarantees it?"**
Not in general — equal-weight edges permit multiple MSTs of the same total cost. If **all edge weights are distinct**, the MST is unique, which follows directly from the cut property picking a single lightest crossing edge for every cut.

**"Prove the cut property in one direction."**
Take any MST `T` not containing the lightest edge `e` across some cut. Adding `e` forms a cycle with at least one other crossing edge `f`, and `weight(f) ≥ weight(e)`. Replacing `f` with `e` yields a spanning tree of weight ≤ `T`, so an MST containing `e` exists.

**"How is MST different from a shortest-path tree?"**
MST minimizes the sum of all chosen edges; a shortest-path tree minimizes each node's distance from a fixed root. They optimize different objectives and generally produce different trees — a heavy direct edge kept by Dijkstra for shortness may be rejected by MST for total cost.

**"Your graph gets a new cheaper edge added online — do you rebuild the MST?"**
No full rebuild: add the edge, find the cycle it forms with the current tree, and drop the heaviest edge on that cycle if the new edge is lighter. That's an O(V) path check, not an O(E log E) recompute.

## Resources

- [CP-Algorithms — Kruskal with DSU](https://cp-algorithms.com/graph/mst_kruskal_with_dsu.html) — Kruskal wired to union-find exactly as you'd implement it.
- [CP-Algorithms — Prim's algorithm](https://cp-algorithms.com/graph/mst_prim.html) — both the heap and O(V²) array variants with complexity trade-offs.
- [Min Cost to Connect All Points editorial](https://leetcode.com/problems/min-cost-to-connect-all-points/editorial/) — side-by-side Prim vs Kruskal on the canonical problem.
- [Wikipedia — Minimum spanning tree](https://en.wikipedia.org/wiki/Minimum_spanning_tree) — the cut and cycle properties stated formally.
- [USACO Guide — Minimum Spanning Trees](https://usaco.guide/gold/mst) — competitive framing with the virtual-node and critical-edge tricks.
- [NeetCode — Min Cost to Connect All Points](https://www.youtube.com/watch?v=f7JOBJIC-NA) — an animated Prim walkthrough that makes the frontier concept click.
