---
title: "Strongly Connected Components"
description: "Kosaraju and Tarjan at concept depth, the condensation DAG, and the related bridge-finding behind Critical Connections in a Network."
order: 7
status: complete
chapterType: concept
difficulty: advanced
tags: [graphs, scc, tarjan, bridges]
companies: [Google, Meta, Amazon, Microsoft, Databricks]
---

## What & Why

A **strongly connected component** (SCC) of a directed graph is a maximal set of nodes where every node can reach every other. SCCs partition the vertices, and **condensing each SCC into a single super-node leaves a DAG** — the condensation graph — which you can topologically sort. That transform is the payoff: cyclic mutual dependencies collapse into acyclic blocks you can then reason about linearly.

The interview reality is honest: you will rarely be asked to type out full Tarjan under time pressure. But the *concept* unlocks a class of questions — "which microservices form a dependency cycle?", "which modules can't be built independently?" — and its low-link machinery directly powers **bridge-finding**, which does get asked (Critical Connections). Know it well enough to explain and to recognize.

| Concept | Applies to | Detects |
|---------|-----------|---------|
| **SCC** (Tarjan/Kosaraju) | directed graphs | maximal mutually-reachable clusters |
| **Bridge** | undirected graphs | an edge whose removal disconnects the graph |
| **Articulation point** | undirected graphs | a vertex whose removal disconnects the graph |
| **Plain components** | undirected graphs | connectivity (use DFS or DSU, not SCC) |

## How It Works

### Kosaraju — two passes, easy to explain

Kosaraju is the algorithm to reach for when you want something you can narrate flawlessly:

```text
1. DFS the graph, pushing each node onto a stack when it FINISHES
   (post-order / decreasing finish time)
2. Transpose the graph (reverse every edge)
3. Pop nodes from the stack; run DFS on the transpose from each unvisited node
   — every DFS tree in this pass is exactly one SCC
```

Why does this isolate SCCs? The node with the latest finish time lies in a "source" SCC of the condensation. Reversing all edges makes that source a *sink*, so a DFS from it in the transpose is trapped inside its own SCC — it cannot leak into another component. Repeating in decreasing finish order peels off one SCC at a time. Total cost: two full traversals, **O(V+E)**.

```mermaid
flowchart LR
  A["Pass 1: DFS original,<br/>record finish order"] --> B["Transpose:<br/>reverse all edges"]
  B --> C["Pass 2: DFS transpose in<br/>decreasing finish order"]
  C --> D["Each DFS tree = one SCC"]
```

### Tarjan — one pass with low-links

