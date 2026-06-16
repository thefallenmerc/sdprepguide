---
title: "Traversal Patterns (DFS Variants, BFS Levels)"
description: "Pre/in/post-order recursion, iterative stack versions, and BFS level-order — the traversal toolkit every tree problem builds on."
order: 1
status: stub
chapterType: concept
difficulty: beginner
tags: [trees, dfs, bfs, traversal]
---

## What & Why

- Nearly every tree problem is a traversal with custom work at each node — choosing pre/in/post/level order is choosing when that work runs
- Post-order = "children report up" (subtree aggregation); pre-order = "parent passes down" (path state)

## How It Works

- The three DFS orders recursively, and what each is naturally for (in-order for BSTs, post-order for subtree computations like Diameter of Binary Tree)
- Iterative traversals with an explicit stack; why iterative post-order is the hard one
- BFS with a queue and level-size snapshots: Binary Tree Level Order Traversal, Binary Tree Right Side View, Zigzag Level Order

## Variations & Alternatives

- Global-variable vs return-value DFS styles; passing state down vs bubbling up (Path Sum II vs Binary Tree Maximum Path Sum)
- Morris traversal as the O(1)-space name-drop
- N-ary trees and the same templates generalized

## Where It Shows Up in Interviews

- Right Side View, Maximum Depth, Symmetric Tree as screens; Maximum Path Sum as the post-order hard
- "Do it iteratively" as the standard follow-up after a clean recursion

## Trade-offs & Failure Modes

- Recursion depth on skewed trees — stack overflow and the iterative escape
- Mixing traversal order and work placement: computing before children report when post-order was needed

## Interview Follow-up Questions

- "Which traversal order does your solution rely on, and why?"
- "The tree has 10^6 nodes in a chain — does your recursion survive?"

## Resources

- Traversal animations covering all four orders side by side
- Pattern essays on top-down vs bottom-up tree recursion
