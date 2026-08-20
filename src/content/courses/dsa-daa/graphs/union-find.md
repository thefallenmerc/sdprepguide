---
title: "Union-Find (Path Compression, Union by Rank)"
description: "Disjoint set union in ~20 lines: near-O(1) amortized connectivity, Number of Provinces, Redundant Connection, and Accounts Merge."
order: 3
status: complete
chapterType: concept
difficulty: intermediate
tags: [union-find, disjoint-set, graphs, connectivity]
companies: [Google, Meta, Amazon, Microsoft, Bloomberg]
---

## What & Why

Union-Find (a.k.a. Disjoint Set Union, DSU) answers one question fast: *are these two elements in the same group, and can I merge two groups?* It maintains a partition of `n` elements into disjoint sets and supports `find(x)` (which set is `x` in?) and `union(x, y)` (merge their sets) in **near-constant amortized time**. It stores no edges and traverses no paths — it only ever chases a parent pointer up a shallow tree.

The recognition cue is sharp: **edges arrive incrementally over time, or you only care about connectivity/components, not the actual path between nodes.** If a problem says "process these merges one by one" or "how many groups are there after all unions," reach for DSU before you reach for BFS/DFS.

| Operation | Naive (linked list scan) | DSU with both optimizations |
|-----------|--------------------------|-----------------------------|
| `find(x)` | O(n) | O(α(n)) ≈ O(1) |
| `union(x, y)` | O(n) | O(α(n)) ≈ O(1) |
| Space | O(n) | O(n) |

The complexity win is dramatic: a sequence of `m` operations on `n` elements runs in **O(m · α(n))**, where α is the inverse Ackermann function — bounded above by 4 for any `n` you will ever encounter. That is why practitioners call it "effectively constant."

## How It Works

Represent each set as a rooted tree; the **root is the canonical representative**. `find` walks to the root, `union` links one root under the other. Two independent optimizations keep the trees flat:

- **Path compression** in `find`: after locating the root, re-point every node on the walk directly to the root.
- **Union by rank/size**: always hang the shorter/smaller tree under the taller/larger one so depth grows slowly.

Here is the complete implementation — memorize this shape, it is ~20 lines:

```text
parent = [0, 1, 2, ..., n-1]     # each node its own parent
rank   = [0] * n                 # upper bound on tree height
count  = n                       # number of disjoint sets

find(x):
    while parent[x] != x:
        parent[x] = parent[parent[x]]   # path halving (compression)
        x = parent[x]
    return x

union(x, y):
    rx, ry = find(x), find(y)
    if rx == ry: return false            # already connected
    if rank[rx] < rank[ry]: swap(rx, ry) # attach smaller under larger
    parent[ry] = rx
    if rank[rx] == rank[ry]: rank[rx] += 1
    count -= 1
    return true                          # a real merge happened
```

Two details earn points. First, `union` **returns a boolean**: `false` means the two endpoints were already connected — this is exactly cycle detection, for free. Second, **component counting** falls out of `count`: start at `n`, decrement on every successful union. After processing all edges, `count` is the number of connected components — this *is* the answer to Number of Provinces.

```mermaid
flowchart TD
  subgraph Before["find(3) before compression"]
    A0["0 (root)"] --> A1["1"] --> A2["2"] --> A3["3"]
  end
  subgraph After["after path compression"]
    B0["0 (root)"] --> B1["1"]
    B0 --> B2["2"]
    B0 --> B3["3"]
  end
```

### Worked example: Number of Provinces

Given an `n×n` `isConnected` adjacency matrix, count connected friend-circles. Initialize DSU with `n` sets, then for every `i < j` with `isConnected[i][j] == 1`, call `union(i, j)`. Return `count`. Total work is O(n²) for the matrix scan, each union amortized O(α(n)).

> **Interview tip:** State the two optimizations by name and say "amortized inverse-Ackermann, effectively constant." Then note the boolean return of `union` doubles as cycle detection — that single sentence signals you actually understand DSU rather than having memorized it.

**Why α(n)?** With union by rank alone you get O(log n) per operation; with path compression alone you get O(log n) amortized; combined, the amortized bound collapses to O(α(n)) — a result due to Tarjan. You do not need the proof live, but you should know it is *both* optimizations together that buy the near-constant bound; dropping either degrades adversarial cases to logarithmic.

### Worked example: Accounts Merge

**Accounts Merge** shows the index-mapping idiom that generalizes DSU beyond literal graphs. Each account is a name plus emails; two accounts belong to the same person if they share any email. The nodes are *emails*, not accounts:

```text
emailToId = {}                       # assign each distinct email an integer
for account in accounts:
    for email in account.emails:
        if email not in emailToId: emailToId[email] = next_id++
    # union every email in this account to the first one
    for email in account.emails[1:]:
        union(emailToId[account.emails[0]], emailToId[email])
# bucket emails by their DSU root, attach the owner's name, sort within each group
```

The insight worth voicing: DSU doesn't require the objects to be vertices — any equivalence relation ("same person," "same group") maps onto union/find once you index the entities. The final grouping walks every email once and reads its root in amortized O(α(n)).

## Variations & Alternatives

