---
title: "Traversal Patterns (DFS Variants, BFS Levels)"
description: "Pre/in/post-order recursion, iterative stack versions, BFS level-order, and the return-vs-global-vs-passed-down decision that drives all tree DP."
order: 1
status: complete
chapterType: concept
difficulty: beginner
tags: [trees, dfs, bfs, traversal, tree-dp]
companies: [Google, Meta, Amazon, Microsoft, Apple]
---

## What & Why

Almost every binary-tree problem is a traversal with custom work stapled onto each node. The tree gives you the shape; the *order* in which you visit nodes decides *when* your work runs relative to the work at the children. Pick the order wrong and you compute a value before the inputs it depends on exist. That single mistake — placing work before children have reported — sinks more tree attempts than any pointer bug.

There are two families:

- **DFS (depth-first)**: go as deep as possible before backtracking. Comes in three flavors — pre-order, in-order, post-order — distinguished only by *where the node's own work sits relative to recursing into its children*.
- **BFS (breadth-first)**: visit level by level using a queue. This is the only traversal that naturally exposes *depth* and *"nodes on the same level."*

The mental model worth internalizing:

- **Pre-order = parent passes state *down*.** You know something at the node before you descend (a running path, an accumulated prefix). Top-down.
- **Post-order = children report *up*.** The node's answer is a function of its subtrees' answers. Bottom-up. This is the workhorse of tree DP: diameter, height, subtree sums, "is this subtree balanced."
- **In-order = sorted order on a BST.** Left, node, right. On a binary search tree this yields values in ascending order — a fact that trivializes a whole catalog of BST problems.

> **Interview tip:** Before writing code, say out loud: "This is a bottom-up (post-order) problem because each node's answer depends on its children," or "This is top-down (pre-order) because I'm carrying a path down." Naming the direction first is a strong senior signal and it stops you from writing the wrong recursion.

## How It Works

### The three DFS orders

The recursive skeletons differ by one line's position:

```
preorder(node):   visit(node); preorder(left); preorder(right)
inorder(node):    inorder(left); visit(node); inorder(right)
postorder(node):  postorder(left); postorder(right); visit(node)
```

What each is naturally for:

| Order | Node work happens | Canonical use |
|-------|-------------------|---------------|
| Pre-order | Before children | Clone/serialize a tree, carry path state down (Path Sum) |
| In-order | Between children | Emit BST values sorted, validate BST, k-th smallest |
| Post-order | After children | Subtree aggregation: height, diameter, balanced check, max path sum |

```mermaid
flowchart TD
  A["1 (root)"] --> B["2"]
  A --> C["3"]
  B --> D["4"]
  B --> E["5"]
  C --> F["6"]
  C --> G["7"]
```

For that tree: pre-order = `1 2 4 5 3 6 7`, in-order = `4 2 5 1 6 3 7`, post-order = `4 5 2 6 7 3 1`, level-order = `1 2 3 4 5 6 7`.

### Iterative DFS with an explicit stack

Interviewers love "now do it without recursion" because it forces you to make the call stack explicit. Pre-order is the easy one — push right child first so left pops first:

```
iterativePreorder(root):
  if root is null: return
  stack = [root]
  while stack not empty:
    node = stack.pop()
    visit(node)
    if node.right: stack.push(node.right)   # push right first
    if node.left:  stack.push(node.left)    # so left is processed first
```

In-order uses a "walk left, then pop" pattern:

```
iterativeInorder(root):
  stack = [], node = root
  while node is not null or stack not empty:
    while node is not null:      # dive left, stacking the path
      stack.push(node); node = node.left
    node = stack.pop()
    visit(node)
    node = node.right            # then go right
```

Iterative **post-order** is the genuinely awkward one, because the node must be visited *after both* children, so a single stack doesn't obviously know whether it's coming down or going back up. Two clean tricks:

1. **Reverse a modified pre-order.** Do pre-order but push *left before right*, collect into a list, then reverse it. That produces node-right-left reversed = left-right-node = post-order. Fewest lines; costs the reversal.
2. **Track a `lastVisited` pointer** (or push `(node, visited?)` pairs) so you only pop-and-visit a node once its right subtree is done.

