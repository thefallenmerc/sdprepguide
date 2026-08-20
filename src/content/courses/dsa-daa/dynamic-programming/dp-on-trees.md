---
title: "DP on Trees"
description: "Post-order DP where children report tuples upward: House Robber III, Binary Tree Maximum Path Sum, Diameter, and rerooting as the next step."
order: 9
status: complete
chapterType: concept
difficulty: advanced
tags: [dynamic-programming, tree-dp, post-order]
companies: [Google, Meta, Amazon, Microsoft, Apple]
---

## What & Why

DP on trees is dynamic programming where the dependency graph *is* the tree: a node's answer depends only on its children's answers, so a single post-order traversal fills the whole table. There is no separate `dp[]` array to allocate and no iteration order to reason about — the recursion stack visits subproblems in exactly the right order, children before parents, for free.

The recognition trigger: **the input is a tree (or a rooted forest), and the quantity you want at a node depends on aggregates of its subtrees.** "Best you can do in this subtree," "longest path inside here," "can this subtree be covered," — all of these are tree DP.

The entire craft is one design decision: **what small tuple of values does each node return to its parent?** Get that tuple right and the transition writes itself; get it wrong and you'll find yourself unable to combine children. Almost always the tuple encodes a handful of mutually exclusive "modes" for the subtree — robbed vs. not, covered vs. not, path-ending-here vs. path-passing-through.

| Problem | Tuple returned per node | Global vs. return |
|---------|------------------------|-------------------|
| House Robber III | `(rob_this, skip_this)` | answer is `max` of root's pair |
| Max Path Sum | `best_downward_path` | separate global best over "through" paths |
| Diameter | `height` | separate global best over `L + R` |
| Binary Tree Cameras | `(covered+cam, covered+nocam, notcovered)` | greedy over three states |

This is the tree specialization of the state/transition/order discipline in [dp-foundations](/courses/dsa-daa/dynamic-programming/dp-foundations/), and it sits directly on top of the [traversal-patterns](/courses/dsa-daa/trees-and-tries/traversal-patterns/) you already know — it is post-order traversal that returns data instead of `void`.

## How It Works

### House Robber III: lifting take/skip onto a tree

The 1D House Robber keeps two running values, "best if I take this house" and "best if I skip it." On a tree, each node returns exactly that pair:

```text
solve(node):
    if node is null: return (0, 0)          # (rob, skip)
    L = solve(node.left)
    R = solve(node.right)
    rob  = node.val + L.skip + R.skip       # rob here -> children must be skipped
    skip = max(L.rob, L.skip) + max(R.rob, R.skip)   # free to do best on each child
    return (rob, skip)

answer = max(solve(root))
```

**State:** for a subtree rooted at `node`, `(rob, skip)` = best total if we do / don't rob `node`. **Transition:** the two lines above. **Base case:** a null child returns `(0, 0)`. **Order:** post-order — both children resolved before the node combines them. **Complexity:** each node is visited once and does `O(1)` work, so **`O(n)` time**, `O(h)` stack space where `h` is tree height.

The reason the recursion cannot just return "the answer" is that the parent needs *both* modes: whether the parent robs itself changes which child mode is legal.

### Maximum Path Sum: the two-quantity separation

Binary Tree Maximum Path Sum (a top-frequency hard) is where candidates lose the most points, because two different quantities live at each node and mixing them is fatal:

- The value you **return** upward: the best path that *starts at this node and goes strictly downward* (a parent can extend it).
- The value you use to **update the global answer**: the best path that *turns at this node*, using both children (`left + node + right`) — this can never be extended further up, so it is a global candidate, not a return value.

```text
best = -infinity
down(node):
    if node is null: return 0
    L = max(down(node.left), 0)     # clamp: a negative branch is better dropped
    R = max(down(node.right), 0)
    best = max(best, node.val + L + R)   # path turning at node -> global only
    return node.val + max(L, R)          # path continuing up -> pick one side
```

**Clamping negatives to zero** encodes "a branch that hurts you is simply not taken." Same `O(n)` / `O(h)` cost.

```mermaid
flowchart TD
  N["node.val"] --> LR["through-path = val + maxL0 + maxR0<br/>→ updates GLOBAL best"]
  N --> UP["upward-path = val + max(maxL0, maxR0)<br/>→ RETURNED to parent"]
  L["left child<br/>(clamped ≥ 0)"] --> LR
  R["right child<br/>(clamped ≥ 0)"] --> LR
```

**Diameter of Binary Tree** is the identical skeleton with `height` as the returned quantity: return `1 + max(hL, hR)`, update `best = max(best, hL + hR)` (edge count through the node). Same separation of "return one side" vs. "global uses both."

## Variations & Alternatives

**Longest Univalue Path (LC 687)** returns the longest same-value path *going down*, and updates a global with the through-path, extending a child branch only when `child.val == node.val`. Same two-quantity template with an equality guard.

**Binary Tree Cameras (LC 968)** is a three-state greedy-DP hybrid: each node reports one of `{has camera, covered without camera, not covered}`, and the parent's decision is forced by its children's states (install a camera iff some child is uncovered). Proving the greedy is safe — install cameras as late as possible, i.e. at parents of leaves — is the interview substance.

**Distribute Coins in Binary Tree (LC 979)** returns *signed excess* (coins minus nodes) from each subtree; the number of moves along an edge is `abs(excess)`, accumulated globally. It's tree DP where the returned quantity is a flow.

