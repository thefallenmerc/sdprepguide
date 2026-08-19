---
title: "Monotonic Stack"
description: "The next-greater-element machine: Daily Temperatures, Largest Rectangle in Histogram, and the amortized O(n) argument that justifies it."
order: 2
status: complete
chapterType: concept
difficulty: intermediate
tags: [monotonic-stack, stack, amortized-analysis]
companies: [Amazon, Google, Meta, Bloomberg, Microsoft]
---

## What & Why

A monotonic stack is a plain stack that you refuse to let violate an ordering invariant: before pushing, you pop everything on top that would break monotonicity. That single discipline turns a whole family of "for each element, find the nearest element in some direction that beats it" questions from O(n²) into O(n).

The recognition cue is precise. If for every element you need the **nearest greater, nearest smaller, previous greater, or previous smaller** element — or a span/distance derived from one — reach for a monotonic stack. The brute force is a nested loop scanning outward from each index; the stack replaces it because the elements you'd re-scan are exactly the ones the stack has already discarded as irrelevant.

Why can they be discarded? Consider "next greater element" scanning left to right with a **decreasing** stack. If value `x` sits on the stack and a larger value `y` arrives, then `y` is the answer for `x` — and `x` is now useless for everyone to the right, because any future element looking leftward for something greater would hit `y` (which is bigger and closer) before it could ever reach `x`. So `x` leaves and never returns.

| Question type | Stack order | Store | Pop when |
|---------------|-------------|-------|----------|
| Next greater element | decreasing | indices | `a[top] < a[i]` |
| Next smaller element | increasing | indices | `a[top] > a[i]` |
| Previous greater | decreasing | indices | resolve at push time (top is the answer) |
| Histogram / spans | increasing | indices | `a[top] >= a[i]` |

> **Interview tip:** Say the direction and the ordering out loud: *"I'll scan left to right with a decreasing stack of indices; each pop resolves that popped index's next-greater."* It signals you have the pattern indexed, not rediscovered.

## How It Works

### The next-greater template

Take **Daily Temperatures** (LC 739): for each day, how many days until a warmer temperature? That's "next strictly greater element, return the index distance." Scan left to right, keep a decreasing stack of indices whose answers are still pending:

```text
stack = []                       # indices, temps[stack] strictly decreasing
answer = [0] * n
for i in range(n):
    while stack and temps[stack[-1]] < temps[i]:
        j = stack.pop()          # temps[i] is j's next-warmer day
        answer[j] = i - j
    stack.append(i)
# anything left on the stack has no warmer future day -> stays 0
return answer
```

Each index is pushed exactly once. It is popped at most once, and once popped it is gone forever. So across the entire run the `while` loop body executes at most `n` times **in total**, no matter how it clusters. That is the amortized argument in one sentence: *n pushes and at most n pops bound all inner work, so the whole thing is O(n) time and O(n) space.* The `while` inside the `for` is not a red flag once you count pops instead of iterations.

```mermaid
flowchart TD
  A["i-th element arrives"] --> B{"stack non-empty AND<br/>top loses to a[i]?"}
  B -->|yes| C["pop top j<br/>resolve answer[j] using i"]
  C --> B
  B -->|no| D["push i"]
  D --> E["next i"]
```

### Increasing stack and the histogram

**Largest Rectangle in Histogram** (LC 84) is the crown jewel. Each bar `h[i]` can extend a rectangle of height `h[i]` leftward until the **previous smaller** bar and rightward until the **next smaller** bar. The maximal rectangle with bar `i` as its limiting height is `h[i] * (right[i] - left[i] - 1)`. A single increasing stack computes both bounds as it pops:

```text
stack = []                       # indices, heights strictly increasing
best = 0
append sentinel height 0 at the end     # forces a full flush
for i in range(n+1):
    while stack and h[stack[-1]] >= h[i]:
        height = h[stack.pop()]
        left   = stack[-1] if stack else -1   # previous smaller index
        width  = i - left - 1                 # i is the next-smaller bound
        best   = max(best, height * width)
    stack.append(i)
return best
```

When bar `i` triggers a pop of bar `t`, `i` is `t`'s next-smaller boundary and the new stack top is `t`'s previous-smaller boundary — both bounds materialize in the same instant, which is why one pass suffices. The trailing sentinel of height 0 guarantees every real bar gets popped and measured. Time and space are O(n).

> **Pitfall:** In the histogram, the pop condition uses `>=` so that among equal-height bars only the rightmost survives to measure the full width — a `>` would double-count and still work for the max, but the `>=` keeps the stack clean and the width bookkeeping honest.

**Maximal Rectangle** (LC 85) stacks this idea: treat each matrix row as the base of a histogram whose bar heights are the run of 1s ending at that row, then run the O(n) histogram routine per row for O(rows × cols) total.

## Variations & Alternatives

**Contribution counting.** In **Sum of Subarray Minimums** (LC 907) you don't want a single min — you want, summed over all subarrays, the minimum of each. For each element compute how many subarrays it is the minimum of: `(distance to previous smaller) * (distance to next smaller)`. Two monotonic passes give both spans; the element contributes `value * left * right`. This "each element's zone of dominance" reframing is a recurring senior-level move.

**Circular arrays.** **Next Greater Element II** (LC 503) wraps around. Iterate `2n` times using `i % n`; the doubled pass lets elements near the end find greater elements that wrap to the front, while the "push once" accounting still bounds work at O(n).

**Greedy lexicographic construction.** **Remove K Digits** (LC 402) and **Remove Duplicate Letters** (LC 316) build a result stack, popping a larger preceding character when a smaller one arrives and a budget/future-occurrence check permits. The monotonic invariant here encodes "keep the smallest lexicographic prefix feasible."

