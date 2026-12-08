---
title: "Recurrences & the Master Theorem"
description: "Solving divide-and-conquer recurrences: the recursion-tree method worked end to end, all three Master Theorem cases plus the gap it misses, Akra-Bazzi, and substitution proofs."
order: 2
status: complete
chapterType: concept
difficulty: intermediate
tags: [recurrences, master-theorem, divide-and-conquer, recursion-tree, akra-bazzi]
companies: [Google, Meta, Amazon, Two Sigma, Citadel]
---

## What & Why

Every recursive algorithm has a running time defined by a *recurrence*: the cost of a problem of size n expressed in terms of the cost of its subproblems. Solving that recurrence is how you turn "it recurses and does some work" into a defensible bound like Θ(n log n). Divide-and-conquer algorithms almost all fit the shape

```
T(n) = a·T(n/b) + f(n)
```

where **a** = number of subproblems, **n/b** = size of each subproblem, and **f(n)** = the cost to split and combine at this level. Merge sort is `T(n) = 2T(n/2) + Θ(n)`; binary search is `T(n) = T(n/2) + Θ(1)`; Karatsuba multiplication is `T(n) = 3T(n/2) + Θ(n)`.

You need three tools, in order of usefulness under interview pressure:

1. **The recursion tree** — the intuition; draw it and read the answer off.
2. **The Master Theorem** — a lookup table that shortcuts the tree for the common shape.
3. **Substitution (induction)** — the rigorous fallback that works when the other two don't.

The goal of this chapter is that you can *derive* a bound without citing a theorem, because "by the Master Theorem, case 2" is a fine shortcut but interviewers frequently ask you to justify it from first principles. This is the analytical backbone of [Divide & Conquer Design](/courses/dsa-daa/analysis-and-design/divide-and-conquer-design/).

## How It Works

### The recursion-tree method, worked

Take merge sort: `T(n) = 2T(n/2) + cn`. Draw the tree of recursive calls and label each node with the *non-recursive* work it does (the combine cost), not the total.

```mermaid
flowchart TD
  R["cn — level 0"] --> A["cn/2"] & B["cn/2"]
  A --> A1["cn/4"] & A2["cn/4"]
  B --> B1["cn/4"] & B2["cn/4"]
  A1 --> L["... down to n leaves of cost c each"]
```

Now sum the work *per level*:

| Level | Nodes | Work per node | Level total |
|---|---|---|---|
| 0 | 1 | cn | cn |
| 1 | 2 | cn/2 | cn |
| 2 | 4 | cn/4 | cn |
| ... | ... | ... | cn |
| log₂n | n | c | cn |

Every level does **cn** work, and there are **log₂n + 1** levels (halving from n to 1). Total: `cn · (log₂n + 1) = Θ(n log n)`. The tree makes the answer visible: the work is *balanced* across levels, so it's (work per level) × (number of levels).

The three questions the tree answers are always the same:

1. **How much work per level?** (Does it grow, shrink, or stay flat going down?)
2. **How many levels?** (log_b n for the balanced case.)
3. **Where is the work concentrated** — the root, the leaves, or spread evenly?

### The three cases, as a geometric series

The per-level totals form a geometric series. Whether it's dominated by its first term (root), last term (leaves), or is flat determines the answer. Compare `f(n)` — the work at the root — against `n^(log_b a)` — the number of leaves:

- **Leaf-heavy (Case 1):** the leaves dominate. Work grows going down the tree; the bottom level dwarfs the top. Answer: `Θ(n^(log_b a))`.
- **Balanced (Case 2):** every level does about the same work. Answer: `Θ(n^(log_b a) · log n)`.
- **Root-heavy (Case 3):** the root dominates. Work shrinks going down; the top level dwarfs the bottom. Answer: `Θ(f(n))`.

### The Master Theorem, stated

For `T(n) = a·T(n/b) + f(n)` with a ≥ 1, b > 1, let the **critical exponent** be `c* = log_b a`.

| Case | Condition | Result | Reading |
|---|---|---|---|
| 1 | f(n) = O(n^(c* − ε)) for some ε > 0 | Θ(n^(c*)) | leaves win |
| 2 | f(n) = Θ(n^(c*)) | Θ(n^(c*) · log n) | tie |
| 3 | f(n) = Ω(n^(c* + ε)), and a·f(n/b) ≤ k·f(n) for k < 1 (regularity) | Θ(f(n)) | root wins |

Worked applications:

- **Merge sort** — `a=2, b=2, f=n`. c* = log₂2 = 1, and f(n) = Θ(n¹). Case 2 → **Θ(n log n)**.
- **Binary search** — `a=1, b=2, f=1`. c* = log₂1 = 0, f(n) = Θ(n⁰) = Θ(1). Case 2 → **Θ(log n)**.
- **Karatsuba** — `a=3, b=2, f=n`. c* = log₂3 ≈ 1.585, f(n) = O(n^(1.585−ε)). Case 1 → **Θ(n^1.585)**. This is why 3 multiplications instead of 4 beats grade-school O(n²).
- **Strassen** — `a=7, b=2, f=n²`. c* = log₂7 ≈ 2.807, f(n) = O(n^(2.807−ε)). Case 1 → **Θ(n^2.807)**, beating the naive O(n³) matrix multiply.
- **Naive matrix multiply (block form)** — `a=8, b=2, f=n²`. c* = log₂8 = 3 > 2. Case 1 → **Θ(n³)**. Strassen's whole trick is dropping a from 8 to 7.