**Rerooting** is the natural follow-up when the interviewer says "now compute the answer treating *every* node as the root." A naive re-run is `O(n^2)`; rerooting does it in `O(n)` with two passes: one post-order to gather subtree aggregates, one pre-order to push each parent's "everything except this child" contribution down. **Sum of Distances in Tree (LC 834)** is the canonical example. At concept depth: `down[v]` counts distances within `v`'s subtree; `up[v]` is derived from the parent as `up[parent] + (down over the rest of the tree)`.

General graphs reduce to this via a spanning tree or, for DAGs, via [topological-sort](/courses/dsa-daa/graphs/topological-sort-and-cycle-detection/) — DAG DP is tree DP where a node may have several parents, so memoization replaces the pure recursion.

> **Note:** Tree DP and [lowest-common-ancestor](/courses/dsa-daa/trees-and-tries/lowest-common-ancestor-patterns/) both live on post-order traversals; the "first node where paths to two targets meet" LCA trick is itself a tiny tree DP returning "which targets are in my subtree."

## Where It Shows Up in Interviews

- **Binary Tree Maximum Path Sum** (LC 124): the through-vs-upward separation with negative clamping; top-frequency hard.
- **House Robber III** (LC 337): `(rob, skip)` tuple; the standard tree-DP medium.
- **Diameter of Binary Tree** (LC 543): height returned, `L + R` global — the gentlest entry point.
- **Longest Univalue Path** (LC 687): diameter shape gated by value equality.
- **Binary Tree Cameras** (LC 968): three-state greedy DP; prove the "cover from below" placement.
- **Distribute Coins in Binary Tree** (LC 979): signed-excess flow up the tree.
- **Sum of Distances in Tree** (LC 834): the rerooting flagship, `O(n)` for all roots.
- **Count Good Nodes in Binary Tree** (LC 1448): pass a max-so-far *down* (pre-order accumulator) — the mirror image, useful contrast.

## Trade-offs & Failure Modes

- **Conflating "path through node" with "path extending up."** In Max Path Sum, returning `val + L + R` (the through-path) to the parent is the classic bug — a parent cannot extend a path that already used both children. Return one side only.
- **Forgetting to clamp negatives.** Without `max(down(child), 0)`, a strongly negative subtree drags down an otherwise good answer; the clamp is "just don't take that branch."
- **Updating the global inside the wrong quantity.** The global candidate is the *unreturnable* path; if you accidentally compare against the returned value you miss all turning paths.
- **Recursion depth on chain-shaped trees.** A degenerate tree of `n` nodes recurses `n` deep and can stack-overflow around `n ≈ 10^4–10^5`. Mention the explicit-stack iterative post-order (or an increased stack limit) as the fallback.
- **Wrong tool.** If subtree answers *don't* compose into the parent's answer — you need information from siblings or ancestors — plain tree DP fails and you need rerooting or a second downward pass.

## Interview Follow-up Questions

**"What exactly does your recursion return, and why can't it return the final answer directly?"**
It returns a per-subtree *partial* — e.g. the best downward path or the `(rob, skip)` pair — because the parent needs a value it can still combine or extend. The final answer is often a separate global aggregated across nodes, precisely because that best path isn't extendable upward.

**"In Max Path Sum, why return only one child's contribution but score with both?"**
A path that turns at a node uses both children and stops there — it's a valid answer but cannot continue to the parent. A path that continues upward must be a simple path, so it may include only one child. Two roles, two formulas.

**"Every node as root without `O(n^2)` — how?"**
Rerooting: one post-order pass computes subtree aggregates, then a pre-order pass converts a parent's answer into each child's by adding "the rest of the tree" and removing that child's subtree. Two `O(n)` passes.

**"How do you handle a tree deep enough to overflow the stack?"**
Convert to an explicit iterative post-order with a manual stack, or raise the recursion limit / run on a larger-stack thread. The DP logic is unchanged; only the traversal mechanism changes.

**"Why is Binary Tree Cameras solvable greedily?"**
Because covering a leaf is free-est from its parent (a camera there covers the leaf, the parent, and the grandparent), placing cameras as low as possible dominates any higher placement. The three-state DP just formalizes "install iff a child is still uncovered."

**"How does tree DP generalize to a DAG or general graph?"**
On a DAG, process nodes in topological order and memoize — a node may have multiple parents, so you cache instead of pure recursion. On a general graph you first extract a spanning tree (or handle cycles separately), since arbitrary cycles break the acyclic dependency tree DP relies on.

## Resources

- [LeetCode — Binary Tree Maximum Path Sum editorial](https://leetcode.com/problems/binary-tree-maximum-path-sum/editorial/) — the cleanest statement of the return-vs-global separation.
- [LeetCode — House Robber III editorial](https://leetcode.com/problems/house-robber-iii/editorial/) — derives the `(rob, skip)` tuple from the 1D version.
- [CP-Algorithms — Rerooting / DP on trees](https://cp-algorithms.com/graph/tree_painting.html) — the two-pass all-roots technique at implementation depth.
- [USACO Guide — Tree DP](https://usaco.guide/gold/dp-trees) — subtree-DP and rerooting with contest problems and templates.
- [NeetCode — Diameter of Binary Tree](https://www.youtube.com/watch?v=bkxqA8Rfv04) — animates height-return vs. through-path scoring, the base template.
- [Codeforces — Rerooting technique tutorial](https://codeforces.com/blog/entry/76150) — a rigorous walkthrough of the rerooting follow-up.
