---
title: "P, NP & What to Say in an Interview"
description: "Just enough complexity theory: P, NP, NP-complete, reductions — and the professional way to react when a problem is intractable."
order: 6
status: complete
chapterType: concept
difficulty: advanced
tags: [np-complete, complexity-theory, reductions]
companies: [Google, Meta, Amazon, Microsoft, Airbnb]
---

## What & Why

You do not need to prove theorems in a coding interview, but you do need to *recognize intractability* and react to it like a senior engineer instead of grinding on a problem that has no efficient solution. The failure mode is twofold: candidates who don't recognize an NP-hard problem burn the whole round searching for a polynomial algorithm that is not known, and candidates who over-claim ("this is NP-complete, so it's impossible") give up when the constraints actually make an exact solution trivial. This chapter gives you *just enough* theory to never misuse the words and to say the right professional thing when a problem is genuinely hard.

Precise definitions, because the loose ones are red flags:

| Term | Definition | The red flag it replaces |
|------|-----------|--------------------------|
| **P** | Decision problems solvable in polynomial time | — |
| **NP** | Solutions *verifiable* in polynomial time given a certificate | "NP means non-polynomial" (wrong) |
| **NP-hard** | At least as hard as every problem in NP (via reduction) | may not even be in NP |
| **NP-complete** | In NP **and** NP-hard — the hardest problems in NP | conflated with NP-hard |

The single most important correction: **NP does not mean "not polynomial."** NP means "nondeterministic polynomial," which is equivalent to "a proposed answer can be *checked* in polynomial time." Every problem in P is also in NP (checking is at least as easy as solving). Whether P = NP is the open million-dollar question; the working assumption is P ≠ NP, so NP-complete problems have no known polynomial algorithm.

## How It Works

### Verification vs solving

The heart of NP is the asymmetry between finding and checking. **Subset Sum**: does any subset of these integers sum to T? Finding the subset seems to need exponential search, but if I *hand* you a subset, you can add it up and verify in linear time. That verifier — polynomial-time, given a certificate — is exactly what puts a problem in NP. When a problem asks you to *find* a structure that is trivial to *check*, suspect NP.

### Reductions in one picture

A **reduction** transforms problem A into problem B in polynomial time such that a solver for B solves A. It means "B is at least as hard as A." NP-completeness is proved by reducing a *known* NP-complete problem to your problem. The historical root is SAT (Cook–Levin theorem), and everything cascades from there:

```mermaid
flowchart TD
  SAT["SAT (Cook-Levin)"] --> T3SAT["3-SAT"]
  T3SAT --> SUB["Subset Sum / Partition"]
  T3SAT --> CLQ["Clique / Vertex Cover"]
  T3SAT --> COL["3-Coloring"]
  SUB --> KNAP["Knapsack (decision)"]
  CLQ --> TSP["Hamiltonian Cycle / TSP"]
```

You will not be asked to build a reduction. You *should* be able to say "this smells like Subset Sum / TSP / graph coloring, which are NP-complete," and name why.

### The famous boundary pairs

The most useful thing to memorize is that superficially similar problems fall on opposite sides of the tractability line:

| Tractable problem | NP-complete decision variant | What flipped |
|---------------|---------------------------|--------------|
| **Euler path** (visit every *edge* once) | **Hamiltonian path** (visit every *vertex* once) | edges vs vertices |
| **2-coloring** (bipartite check, BFS) | **3-coloring** | 2 vs 3 colors |
| **Shortest path** (appropriate weight assumptions) | **Simple path of at least k edges** | min vs max, cycles |
| **2-SAT** (implication graph, SCC) | **3-SAT** | clause width |
| **Minimum spanning tree** | **Traveling salesman with a cost bound** | tree vs tour |

Euler path has degree and connectivity conditions and a linear algorithm; Hamiltonian path has neither. Recognizing which side you're on is the whole game. See [bipartite-checking-and-coloring](/courses/dsa-daa/graphs/bipartite-checking-and-coloring/) for why 2-coloring is easy and [shortest-paths](/courses/dsa-daa/graphs/shortest-paths/) for the min-path algorithms.

## Variations & Alternatives

See [Approximation & Branch-and-Bound](/courses/dsa-daa/analysis-and-design/approximation-and-branch-and-bound/) for a worked guarantee and a safe-pruning example, and [Meet in the Middle](/courses/dsa-daa/advanced-topics/meet-in-the-middle/) for moderate-size exact subset search.

When a problem is NP-hard, "no known polynomial algorithm" does **not** mean "give up." The senior move is to pick a coping strategy and name the trade-off:

- **Small-n exact search.** If n ≤ ~20, exponential is fine. **Travelling Salesman** at n=15 is a [bitmask DP](/courses/dsa-daa/dynamic-programming/bitmask-dp/): `dp[mask][i]` = cheapest path visiting `mask` ending at `i`, in O(2ⁿ·n²). Exponential, but concrete and correct at that size.
- **Pseudo-polynomial DP.** 0/1 **Knapsack** runs in O(nW). That's polynomial in the *value* W but exponential in the number of *bits* of W — which is why it doesn't contradict NP-completeness. Great when W is small; useless when W is a 64-bit number.
- **Approximation with a guarantee.** Metric TSP has a 2-approximation (double the MST) and a 1.5-approximation (Christofides). Vertex Cover has a simple 2-approximation. You concede optimality for a *bounded* factor.
- **Heuristics and exact solvers.** Greedy, local search, and simulated annealing generally lack an optimality guarantee. ILP solvers can prove optimality using exact search and bounds, but may take exponential time; a time-limited run may return an incumbent and an optimality gap. This is what most production systems actually ship.

