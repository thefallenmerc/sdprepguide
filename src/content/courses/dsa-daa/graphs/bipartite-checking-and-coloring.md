---
title: "Bipartite Checking & Coloring"
description: "Two-coloring with BFS/DFS and the odd-cycle criterion: Is Graph Bipartite?, Possible Bipartition, and the union-find alternative."
order: 6
status: complete
chapterType: concept
difficulty: intermediate
tags: [graphs, bipartite, coloring, bfs]
companies: [Meta, Amazon, Google, Microsoft, Adobe]
---

## What & Why

A graph is **bipartite** if its nodes split into two groups with **every edge crossing** between them and none inside a group. That's the model behind a whole class of interview prompts: "divide people who dislike each other into two rooms," "assign tasks to two servers so conflicting tasks never share one," "can these items be 2-colored?" When you hear *"split into two sides such that every conflict is between sides,"* think bipartite.

The theorem doing all the work is short: **a graph is bipartite iff it contains no odd-length cycle.** An even cycle alternates colors and closes cleanly; an odd cycle forces two adjacent nodes to share a color, which is a contradiction. So the algorithmic question "is it bipartite?" reduces to "can I 2-color it without a conflict?" — solvable in a single linear traversal.

| Approach | Mechanism | Complexity | Best when |
|----------|-----------|------------|-----------|
| **BFS/DFS 2-coloring** | alternate colors along edges | O(V+E) | edges given directly |
| **Parity union-find** | union each node with its neighbors' "enemies" | O(E·α(V)) | conflict-pair / DSU-flavored inputs |

The complexity win over any brute-force partition search (which would be exponential in the number of nodes) is total: one pass, O(V+E), no backtracking.

## How It Works

### BFS/DFS two-coloring

Assign the start node color 0. Every neighbor must get the opposite color. Propagate; if you ever try to color an already-colored node with the *wrong* color, an odd cycle exists and the graph is not bipartite.

```text
color = [-1] * n            # -1 = uncolored
for start in range(n):      # handle disconnected components
    if color[start] != -1: continue
    color[start] = 0
    queue = [start]
    while queue:
        u = queue.pop_front()
        for v in adj[u]:
            if color[v] == -1:
                color[v] = 1 - color[u]   # opposite color
                queue.push(v)
            else if color[v] == color[u]:
                return false               # same color across an edge → odd cycle
return true
```

The critical discipline: **color a node when you enqueue it, not when you dequeue it.** If you mark on dequeue, the same node can be pushed by two neighbors before either is processed, producing a phantom "conflict" that isn't real — a subtle bug covered below.

```mermaid
flowchart TD
  A["Pick uncolored start,<br/>color it 0"] --> B["BFS: pop u"]
  B --> C{"neighbor v colored?"}
  C -->|"no"| D["color v = 1 - color[u], enqueue"]
  C -->|"yes, same as u"| E["conflict → NOT bipartite"]
  C -->|"yes, opposite"| F["consistent, skip"]
  D --> B
  F --> B
```

Time is **O(V+E)**, space O(V) for the color array and queue. DFS works identically — recurse with the flipped color and check consistency on each edge.

### Handling disconnected graphs

A single BFS only certifies one component. **A bipartite component says nothing about the rest of the graph.** The outer `for start in range(n)` loop restarts coloring from every still-uncolored node so all components are checked — omitting it is the most common correctness bug on **Is Graph Bipartite?**, where the input is an adjacency list that may be disconnected.

### Union-find alternative (parity DSU)

**Possible Bipartition** gives dislike-pairs and asks whether people split into two groups. Instead of coloring, use union-find ([union-find](/courses/dsa-daa/graphs/union-find/)): for each person `u`, all of `u`'s enemies must end up in the *same* group as each other (the group opposite `u`). So iterate `u`'s dislike list and union all those enemies together; if `u` ever shares a set with one of its own enemies, bipartition is impossible.

```text
for u in people:
    for v in dislikes[u]:
        if find(u) == find(v): return false     # u and enemy already grouped
        union(dislikes[u][0], v)                # all of u's enemies unite
return true
```

This is the general **parity-DSU** technique: DSU with the extra semantics that certain pairs must be *separated*, encoded by grouping their mutual enemies.

A cleaner encoding some prefer doubles the universe: for `n` people, create `2n` DSU slots where slot `v` means "v on side A" and slot `v+n` means "v on side B." For each dislike `(u, v)`, union `u` with `v+n` and `v` with `u+n` — "if u is on A, v is on B, and vice versa." The graph fails bipartition exactly when some `u` and `u+n` end up in the same set, i.e. a node is forced onto both sides. This "clause doubling" is the same idea that underpins 2-SAT via SCC, and it generalizes to any binary must-differ constraint.

> **Interview tip:** State the odd-cycle theorem up front — "bipartite iff no odd cycle, which I'll check by 2-coloring in one BFS pass." It shows you know *why* the algorithm is correct, not just the mechanics.

## Variations & Alternatives

