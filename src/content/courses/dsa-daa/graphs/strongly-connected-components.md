---
title: "Strongly Connected Components"
description: "Kosaraju and Tarjan at concept depth, the condensation DAG, and the related bridge-finding behind Critical Connections in a Network."
order: 7
status: stub
chapterType: concept
difficulty: advanced
tags: [graphs, scc, tarjan, bridges]
---

## What & Why

- SCCs partition a directed graph into maximal mutually-reachable clusters; condensing them leaves a DAG you can toposort
- Interview reality: full Tarjan is rarely demanded, but the concept unlocks "which services form dependency cycles" reasoning — and bridges do get asked

## How It Works

- Kosaraju in two passes: DFS finish order, transpose, DFS in reverse finish order — easy to remember, easy to explain
- Tarjan's single pass: discovery index, low-link values, and the stack — sketched at explain-it depth
- The condensation graph: collapsing SCCs and what toposorting it buys you

## Variations & Alternatives

- Bridges and articulation points via the same low-link machinery: Critical Connections in a Network
- 2-SAT via SCC as the famous application (name-drop with one sentence of intuition)
- For undirected graphs, plain components via DFS or DSU — don't reach for SCC machinery

## Where It Shows Up in Interviews

- Critical Connections in a Network is the practical LeetCode hard from this family
- Verbal questions: "find modules that can't be built independently" → SCC condensation

## Trade-offs & Failure Modes

- Kosaraju is simpler but needs the transpose and two passes; Tarjan is one pass but easy to fumble live
- Low-link update bugs: tree-edge child low vs back-edge discovery index — the line everyone gets wrong

## Interview Follow-up Questions

- "Why does reverse finishing order on the transposed graph isolate SCCs?"
- "What's the difference between a bridge and an edge inside a cycle, in low-link terms?"

## Resources

- Kosaraju and Tarjan visual traces side by side
- Critical Connections editorials deriving bridge-finding from low-links