> **Interview tip:** You rarely need the theorem's exact statement. Compute c* = log_b a, compare it to the exponent in f(n), and say which is bigger. Bigger c* → leaves win (Case 1). Equal → Case 2, add a log. Bigger f exponent → root wins (Case 3). That's the whole decision.

### Substitution: the rigorous fallback

When you need a *proof* (or the recurrence doesn't fit the Master shape), guess the bound and prove it by induction. To show `T(n) = 2T(n/2) + n` is O(n log n): assume `T(k) ≤ c·k·log k` for all k < n, then

```
T(n) = 2T(n/2) + n
     ≤ 2 · c·(n/2)·log(n/2) + n
     = c·n·(log n − 1) + n
     = c·n·log n − c·n + n
     ≤ c·n·log n            (for c ≥ 1)
```

This proves the inductive step. For a positive base cost at n=1, `cn log n` alone is zero, so use `cn log n + dn` with d large enough to cover the base case (or start at n≥2 and handle smaller cases separately). The added linear term preserves the step and the O(n log n) conclusion. The recursion tree suggests the bound; the base case completes the proof.

## Variations & Alternatives

### Recurrences the Master Theorem cannot touch

The theorem only handles the `a·T(n/b) + f(n)` shape with *equal* subproblem sizes. It fails on:

| Recurrence | Why Master fails | Actual answer | Where it comes up |
|---|---|---|---|
| T(n) = T(n−1) + n | subtractive, not divisive (b would be ~1) | Θ(n²) | selection sort, naive recursion |
| T(n) = T(n−1) + 1 | subtractive | Θ(n) | linear recursion |
| T(n) = 2T(n−1) + 1 | subtractive, branching | Θ(2ⁿ) | Tower of Hanoi, naive subsets |
| T(n) = T(n/3) + T(2n/3) + n | **unequal** splits | Θ(n log n) | median-of-medians-ish splits |
| T(n) = T(√n) + 1 | shrinking rate isn't constant b | Θ(log log n) | van Emde Boas |

For subtractive recurrences, expand a few terms and recognize the pattern (arithmetic or geometric sum). `T(n) = T(n−1) + n` unrolls to `n + (n−1) + ... + 1 = Θ(n²)`.

### The gap the Master Theorem doesn't cover

Even for the right shape, there's a **gap between cases**. If f(n) is larger than n^(c*) but *not polynomially* larger — e.g. `T(n) = 2T(n/2) + n·log n` where f is bigger than n by only a log factor, not by nᵉ — none of the three cases apply. Here the recursion tree still works: each level does `n log n`, but the level cost drifts, summing to `Θ(n·log²n)`. (An extended Case 2 handles `f = Θ(n^c* · logᵏn)` → `Θ(n^c* · log^(k+1) n)`.) Knowing the gap *exists* is a senior-level tell.

### Akra-Bazzi: the generalization (name-drop only)

Akra-Bazzi solves the general `T(n) = Σ aᵢ·T(n/bᵢ) + f(n)` with **unequal** subproblem sizes — exactly the `T(n/3) + T(2n/3) + n` case the Master Theorem chokes on. You find the p where `Σ aᵢ·bᵢ^(−p) = 1`, then integrate f against it. You will essentially never need to *apply* it in an interview, but naming it when you hit an uneven split ("this needs Akra-Bazzi, but the recursion tree gives Θ(n log n) directly") is a clean signal you know the boundary of the standard tool.

> **Deep dive:** For `T(n) = T(n/3) + T(2n/3) + n`, draw the tree: each level still sums to n work (the fractions add to 1), but the *longest* root-to-leaf path is along the 2/3 branch and has depth log_{3/2} n. So total ≈ n × log_{3/2} n = Θ(n log n). The uneven split changes the constant on the log, not the asymptotic class.

## Where It Shows Up in Interviews

- **Justifying merge sort's Θ(n log n)** and **quickselect's expected Θ(n)** on the spot — the two most-asked derivations.
- **"Why is this O(n) and not O(n log n)?"** on a divide-and-conquer with a *linear combine but geometrically shrinking total*, e.g. `T(n) = T(n/2) + n` → Case 3 → **Θ(n)**. The combine at the root dominates; deeper levels contribute a converging geometric tail (n + n/2 + n/4 + ... = 2n).
- **Analyzing your own recursive solution** when the interviewer asks for complexity and won't accept "it's logarithmic-ish."
- **Selection/order statistics**, k-way merge (see [K-Way Merge](/courses/dsa-daa/heaps-and-greedy/k-way-merge/)), and any tree-shaped computation.

## Trade-offs & Failure Modes

- **Quicksort's O(n²) worst case is a degenerate recurrence.** A balanced split gives `T(n) = 2T(n/2) + n = Θ(n log n)`, but the worst-case pivot gives `T(n) = T(n−1) + n = Θ(n²)` — the recursion tree degenerates into a path of depth n. Random pivots yield expected O(n log n) time over the algorithm's randomness for each fixed input. Deterministic median-of-three is a heuristic and still admits adversarial quadratic cases; see [Divide & Conquer Design](/courses/dsa-daa/analysis-and-design/divide-and-conquer-design/).
- **Forgetting the combine cost** is the single most common mistake. Students write `T(n) = 2T(n/2)` (which is Θ(n)) instead of `T(n) = 2T(n/2) + n` (which is Θ(n log n)) because they forget the merge step costs linear work. Always ask: *what work happens outside the recursive calls?*
- **Miscounting a vs the split.** For balanced pairwise merging of k nonempty lists with n total elements, each merge level processes at most n elements and there are ⌈log₂k⌉ levels, giving O(n log k). With equal-sized lists the worst-case bound is Θ(n log k). Do not write `T(k) = 2T(k/2) + n` while treating n as unchanged in every child: each child contains only its own subset of elements. Confusing "number of recursive calls" with "branching of the data" flips the answer.
- **Applying Case 3 without checking regularity.** The regularity condition `a·f(n/b) ≤ k·f(n)` almost always holds for polynomial f, but pathological f(n) (like n²·sin²n) can violate it — a rare but real trap.

## Interview Follow-up Questions

- **"Derive the complexity of your recursive solution without citing the Master Theorem."**
  Draw the recursion tree, label each node with its non-recursive work, sum per level, count the levels, and add up. For merge sort: cn per level × log n levels = Θ(n log n). The theorem is just a shortcut for this sum.

- **"What happens if the split is 10/90 instead of 50/50?"**
  Nothing asymptotically. `T(n) = T(n/10) + T(9n/10) + n` still sums to n work per level; the tree's longest path is log_{10/9} n deep, so it's still Θ(n log n) — just a larger constant. Quicksort stays n log n as long as the split is a *constant* fraction; only a split into size-1-and-(n−1) degrades it to n².

- **"Why is `T(n) = 2T(n/2) + n` Θ(n log n) but `T(n) = T(n/2) + n` only Θ(n)?"**
  In the first, both halves recurse, so work stays flat at n across log n levels → n log n. In the second, only one half recurses while the combine is n, so the level costs are n + n/2 + n/4 + ... — a geometric series summing to 2n → Θ(n). Fewer subproblems collapse the log factor.

- **"Karatsuba is `3T(n/2) + O(n)`. Why is that better than schoolbook multiplication?"**
  c* = log₂3 ≈ 1.585, so Case 1 gives Θ(n^1.585), beating the O(n²) of the naive four-multiplication approach. The trick trades one multiplication for a few cheap additions, and dropping a from 4 to 3 lowers the critical exponent below 2.

- **"Your recurrence doesn't fit the Master Theorem. Now what?"**
  If the split is uneven (like T(n/3)+T(2n/3)+n), I fall back to the recursion tree — it still sums cleanly to Θ(n log n) — or name Akra-Bazzi for the general form. If it's subtractive (T(n−1)+f), I unroll it into an arithmetic or geometric sum. If I just need to *verify* a guess, I use substitution/induction.

- **"There's a case gap in the Master Theorem — what is it?"**
  When f(n) is larger than n^(c*) by only a *logarithmic* factor, not a *polynomial* nᵉ factor, none of the three cases apply. Example: `T(n) = 2T(n/2) + n log n` resolves to Θ(n log²n) via the tree, using the extended Case 2 for `f = Θ(n^c* logᵏn)`.

## Resources

- **CLRS, *Introduction to Algorithms*, Ch. 4 (Divide-and-Conquer)** — the recursion-tree method, the Master Theorem with its proof, and the substitution method, all worked. Section 4.6 proves the theorem from the tree; Section 4.7 covers Akra-Bazzi. The definitive treatment.
- **MIT 6.006 / 6.046 lecture videos on recurrences** — Erik Demaine and Srini Devadas derive all three cases from the recursion tree on the board; the visual buildup is far clearer than the formula.
- **Skiena, *The Algorithm Design Manual*, §4.5** — recurrence relations framed around actual algorithm design decisions, with the intuition for when each case applies.
- **Jeff Erickson, *Algorithms* (free online), "Recurrences" chapter** — an unusually clear, tree-first treatment that explicitly handles the uneven-split and subtractive cases the Master Theorem misses.
- **Akra & Bazzi (1998), "On the solution of linear recurrence equations"** — the original paper for the general theorem; skim it once to know what tool covers uneven splits.
- **CP-Algorithms / competitive-programming references on divide-and-conquer complexity** — compact, example-driven recurrence solving aimed at contest speed, useful for pattern recognition under time pressure.