- **Redundant Connection** (a tree plus one extra edge): process edges in order; the **first** edge whose `union` returns `false` closes a cycle — return it.
- **Union over non-graph entities.** In **Accounts Merge** and **Similar String Groups** the "nodes" are emails or strings. Map each distinct entity to an integer index, union by the merge rule, then group indices sharing a root. DSU does not care that the objects aren't literal graph vertices.
- **Weighted / parity DSU.** Store an extra offset from each node to its parent to answer relational queries (e.g. "is x an enemy of y?"). This powers the enemy-union trick in [bipartite-checking-and-coloring](/courses/dsa-daa/graphs/bipartite-checking-and-coloring/).
- **When BFS/DFS wins instead.** If the graph is static and you need an *actual path* or distances, traverse it — see [bfs-dfs-templates-and-grid-islands](/courses/dsa-daa/graphs/bfs-dfs-templates-and-grid-islands/). DSU wins when merges are **incremental**, as in Number of Islands II where cells are added one at a time and a fresh BFS per step would be O(k · mn).

DSU is also the engine inside Kruskal's algorithm; see [minimum-spanning-trees](/courses/dsa-daa/graphs/minimum-spanning-trees/) for that cross-module dependency.

## Where It Shows Up in Interviews

- **Number of Provinces** (LC 547): the canonical "count components" DSU warm-up.
- **Redundant Connection** (LC 684): first edge whose endpoints already share a root closes the cycle.
- **Graph Valid Tree** (LC 261): a valid tree has exactly `n-1` edges *and* one component — DSU checks both (any `union` returning `false` means a cycle, so not a tree).
- **Accounts Merge** (LC 721): union emails via index mapping, then bucket by root.
- **Most Stones Removed with Same Row or Column** (LC 947): union stones sharing a row or column; answer is `n − componentCount`.
- **Number of Islands II** (LC 305): incremental land additions — DSU shines where repeated BFS would not.
- **Satisfiability of Equality Equations** (LC 990): union all `==` pairs first, then verify no `!=` pair shares a root.

## Trade-offs & Failure Modes

- **No un-union.** DSU is monotone: you can merge but never split. If edges get *deleted*, DSU alone fails. The escape hatch to name: process queries **offline in reverse** (deletions become additions), or use a link-cut tree / small-to-large with rollback for online cases.
- **Skipping union by rank/size.** It "works" but silently degrades to O(n) chains on adversarial input; interviewers who care will construct exactly that input.
- **Compressing in `find` but recursing without it.** A recursive `find` that forgets to write back the root does no compression — trees stay tall. Use the iterative path-halving above or an explicit two-pass recursion.
- **Off-by-one in entity mapping.** In Accounts Merge, mixing up the email→index map or unioning names instead of emails is the classic bug.
- **Counting components wrong.** Decrement `count` only on a *successful* union (return `true`); decrementing unconditionally overcounts merges.

## Interview Follow-up Questions

**"What is the complexity of `find`, and what does amortized mean here?"**
A single `find` can be O(log n) in the worst case, but *averaged over a sequence* of `m` operations the cost is O(α(n)) each — path compression pays forward by flattening the tree, so later finds are cheaper. Amortized means the guarantee is on the total across operations, not on any one call.

**"Why can't union-find handle edge deletions, and what would you do instead?"**
Compression and union-by-rank bake structure in irreversibly; there's no cheap way to know which nodes belonged to a removed edge's subtree. Handle deletions by reversing the timeline offline (turn the last deletion into the first addition), or use a DSU-with-rollback that undoes unions in a stack.

**"How does one DSU give you cycle detection?"**
When you `union(u, v)` and both already share a root, adding edge `(u, v)` would create a cycle. So a `union` returning `false` *is* a detected cycle — this is exactly how Kruskal skips edges and how Redundant Connection finds its answer.

**"Path compression or union-by-rank — if you could keep only one, which and why?"**
Either alone gives O(log n) amortized; you need both for O(α(n)). If forced to pick one for simplicity, path compression is easier to write correctly and usually enough in practice, but I'd state that I'm accepting a logarithmic worst case.

**"Give a problem where DSU beats BFS and one where it loses."**
DSU beats BFS in Number of Islands II (incremental adds — repeated BFS is quadratic). DSU loses in shortest-path or "print the actual route" problems, where you need traversal order and distances, not just membership.

## Resources

- [CP-Algorithms — Disjoint Set Union](https://cp-algorithms.com/data_structures/disjoint_set_union.html) — the definitive reference: both optimizations, the α(n) analysis, and weighted DSU variants.
- [LeetCode Explore — Disjoint Set](https://leetcode.com/explore/learn/card/graph/618/disjoint-set/) — official card walking from quick-find to the optimized version with problems.
- [Number of Provinces editorial](https://leetcode.com/problems/number-of-provinces/editorial/) — the clean component-count template.
- [USACO Guide — Disjoint Set Union](https://usaco.guide/gold/dsu) — competitive-programming framing with rollback and application catalog.
- [Redundant Connection editorial](https://leetcode.com/problems/redundant-connection/editorial/) — cycle detection as a first-class DSU use.
- [Wikipedia — Disjoint-set data structure](https://en.wikipedia.org/wiki/Disjoint-set_data_structure) — the inverse-Ackermann bound and history for the "why α(n)" follow-up.