> **Pitfall:** Iterative post-order via "reverse of pre-order" only works if you push children in the order *left then right* during the pre-order phase. Push right-then-left (the normal pre-order push order) and the reversal gives you the wrong sequence.

### BFS level-order with level snapshots

BFS uses a FIFO queue. The trick that unlocks most BFS interview problems is capturing the **level size** before draining that level:

```
bfsLevels(root):
  if root is null: return []
  queue = [root]; levels = []
  while queue not empty:
    n = queue.size()            # snapshot: how many nodes on THIS level
    level = []
    repeat n times:
      node = queue.dequeue()
      level.append(node.val)
      if node.left:  queue.enqueue(node.left)
      if node.right: queue.enqueue(node.right)
    levels.append(level)
  return levels
```

That `n = queue.size()` snapshot is the whole game. With it you get:

- **Level Order Traversal** — return `levels` directly.
- **Right Side View** — take the last node of each level (`level[-1]`).
- **Zigzag Level Order** — reverse alternate levels before appending.
- **Average / max per level, connect-next-right-pointers** — all fall out of the same loop.

### The return-vs-global-vs-passed-down decision (tree DP)

This is the single most important idea in the chapter and the thing SDE-3/staff loops actually probe. When you write a recursive tree function, each node's computation has three channels for information, and choosing correctly is the design decision:

| Channel | Direction | Use when | Example |
|---------|-----------|----------|---------|
| **Return value** | Child → parent | The parent needs a single summarized fact from each subtree | `height(node)` returns subtree height |
| **Passed-down parameter** | Parent → child | The child needs context from the path above it | `dfs(node, runningSum)` for Path Sum |
| **Global / outer variable** | Written from anywhere | The answer is a "best over all nodes" that doesn't compose cleanly into the return value | `diameter` updated at each node |

The classic that fuses all three is **Binary Tree Maximum Path Sum**. The recursion returns *"best downward path ending at this node"* (return channel), but the actual answer — a path that may bend through a node using *both* children — can't be returned upward (a parent can only extend one side), so it's written to a global maximum:

```
maxPathSum(root):
  best = -infinity                      # global answer
  def gain(node):                       # returns best straight path DOWN from node
    if node is null: return 0
    left  = max(gain(node.left), 0)     # clamp negatives to 0 (skip that branch)
    right = max(gain(node.right), 0)
    best = max(best, node.val + left + right)   # path bending through node
    return node.val + max(left, right)  # can only extend ONE side upward
  gain(root)
  return best
```

Contrast with **Path Sum II**, which passes state *down* (the running path and remaining target) and collects at the leaves — no return-value aggregation at all. Recognizing which shape a problem is halves your solving time.

### Morris traversal (the O(1)-space name-drop)

Recursion costs O(h) stack; an explicit stack costs O(h) heap. **Morris traversal** does in-order in **O(1) extra space** by temporarily rewiring the tree: for each node with a left child, it threads a pointer from the in-order predecessor's right to the node, walks left, and undoes the thread on the way back. You almost never *implement* it in an interview, but naming it — "if space were truly constrained I'd use Morris traversal for O(1) in-order at the cost of transiently mutating pointers" — signals depth.

## Variations & Alternatives

- **N-ary trees**: every template generalizes — replace `left`/`right` with a `for child in node.children` loop. Pre-order and post-order carry over directly; "in-order" stops being well-defined.
- **Global variable vs return value**: in languages without closures (or when you dislike mutable outer state), thread the "best" value through the return by returning a tuple `(downwardBest, globalBest)` and combining at each node. Functionally identical, more verbose.
- **Iterative vs recursive**: recursion is cleaner to write and read; iterative is what you reach for when recursion depth is a real risk (see failure modes).
- **BFS vs DFS for shortest-depth answers**: for "minimum depth to a leaf" BFS can early-exit at the first leaf, whereas naive DFS explores the whole tree.

## Where It Shows Up in Interviews