Tarjan finds all SCCs in a **single DFS** using three ingredients per node: a **discovery index** `disc[u]` (the order it was first visited), a **low-link** `low[u]` (the smallest index reachable from `u`'s subtree via tree edges plus at most one back edge), and an explicit **stack** of nodes in the current exploration.

```text
disc[u] = low[u] = index++;  push u; onStack[u] = true
for v in adj[u]:
    if v unvisited:
        dfs(v)
        low[u] = min(low[u], low[v])        # tree edge: absorb child's low
    else if onStack[v]:
        low[u] = min(low[u], disc[v])        # back edge: use DISCOVERY, not low
if low[u] == disc[u]:                        # u is an SCC root
    pop the stack down to and including u → that set is one SCC
```

When `low[u] == disc[u]`, nothing in `u`'s subtree reaches above `u`, so `u` roots an SCC; everything above it on the stack forms that component. The subtlety that trips everyone: on a **back edge** you update with `disc[v]`, not `low[v]`. Also O(V+E), with a better constant than Kosaraju since it's one pass and needs no transpose.

### The condensation DAG and why it matters

Once SCCs are labeled, **contract each component to a single node** and keep an edge between super-nodes wherever an edge crossed between their components. The result is guaranteed acyclic — if two super-nodes had edges both ways, their components would be mutually reachable and hence the *same* SCC. That contradiction is the proof the condensation is a DAG.

The payoff is concrete. Suppose you have a build/import graph and want a safe build order: raw toposort fails because cycles have no valid order. Condense first — every cyclic knot becomes one super-node (build those files together), and the condensation *does* toposort. Longest-path or reachability DP then runs cleanly over the super-nodes. See [topological-sort-and-cycle-detection](/courses/dsa-daa/graphs/topological-sort-and-cycle-detection/) for the ordering step.

## Variations & Alternatives

For the full undirected algorithm, including root handling and parallel edges, see [Bridges & Articulation Points](/courses/dsa-daa/graphs/bridges-and-articulation-points/).

- **Bridges and articulation points** reuse the exact same low-link idea on *undirected* graphs. An edge `(u, v)` where `v` is a child of `u` is a **bridge iff `low[v] > disc[u]`** — the subtree at `v` has no back edge climbing to `u` or above, so cutting `(u, v)` disconnects it. This is the engine behind **Critical Connections in a Network**.
- **2-SAT via SCC** is the famous theoretical application: build an implication graph on literals, and the formula is satisfiable iff no variable `x` and its negation `¬x` land in the same SCC. Name-drop it with that one-sentence criterion.
- **Undirected connectivity** does *not* need SCC machinery. Plain DFS/BFS ([bfs-dfs-templates-and-grid-islands](/courses/dsa-daa/graphs/bfs-dfs-templates-and-grid-islands/)) or union-find ([union-find](/courses/dsa-daa/graphs/union-find/)) finds components far more simply — reaching for Tarjan there signals you've missed the simpler tool.
- **Condensation + topological sort.** Once SCCs are found, the condensation DAG can be toposorted; see [topological-sort-and-cycle-detection](/courses/dsa-daa/graphs/topological-sort-and-cycle-detection/) for what an ordering over those super-nodes buys you (e.g. longest dependency chain, reachability DP).

> **Deep dive:** "Which services form a dependency cycle" is literally "find SCCs of size > 1 in the call/import graph." Each such SCC is a set of modules that must be built, deployed, or reasoned about together — the condensation tells you the safe build order for the rest.

## Where It Shows Up in Interviews

- **Critical Connections in a Network** (LC 1192): the practical hard from this family — find all bridges via low-links; removing any bridge splits the network.
- **Course Schedule** (LC 207) / **Course Schedule II** (LC 210): cycle detection and ordering — a self-loop-free DAG has all-singleton SCCs; the toposort connection.
- **Redundant Connection II** (LC 685): directed cycle + in-degree reasoning, adjacent to SCC thinking.
- **Number of Provinces** (LC 547): undirected — the *contrast* case where DSU beats SCC machinery.
- **Verbal system-design pushes:** "find modules that can't be built independently" or "detect cyclic service dependencies" → SCC condensation, stated conceptually.
- **Find Eventual Safe States** (LC 802): nodes not in or leading to a cycle — reverse-graph / SCC-flavored reasoning.

## Trade-offs & Failure Modes

- **Kosaraju vs Tarjan.** Kosaraju is easier to explain and get right live, but pays for a transpose and two passes. Tarjan is one pass with a lower constant but is easy to fumble — pick Kosaraju under pressure unless you've drilled Tarjan.
- **The low-link update bug.** On a back edge to an on-stack node, use `disc[v]`; using `low[v]` there can wrongly merge separate SCCs. This is the single line most candidates get wrong.
- **Recursion depth.** DFS on a graph with 10⁵+ nodes can blow the call stack; mention an explicit-stack iterative DFS as the mitigation. Kosaraju's two recursive passes make this twice as likely — another reason the iterative form matters on large inputs.
- **Confusing "finish time" with "discovery time" in Kosaraju.** Pass one must push nodes in *post-order* (when DFS returns from them), not when first seen. Ordering the second pass by discovery time silently produces wrong components.
- **Applying SCC to undirected graphs.** SCCs are a *directed* concept; on undirected graphs "strongly connected" collapses to plain connected — use DSU/DFS and don't over-engineer.
- **Forgetting `onStack`.** In Tarjan, only relax against a neighbor that's still on the stack; a cross edge to an already-completed SCC must not affect `low[u]`.

## Interview Follow-up Questions

**"Why does reverse finishing order on the transposed graph isolate SCCs?"**
The last-finishing node sits in a source SCC of the condensation. Transposing turns that source into a sink, so a DFS from it in the transpose stays trapped within its own SCC. Processing in decreasing finish order guarantees each DFS tree in pass two is exactly one component.

**"What's the difference between a bridge and an edge inside a cycle, in low-link terms?"**
For a tree edge `(u, v)`, if `low[v] > disc[u]` the subtree at `v` has no back edge reaching `u` or above — so the edge is a bridge. If `low[v] ≤ disc[u]`, some back edge climbs past `u`, meaning `(u, v)` lies on a cycle and its removal disconnects nothing.

**"When would you condense a graph into its SCCs?"**
When cyclic dependencies obstruct linear reasoning — building a dependency ordering, longest-path DP, or reachability. Collapsing each SCC to a super-node yields a DAG you can toposort, after which per-component logic proceeds acyclically.

**"Tarjan or Kosaraju — which do you write and why?"**
For a whiteboard I'd usually explain Kosaraju: two DFS passes plus a transpose is easy to state and verify. If the interviewer wants one pass or the transpose is expensive to build, I'd switch to Tarjan and be careful with the `disc[v]`-on-back-edge rule.

**"How does SCC decide 2-SAT satisfiability?"**
Build an implication graph: each clause `(a ∨ b)` adds `¬a → b` and `¬b → a`. The formula is satisfiable iff no variable and its negation share an SCC; if they do, `x → ¬x → x` forces a contradiction.

## Resources

- [CP-Algorithms — Strongly Connected Components (Kosaraju)](https://cp-algorithms.com/graph/strongly-connected-components.html) — the two-pass algorithm and condensation graph in full.
- [CP-Algorithms — Bridge Searching](https://cp-algorithms.com/graph/bridge-searching.html) — the `low[v] > disc[u]` bridge criterion derived carefully.
- [Critical Connections editorial](https://leetcode.com/problems/critical-connections-in-a-network/editorial/) — bridge-finding from low-links on the canonical LC hard.
- [Wikipedia — Tarjan's SCC algorithm](https://en.wikipedia.org/wiki/Tarjan%27s_strongly_connected_components_algorithm) — precise low-link definitions and the on-stack invariant.
- [CP-Algorithms — 2-SAT](https://cp-algorithms.com/graph/2SAT.html) — the SCC-based satisfiability criterion spelled out.
- [William Fiset — SCC (Tarjan) video](https://www.youtube.com/watch?v=wUgWX0nc4NY) — a clean animated trace of discovery indices and low-links.
