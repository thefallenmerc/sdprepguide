---
title: "Topological Sort & Cycle Detection"
description: "Kahn's indegree BFS and DFS three-coloring on DAGs: Course Schedule I/II, Alien Dictionary, Find Eventual Safe States, and why 'a valid ordering exists iff the graph is a DAG.'"
order: 2
status: complete
chapterType: concept
difficulty: intermediate
tags: [graphs, topological-sort, cycle-detection, dag, kahn]
companies: [Amazon, Google, Meta, Microsoft, Airbnb]
---

## What & Why

Whenever a problem is about **ordering things under dependency constraints** — take these courses before those, build these modules before their dependents, install packages respecting requirements, schedule tasks — you are looking at a topological sort in disguise. Recognizing the disguise is most of the solve.

A **topological order** of a directed graph is a linear ordering of its vertices such that for every edge `u → v`, `u` comes before `v`. The central theorem ties two questions together:

> A topological ordering exists **if and only if** the directed graph is a **DAG** (directed acyclic graph). A cycle means some node must come before itself, which is impossible.

That equivalence is why "can you finish all courses?" (cycle detection) and "give an order to finish all courses" (topological sort) are the *same computation* — one returns a boolean, the other returns the order it built along the way.

> **Interview tip:** The framing sentence "This is a dependency-ordering problem, so it's a topological sort, and it's solvable exactly when the dependency graph has no cycle" instantly signals you've classified the problem correctly. Say it before you write code.

## How It Works

There are two standard algorithms. Know both; be ready to justify the one you pick.

### Kahn's algorithm (BFS on indegrees)

