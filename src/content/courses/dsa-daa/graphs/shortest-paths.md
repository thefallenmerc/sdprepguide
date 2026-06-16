---
title: "Shortest Paths (Dijkstra, Bellman-Ford, 0-1 BFS)"
description: "Choosing the right shortest-path tool: lazy-deletion Dijkstra, Bellman-Ford's k-edge relaxation, and the deque trick for 0/1 weights."
order: 4
status: stub
chapterType: concept
difficulty: advanced
tags: [graphs, dijkstra, bellman-ford, shortest-path]
---

## What & Why

- The decision table: BFS for unweighted, 0-1 BFS for {0,1} weights, Dijkstra for non-negative, Bellman-Ford for negative edges or hop limits
- Interviews test tool selection and the "why not Dijkstra with negatives" reasoning as much as implementation

## How It Works

- Dijkstra with a heap and lazy deletion: skip stale pops instead of decrease-key (Network Delay Time, Path With Minimum Effort)
- Bellman-Ford: relax all edges V-1 rounds; per-round copies solve Cheapest Flights Within K Stops' hop constraint
- 0-1 BFS: deque with push-front for 0-edges, push-back for 1-edges — Dijkstra's result at BFS cost

## Variations & Alternatives

- Modified-state Dijkstra: Swim in Rising Water (max-along-path), Path With Maximum Probability (multiplicative, max-heap)
- Floyd-Warshall for all-pairs on small dense graphs (Find the City With the Smallest Number of Neighbors)
- Binary search + BFS as an alternative on threshold problems

## Where It Shows Up in Interviews

- Network Delay Time as the Dijkstra litmus test; Cheapest Flights as the "why Dijkstra fails here" trap
- Grid problems secretly asking for Dijkstra (Minimum Effort Path) rather than plain BFS

## Trade-offs & Failure Modes

- Greedy settling breaks under negative edges — the canonical counterexample to have ready
- Cheapest Flights with naive visited-marking prunes valid cheaper-but-longer paths; state must include stops

## Interview Follow-up Questions

- "Why does Dijkstra fail with negative weights? Draw the counterexample"
- "K-stops constraint: why does plain Dijkstra's visited set break, and what state fixes it?"

## Resources

- Lazy-deletion Dijkstra templates and the decrease-key discussion
- 0-1 BFS explainers and problem sets
