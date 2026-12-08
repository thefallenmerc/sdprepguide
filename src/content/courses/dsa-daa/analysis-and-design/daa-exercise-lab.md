---
title: "DAA Exercise Lab: Derive, Prove & Refute"
description: "Eight analysis exercises with worked answers covering recurrences, amortization, lower bounds, reductions, and approximation."
order: 10
status: complete
chapterType: pattern
difficulty: intermediate
tags: [daa, exercises, proofs, recurrences, amortized-analysis]
updated: 2026-12-08
---

## What & Why

DAA preparation should require producing arguments, not just reading them. Work each prompt before opening its answer. State the computational model and input assumptions; use Θ only when both upper and lower bounds are justified.

## How It Works

### 1. Recurrence ladder

For constant positive base cases and powers of two where relevant, solve:

- A: `T(n)=T(n/2)+n`
- B: `T(n)=2T(n/2)+n log₂n`
- C: `T(n)=T(n-1)+n`

**Answer:** A is Θ(n), from `n+n/2+n/4+…`. B is Θ(n log²n): at level i the work is `n(log₂n-i)`, and summing over log₂n levels gives an arithmetic series. C is Θ(n²), from `n+(n-1)+…+1`. The basic Master Theorem handles A; B needs the logarithmic extension or a tree; C is subtractive and does not fit `aT(n/b)+f(n)`.

### 2. Repair an induction proof

A proof guesses `T(n) <= cn log₂n` for merge sort and claims the base case n=1 works when `T(1)=1`. Find the defect and repair it.

**Answer:** At n=1, the proposed bound is zero. Use `T(n) <= cn log₂n + dn`, with d≥1. Substituting into `2T(n/2)+n` gives `cn log₂n + dn + (1-c)n`, which is at most the claimed bound for c≥1. The linear term handles the base case without changing O(n log n). Alternatively start induction at an appropriate n≥2 with separately handled smaller cases.

### 3. Dynamic-array accounting

Start with capacity 1, size 0, and double only when full. Count copies across 9 appends. Include writes separately. Then analyze growth by adding exactly 4 slots each time.

**Answer:** Copies occur at append numbers 2,3,5,9, moving 1+2+4+8=15 entries. Nine writes bring the total to 24 units, below 3·9. Adding four slots yields copied capacities 1,5,9,…, an arithmetic sequence with Θ(n) terms and Θ(n²) total. A fixed multiplicative factor g>1 yields a geometric series and O(n) total, though the constant grows as g approaches 1.

### 4. Queue potential

Implement a queue with input and output stacks. Enqueue pushes to input; dequeue transfers all input entries to output only if output is empty, then pops output. Prove O(1) amortized operations from an empty queue, charging one unit per stack push/pop.

**Answer:** Use `Φ=2·len(input)`. Enqueue costs 1 and increases potential by 2, amortized 3. A dequeue without transfer costs 1 and changes potential by 0. Transferring k entries then popping costs 2k+1, but potential drops by 2k, amortized 1. Potential starts at zero and stays non-negative. Define empty dequeue separately, for example as an O(1) error return. Transferring on every dequeue instead would destroy the argument.

### 5. Lower bounds and model assumptions

A candidate says: “Sorting needs Ω(n log n), so O(n+U) counting sort is impossible.” Refute the claim, then explain why sorting before finding one maximum is unnecessary.

**Answer:** The sorting lower bound is for comparison algorithms distinguishing arbitrary permutations of distinct keys. Counting sort uses bounded integer keys as array indices, outside that model. For a maximum among arbitrary comparable values, n-1 comparisons suffice by scanning and are necessary in the worst case: every non-maximum element must lose a comparison. Sorting performs more work than this contract requires.

### 6. Reduction direction and verification

Subset Sum with non-negative integer values and target T is reduced to a new decision problem B. The transform is polynomial and preserves yes/no answers. What follows? What extra fact is needed for NP-completeness? What if the reduction arrow is reversed?

**Answer:** Since Subset Sum is NP-complete, this establishes that B is NP-hard. To call B NP-complete, also show B is in NP: yes-instances have polynomial-size certificates checked in polynomial time. A reduction from B to Subset Sum instead supplies a way to solve B using a Subset Sum solver; it does not establish NP-hardness of B. O(nT) subset-sum DP is pseudo-polynomial because T requires only O(log(T+1)) bits to encode.

### 7. Greedy boundary: unweighted versus weighted scheduling

Intervals are half-open. Compare earliest-finish scheduling on `[0,2)` value 2, `[2,4)` value 2, and `[0,4)` value 9. Derive the replacement algorithm for maximum value.

**Answer:** Earliest finish maximizes count (two intervals), but gives value 4 versus optimum 9. Sort by finish time. Let p(i) be the last earlier interval with finish ≤ start(i). With `OPT(0)=0`, use `OPT(i)=max(OPT(i-1), value(i)+OPT(p(i)))`. Every optimal solution either skips i or takes it and uses a compatible prefix. Binary-search p(i) values in O(n log n) total; DP takes O(n) time and O(n) space after sorting. Recover a chosen schedule by following take/skip decisions.

### 8. Approximation versus exactness

A minimization solver returns a feasible solution costing 42 and a valid lower bound 35. What ratio is certified? Has optimality been proved? A second run returns cost 35 with the same lower bound; what changes?

**Answer:** `35 <= OPT <= 42`, so the first result is within 42/35=1.2 of optimum for this instance. That does not prove the algorithm is a 1.2-approximation on all inputs. The second run proves optimality because feasible cost equals the lower bound. A heuristic score that is not a valid bound cannot support either conclusion.

## Variations & Alternatives

A 45-minute analysis mock can use exercises 1, 4, 6, and 7: one recurrence, one amortized proof, one reduction, and one algorithm-design correction. For each, spend the final minute constructing a boundary case that would invalidate an omitted assumption.

## Where It Shows Up in Interviews

These drills support “prove it,” “what if values are large,” “is this bound worst-case,” and “can we accept an approximation” follow-ups. They also distinguish DAA knowledge from simply implementing a familiar data structure.

## Trade-offs & Failure Modes

- Runtime polynomial in numeric value is not necessarily polynomial in encoded input size.
- A recurrence upper bound alone does not prove a matching lower bound.
- An expected bound over random choices is not a guarantee for every run.
- Good example outputs do not establish reduction equivalence or an approximation ratio.

## Interview Follow-up Questions

**How should I score a proof?** Check assumptions, a valid invariant or reduction, boundary/base cases, and a conclusion that matches the claim. A named theorem without applicable conditions is incomplete.

**What if I cannot close the induction?** Check the base case and strengthen the hypothesis with a lower-order term; do not simply increase a constant multiplying zero.

## Resources

- [Recurrences and Master Theorem](/courses/dsa-daa/analysis-and-design/recurrences-and-the-master-theorem/) — recurrence derivations.
- [Amortized analysis](/courses/dsa-daa/analysis-and-design/amortized-analysis/) — aggregate, accounting, and potential methods.
- [Approximation and branch-and-bound](/courses/dsa-daa/analysis-and-design/approximation-and-branch-and-bound/) — bounds and guarantee distinctions.
- [MIT 6.006 materials](https://courses.csail.mit.edu/6.006/fall11/notes.shtml) — additional theory exercises.
