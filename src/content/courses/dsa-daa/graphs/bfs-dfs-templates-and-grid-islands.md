---
title: "BFS/DFS Templates & Grid Islands"
description: "One BFS and one DFS template that cover most graph interviews: adjacency vs grid representations, the visited discipline, flood fill, and multi-source BFS from Number of Islands to Rotting Oranges."
order: 1
status: complete
chapterType: concept
difficulty: beginner
tags: [graphs, bfs, dfs, grid, flood-fill, connected-components]
companies: [Amazon, Google, Meta, Microsoft, Bloomberg]
---

## What & Why

Almost every graph question an interviewer asks reduces to two traversals: breadth-first search (BFS) and depth-first search (DFS). If you internalize one clean template for each and the rule for when to reach for which, you can solve the majority of "easy" and "medium" graph problems without inventing anything on the spot. The remaining hard problems layer structure on top of these two skeletons.

The single most valuable realization is this: **a grid is a graph with implicit edges.** A cell `(r, c)` is a node; its neighbors are the up/down/left/right cells that exist and satisfy some condition (same color, land not water, passable). You never build an adjacency list — the edges are computed on the fly from a direction array. Once you see grids this way, "Number of Islands," "Flood Fill," "Rotting Oranges," and "01 Matrix" stop being separate puzzles and become the same traversal with different seeding and stopping rules.

The choice between BFS and DFS is the first signal you send in an interview:

| Goal | Use | Why |
|------|-----|-----|
| Shortest path / fewest steps in an **unweighted** graph | BFS | First time you reach a node is via a shortest path |
| Reachability, connected components, "does a path exist" | DFS or BFS | Either explores the whole component |
| Structure: cycles, topological order, bridges | DFS | The recursion stack *is* the current path |
| Level-by-level processing, multi-source spread | BFS | Layers correspond to distance |

> **Interview tip:** Say why you picked the traversal before you code. "This asks for the minimum number of moves and every move costs 1, so BFS gives the answer the moment I dequeue the target" is a stronger opening than silently writing a queue.

## How It Works

### Representations

An **adjacency list** is the default for explicit graphs. Build it once from an edge list, then traverse:

```
adj = defaultdict(list)
for u, v in edges:
    adj[u].append(v)
    adj[v].append(u)   # omit this line for a directed graph
```

For **grids**, don't materialize edges. Use a delta array and bounds-check:

```
DIRS = [(-1, 0), (1, 0), (0, -1), (0, 1)]        # 4-directional
# DIRS8 adds the four diagonals for 8-connectivity
def neighbors(r, c, R, C):
    for dr, dc in DIRS:
        nr, nc = r + dr, c + dc
        if 0 <= nr < R and 0 <= nc < C:
            yield nr, nc
```

### BFS template (iterative, the only sane way)

```
from collections import deque

def bfs(start, adj):
    seen = {start}                 # mark on ENQUEUE, not dequeue
    q = deque([start])
    dist = {start: 0}
    while q:
        node = q.popleft()
        for nxt in adj[node]:
            if nxt not in seen:
                seen.add(nxt)      # <-- mark here
                dist[nxt] = dist[node] + 1
                q.append(nxt)
    return dist
```

### DFS template (recursive and iterative)

```
def dfs(node, adj, seen):
    seen.add(node)
    for nxt in adj[node]:
        if nxt not in seen:
            dfs(nxt, adj, seen)

def dfs_iter(start, adj):
    seen = set()
    stack = [start]
    while stack:
        node = stack.pop()
        if node in seen:
            continue
        seen.add(node)
        for nxt in adj[node]:
            if nxt not in seen:
                stack.append(nxt)
```

> **Pitfall:** In BFS, mark a node *seen the instant you enqueue it*, never when you dequeue it. If you defer marking to dequeue time, the same node gets pushed by every neighbor, the queue balloons, distances get overwritten, and your clean O(V + E) becomes something far worse. This is the single most common BFS bug in interviews.

### Grid flood fill: Number of Islands

Scan every cell. When you hit unvisited land, that's a new island — flood the whole component so you don't count it twice.