- **Screens (warm-ups):** Maximum Depth of Binary Tree, Symmetric Tree, Invert Binary Tree, Same Tree — pure traversal templates.
- **BFS staples:** Binary Tree Level Order Traversal (LC 102), Right Side View (LC 199), Zigzag Level Order (LC 103), Minimum Depth (LC 111).
- **Tree-DP mediums/hards:** Diameter of Binary Tree (LC 543, post-order returning height while updating global diameter), Balanced Binary Tree (LC 110), Binary Tree Maximum Path Sum (LC 124 — the flagship post-order+global problem).
- **The universal follow-up:** "Nice recursion — now do it iteratively." Have iterative pre-order and level-order memorized cold; be able to reason through iterative in-order.

## Trade-offs & Failure Modes

- **Recursion depth on skewed trees.** A tree that degenerates into a chain of 10^6 nodes blows the call stack (typical limits: a few thousand frames in Python, tens of thousands in the JVM). The escape is an explicit-stack iterative traversal, which moves the frames to the heap. Always flag this trade-off when the interviewer mentions large or adversarial inputs.
- **Work placed in the wrong order.** Computing a node's result before its children have returned (using pre-order structure for a post-order problem) yields subtly wrong answers that pass small hand-drawn tests. Diagnose by asking: "does this node's answer depend on its subtrees?" If yes, the work must run *after* the recursive calls.
- **Forgetting the null base case** — infinite recursion or null-pointer dereference. Every DFS starts with `if node is null: return <identity>`.
- **BFS without the level-size snapshot** flattens all levels together, losing the per-level grouping most problems need.

## Interview Follow-up Questions

**Q: Which traversal order does your solution rely on, and why?**
State the dependency direction: "Post-order, because each node's height requires both children's heights first." If you can't name a reason the order is often interchangeable and you should say so.

**Q: The tree is a chain of 10^6 nodes — does your recursion survive?**
No — that's O(n) stack depth and will overflow. Convert to an explicit-stack iterative traversal (heap-allocated), or in trampolining languages use an accumulator. Level-order BFS is naturally iterative and unaffected by depth.

**Q: Do it iteratively.**
Pre-order and BFS are straightforward with a stack/queue. In-order is the "dive left, pop, go right" pattern. Post-order is easiest as "reverse of a left-before-right pre-order," or with a `(node, visited)` flag.

**Q: How is Binary Tree Maximum Path Sum different from just returning the max root-to-leaf sum?**
The answer path can *bend* through a node using both children, but a node can only extend *one* branch to its parent. So you return the best single-branch downward gain, but record the bending path (node + both clamped branches) in a global maximum.

**Q: When is BFS strictly better than DFS here?**
When the answer is depth-related and you can early-exit — minimum depth to a leaf, or first node satisfying a condition at the shallowest level. BFS finds it without exploring deeper subtrees.

**Q: Why clamp negative gains to zero in the max-path-sum recursion?**
A subtree with a negative best-path only hurts; skipping it (treating its contribution as 0) is always at least as good, which is exactly `max(gain(child), 0)`.

**Q: How do you get O(1) extra space for in-order?**
Morris traversal — thread predecessor pointers to walk without a stack, restoring them on the return visit. Trade-off: it transiently mutates the tree, so it's unsafe under concurrent reads.

## Resources

- [LeetCode Explore — Binary Trees (traversals)](https://leetcode.com/explore/learn/card/data-structure-tree/) — the four orders with interactive animations and the recursive/iterative pairings side by side.
- [Binary Tree Maximum Path Sum — official walkthrough](https://leetcode.com/problems/binary-tree-maximum-path-sum/solutions/) — the canonical explanation of the return-value-vs-global split.
- [Morris Traversal (GeeksforGeeks)](https://www.geeksforgeeks.org/inorder-tree-traversal-without-recursion-and-without-stack-morris-traversal/) — the O(1)-space threaded in-order, with the pointer-rewiring diagrams.
- [Top-down vs bottom-up tree recursion — LeetCode discuss "A general approach to tree questions"](https://leetcode.com/problems/maximum-depth-of-binary-tree/solutions/) — frames the passed-down vs bubbled-up decision that drives tree DP.
- [Iterative tree traversals (CP-Algorithms / competitive references)](https://cp-algorithms.com/) — clean stack-based pre/in/post templates for when recursion depth is a risk.
