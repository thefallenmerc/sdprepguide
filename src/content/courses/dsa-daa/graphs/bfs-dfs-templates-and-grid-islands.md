---
title: "BFS/DFS Templates & Grid Islands"
description: "Adjacency representations, the visited-set discipline, flood fill on grids, and multi-source BFS: Number of Islands to Rotting Oranges."
order: 1
status: stub
chapterType: concept
difficulty: beginner
tags: [graphs, bfs, dfs, grid, flood-fill]
---

## What & Why

- One BFS template and one DFS template cover the majority of graph interview questions — grids are just graphs with implicit edges
- BFS gives shortest path in unweighted graphs; DFS gives reachability and structure — choosing correctly is the first signal

## How It Works

- Representations: adjacency list from an edge list, and the 4-direction delta array for grids
- Number of Islands: flood fill with DFS or BFS, marking visited in-place vs a separate set
- Multi-source BFS: seed the queue with all sources (Rotting Oranges, 01 Matrix, Walls and Gates)

## Variations & Alternatives

- Shortest Path in Binary Matrix (8 directions), Word Ladder as BFS over an implicit word graph
- Bidirectional BFS for large branching factors — the Word Ladder optimization
- Iterative DFS with an explicit stack when recursion depth threatens

## Where It Shows Up in Interviews

- Number of Islands is among the most-asked interview questions anywhere; count on a variant (Max Area of Island, Surrounded Regions)
- Clone Graph — traversal plus a visited map holding copies

## Trade-offs & Failure Modes

- Marking visited on enqueue vs on dequeue: the duplicate-work bug that breaks BFS complexity
- Mutating the input grid to mark visited — fine in interviews, but say it and offer the non-destructive option

## Interview Follow-up Questions

- "Why BFS for shortest path here — what breaks with DFS?"
- "The grid is a million by a million but islands are sparse — what changes?"

## Resources

- Standard BFS/DFS templates with visited-set placement called out
- Multi-source BFS explainers using Rotting Oranges
