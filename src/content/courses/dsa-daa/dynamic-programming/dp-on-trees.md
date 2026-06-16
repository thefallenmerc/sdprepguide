---
title: "DP on Trees"
description: "Post-order DP where children report tuples upward: House Robber III, Binary Tree Maximum Path Sum, Diameter, and rerooting as the next step."
order: 9
status: stub
chapterType: concept
difficulty: advanced
tags: [dynamic-programming, tree-dp, post-order]
---

## What & Why

- Tree DP = post-order traversal where each node combines its children's answers — the recursion is the table
- The design move: each subtree returns a small tuple of states, and defining that tuple is the whole problem

## How It Works

- House Robber III: each node returns (best-if-robbed, best-if-skipped) — the take/skip pair from 1D DP, lifted onto a tree
- Binary Tree Maximum Path Sum: return best downward path while updating a global best over through-node paths — the two-quantity separation
- Diameter of Binary Tree as the same shape with heights; clamping negatives to zero

## Variations & Alternatives

- Longest Univalue Path and Binary Tree Cameras (three-state greedy-DP hybrid)
- Rerooting technique: computing answers for every node as root in O(n) (Sum of Distances in Tree) — sketched at concept depth
- Tree DP on general graphs' spanning trees; relation to DAG DP via toposort

## Where It Shows Up in Interviews

- Maximum Path Sum is a top-frequency hard; House Robber III the standard medium
- Distribute Coins in Binary Tree — flow-style tree DP with signed excess

## Trade-offs & Failure Modes

- Conflating "path through this node" with "path extending upward" — the return-value bug in Maximum Path Sum
- Recursion depth on degenerate (chain) trees; the iterative post-order fallback

## Interview Follow-up Questions

- "What exactly does your recursion return, and why can't it return the final answer directly?"
- "Every node as root — how do you avoid O(n²)?" (rerooting)

## Resources

- Return-tuple design walkthroughs for House Robber III and Maximum Path Sum
- Rerooting technique tutorials for the follow-up
