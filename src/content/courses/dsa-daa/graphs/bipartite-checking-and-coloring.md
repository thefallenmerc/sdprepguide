---
title: "Bipartite Checking & Coloring"
description: "Two-coloring with BFS/DFS and the odd-cycle criterion: Is Graph Bipartite?, Possible Bipartition, and the union-find alternative."
order: 6
status: stub
chapterType: concept
difficulty: intermediate
tags: [graphs, bipartite, coloring, bfs]
---

## What & Why

- Can the nodes split into two groups with all edges crossing? — the model for "divide people who dislike each other" questions
- The theorem doing the work: a graph is bipartite iff it has no odd cycle

## How It Works

- BFS/DFS two-coloring: color a start node, alternate colors along edges, conflict = not bipartite (Is Graph Bipartite?)
- Handling disconnected graphs: restart coloring from every uncolored node
- Union-find alternative: union each node with its neighbors' "enemies" (Possible Bipartition)

## Variations & Alternatives

- Why 2-coloring is easy and 3-coloring is NP-complete — the bridge back to the P/NP chapter
- Coloring as constraint propagation; parity-based DSU as the general technique behind the enemy-union trick

## Where It Shows Up in Interviews

- Is Graph Bipartite? and Possible Bipartition as the direct pair
- Hidden versions: splitting tasks across two servers with conflict pairs

## Trade-offs & Failure Modes

- Forgetting disconnected components — a bipartite component doesn't certify the rest
- BFS coloring marking on dequeue instead of enqueue → double-coloring conflicts that aren't real

## Interview Follow-up Questions

- "Prove the odd-cycle criterion in one direction"
- "Return the actual two groups, and what do you output when it's impossible?"

## Resources

- Two-coloring walkthroughs with odd-cycle counterexamples
- Parity union-find (DSU with enemies) explainers
