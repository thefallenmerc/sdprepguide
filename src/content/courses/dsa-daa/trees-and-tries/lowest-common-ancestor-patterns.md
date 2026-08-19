---
title: "Lowest Common Ancestor Patterns"
description: "The post-order return contract for binary-tree LCA, the BST value-bounds shortcut, parent-pointer path switching, and binary lifting for repeated queries."
order: 3
status: complete
chapterType: concept
difficulty: intermediate
tags: [lca, trees, recursion, binary-lifting]
companies: [Meta, Google, Amazon, Microsoft, Uber]
---

## What & Why

The **lowest common ancestor** (LCA) of two nodes is the deepest node that has both of them as descendants (a node is its own descendant, which matters for edge cases). It's the meeting point of the two root-to-node paths, and it's the primitive under a surprising number of tree queries: distance between two nodes, "is A an ancestor of B," routing in hierarchies, and range queries on Euler tours.

Interviewers reach for LCA because it's a clean test of **recursive reasoning under a precise contract**. The elegant binary-tree solution is five lines, but only if you can state exactly what each recursive call *returns* and *why the first node where both sides come back non-null is the answer.* Candidates who can't articulate that contract tend to write something that works on the example and fails on "what if one node is an ancestor of the other?"

The key fork is the input type:

- **Plain binary tree** — no ordering to exploit, so you *search*: post-order recursion returning "did I find either target in my subtree."
- **BST** — the ordering lets you *walk directly* to the split point using value comparisons, O(h) and no recursion needed.
- **Parent pointers available** — it becomes the two-linked-list-intersection trick.
- **Many repeated queries on a static tree** — preprocess once with binary lifting (or Euler tour + sparse table), answer each query in O(log n) (or O(1)).

## How It Works

### Binary tree — the post-order return contract

State the contract precisely, because it *is* the solution:

> `lca(node, p, q)` returns a non-null node if `p` or `q` (or the LCA of both) is found in the subtree rooted at `node`; otherwise null.

```
lca(node, p, q):
  if node is null: return null
  if node == p or node == q: return node    # found a target — report it up
  left  = lca(node.left,  p, q)
  right = lca(node.right, p, q)
  if left and right: return node            # p and q split across children → node is LCA
  return left if left else right            # both on one side → pass that answer up
```

Why the first node where **both** `left` and `right` come back non-null is the LCA: `left` non-null means one target lives in the left subtree; `right` non-null means the other lives in the right subtree. The only node that has one target under its left and the other under its right is their common ancestor — and because recursion returns from the *bottom up*, the *first* (deepest) node to satisfy this is the *lowest* such ancestor. Above it, exactly one side is non-null (carrying the already-found LCA), so the answer bubbles straight to the root unchanged.

The ancestor edge case falls out for free: if `p` is an ancestor of `q`, the recursion hits `p` first and returns it immediately; the subtree containing `q` returns `p` too, and no node above ever sees both sides non-null — so `p` is correctly reported as the LCA.

```mermaid
flowchart TD
  A["3 = LCA(5,1)"] --> B["5"]
  A --> C["1"]
  B --> D["6"]
  B --> E["2"]
  E --> G["7"]
  E --> H["4"]
  A -. "left(5) non-null AND right(1) non-null → return 3" .-> A
```

Complexity: O(n) time (one visit per node in the worst case), O(h) recursion space.

### BST — the value-bounds shortcut

With a BST you don't search, you *steer*. Start at the root. If both `p` and `q` are smaller than the current node, the LCA is in the left subtree; if both are larger, go right. The moment they straddle the current node (one `<=` and one `>=`), or the node equals one of them, you're at the split point — that's the LCA.

```
lcaBST(node, p, q):
  while node:
    if p.val < node.val and q.val < node.val: node = node.left
    elif p.val > node.val and q.val > node.val: node = node.right
    else: return node        # split point (or node == p/q)
```

O(h) time, O(1) space. This is strictly better than the generic algorithm — use it whenever ordering is guaranteed.

### Parent pointers — path switching

