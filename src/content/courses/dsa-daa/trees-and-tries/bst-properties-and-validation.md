---
title: "BST Properties & Validation"
description: "The range-bounds and in-order routes to Validate Binary Search Tree, k-th smallest, successors, and BST repair."
order: 2
status: stub
chapterType: concept
difficulty: intermediate
tags: [bst, trees, validation, in-order]
---

## What & Why

- The BST invariant is global (all left descendants smaller), not local — the classic wrong solution only checks children
- In-order traversal of a BST is sorted: half the BST problem catalog falls out of that single fact

## How It Works

- Validate Binary Search Tree via (min, max) bounds narrowing down the tree
- The in-order alternative: track the previous value, assert strictly increasing
- Kth Smallest Element in a BST: in-order with early stop; Inorder Successor via parent-tracking descent

## Variations & Alternatives

- Recover Binary Search Tree: finding the two swapped nodes from in-order anomalies
- Convert Sorted Array to Binary Search Tree; Trim a BST using the invariant to skip subtrees
- Delete Node in a BST: the three cases and successor replacement

## Where It Shows Up in Interviews

- Validate BST as a top-frequency screen with a well-known trap (children-only check)
- Search/insert as warm-ups escalating to delete or k-th smallest

## Trade-offs & Failure Modes

- Duplicate policy (strictly less vs less-or-equal) — clarify before choosing bounds
- Integer min/max sentinels failing on boundary node values — use null bounds or longs

## Interview Follow-up Questions

- "Give a tree that passes the naive child-comparison check but isn't a BST"
- "Kth smallest is called constantly and the tree changes — how do you make it O(log n)?" (subtree-size augmentation)

## Resources

- Editorials contrasting bounds-based and in-order validation
- Notes on order-statistic trees for the augmented-BST follow-up