Intuition: a node with **indegree 0** has no unmet prerequisites, so it can go next. Emit it, remove its outgoing edges (decrementing neighbors' indegrees), and repeat.

```
from collections import deque

def topo_kahn(n, adj):
    indeg = [0] * n
    for u in range(n):
        for v in adj[u]:
            indeg[v] += 1
    q = deque(u for u in range(n) if indeg[u] == 0)
    order = []
    while q:
        u = q.popleft()
        order.append(u)
        for v in adj[u]:
            indeg[v] -= 1
            if indeg[v] == 0:
                q.append(v)
    # Cycle check: if we couldn't emit every node, a cycle blocked us.
    return order if len(order) == n else []   # [] signals "cycle exists"
```

The cycle test is elegant: if `len(order) < n`, the leftover nodes form (or feed into) a cycle where every node kept a positive indegree forever.

### DFS three-coloring

Color each node **white** (unvisited), **gray** (on the current recursion stack), or **black** (fully explored). During DFS, encountering a **gray** node means you've looped back onto your own path — a cycle. The topological order is the **reverse of DFS post-order** (finish times).

```
WHITE, GRAY, BLACK = 0, 1, 2

def topo_dfs(n, adj):
    color = [WHITE] * n
    order = []
    has_cycle = False
    def dfs(u):
        nonlocal has_cycle
        color[u] = GRAY
        for v in adj[u]:
            if color[v] == GRAY:            # back edge → cycle
                has_cycle = True
            elif color[v] == WHITE:
                dfs(v)
        color[u] = BLACK
        order.append(u)                     # post-order
    for u in range(n):
        if color[u] == WHITE:
            dfs(u)
    return [] if has_cycle else order[::-1]  # reverse post-order
```

> **Pitfall:** A two-color scheme (visited / not-visited) does **not** detect cycles in a directed graph. Seeing an already-visited node could mean it's a *cross edge* to a fully finished subtree, which is perfectly legal in a DAG. You need the third color (gray = "still on my stack") to distinguish "loop back onto my path" from "already done, harmless."

```mermaid
flowchart LR
  A[Prereqs] --> B[Course A]
  A --> C[Course B]
  B --> D[Course C]
  C --> D
  D --> E[Capstone]
  classDef n fill:#1f6feb,stroke:#0b3d91,color:#fff
  class A,B,C,D,E n
```

A valid order for this DAG: `Prereqs, Course A, Course B, Course C, Capstone`. Add an edge `Capstone → Prereqs` and no order exists — Kahn's would emit fewer than 5 nodes; DFS would hit a gray node.

### Directed vs undirected cycle detection

These are genuinely different and a classic trap:

| Graph type | How to detect a cycle |
|------------|----------------------|
| **Directed** | Kahn's (`len(order) < n`) **or** DFS gray-node (back edge) |
| **Undirected** | DFS tracking the **parent**: a visited neighbor that isn't your parent is a cycle. Or use **union-find**: an edge whose endpoints already share a component closes a cycle |

The undirected subtlety: the edge back to your immediate parent is not a cycle, it's the same edge you just came down. You must exclude the parent, not merely check "visited."

## Variations & Alternatives

- **Alien Dictionary** — the hard-mode application. You're given words sorted in an unknown alphabet; derive the letter ordering. Build the graph by comparing **adjacent word pairs**, find the first differing character, and add edge `c1 → c2`. Then toposort the letters. This is a graph-*construction* problem wearing a toposort hat.
- **Lexicographically smallest topological order** — replace Kahn's plain queue with a **min-heap**. Among all currently-zero-indegree nodes, always emit the smallest.
- **Toposort as a DP substrate** — **Longest Increasing Path in a Matrix** and "longest path in a DAG" process nodes in topological order so that when you compute a node's value, all its dependencies are already final. DAG longest-path is linear-time; on a general graph it's NP-hard.
- **Find Eventual Safe States** — a node is "safe" if every path from it reaches a terminal (no cycle downstream). This is cycle detection reframed: safe nodes are exactly those not part of, and not leading into, any cycle.

## Where It Shows Up in Interviews

| Problem | LeetCode | One-line approach |
|---------|----------|-------------------|
| Course Schedule | 207 | Kahn's; return `len(order) == n` (can all be finished?) |
| Course Schedule II | 210 | Kahn's; return `order` or `[]` if a cycle blocks it |
| Alien Dictionary | 269 | Build edges from adjacent word pairs, toposort the letters |
| Find Eventual Safe States | 802 | DFS coloring or Kahn's on the reversed graph |
| Longest Increasing Path in a Matrix | 329 | DFS + memo (implicit topo order over the DAG of increasing moves) |
| Parallel Courses | 1136 | Kahn's by levels; answer = number of BFS layers |
| Minimum Height Trees | 310 | Repeatedly peel leaves (Kahn's-flavored) until ≤2 centers remain |

Course Schedule I/II are top-frequency; Alien Dictionary is a famous senior-round hard precisely because the toposort is easy and the *graph construction* is where candidates stumble.

## Trade-offs & Failure Modes

- **Kahn's vs DFS** — Kahn's is iterative (no stack-overflow risk), naturally reports cycles via the node count, and generalizes to "process by levels." DFS is recursive, produces the order via post-order naturally, and reuses the coloring machinery you already know from cycle detection. Pick one, but be able to write both.
- **Alien Dictionary edge cases** — two pitfalls: (1) the **prefix violation** where `"abc"` appears *before* `"ab"` — that's an invalid input (a longer word cannot precede its own prefix), return `""`; (2) letters that appear but are never constrained relative to others — they can go anywhere, so include all seen letters as nodes even if they have no edges.
- **Multiple valid orders** — most dependency graphs admit many topological orders. If the problem wants a *specific* one (lexicographically smallest, or shortest schedule), that's an added constraint requiring a heap or level-BFS, not the plain algorithm.
- **Disconnected graphs** — Kahn's handles them automatically (all indegree-0 nodes seed the queue). DFS must loop over every node to launch from each unvisited component.
- **Self-loop** — an edge `u → u` is a cycle of length 1; both methods must catch it. In DFS, `u` is gray when you re-enter it.

## Interview Follow-up Questions

**"How does your solution detect that no valid ordering exists?"**
In Kahn's, if the emitted order has fewer than `n` nodes, some nodes never reached indegree 0 — they're trapped in or behind a cycle. In DFS, encountering a gray (on-stack) node is a back edge, which is a cycle. Either way I return the "impossible" sentinel.

**"Multiple valid orders exist — return the lexicographically smallest."**
Swap Kahn's FIFO queue for a min-heap. Whenever several nodes have indegree 0, always pop the smallest. This greedily commits to the smallest available node at each step, which yields the lexicographically minimal order.

**"Why doesn't a plain visited-set detect cycles in a directed graph?"**
Because a node can be legitimately re-encountered as a cross or forward edge to an already-finished subtree — that's not a cycle. Only a node still *on the current DFS stack* (gray) indicates a back edge. You need three states, not two.

**"You have 10⁵ courses and want the minimum number of semesters, taking any number of eligible courses per semester."**
Level-order Kahn's: each BFS layer is one semester. Seed with all indegree-0 courses, process the whole layer, then the newly-freed courses form the next layer. The number of layers is the minimum semesters (Parallel Courses).

**"How would you detect a cycle in an undirected graph, and why is it different?"**
DFS while tracking each node's parent: a visited neighbor that isn't the parent means a cycle. The difference is that the edge back to your immediate parent is the same edge you arrived on, not a cycle — so a naive "visited neighbor = cycle" check gives false positives. Union-find is the clean alternative: any edge joining two already-connected nodes closes a cycle.

**"Kahn's gives one valid order; is it stable / deterministic?"**
Only up to the queue discipline. With a plain FIFO queue the output depends on insertion order; with a heap it's deterministic and lexicographically smallest. State which guarantee you need.

## Resources

- [CP-Algorithms: Topological Sorting](https://cp-algorithms.com/graph/topological-sort.html) — clean DFS-based derivation and the DAG equivalence.
- [CP-Algorithms: Checking a graph for acyclicity](https://cp-algorithms.com/graph/finding-cycle.html) — directed and undirected cycle detection side by side, the exact distinction interviewers probe.
- [LeetCode Course Schedule II editorial](https://leetcode.com/problems/course-schedule-ii/editorial/) — both Kahn's and DFS solutions with cycle handling.
- [NeetCode — Course Schedule](https://neetcode.io/problems/course-schedule) — DFS-coloring walkthrough with the recursion trace drawn out.
- [William Fiset — Topological Sort](https://www.youtube.com/watch?v=eL-KzMXSXXI) — Kahn's and DFS post-order explained with animations.
- [Tushar Roy — Topological Sort](https://www.youtube.com/watch?v=ddTC4Zovtbc) — a concise indegree-based walkthrough good for interview prep.
