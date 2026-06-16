---
title: "Lowest Common Ancestor Patterns"
description: "The recursive LCA argument for binary trees, the BST shortcut, parent pointers, and what to say about binary lifting."
order: 3
status: stub
chapterType: concept
difficulty: intermediate
tags: [lca, trees, recursion]
---

## What & Why

- LCA is the meeting point of two root-to-node paths — the primitive under distance-between-nodes and many tree queries
- Interviews use it to test clean recursive reasoning: what a subtree call returns and why

## How It Works

- Lowest Common Ancestor of a Binary Tree: return non-null from left/right, current node is LCA when both sides report
- The BST version: descend from the root using value comparisons — O(h), no recursion needed
- With parent pointers: the two-pointer path-switching trick (same as Intersection of Two Linked Lists)

## Variations & Alternatives

- Nodes not guaranteed to exist → count found nodes during traversal
- LCA of Deepest Leaves; distance between two nodes = depth(a) + depth(b) - 2·depth(lca)
- Binary lifting for many queries: the O(n log n) preprocessing name-drop with the idea sketched

## Where It Shows Up in Interviews

- Both LeetCode LCA classics (binary tree #236, BST #235) are top-frequency
- Follow-ups: "what if one node might not be in the tree?", "what if there are millions of queries?"

## Trade-offs & Failure Modes

- The subtle correctness point: why the first node where both sides return non-null is the lowest such node
- Assuming BST ordering on a plain binary tree — using the shortcut where it doesn't apply

## Interview Follow-up Questions

- "What exactly does your recursive call return at each node? Define it precisely"
- "Extend to k nodes instead of two"

## Resources

- Walkthroughs of the return-value contract in the recursive solution
- Binary lifting primers for the many-queries follow-up
