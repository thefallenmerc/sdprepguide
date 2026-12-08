---
title: "Approximation Guarantees & Branch-and-Bound"
description: "Separate feasible solutions, lower bounds, approximation factors, and exact search with safe pruning."
order: 9
status: complete
chapterType: pattern
difficulty: advanced
tags: [approximation, branch-and-bound, np-hard, bounds]
updated: 2026-12-08
---

## What & Why

After recognizing an [NP-hard problem](/courses/dsa-daa/analysis-and-design/p-np-and-what-to-say-in-an-interview/), the next step is choosing what guarantee to offer. A heuristic gives a candidate; an approximation algorithm guarantees solution quality; branch-and-bound searches for the exact optimum while using bounds to avoid hopeless branches.

## How It Works

### Keep the inequalities straight

For a non-negative minimization problem, a feasible solution gives an **upper bound** U on OPT. A relaxation gives a **lower bound** L. Thus `L <= OPT <= U`. An α-approximation guarantees `cost <= α·OPT` on every allowed instance; feasibility is required. An observed ratio on one test set is not such a guarantee.

If L>0, `U/L <= α` certifies the same factor for that particular instance. If L=0, report an additive gap U-L instead of dividing by zero. For maximization, feasible solutions give lower bounds and relaxations give upper bounds.

### A provable 2-approximation: unweighted vertex cover

In a simple undirected graph, choose a maximal matching greedily and return both endpoints of its edges. “Maximal” means no more edge can be added without sharing an endpoint; it does not mean a maximum-size matching.

```python
def vertex_cover_2approx(n, edges):
    chosen = [False] * n
    for u, v in edges:
        if not chosen[u] and not chosen[v]:
            chosen[u] = chosen[v] = True
    return {u for u in range(n) if chosen[u]}
```

Every edge has a selected endpoint, or it would have been selected when scanned. If m edges were selected, they are disjoint, so any cover needs at least m vertices. The returned cover has 2m vertices and therefore costs at most twice optimum. Runtime O(V+E), state O(V).

### Exact search: branch-and-bound for 0/1 knapsack

For positive item weights, non-negative values, and a capacity W, branch on including or excluding an item. A feasible packing gives incumbent value B, a lower bound on the maximum. To bound a search node, permit fractions of the remaining items: fill the remaining capacity by descending value/weight ratio, taking a fraction of the last fitting item. This relaxation is an upper bound U because it includes every legal integral completion and possibly better fractional ones.

Prune an overweight branch. Prune a branch with `U <= B` when only one optimum/value is needed. Otherwise explore both choices and update B whenever a better feasible packing is found. Search ordering can find a strong incumbent earlier, improving pruning; it does not change correctness.

Example: capacity 5 and items `(weight,value) = (3,5),(2,3),(4,6)`. Packing the first two gives B=8. In the branch excluding the first item, the fractional bound is `3 + (3/4)·6 = 7.5`; no integral solution in that branch can beat 8, so prune it. The optimum is 8.

## Variations & Alternatives

[Knapsack DP](/courses/dsa-daa/dynamic-programming/knapsack-family/) gives predictable O(nW) time when W is small. [Meet in the middle](/courses/dsa-daa/advanced-topics/meet-in-the-middle/) suits moderate n and large values. Branch-and-bound may prune heavily or visit exponentially many nodes; it has no general polynomial runtime guarantee.

For weighted vertex cover, selecting both endpoints of an arbitrary maximal matching does **not** give a factor-2 weight guarantee. A one-edge graph with endpoint weights 1 and 100 already breaks it. Weighted variants need different proofs and algorithms.

## Where It Shows Up in Interviews

Scheduling, resource allocation, packing, and route-planning follow-ups often change the contract from “optimal” to “good enough with a guarantee.” Ask whether a time-limited solver may return a feasible incumbent plus a bound instead of a proved optimum.

### Exercises

1. On a triangle, run the vertex-cover algorithm and compare with optimum. On a single edge, show the worst factor.
2. For minimization, an incumbent costs 30 and a valid lower bound is 20. What is certified? What if the bound is 0?
3. In knapsack maximization, why is pruning when a feasible completion is worse than the incumbent invalid?

### Answer sketches

1. One matching edge gives a cover of size 2, optimal on a triangle. On a single edge, returned size 2 versus optimum 1 reaches factor 2.
2. OPT lies in [20,30], so the incumbent is within factor 1.5. With lower bound 0, only the additive gap is available from these bounds.
3. One poor completion says nothing about better completions in the same branch. Pruning requires an upper bound on **all** completions, such as the fractional relaxation.

## Trade-offs & Failure Modes

- A relaxation must enlarge the feasible set; a restricted heuristic does not supply the required bound.
- Floating-point rounding can make an upper bound too small and prune an optimal branch. Use exact rational comparisons or conservative upward rounding.
- Pruning equality can discard alternate optimal solutions. Keep equality branches when enumerating all optima.
- A time limit does not make the incumbent optimal; report whether optimality was proved and what bound remains.

## Interview Follow-up Questions

**Is a maximal matching expensive to compute?** No; one scan suffices. Maximum matching solves a stronger problem unnecessary for this proof.

**Why does a bound help if worst-case time stays exponential?** It can eliminate large search subtrees on favorable inputs while preserving correctness, but does not change the worst-case class.

**Can a heuristic help exact search?** Yes, a strong feasible incumbent improves pruning. The bound, rather than the heuristic, justifies discarded branches.

## Resources

- [Cornell — Vertex-cover approximation notes](https://www.cs.cornell.edu/courses/cs6820/2025fa/notes/2025-10-22.pdf) — maximal-matching proof of the factor-2 guarantee.
- [Jeff Erickson — Algorithms](https://jeffe.cs.illinois.edu/teaching/algorithms/) — exact search, reductions, and NP-hardness background.