- **2-coloring is easy; 3-coloring is NP-complete.** Deciding whether a graph needs at most 3 colors has no known polynomial algorithm — the jump from 2 to 3 is the boundary between P and NP for graph coloring. This is a clean bridge back to [p-np-and-what-to-say-in-an-interview](/courses/dsa-daa/analysis-and-design/p-np-and-what-to-say-in-an-interview/): if an interviewer mutates a bipartite question into "3 groups," flag that you've crossed into NP-complete territory and pivot to heuristics or constraints.
- **Coloring as constraint propagation.** Two-coloring is the simplest constraint-satisfaction problem: each edge is a "must differ" constraint, and BFS propagates forced assignments with no search. Harder CSPs need [backtracking/constraint-problems](/courses/dsa-daa/backtracking/constraint-problems/).
- **Bipartite unlocks matching.** Once you know a graph is bipartite, maximum-matching algorithms (Hopcroft–Karp, or König's theorem for min vertex cover) apply — worth naming as the "what comes next" if the interviewer pushes toward assignment problems.
- **BFS vs DFS coloring.** They're interchangeable for correctness and both O(V+E); DFS is terser to write recursively, BFS avoids deep recursion on large graphs. Pick DFS when the adjacency structure is small and you want fewer lines, BFS when stack depth is a concern — the same trade-off as any traversal in [bfs-dfs-templates-and-grid-islands](/courses/dsa-daa/graphs/bfs-dfs-templates-and-grid-islands/).

## Where It Shows Up in Interviews

- **Is Graph Bipartite?** (LC 785): the direct 2-coloring check on a possibly-disconnected adjacency list — the disconnected-components trap.
- **Possible Bipartition** (LC 886): dislike pairs; solvable by coloring *or* parity union-find.
- **Flower Planting With No Adjacent** (LC 1042): a coloring cousin (bounded degree guarantees a greedy solution — contrast with true bipartite checking).
- **Divide tasks across two servers** with conflict pairs — the hidden bipartite question dressed as system design.
- **Cat and Mouse / graph-parity puzzles**: parity coloring arguments appear as a subroutine.
- **Determine if two groups can be formed** from a friend/enemy list — Possible Bipartition reworded.

## Trade-offs & Failure Modes

- **Forgetting disconnected components.** One bipartite component doesn't certify the graph; loop over all start nodes. This is the top failure on LC 785.
- **Coloring on dequeue instead of enqueue.** Mark a node's color the moment you enqueue it. Marking on dequeue lets two neighbors both enqueue it uncolored, then flag a false conflict.
- **Self-loops.** An edge from a node to itself makes bipartiteness impossible (a node can't differ from itself) — guard for it if the input allows self-loops.
- **Directed-graph confusion.** Bipartiteness is an undirected concept; if handed a directed graph, treat edges as undirected for the coloring or clarify the intent.
- **Reaching for coloring when 3+ groups are needed.** The pattern only decides 2 groups. More groups = general graph coloring = NP-complete; don't try to extend the BFS.

## Interview Follow-up Questions

**"Prove the odd-cycle criterion in one direction."**
If a graph is bipartite with parts A and B, any cycle must alternate A, B, A, B, … and return to its start — which only closes if the number of edges is even. Hence a bipartite graph has no odd cycle; contrapositive, an odd cycle forces two adjacent nodes into the same part, breaking bipartiteness.

**"Return the actual two groups, and what do you output when it's impossible?"**
After coloring, bucket nodes by color 0 vs color 1 — those are the two groups. If coloring hits a same-color edge, no valid bipartition exists; return an explicit failure signal (empty result / `false`) rather than a partial split, since a partial answer would be incorrect.

**"How would you switch your coloring solution to union-find?"**
Encode "u and v must differ" by unioning each of u's neighbors together (they all share the side opposite u). Before each union, check `find(u) == find(v)`; if a node ends up in the same set as its own neighbor, it's not bipartite. That's parity-DSU.

**"What changes if the graph is disconnected?"**
Nothing about correctness, but you must restart the coloring from every uncolored node — each component is independently 2-colored, and the graph is bipartite only if *all* components are.

**"The interviewer bumps it to three servers / three colors — now what?"**
That's graph 3-coloring, which is NP-complete — no known polynomial algorithm. I'd say so explicitly, then either exploit special structure (planar graphs are 4-colorable, bounded-degree graphs have greedy bounds) or fall back to backtracking with pruning for small inputs.

## Resources

- [Is Graph Bipartite? editorial](https://leetcode.com/problems/is-graph-bipartite/editorial/) — BFS and DFS coloring with the disconnected-components handling made explicit.
- [CP-Algorithms — Bipartite Check](https://cp-algorithms.com/graph/bipartite-check.html) — the odd-cycle criterion and a clean two-coloring implementation.
- [Possible Bipartition editorial](https://leetcode.com/problems/possible-bipartition/editorial/) — the same problem via coloring and via union-find, side by side.
- [Wikipedia — Bipartite graph](https://en.wikipedia.org/wiki/Bipartite_graph) — the theory, including the connection to matching and König's theorem.
- [Wikipedia — Graph coloring](https://en.wikipedia.org/wiki/Graph_coloring) — where 2-coloring sits relative to the NP-complete general problem.
- [NeetCode — Is Graph Bipartite?](https://www.youtube.com/watch?v=mev55LTubXE) — an animated BFS-coloring walkthrough with the conflict case shown.