> **Note:** "Pseudo-polynomial" is the phrase that impresses interviewers on Knapsack. The DP is O(nW); because W's *encoding* is log W bits, the runtime is exponential in input size. That reconciles the fast DP with the problem's NP-completeness — say it explicitly.

## Where It Shows Up in Interviews

- **Partition Equal Subset Sum** (LC 416): NP-complete in general, but the O(n·sum) DP is fine at LeetCode constraint sizes — the textbook "hard in theory, tractable here" case.
- **Travelling Salesman** (disguised as "shortest route visiting all"): recognize it, then offer bitmask DP for small n or a heuristic for large.
- **Bin packing / shard placement** (system-design-flavored rounds): "assign items to minimize bins" is NP-hard; offer first-fit-decreasing (a good approximation) rather than an exact solver.
- **Graph Coloring / Register Allocation** framing: k-coloring for k≥3 is NP-complete; say so and reach for a greedy heuristic.
- **Word Break II / Partition problems**: exponential *output* size means no polynomial algorithm can list all solutions — a subtle intractability worth naming.
- **Optimal task assignment** ("assign n jobs to n workers minimizing total... with constraints"): recognize when it collapses to a polynomial matching (Hungarian algorithm) versus a genuinely NP-hard variant.

A general polynomial-time algorithm for an NP-complete problem would prove P = NP; no such algorithm is currently known. It's *recognizing* it, stating the coping strategy, and matching the strategy to the constraints given.

## Trade-offs & Failure Modes

- **Over-claiming intractability.** Saying "this is NP-complete, so I can't solve it" when n ≤ 20 or W is small is a real down-vote. NP-completeness is about *asymptotic worst case*; the given constraints often make exact search or pseudo-polynomial DP perfectly fine. Always check the constraints before declaring defeat.
- **Under-recognizing it.** The opposite failure: chasing a polynomial algorithm for TSP or Subset Sum for 30 minutes. Learn the boundary pairs so you flip to a coping strategy early.
- **Confusing NP-hard with NP-complete.** NP-complete problems are in NP (verifiable) *and* NP-hard. The halting problem is NP-hard but not in NP. Use the precise term.
- **"NP means non-polynomial."** The canonical misuse. NP is about polynomial-time *verification*; P ⊆ NP.
- **Conceding too much on approximation.** A "2-approximation" means at most twice optimal — a guarantee, not a vague "close enough." Know what factor you're promising and whether the problem even admits one (general TSP has no constant-factor approximation unless P=NP).

## Interview Follow-up Questions

**"You said this is NP-hard — what would you actually ship for it?"**
Depends on scale. For small n, an exact exponential algorithm (bitmask DP for TSP, subset DP for partition). For large n, an approximation with a bound (first-fit-decreasing for bin packing, MST-doubling for metric TSP) or a heuristic like local search — and I'd measure solution quality against a lower bound in practice.

**"What's the difference between NP-hard and NP-complete?"**
NP-complete = in NP (a solution is polynomial-time verifiable) *and* NP-hard (everything in NP reduces to it). NP-hard alone drops the "in NP" requirement — it's at least as hard as NP problems but may be harder or not even a decision problem, like the halting problem or general TSP optimization.

**"Why doesn't 0/1 Knapsack's O(nW) DP prove P = NP?"**
Because O(nW) is *pseudo*-polynomial: W is encoded in log W bits, so the runtime is exponential in the input's bit-length. A truly polynomial algorithm must be polynomial in the number of input bits, which O(nW) is not when W is large.

**"How do you tell if a new problem is likely NP-hard?"**
Look for combinatorial choice with no exploitable structure: subset selection, permutation/ordering, or coloring/partitioning where a locally good choice doesn't compose. Similarity is a clue, not a proof. To prove the new problem B is NP-hard, reduce a known NP-hard problem A **to B**, preserving yes/no answers in polynomial time. Reducing B to a hard problem only gives a way to solve B; it does not prove B hard. First check whether restrictions make B tractable.

**"Shortest path is easy but longest path is NP-hard — why?"**
Shortest path has optimal substructure Dijkstra exploits, and negative-free graphs let greedy relaxation work. Longest *simple* path forbids revisiting vertices, which destroys that substructure — you'd essentially have to try all vertex orderings, which is Hamiltonian-path-hard.

**"What does accepting a 2-approximation cost you?"**
You give up optimality for a worst-case guarantee that your answer is at most twice the optimal (for a minimization). In exchange you get a polynomial algorithm. It's the right trade when optimal is intractable and "provably not-too-bad, fast" beats "perfect, never finishes."

## Resources

- [P vs NP explained (Computerphile, YouTube)](https://www.youtube.com/watch?v=EHp4FPyajKQ) — the clearest short intro to verification vs solving.
- [List of NP-complete problems (Wikipedia)](https://en.wikipedia.org/wiki/List_of_NP-complete_problems) — the reference catalog; skim it so you recognize the classics in disguise.
- [Karp's 21 NP-complete problems (Wikipedia)](https://en.wikipedia.org/wiki/Karp%27s_21_NP-complete_problems) — the foundational reduction chains from SAT outward.
- [Cook–Levin theorem (Wikipedia)](https://en.wikipedia.org/wiki/Cook%E2%80%93Levin_theorem) — why SAT is the root of NP-completeness.
- [Partition Equal Subset Sum editorial (LeetCode)](https://leetcode.com/problems/partition-equal-subset-sum/editorial/) — NP-complete in theory, pseudo-polynomial DP in practice.
- [Approximation algorithms overview (CP-Algorithms / Wikipedia)](https://en.wikipedia.org/wiki/Approximation_algorithm) — 2-approximations, Christofides, and what a guarantee means.
