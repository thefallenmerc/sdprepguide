---
title: "Randomized Algorithms (Reservoir Sampling, Quickselect)"
description: "Uniformity proofs you can say out loud: reservoir sampling for streams, Fisher-Yates shuffling, quickselect's expected O(n), and weighted picks."
order: 3
status: complete
chapterType: concept
difficulty: advanced
tags: [randomized-algorithms, sampling, quickselect]
companies: [Google, Meta, Amazon, Bloomberg, Two Sigma]
---

## What & Why

Randomization buys **simplicity and speed** where a deterministic guarantee is expensive or impossible. You can't fit a stream in memory, so you sample it. You want a uniform shuffle in one pass, so you swap as you go. You want the k-th smallest without a full sort, so you partition around a random pivot and recurse into one side. In each case a coin flip replaces bookkeeping.

The interview never rewards the code alone — it rewards the **correctness argument**: a crisp proof that each element is chosen with *exactly* the intended probability. The recognition trigger is any of *"data too big to hold,"* *"produce a uniform random X,"* *"k-th order statistic faster than sorting,"* or *"weighted random pick."*

Two framings you should be able to name:

| Framing | Guarantee | Example |
|---------|-----------|---------|
| **Las Vegas** | Always correct; running time is random | Quickselect, randomized quicksort |
| **Monte Carlo** | Fixed time; answer correct with high probability | Miller-Rabin primality, Bloom filters |

> **Interview tip:** Lead with the probability you're maintaining as an invariant — "after processing `i` items, each seen item is in the reservoir with probability k/i." Stating the invariant *before* the code is the senior move; the loop then obviously preserves it.

## How It Works

### Reservoir sampling (single element, k = 1)

You stream items one at a time and must return one uniformly at random, using O(1) memory, without knowing the length in advance.

```text
result = None
count = 0
for x in stream:
    count += 1
    if random_int(1, count) == 1:      # keep x with probability 1/count
        result = x
return result
```

**Proof of uniformity.** Item `i` is the final result iff it is chosen when seen (prob `1/i`) and survives every later replacement. Item `i` survives step `j > i` iff step `j` does *not* pick its new element (prob `1 − 1/j = (j−1)/j`). So

```text
P(item i wins) = (1/i) · (i/(i+1)) · ((i+1)/(i+2)) · ... · ((n-1)/n)
```

The product **telescopes** — every numerator cancels the previous denominator — leaving `1/n`. Uniform, for every `i`, independent of `n`. For a reservoir of size `k`, keep the first `k`, then for item `i > k` keep it with probability `k/i` and evict a uniformly random current member; the same telescoping gives `k/n` per item.

```mermaid
sequenceDiagram
    participant S as Stream
    participant R as Reservoir (k=1)
    S->>R: item 1 -> keep (prob 1/1)
    S->>R: item 2 -> replace with prob 1/2
    S->>R: item 3 -> replace with prob 1/3
    S->>R: item i -> replace with prob 1/i
    Note over R: each seen item held with prob 1/i, so final = 1/n
```

### Fisher-Yates shuffle

Produce a uniformly random permutation in place, O(n) time:

```text
for i from n-1 down to 1:
    j = random_int(0, i)     # inclusive both ends, j can equal i
    swap(a[i], a[j])
```

**Why uniform.** Position `n−1` gets any of `n` elements with probability `1/n`. Given that, position `n−2` gets any of the remaining `n−1` with probability `1/(n−1)`, and so on — the product of choices is `1/n!`, one for each permutation. **Why the naive version is biased:** swapping `a[i]` with a *uniform j in [0, n)* (any index, not `[0, i]`) produces `n^n` equally likely execution paths, which is not divisible by `n!`, so some permutations are strictly more likely. The correct bound `j ≤ i` is the whole trick.

### Quickselect

Find the k-th smallest without sorting. Partition around a **random pivot**; recurse into only the side containing rank k.

```text
select(a, k):                 # k is 0-indexed rank
    pivot = a[random index]
    L, E, G = partition a into (< pivot, == pivot, > pivot)
    if k < len(L):            return select(L, k)
    if k < len(L)+len(E):     return pivot
    else:                     return select(G, k - len(L) - len(E))
```

**Expected O(n).** A random pivot splits well on average, so expected work satisfies `T(n) = n + T(3n/4)` in expectation, and `n + 3n/4 + 9n/16 + ...` is a geometric series summing to `O(n)`. Worst case is O(n²) if pivots are consistently extreme, but randomization makes that vanishingly unlikely — no fixed input triggers it, unlike deterministic pivot choice.

## Variations & Alternatives

**Weighted sampling** (Random Pick with Weight): build a prefix-sum array of weights, draw a uniform target in `[0, total)`, and **binary-search** for the first prefix ≥ target. Each element's chosen probability is exactly its weight fraction; construction O(n), each pick O(log n). The **alias method** preprocesses in O(n) to give true O(1) picks — the name to drop when asked to beat the log factor for many draws.

**Random Pick with Blacklist** remaps: keep only `N − |B|` valid slots at the front, and for each blacklisted index below that boundary, store a redirect to a whitelisted index in the tail. Draw uniformly in the valid range, follow the redirect if present — O(1) per pick after O(|B|) setup.

**Deterministic alternatives.** When you cannot tolerate a bad-luck O(n²), **median-of-medians** gives worst-case O(n) selection (larger constant, rarely coded live). **Hashing** is the everyday randomized algorithm: a random hash function makes adversarial collision patterns improbable, which is why production hash tables randomize their seed.

> **Deep dive:** Reservoir sampling is the streaming face of the same uniformity argument behind Fisher-Yates — both maintain "every element seen so far is equally likely to occupy the sampled slot(s)." If you can prove one, you can reconstruct the other under pressure.

