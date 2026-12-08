---
title: "Shortest Paths (Dijkstra, Bellman-Ford, 0-1 BFS)"
description: "Choosing the right shortest-path tool: lazy-deletion Dijkstra, Bellman-Ford's k-edge relaxation, and the deque trick for 0/1 weights."
order: 4
status: complete
chapterType: concept
difficulty: advanced
tags: [graphs, dijkstra, bellman-ford, shortest-path]
companies: [Google, Amazon, Meta, Uber, Bloomberg]
---

## What & Why

Shortest-path problems are less about coding one algorithm and more about **picking the right one from a family** — and interviews test that selection as hard as the implementation. The deciding factors are the edge weights: are they unweighted, `{0,1}`, non-negative, or possibly negative? Is there a hop limit? The wrong choice is either too slow or silently incorrect.

Memorize this decision table; saying it out loud is often half the answer:

| Situation | Tool | Time | Why |
|-----------|------|------|-----|
| Unweighted edges | **BFS** | O(V+E) | layers = distance |
| Weights ∈ {0, 1} | **0-1 BFS** (deque) | O(V+E) | front for 0, back for 1 |
| Non-negative weights | **Dijkstra** (heap) | O(E log V) | greedy settling is valid |
| Negative edges, general graph | **Bellman-Ford** | O(V·E) | detect reachable negative cycles |
| At most H edges | **Snapshot Bellman-Ford** | O(H·(V+E)) | copy V distances and scan E edges per round |
| DAG, even with negative edges | **Topological relaxation** | O(V+E) | every predecessor is processed first |
| All-pairs, small dense graph | **Floyd-Warshall** | O(V³) | DP over intermediate nodes |

The core reasoning interviewers probe: **why can't Dijkstra handle negative edges?** Dijkstra "settles" a node the first time it's popped, assuming no cheaper path can arrive later — true only when all weights are non-negative. A negative edge can make a longer-hop route cheaper *after* settling, breaking the invariant.

## How It Works

### Dijkstra with a heap and lazy deletion

Dijkstra grows a set of finalized nodes, always expanding the unsettled node with the smallest tentative distance. In an interview, use a **binary heap with lazy deletion** — push new `(dist, node)` pairs and skip stale pops — instead of a decrease-key operation most standard libraries don't expose.

```text
dist = [∞] * V;  dist[src] = 0
heap = [(0, src)]
while heap:
    d, u = pop_min(heap)
    if d > dist[u]: continue         # stale entry — lazy deletion
    for (v, w) in adj[u]:
        if dist[u] + w < dist[v]:
            dist[v] = dist[u] + w
            push(heap, (dist[v], v))  # may leave an older, larger entry behind
return dist
```

The `if d > dist[u]: continue` line is the whole trick: a node may sit in the heap multiple times, but only its smallest entry does real work; the guard takes O(1), but removing each stale entry from the heap still costs O(log E). The lazy heap can hold O(E) entries: auxiliary space is **O(V+E)** and time is **O(V + E log(E+1))**. For simple graphs this is commonly written O((V+E) log V). An indexed decrease-key heap can instead keep O(V) heap entries. This solves **Network Delay Time** (answer = max over `dist`) and grid problems like **Path With Minimum Effort** (relax on `max(pathEffort, |Δheight|)` instead of a sum).

```mermaid
flowchart TD
  A["dist[src]=0, push (0,src)"] --> B["pop node u with min dist"]
  B --> C{"d > dist[u]?"}
  C -->|"yes (stale)"| B
  C -->|"no"| D["relax each neighbor v"]
  D --> E{"dist[u]+w < dist[v]?"}
  E -->|"yes"| F["update dist[v], push (dist[v], v)"]
  E -->|"no"| G["skip"]
  F --> B
  G --> B
```

### Bellman-Ford: relax all edges V-1 rounds

Bellman-Ford makes no greedy assumption. It relaxes **every** edge, `V-1` times — enough for any shortest path (at most `V-1` edges) to propagate. A `V`-th round that still relaxes an edge from a finite-distance vertex proves a **negative cycle reachable from the source**. Only vertices reachable from such a cycle have unbounded-below distance; an unrelated destination can still have a finite shortest path.

