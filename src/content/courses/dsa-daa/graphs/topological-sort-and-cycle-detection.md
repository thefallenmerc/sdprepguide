---
title: "Topological Sort & Cycle Detection"
description: "Kahn's algorithm and DFS coloring on DAGs: Course Schedule I/II, Alien Dictionary, and cycle detection in both directed and undirected graphs."
order: 2
status: stub
chapterType: concept
difficulty: intermediate
tags: [graphs, topological-sort, cycle-detection, dag]
---

## What & Why

- Dependency-ordering problems (courses, builds, tasks) are topological sort in costume — recognizing the DAG is most of the solve
- A topological order exists iff the directed graph has no cycle, so ordering and cycle detection are the same computation

## How It Works

- Kahn's algorithm: in-degree counting, zero-degree queue, and detecting cycles by counting processed nodes (Course Schedule II)
- DFS three-coloring (white/gray/black): a gray→gray edge is a cycle; postorder reversal gives the order
- Undirected cycle detection is different: DFS with parent tracking, or union-find

## Variations & Alternatives

- Alien Dictionary: build the graph from adjacent word pairs, then toposort — the hard-mode application
- Lexicographically smallest order via a min-heap in Kahn's
- Toposort as a DP substrate: Longest Increasing Path in a Matrix, longest path in a DAG

## Where It Shows Up in Interviews

- Course Schedule I/II are top-frequency; Alien Dictionary is a famous senior-round hard
- Find Eventual Safe States — cycle detection reframed

## Trade-offs & Failure Modes

- Kahn's vs DFS: iterative and cycle-count-friendly vs recursive and postorder-natural — know both, justify one
- Alien Dictionary's edge cases: prefix violations ("abc" before "ab") and unconstrained characters

## Interview Follow-up Questions

- "How does your solution detect that no valid ordering exists?"
- "Multiple valid orders exist — how would you return the lexicographically smallest?"

## Resources

- Side-by-side Kahn's vs DFS-coloring walkthroughs
- Alien Dictionary editorials covering graph construction pitfalls