## Where It Shows Up in Interviews

- **Shuffle an Array** (LC 384): Fisher-Yates in place; the `reset()` requirement forces you to keep the original.
- **Random Pick with Weight** (LC 528): prefix sums + binary search; the alias method as the follow-up flex.
- **Linked List Random Node** (LC 382): reservoir sampling with k=1 over a list you can't index or measure.
- **Random Pick Index** (LC 398): reservoir applied to *matching* indices of a target value in a stream.
- **Kth Largest Element in an Array** (LC 215): quickselect for expected O(n); the heap solution is the O(n log k) alternative.
- **Random Pick with Blacklist** (LC 710): the tail-remapping trick for O(1) uniform picks over a filtered range.
- **Implement Rand10 Using Rand7** (LC 470): rejection sampling to build a uniform range from a smaller one without bias.
- **Insert Delete GetRandom O(1)** (LC 380): array + index map so `getRandom` is a single uniform draw.

Quickselect leans on the same partition logic as sorting — see [divide-and-conquer-design](/courses/dsa-daa/analysis-and-design/divide-and-conquer-design/) — and the expected-cost reasoning is exactly the [recurrences-and-the-master-theorem](/courses/dsa-daa/analysis-and-design/recurrences-and-the-master-theorem/) toolkit applied to a random split.

## Trade-offs & Failure Modes

- **Inclusive/exclusive range bugs.** `random_int(0, i)` must include `i` for Fisher-Yates; `random_int(1, count)` must include `count` for reservoir. Off-by-one here produces a *subtly* non-uniform distribution that passes casual eyeballing — only a chi-square test over many runs catches it.
- **The biased naive shuffle.** Swapping with any index in `[0, n)` feels equivalent and is wrong. If asked to justify, count execution paths: `n^n` isn't a multiple of `n!`.
- **Quickselect's adversarial O(n²).** A fixed pivot (first/last) lets a sorted or crafted input degrade to quadratic. Randomize the pivot, or use median-of-medians when a hard worst-case bound is required.
- **Modulo bias in range reduction.** Building a uniform `[0, m)` from a larger uniform generator via `%` skews toward small values unless `m` divides the range; use rejection sampling (as in Rand10) instead.
- **Reusing/rescaling weights incorrectly.** In weighted pick, binary-search for the *first* prefix strictly greater than the target (or ≥, matching your target's half-open range) — mixing the conventions drops the first or last element's mass.

## Interview Follow-up Questions

**"Prove every permutation is equally likely under Fisher-Yates."**
Each position from the back is filled by a uniform choice among the remaining elements: `1/n`, then `1/(n−1)`, down to `1/1`. The product is `1/n!`, and there are exactly `n!` permutations, so each occurs with probability `1/n!`. Uniform by construction.

**"Why does keeping the i-th stream element with probability 1/i give uniformity?"**
Element `i` wins iff it's picked at step `i` (`1/i`) and never replaced afterward. Survival past step `j` has probability `(j−1)/j`, and the telescoping product `(1/i)·∏_{j>i}(j−1)/j` collapses to `1/n` for every `i`.

**"Reservoir of size k — what changes?"**
Keep the first `k` outright. For item `i > k`, keep it with probability `k/i`; if kept, evict a uniformly random current member. The analogous telescoping product gives each item final probability `k/n`.

**"Quickselect is expected O(n) but worst-case O(n²) — how do you get a guaranteed linear bound?"**
Median-of-medians picks a provably good pivot (guaranteeing at least a 30/70 split), yielding worst-case O(n). The constant is larger, so in practice random-pivot quickselect is faster; you cite median-of-medians when the interviewer demands a hard guarantee.

**"Pick a uniform random line from a file too large for memory."**
Reservoir sampling with k=1: read line by line, keep line `i` with probability `1/i`, replacing the held line. One pass, O(1) memory, provably uniform, and you never need the line count in advance.

**"Random Pick with Weight in true O(1) per query — how?"**
The alias method: preprocess weights into `n` buckets each holding at most two outcomes with a threshold, in O(n). Each query is one uniform bucket choice plus one coin flip against the threshold — O(1), no binary search.

**"How do you turn a fair coin (or rand2) into a uniform integer in [0, n)?"**
Draw enough bits to cover a range ≥ n, then **reject and redraw** any value ≥ the largest multiple of n in that range. Rejection removes modulo bias; expected draws are O(1) because at least half the range is accepted.

## Resources

- [Wikipedia — Reservoir sampling](https://en.wikipedia.org/wiki/Reservoir_sampling) — Algorithm R with the telescoping-probability proof and the size-k generalization.
- [Wikipedia — Fisher-Yates shuffle](https://en.wikipedia.org/wiki/Fisher%E2%80%93Yates_shuffle) — the modern in-place form and a clear account of how the naive variant biases.
- [CP-Algorithms — nothing beats the primary sources; see Quickselect in CLRS ch. 9](https://en.wikipedia.org/wiki/Quickselect) — expected-linear analysis and the median-of-medians contrast.
- [Keith Schwarz — Darts, Dice, and Coins (alias method)](https://www.keithschwarz.com/darts-dice-coins/) — the definitive walkthrough of O(1) weighted sampling.
- [LC 528 Random Pick with Weight editorial](https://leetcode.com/problems/random-pick-with-weight/editorial/) — prefix-sum + binary-search construction with the probability argument.
- [NeetCode — Kth Largest Element (Quickselect)](https://www.youtube.com/watch?v=XEmy13g1Qxc) — animates partitioning and the expected-O(n) recurrence intuition.