```text
dist = [∞] * V; dist[src] = 0
repeat V-1 times:
    for (u, v, w) in edges:
        if dist[u] != ∞ and dist[u] + w < dist[v]:
            dist[v] = dist[u] + w
# one more pass: any relaxation ⇒ negative cycle reachable
```

This is O(V·E). The **per-round-copy variant** is what solves **Cheapest Flights Within K Stops**: bound the relaxation to `K+1` rounds and relax off a *snapshot* of the previous round's distances so each round adds at most one hop. Using live distances would let a single round chain multiple hops and violate the stop limit.

### 0-1 BFS: Dijkstra's answer at BFS cost

When every edge weight is 0 or 1, replace the heap with a **deque**: relaxing a 0-edge pushes to the **front**, a 1-edge to the **back**. The deque stays sorted by distance without a log factor, giving **O(V+E)**.

```text
dist = [∞]*V; dist[src]=0; dq = deque([src])
while dq:
    u = dq.popleft()
    for (v, w) in adj[u]:          # w ∈ {0,1}
        if dist[u] + w < dist[v]:
            dist[v] = dist[u] + w
            if w == 0: dq.appendleft(v) else: dq.append(v)
```

## Variations & Alternatives

- **Modified-state Dijkstra.** The heap key doesn't have to be an additive sum. **Swim in Rising Water** (LC 778) minimizes the *maximum* cell along the path; **Path With Maximum Probability** (LC 1514) maximizes a *product* of probabilities using a max-heap. The relaxation rule changes; the settling structure stays.
- **Floyd-Warshall** computes all-pairs shortest paths via DP: `dist[i][j] = min(dist[i][j], dist[i][k] + dist[k][j])` over every intermediate `k`. It's O(V³) but trivial to code and ideal when `V` is small and you need every pair — as in **Find the City With the Smallest Number of Neighbors at a Threshold Distance** (LC 1334).
- **Binary search + BFS/DFS** attacks threshold problems from another angle: guess a capacity/limit, check feasibility with a plain traversal, and binary-search the answer — see [binary-search-on-the-answer-space](/courses/dsa-daa/binary-search/binary-search-on-the-answer-space/). Often competitive with a modified Dijkstra and sometimes simpler.
- **A\*** adds a heuristic to Dijkstra to guide the search toward a target — worth name-dropping for pathfinding, but rarely required in coding rounds.
- **SPFA (queue-based Bellman-Ford)** only re-relaxes nodes whose distance actually changed, using a FIFO queue. It's fast on typical inputs but has the same O(V·E) worst case; mention it as a practical speedup, not a complexity improvement.

Reconstructing the *actual path* (not just the cost) works the same across all of these: keep a `parent[v]` set whenever you relax `v`, then walk parents back from the destination and reverse. Interviewers who ask "and return the route" are testing whether you tracked predecessors during relaxation rather than bolting it on afterward.

> **Pitfall:** The standard Dijkstra proof and complexity bound require non-negative weights. A finalized/visited implementation or early return at the target can be wrong with negative edges. The lazy code above permits re-expansion and may eventually correct distances without negative cycles, but loses the Dijkstra bound and can fail to terminate with a reachable negative cycle. Use Bellman-Ford for general negative-weight graphs, or topological relaxation for a DAG.

## Where It Shows Up in Interviews

- **Network Delay Time** (LC 743): the Dijkstra litmus test — single source, answer is the max finalized distance.
- **Cheapest Flights Within K Stops** (LC 787): the "why Dijkstra fails here" trap — the hop limit demands Bellman-Ford's bounded rounds or Dijkstra with `stops` in the state.
- **Path With Minimum Effort** (LC 1631): a grid secretly asking for Dijkstra with a `max`-relaxation, not plain BFS.
- **Swim in Rising Water** (LC 778): minimize the maximum along the path — modified-state Dijkstra.
- **Path With Maximum Probability** (LC 1514): multiplicative weights, max-heap Dijkstra.
- **Find the City With Smallest Number of Neighbors** (LC 1334): all-pairs on a small graph — Floyd-Warshall.
- **The Maze II** (LC 505): weighted BFS where a "roll" has variable cost — Dijkstra on rolling distance.

