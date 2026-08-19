---
title: "BST Properties & Validation"
description: "The in-order-sorted invariant, range-bounds validation, insert/delete/search, k-th smallest, and the boundary pitfalls that fail naive Validate-BST solutions."
order: 2
status: complete
chapterType: concept
difficulty: intermediate
tags: [bst, trees, validation, in-order, order-statistics]
companies: [Amazon, Google, Microsoft, Bloomberg, Apple]
---

## What & Why

A binary search tree encodes a total order in its shape: for every node, *all* keys in its left subtree are smaller and *all* keys in its right subtree are larger. That word **all** is the whole chapter. The invariant is **global**, not local — it constrains a node against its entire ancestry, not just its two children. The most-failed screen in this whole area, Validate BST, is failed precisely because candidates check the local condition (`left.val < node.val < right.val`) and stop.

The second load-bearing fact: **an in-order traversal of a BST visits keys in strictly ascending order.** Left, node, right — that's the sorted order by construction. Once you see that, half the BST catalog collapses into "do an in-order walk and look at consecutive elements":

- Validate BST → in-order must be strictly increasing.
- k-th smallest → the k-th element the in-order walk emits.
- Minimum absolute difference / closest value → compare in-order neighbors.
- Recover BST → find the two positions where in-order *decreases*.

> **Interview tip:** When a problem mentions a BST, your first sentence should be "in-order gives me sorted keys." Half the time that observation *is* the solution and the interviewer just wants to see you reach for it.

## How It Works

### Validate BST — the (min, max) bounds method

Carry a valid open interval down the tree. The root may be anything: `(-∞, +∞)`. Going left tightens the upper bound to the current node's value; going right tightens the lower bound. A node is valid only if it lies strictly inside its inherited interval.

```
isValidBST(node, low, high):
  if node is null: return true
  if not (low < node.val < high): return false
  return isValidBST(node.left,  low,       node.val)   # tighten upper
     and isValidBST(node.right, node.val,  high)        # tighten lower

isValidBST(root, -infinity, +infinity)
```

This is a pre-order pass (validate node, then descend) and it captures the *global* constraint: a node deep in the left-left subtree still carries the upper bound set by its great-grandparent. That's exactly what the naive child-only check misses.

```mermaid
flowchart TD
  A["10  (-inf, +inf)"] --> B["5  (-inf, 10)"]
  A --> C["15  (10, +inf)"]
  C --> D["6  (10, 15)  ← violates: 6 < 10"]
  C --> E["20  (15, +inf)"]
```

Node `6` sits in the right subtree of `10`, so its lower bound is `10`; `6 < 10` fails. A local `left<node<right` check at node `15` would never catch it, because `6 < 15` locally looks fine.

### The in-order alternative

Equivalent and often cleaner: do an in-order traversal and assert each value is strictly greater than the previous one.

```
prev = null
isValidBST(node):
  if node is null: return true
  if not isValidBST(node.left): return false
  if prev is not null and node.val <= prev: return false
  prev = node.val
  return isValidBST(node.right)
```

Both are O(n) time. Bounds uses O(h) recursion; in-order the same. Pick whichever you can write without bugs under pressure — many people find the in-order "just check previous < current" easier to reason about.

### Search, insert, delete

**Search** and **insert** are the easy O(h) descents:

```
search(node, key):  while node and node.val != key: node = key < node.val ? node.left : node.right
insert(node, key):  descend the same way; attach a new node at the null spot you fall off
```

**Delete** is the one worth rehearsing — three cases for the node to remove:

1. **Leaf** (no children): detach it.
2. **One child**: splice the child into the node's position.
3. **Two children**: replace the node's value with its **in-order successor** (smallest key in the right subtree — leftmost node of `node.right`), then delete *that* successor from the right subtree (it has at most one child, so it reduces to case 1 or 2). Symmetrically you can use the in-order predecessor.

```
delete(node, key):
  if node is null: return null
  if key < node.val: node.left  = delete(node.left,  key)
  elif key > node.val: node.right = delete(node.right, key)
  else:                                   # found it
    if node.left is null:  return node.right
    if node.right is null: return node.left
    succ = leftmost(node.right)           # in-order successor
    node.val = succ.val
    node.right = delete(node.right, succ.val)
  return node
```

### k-th smallest with early stop

In-order emits sorted order, so the k-th value it produces is the answer. Stop as soon as you've emitted k — no need to finish the walk:

```
kthSmallest(root, k):
  stack = [], node = root
  while node or stack:
    while node: stack.push(node); node = node.left
    node = stack.pop(); k -= 1
    if k == 0: return node.val
    node = node.right
```

### BST ↔ sorted array

Because in-order = sorted, **BST → sorted array** is just an in-order dump. The reverse, **sorted array → height-balanced BST**, picks the middle element as the root and recurses on the halves — mid is the root so left/right subtrees are balanced, giving O(log n) height.

## Variations & Alternatives