```
def numIslands(grid):
    R, C = len(grid), len(grid[0])
    count = 0
    def sink(r, c):
        if not (0 <= r < R and 0 <= c < C) or grid[r][c] != '1':
            return
        grid[r][c] = '0'                 # mark visited in-place
        for dr, dc in DIRS:
            sink(r + dr, c + dc)
    for r in range(R):
        for c in range(C):
            if grid[r][c] == '1':
                count += 1
                sink(r, c)
    return count
```

Marking visited **in-place** (overwriting `'1'` with `'0'`) is idiomatic and O(1) extra space. Say out loud that it mutates the input, and offer a separate `visited` set if the grid must be preserved.

### Multi-source BFS: Rotting Oranges

The key trick for "spread from many origins simultaneously" problems: **seed the queue with every source at once.** Because BFS expands in lockstep layers, the layer index equals the time all sources collectively reach a cell.

```
def orangesRotting(grid):
    R, C = len(grid), len(grid[0])
    q = deque()
    fresh = 0
    for r in range(R):
        for c in range(C):
            if grid[r][c] == 2: q.append((r, c, 0))   # all sources seeded
            elif grid[r][c] == 1: fresh += 1
    minutes = 0
    while q:
        r, c, t = q.popleft()
        minutes = max(minutes, t)
        for nr, nc in neighbors(r, c, R, C):
            if grid[nr][nc] == 1:
                grid[nr][nc] = 2
                fresh -= 1
                q.append((nr, nc, t + 1))
    return minutes if fresh == 0 else -1
```

The same shape solves **01 Matrix** (seed all zeros, BFS outward) and **Walls and Gates** (seed all gates). Recognizing "multiple starting points, minimize distance" → multi-source BFS is a strong senior signal.

```mermaid
flowchart TD
  subgraph Seed["Seed queue with ALL sources (t=0)"]
    S1[(source A)]
    S2[(source B)]
  end
  S1 --> L1["Layer t=1"]
  S2 --> L1
  L1 --> L2["Layer t=2"]
  L2 --> L3["Layer t=3 = answer"]
```

### Connected components

Counting components is just "run a traversal from every unvisited node; each launch is one component."

```
def count_components(n, edges):
    adj = defaultdict(list)
    for u, v in edges:
        adj[u].append(v); adj[v].append(u)
    seen = set()
    comps = 0
    for node in range(n):
        if node not in seen:
            comps += 1
            dfs(node, adj, seen)
    return comps
```

For pure connectivity counting where edges arrive incrementally, **union-find** is often cleaner — see [Union-Find](/courses/dsa-daa/graphs/union-find/).

## Variations & Alternatives

- **Shortest Path in Binary Matrix** — same BFS but with 8 directions (`DIRS8`).
- **Word Ladder** — BFS over an *implicit* graph where words are nodes and an edge connects words differing by one letter. You never build the graph explicitly; you generate neighbors by mutating each character.
- **Bidirectional BFS** — for huge branching factors (Word Ladder on a large dictionary), search forward from start and backward from end simultaneously; they meet in the middle, cutting explored nodes from roughly `b^d` to `2·b^(d/2)`.
- **Iterative DFS** — when recursion depth could blow the stack (a 10⁶-cell grid that is one long snake), convert to an explicit stack.
- **0-1 BFS / Dijkstra** — the moment edges carry weights, plain BFS is wrong. That's the next chapter: [Shortest Paths](/courses/dsa-daa/graphs/shortest-paths/).

## Where It Shows Up in Interviews

Number of Islands is plausibly the single most-asked coding-interview question in existence; expect a variant rather than the vanilla version. Representative problems:

| Problem | LeetCode | One-line approach |
|---------|----------|-------------------|
| Number of Islands | 200 | Scan, flood-fill each unvisited land cell, count launches |
| Max Area of Island | 695 | Flood fill returning the cell count, track the max |
| Rotting Oranges | 994 | Multi-source BFS from all rotten oranges; answer = last layer |
| 01 Matrix | 542 | Multi-source BFS seeded from every 0 |
| Surrounded Regions | 130 | Flood from border 'O's to mark safe, flip the rest |
| Clone Graph | 133 | DFS/BFS with a `original → copy` hashmap as the visited set |
| Word Ladder | 127 | BFS over implicit one-letter-diff graph; layer = transform count |