**When it's the wrong tool:** if you need arbitrary range minimums (not tied to a scan producing next/previous-smaller), a [sparse table or segment tree](/courses/dsa-daa/trees-and-tries/segment-trees-and-fenwick-trees/) is the right structure. The monotonic stack only shines when the queries are the naturally-ordered next/previous extrema of a single sweep. For window extrema that expire, you want the sibling structure, the [monotonic deque](/courses/dsa-daa/stacks-queues-hashing/monotonic-deque-and-sliding-window-maximum/), which pops from both ends.

## Where It Shows Up in Interviews

- **Daily Temperatures** (LC 739): next strictly-warmer day as an index distance; the canonical decreasing-stack intro.
- **Next Greater Element I** (LC 496): next greater with a value→answer map, then look up per query.
- **Next Greater Element II** (LC 503): circular twist solved by a doubled `2n` pass.
- **Online Stock Span** (LC 901): previous-greater as a streaming span; stack stores `(price, span)` pairs and merges spans on pop.
- **Largest Rectangle in Histogram** (LC 84): previous/next smaller bounds define each bar's maximal rectangle; the sentinel flush is the trick.
- **Maximal Rectangle** (LC 85): per-row histogram stacking.
- **Sum of Subarray Minimums** (LC 907): contribution counting via left/right smaller spans.
- **Remove K Digits** (LC 402) / **Remove Duplicate Letters** (LC 316): greedy monotonic construction for lexicographically smallest results.
- **Trapping Rain Water** (LC 42): a decreasing stack resolves water layer-by-layer as an alternative to the two-pointer method.

## Trade-offs & Failure Modes

- **Strict vs non-strict comparison.** `<` versus `<=` decides how equal values are treated and is the single largest source of wrong answers. In contribution problems (Sum of Subarray Minimums) you must use "strictly smaller" on exactly one side and "smaller-or-equal" on the other so that subarrays with duplicate minima are counted once, not twice or zero times.
- **Storing values instead of indices.** For anything involving distance, span, or width (Daily Temperatures, histogram), the stack must hold indices — you cannot recover positions from bare values.
- **Forgetting the sentinel flush.** In the histogram, bars still on the stack at the end never get measured unless you append a virtual 0-height bar (or drain the stack after the loop).
- **Wrong scan direction.** Next-greater wants a left-to-right decreasing stack; previous-greater is resolved at push time. Mixing them silently returns the wrong neighbor.
- **Treating the inner `while` as nested O(n²).** It isn't — but you must be able to *prove* the amortized bound on demand (see below), or an interviewer will assume you got lucky.

## Interview Follow-up Questions

**"There's a `while` inside your `for` — prove the whole thing is O(n)."**
Amortized accounting: each index is pushed exactly once and popped at most once over the entire run, so total pops ≤ n. All inner-loop work is pops, so the aggregate is bounded by n regardless of how pops bunch up on any single iteration. Pushes plus pops give ≤ 2n operations — O(n). See [amortized analysis](/courses/dsa-daa/analysis-and-design/amortized-analysis/).

**"Why does Sum of Subarray Minimums need 'strictly less' on only one side?"**
To count each subarray exactly once when values repeat. If both spans used non-strict comparison, a subarray with two equal minima would be attributed to both, double-counting; if both used strict, it would be attributed to neither. Breaking the tie on one side (say, previous strictly-smaller, next smaller-or-equal) assigns each subarray's minimum to a unique representative index.

**"Increasing or decreasing stack for next-greater-element — which and why?"**
Decreasing (scanning left to right). You want the top to be the smallest of the pending candidates so the arriving element resolves as many as it dominates; when a larger element comes, it pops every smaller pending index and is their answer.

**"How does Online Stock Span run in O(1) amortized per query when you can't see the future?"**
It asks for *previous* greater, which is available at insert time. On each push you pop all prior entries with price ≤ today's and accumulate their spans into today's span, so each element is still popped at most once across the stream — amortized O(1) per call.

**"Solve Trapping Rain Water with a stack instead of two pointers."**
Keep a decreasing stack of indices. When a taller bar arrives, pop the top as the basin floor; the water above it is bounded by `min(left_wall, current) - floor` times the width between the walls. Each bar is pushed and popped once, O(n).

**"When would you not use a monotonic stack for a range-minimum need?"**
When queries are arbitrary ranges rather than the natural next/previous-smaller of a sweep — then a sparse table (O(1) query after O(n log n) build) or segment tree is correct; the stack can't answer disconnected range queries.

## Resources

- [LeetCode Explore — Monotonic Stack patterns](https://leetcode.com/tag/monotonic-stack/) — the tag's problem set, ordered roughly by difficulty, for drilling the template.
- [Largest Rectangle in Histogram editorial](https://leetcode.com/problems/largest-rectangle-in-histogram/editorial/) — the cleanest derivation of the previous/next-smaller bounds and the sentinel trick.
- [NeetCode — Daily Temperatures](https://www.youtube.com/watch?v=cTBiBSnjO3c) — animates pop-resolution so the amortized bound becomes visually obvious.
- [CP-Algorithms — Stack of pairs / span technique](https://cp-algorithms.com/data_structures/stack_queue_modification.html) — the minimum-stack and span constructions with proofs.
- [Sum of Subarray Minimums editorial](https://leetcode.com/problems/sum-of-subarray-minimums/editorial/) — the definitive explanation of the strict-vs-non-strict tie-break in contribution counting.
- [Wikipedia — Amortized analysis](https://en.wikipedia.org/wiki/Amortized_analysis) — the aggregate and accounting methods behind the "pushed once, popped once" argument.