If each node knows its parent, the ancestors of `p` and the ancestors of `q` form two paths that converge at the LCA — structurally identical to two linked lists that merge. Use the two-pointer trick: walk `a` up from `p` and `b` up from `q`; when one hits the root, redirect it to the *other* node. After at most two passes they meet at the LCA (or both reach null if the tree's roots differ).

```
lcaParent(p, q):
  a, b = p, q
  while a != b:
    a = a.parent if a else q     # switch to the other start
    b = b.parent if b else p
  return a
```

O(h) time, O(1) space. Alternatively, collect `p`'s ancestors into a hash set and walk `q` upward until you hit one — O(h) time, O(h) space.

### Binary lifting — many queries on a static tree

When you'll answer *many* LCA queries on an unchanging tree, per-query O(n) is wasteful. **Binary lifting** precomputes, for each node, its 2^k-th ancestor for all k up to log n — an `up[node][k]` table filled by `up[v][k] = up[ up[v][k-1] ][k-1]`. Preprocessing is O(n log n) time and space. To answer a query: lift the deeper node up to the other's depth, then lift both in decreasing powers of two until they sit just below their LCA, and return the parent.

You rarely *implement* this in a 45-minute interview — the expected move is to *name it*: "for repeated queries I'd preprocess with binary lifting for O(n log n) build and O(log n) per query, or an Euler-tour + sparse-table RMQ for O(1) per query after O(n log n) build." That answer is the senior signal.

## Variations & Alternatives

- **Nodes not guaranteed to exist:** the vanilla algorithm assumes both `p` and `q` are present; if one might be absent it can return the present one as if it were the LCA. Fix by tracking *how many targets were actually found* (a counter or boolean flags) and only accepting the result if the count is 2.
- **LCA of Deepest Leaves (LC 1123):** post-order returning `(depth, lca-so-far)`; the LCA of the deepest leaves is the deepest node whose left and right subtrees have equal maximum depth.
- **Distance between two nodes:** `dist(a, b) = depth(a) + depth(b) − 2 · depth(lca(a, b))`. Compute depths and one LCA.
- **LCA of k nodes:** fold the pairwise LCA — `lca(lca(lca(x1,x2),x3),…)` — since LCA is associative. Or run the single-pass recursion counting how many of the k targets each subtree contains.
- **Euler tour + RMQ:** flatten the tree by an Euler tour recording depths; the LCA of two nodes is the minimum-depth node between their first occurrences — a range-minimum query, answerable in O(1) with a sparse table.

## Where It Shows Up in Interviews

- **Lowest Common Ancestor of a Binary Tree (LC 236)** — the flagship; interviewers push on the return contract and the ancestor edge case.
- **Lowest Common Ancestor of a BST (LC 235)** — expected to be O(h)/O(1) via the value shortcut; using the generic algorithm here is a (minor) red flag.
- **LCA with parent pointers (LC 1650)** — the path-switching / ancestor-set variant.
- **LCA of Deepest Leaves (LC 1123 / 865)**, and distance-between-nodes phrasings.
- **Follow-ups:** "what if a node might not be in the tree?", "what if there are millions of queries?" — the counter fix and binary lifting, respectively.

## Trade-offs & Failure Modes

- **Assuming BST ordering on a plain binary tree.** The value-comparison shortcut is *only* valid when the tree is a BST. Applying it to an unordered binary tree silently returns wrong answers. Confirm the tree type first.
- **Missing-node false positives.** The standard recursion returns a target even when the *other* target isn't present. If existence isn't guaranteed, add the found-count check.
- **Misstating the contract.** If you can't precisely say "this call returns non-null iff a target (or the LCA) is in this subtree," you'll fumble the "why is this node the LCA" question and likely mishandle the ancestor case.
- **Recursion depth on skewed trees** — O(h) stack overflows on a chain of 10^6 nodes; convert to iterative parent-pointer or explicit-stack traversal if depth is a concern.
- **Recomputing per query at scale.** Answering thousands of queries each in O(n) is O(queries · n). If the tree is static, preprocess once (binary lifting / Euler+RMQ) — say this out loud even if you don't code it.

## Interview Follow-up Questions

**Q: Define exactly what your recursive call returns at each node.**
It returns a non-null node if `p`, `q`, or their LCA is found in that subtree, and null otherwise. When both child calls return non-null, the current node is the split point and therefore the LCA; when only one does, that non-null value (an already-found target or LCA) is passed straight up.

**Q: Why is the *first* node where both sides return non-null the *lowest* common ancestor, not just *a* common ancestor?**
Recursion returns bottom-up, so deeper nodes resolve before shallower ones. The deepest node that has one target under its left and the other under its right is by definition the lowest common ancestor; every ancestor above it sees only one non-null side.

**Q: What if `p` is an ancestor of `q`?**
The recursion reaches `p` first and returns it immediately without descending further for that branch; no node above ever sees both sides non-null, so `p` is correctly returned as the LCA. A node counts as its own descendant.

**Q: What if a node might not be in the tree?**
The base algorithm can wrongly return the present node. Track how many of the two targets were actually found (flags or a counter) and only accept the LCA when both were seen.

**Q: There are millions of queries on a fixed tree — how do you make each query fast?**
Preprocess once: binary lifting gives O(n log n) build and O(log n) per query; Euler tour plus a sparse-table RMQ gives O(n log n) build and O(1) per query. Per-query recursion at O(n) is too slow at that volume.

**Q: How do you compute the distance between two nodes?**
`depth(a) + depth(b) − 2·depth(lca(a,b))`. One LCA computation plus depths.

**Q: Extend LCA to k nodes.**
LCA is associative, so fold pairwise: `lca(x1, lca(x2, lca(x3, …)))`. Or a single recursion that returns the deepest node whose subtree contains all k targets, tracking a per-subtree found-count.

## Resources

- [LeetCode 236 — LCA of a Binary Tree, official solution](https://leetcode.com/problems/lowest-common-ancestor-of-a-binary-tree/solutions/) — the recursive return contract with the both-sides-non-null argument diagrammed.
- [LeetCode 235 — LCA of a BST](https://leetcode.com/problems/lowest-common-ancestor-of-a-binary-search-tree/solutions/) — the value-bounds descent and why it's O(h)/O(1).
- [Binary Lifting for LCA (CP-Algorithms)](https://cp-algorithms.com/graph/lca_binary_lifting.html) — the 2^k-ancestor table, build, and query, with clean pseudocode.
- [LCA via Euler tour + RMB / sparse table (CP-Algorithms)](https://cp-algorithms.com/graph/lca.html) — the O(1)-per-query preprocessing route.
- [Intersection of Two Linked Lists (LC 160)](https://leetcode.com/problems/intersection-of-two-linked-lists/) — the exact path-switching trick reused for parent-pointer LCA.