For the unweighted baseline and grid mechanics these build on, see [bfs-dfs-templates-and-grid-islands](/courses/dsa-daa/graphs/bfs-dfs-templates-and-grid-islands/).

## Trade-offs & Failure Modes

- **Negative edges break greedy settling.** The canonical counterexample: `A→B = 1`, `A→C = 2`, `C→B = -2`. Dijkstra settles `B` at 1, missing the true path `A→C→B` of cost 0. Have this drawn and ready.
- **Cheapest Flights with a naive visited set.** Marking a node "done" the first time you reach it prunes cheaper-but-longer paths that respect the stop limit. The fix: put `stops` (or hops used) *into the state*, so `(node, stops)` is what gets settled.
- **Forgetting the stale-pop guard in Dijkstra.** Without `if d > dist[u]: continue`, you re-expand nodes and can blow past the time budget on dense graphs.
- **Overflow.** Summing large weights or using a sentinel `∞` that isn't large enough can overflow or falsely relax. Use a safely large `INF` and guard `dist[u] == INF` before relaxing.
- **Floyd-Warshall on large V.** O(V³) is fine for V ≤ ~500 but hopeless at 10⁵ — don't reach for all-pairs when single-source suffices.

## Interview Follow-up Questions

**"Why does Dijkstra fail with negative weights? Draw the counterexample."**
Dijkstra finalizes a node on first pop, assuming no cheaper path arrives later — valid only for non-negative weights. With `A→B=1, A→C=2, C→B=-2`, it settles `B=1` and never revisits, missing the cost-0 path through `C`. A negative edge invalidates the greedy invariant.

**"K-stops constraint: why does plain Dijkstra's visited set break, and what state fixes it?"**
A node reachable cheaply in many hops may need to be reached more expensively in fewer hops to stay within the limit. Marking it visited once discards that option. Fix it by making the state `(node, stopsUsed)` so the same node is settled independently per hop count — or use Bellman-Ford bounded to `K+1` rounds.

**"When would you choose Bellman-Ford, and how do you detect a negative cycle?"**
For a general graph with negative edges, it provides a reliable single-source algorithm. A DAG instead allows O(V+E) topological relaxation. After `V-1` rounds, any relaxation from a finite-distance vertex proves a reachable negative cycle. Only destinations reachable from that cycle lack a finite minimum.

**"You need all-pairs shortest paths on 300 nodes — which algorithm?"**
Floyd-Warshall: O(V³) ≈ 2.7×10⁷ relaxation attempts; check the language and time budget, and it's far simpler than running Dijkstra from every source. I'd only prefer V Dijkstras if the graph were large and sparse.

**"How does 0-1 BFS get Dijkstra's answer without a heap?"**
With weights in `{0,1}`, the deque holds at most two distinct distance values at once. Pushing 0-edges to the front and 1-edges to the back keeps it sorted by distance implicitly, so each node is finalized in FIFO-by-distance order — O(V+E), no log factor.

## Resources

- [CP-Algorithms — Dijkstra](https://cp-algorithms.com/graph/dijkstra.html) and [Dijkstra sparse](https://cp-algorithms.com/graph/dijkstra_sparse.html) — the heap/lazy-deletion template and complexity discussion.
- [CP-Algorithms — Bellman-Ford](https://cp-algorithms.com/graph/bellman_ford.html) — relaxation rounds and negative-cycle detection.
- [CP-Algorithms — 0-1 BFS](https://cp-algorithms.com/graph/01_bfs.html) — the deque trick with correctness argument.
- [CP-Algorithms — Floyd-Warshall](https://cp-algorithms.com/graph/all-pair-shortest-path-floyd-warshall.html) — the all-pairs DP and its intermediate-node ordering.
- [Network Delay Time editorial](https://leetcode.com/problems/network-delay-time/editorial/) — Dijkstra, Bellman-Ford, and Floyd-Warshall all applied to one problem.
- [NeetCode — Cheapest Flights Within K Stops](https://www.youtube.com/watch?v=5eIK3zUdYmE) — walks through exactly why the visited set fails and how state fixes it.