> **Deep dive:** Clone Graph is the problem that teaches the general lesson: your "visited" structure doesn't have to be a set. Here it's a `map[node] → clonedNode`. The presence of a key means "already cloned," and the value is what you wire neighbors to. Many graph problems are really "traverse once, and carry state in the visited structure."

## Trade-offs & Failure Modes

- **Mark-on-enqueue vs mark-on-dequeue** — covered above; the defining BFS complexity bug.
- **Mutating the input grid** — fine and idiomatic for marking visited, but *announce it*. Some interviewers treat the input as immutable; have the `visited`-set version ready.
- **Recursion depth** — recursive DFS on a pathological grid (one long corridor of land) can hit `R·C` depth and overflow. Mention iterative DFS or BFS as the safe alternative for adversarial inputs.
- **Sparse giant grids** — a 10⁶ × 10⁶ grid with a handful of land cells: never allocate the grid. Store land cells in a hash set and treat neighbors as set lookups. BFS/DFS still work; the representation changes.
- **Directed vs undirected edges** — forgetting to add the reverse edge (or wrongly adding it) silently corrupts traversal. State the graph's directedness before building the adjacency list.

## Interview Follow-up Questions

**"Why BFS for shortest path here, and what breaks if you use DFS?"**
In an unweighted graph, BFS visits nodes in non-decreasing distance order, so the first time it reaches the target that distance is minimal. DFS explores one deep path fully before backtracking, so the first time it reaches the target may be via a long detour — it finds *a* path, not the shortest. You'd have to explore all paths and take the min, which is exponential.

**"The grid is a million by a million but land is sparse. What changes?"**
Don't allocate the grid. Represent land cells as a hash set of coordinates; neighbor generation becomes membership tests. BFS/DFS run in O(number of land cells), independent of the ambient grid size.

**"How do you return the shortest path itself, not just its length?"**
Store a `parent[node]` pointer when you first enqueue each node, then walk parents back from the target to the source and reverse. O(V) extra space.

**"Rotting Oranges but oranges rot at different rates — some take 2 minutes to spread. Now what?"**
Weighted spread breaks plain multi-source BFS. It becomes a shortest-path problem — run multi-source Dijkstra (seed the heap with all sources at distance 0). See [Shortest Paths](/courses/dsa-daa/graphs/shortest-paths/).

**"Recursive flood fill overflows the stack on a large input. Fix it without changing the algorithm."**
Convert to iterative DFS with an explicit stack, or use BFS with a queue. Both bound memory to the frontier size rather than the call-stack depth and produce the same component.

**"How do you count islands if the map streams in cell-by-cell (Number of Islands II)?"**
Static flood fill can't handle incremental additions efficiently. Use union-find: each added land cell unions with existing land neighbors, and you track the component count as you go — see [Union-Find](/courses/dsa-daa/graphs/union-find/).

## Resources

- [LeetCode Explore — Graph](https://leetcode.com/explore/learn/card/graph/) — the canonical guided card covering DFS/BFS templates and the classic grid problems with visualizations.
- [CP-Algorithms: Breadth-First Search](https://cp-algorithms.com/graph/breadth-first-search.html) — rigorous BFS treatment including shortest-path reconstruction and multi-source seeding.
- [CP-Algorithms: Depth-First Search](https://cp-algorithms.com/graph/depth-first-search.html) — edge classification and the structural uses of DFS you'll build on in later chapters.
- [William Fiset — Graph Theory playlist](https://www.youtube.com/playlist?list=PLDV1Zeh2NRsDGO4--qE8yH72HFL1Km93P) — clear whiteboard traces of BFS, DFS, and grid traversals.
- [NeetCode — Number of Islands](https://neetcode.io/problems/count-number-of-islands) — the archetypal flood-fill walkthrough in multiple languages.
- [Errichto — BFS/DFS tutorial](https://www.youtube.com/watch?v=pcKY4hjDrxk) — competitive-programming pacing on when each traversal wins.