- **Recover BST (two nodes swapped):** an in-order walk of a correct BST is strictly increasing; one swap creates one or two "descents" (`prev > cur`). Record the first node of the first descent and the second node of the last descent, then swap their values. O(n) time, and O(1) extra with Morris in-order for the follow-up.
- **Trim a BST to a `[low, high]` range:** use the invariant to *prune whole subtrees*. If `node.val < low`, the entire left subtree is also `< low` — discard it and recurse right; symmetric for `> high`.
- **Inorder Successor:** with parent pointers or via descent — if the node has a right subtree, it's the leftmost of that subtree; otherwise it's the lowest ancestor for which the node is in the left subtree.
- **Order-statistic / augmented BST:** store each node's subtree size. Then k-th smallest and rank queries become O(h) instead of O(k) or O(n) — the standard answer to the "k-th smallest is called constantly on a changing tree" follow-up.
- **Self-balancing variants (AVL, red-black):** guarantee O(log n) height so the O(h) operations above stay O(log n) even under adversarial insert orders. Name them when the interviewer asks "what if inserts are sorted?" (a plain BST degenerates to a linked list).

## Where It Shows Up in Interviews

- **Validate Binary Search Tree (LC 98)** — a top-frequency screen with a famous trap; interviewers specifically watch whether you catch the global-vs-local distinction and the boundary/duplicate handling.
- **Kth Smallest Element in a BST (LC 230)** — in-order with early stop; the augmentation follow-up is the SDE-3 escalation.
- **Delete Node in a BST (LC 450)** — the three-case delete; tests careful pointer surgery.
- **Convert Sorted Array to BST (LC 108)**, **Recover Binary Search Tree (LC 99)**, **Trim a BST (LC 669)**, **Insert into a BST (LC 701)**, **Lowest Common Ancestor of a BST (LC 235)**.

## Trade-offs & Failure Modes

- **The children-only trap.** Checking `left.val < node.val < right.val` at each node is the canonical wrong answer. A tree can satisfy every local check yet have a deep descendant that violates an ancestor bound (see the diagram above).
- **Integer sentinel overflow.** Seeding bounds with `INT_MIN`/`INT_MAX` breaks when a real node holds exactly `INT_MIN` or `INT_MAX` — the strict `<` comparison rejects a valid node. Fixes: use nullable bounds (no sentinel), use a wider type (long), or switch to the in-order/`prev`-pointer method which sidesteps sentinels entirely.
- **Duplicate policy.** Is a BST allowed equal keys, and if so do they go left or right? Clarify *before* choosing `<` vs `<=` in your bounds — the "correct" answer depends on the convention the interviewer wants. State your assumption explicitly.
- **Degenerate height.** Inserting already-sorted keys builds a chain: O(n) height, so every "O(log n)" operation becomes O(n). If input order is adversarial or streaming-sorted, reach for a balanced tree.
- **In-order `prev` as a shared variable** — in recursive form it must persist across calls (instance field, closure, or passed by reference); a fresh local per call silently breaks the check.

## Interview Follow-up Questions

**Q: Give a tree that passes the naive child-comparison check but isn't a BST.**
Root 10, left child 5, right child 15, and 15's left child is 6. Every parent-vs-child comparison holds (`5<10`, `10<15`, `6<15`), but 6 is in 10's right subtree and `6 < 10`, so it's not a valid BST. This is why you need inherited bounds, not local checks.

**Q: k-th smallest is called constantly and the tree keeps changing — how do you get it to O(log n)?**
Augment each node with its subtree size, maintained on insert/delete. Then k-th smallest is an O(h) descent: compare k against `size(left)+1` to decide whether the answer is in the left subtree, is the node, or is the (k − size(left) − 1)-th in the right subtree. This is an order-statistic tree.

**Q: How does your Validate-BST handle duplicates?**
It depends on the agreed convention. If duplicates aren't allowed, strict `<` on both bounds is correct. If equal keys are permitted on (say) the right, relax the right-descent bound to `<=`. I'd confirm the rule before coding because it changes the comparison operators.

**Q: Why is the in-order successor the right replacement when deleting a two-child node?**
It's the smallest key greater than the deleted key, so putting it in the node's slot preserves "all left smaller, all right larger" for both subtrees. And it lives at the leftmost of the right subtree, so it has no left child — deleting it is the easy one-or-zero-child case.

**Q: Inserts arrive in sorted order — what happens and what do you do?**
A plain BST degenerates into a linked list of height n, so operations become O(n). Use a self-balancing BST (AVL or red-black), which rotates on insert to keep height O(log n).

**Q: Can you validate a BST in O(1) extra space?**
Yes — Morris in-order traversal threads predecessor pointers to walk without a stack while checking strictly-increasing order, at the cost of transiently mutating pointers.

**Q: How do you build a balanced BST from a sorted array, and why is it balanced?**
Recurse picking the middle element as the root; left half builds the left subtree, right half the right. Because each split is halved, height is ⌈log₂ n⌉ — optimal.

## Resources

- [LeetCode 98 — Validate BST, official solutions](https://leetcode.com/problems/validate-binary-search-tree/solutions/) — bounds vs in-order side by side, with the boundary/overflow cases spelled out.
- [Delete Node in a BST — editorial (LC 450)](https://leetcode.com/problems/delete-node-in-a-bst/solutions/) — the three deletion cases and successor/predecessor replacement worked through.
- [Order-statistic trees (CLRS, augmenting data structures)](https://en.wikipedia.org/wiki/Order_statistic_tree) — the subtree-size augmentation behind the O(log n) k-th smallest follow-up.
- [Red-black trees / AVL overview (GeeksforGeeks)](https://www.geeksforgeeks.org/introduction-to-red-black-tree/) — how self-balancing keeps BST operations O(log n) under adversarial insert order.
- [VisuAlgo — BST & balanced BST animations](https://visualgo.net/en/bst) — step through insert, delete, and rotations interactively.
