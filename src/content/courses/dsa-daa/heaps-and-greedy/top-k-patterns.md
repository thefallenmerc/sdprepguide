---
title: "Top-K Patterns"
description: "Size-k heaps, heapify bounds, quickselect, and bucket sort — the four routes through Kth Largest and Top K Frequent Elements, and how to defend the one you pick."
order: 1
status: complete
chapterType: concept
difficulty: intermediate
tags: [heap, top-k, quickselect, priority-queue, bucket-sort]
companies: [Google, Meta, Amazon, Uber, Bloomberg, Flipkart]
---

## What & Why

"Find the *k* largest / smallest / most frequent" is one of the most reused prompts in coding interviews, and it is almost never really about the answer — it is about which of four standard solutions you reach for and whether you can defend the choice under follow-up pressure. The four routes are: **full sort** (O(n log n), honest baseline), **heapify-then-pop** (O(n + k log n)), **a size-k heap** (O(n log k), stream-friendly), and **quickselect** (O(n) average, in-place). Each wins in a different corner of the input space.

The counterintuitive core, and the single most common place candidates trip, is the **size-k heap direction**: to track the *k largest* elements you keep a **min-heap** of size k, not a max-heap. The heap's root is the *smallest* of your current top-k — the "bouncer at the door." Every new element is compared against that weakest survivor; if it beats the bouncer, the bouncer is evicted and the newcomer joins. That is what keeps the heap at size k and the cost at O(log k) per element.

> **Interview tip:** Say the invariant out loud before you type: "I keep a min-heap of size k; its root is the k-th largest so far; anything smaller than the root can never be in the answer." Interviewers grade the sentence as much as the code.

## How It Works

### Route 1 — The size-k min-heap (the flagship)

Scan the n elements. Maintain a min-heap capped at size k:

- If the heap has fewer than k elements, push.
- Otherwise, if the current element is greater than the heap's root, pop the root and push the current element.

At the end, the heap holds exactly the k largest, and its root is the k-th largest. Each of the n elements costs at most one O(log k) push/pop, so the total is **O(n log k) time, O(k) space**. Because it only ever holds k items and processes elements one at a time, it is the only route that survives a **stream** or an input too large for memory.

```mermaid
flowchart LR
  E[Next element x] --> C{heap size < k?}
  C -- yes --> P[push x]
  C -- no --> G{x > heap root?}
  G -- yes --> R[pop root, push x]
  G -- no --> D[discard x]
  P --> N[continue]
  R --> N
  D --> N
```

```
# Size-k min-heap for the k LARGEST (language-agnostic)
heap = min-heap()
for x in stream:
    if size(heap) < k:
        push(heap, x)
    elif x > peek(heap):        # beats the weakest survivor
        pop(heap); push(heap, x)
# peek(heap) is the k-th largest; heap holds the top k
```

Mirror it for the *k smallest*: use a **max-heap** of size k and evict when the new element is smaller than the root. The sign flip is the whole trick.

### Route 2 — Heapify then pop k

Build a heap over all n elements with bottom-up heapify in **O(n)**, then pop k times at O(log n) each: **O(n + k log n)**. This is the frequently-forgotten fourth option and it beats the size-k heap when **k is close to n** or when you already need a full priority queue for other reasons. It needs O(n) space for the heap, so it does not survive a stream.

### Route 3 — Quickselect (one-shot arrays)

If the input is an in-memory array and you may mutate it, quickselect finds the k-th largest in **O(n) average** time and O(1) extra space. It is Lomuto/Hoare partitioning without the recursion into both halves: partition around a pivot, and recurse only into the side that contains the target rank. Average work is n + n/2 + n/4 + … = **O(n)**; the pathological pivot sequence gives **O(n²)** worst case (mitigated by a randomized or median-of-medians pivot).

```
# Quickselect: index-based k-th smallest (0-indexed target)
def quickselect(a, target):
    lo, hi = 0, len(a) - 1
    while lo < hi:
        p = partition(a, lo, hi)   # random pivot recommended
        if   p == target: return a[p]
        elif p < target:  lo = p + 1
        else:             hi = p - 1
    return a[lo]
```

Quickselect also hands you the top-k *unordered* as a side effect: after selecting the k-th largest, everything on its "large" side is the top-k set (in no particular order).

### Route 4 — Bucket sort for Top-K-Frequent

For **Top K Frequent Elements**, counts are bounded: a value can appear at most n times. Build a frequency map (O(n)), then create `n+1` buckets indexed by frequency and drop each value into `bucket[count]`. Walk buckets from high index down, collecting until you have k. No comparisons among frequencies, so the whole thing is **O(n)** — beating the map-plus-heap O(n log k) route when you want the asymptotic floor.

## Variations & Alternatives

- **Kth Largest Element in a Stream** (LC 703) — the size-k min-heap is the *intended* answer; `add()` is O(log k) and the root is always the live k-th largest.
- **Kth Largest Element in an Array** (LC 215) — quickselect for O(n) average; offer the size-k heap as the "guaranteed O(n log k), no worst-case cliff" alternative.
- **Top K Frequent Elements** (LC 347) — map + size-k heap (O(n log k)), or map + bucket sort (O(n)).
- **K Closest Points to Origin** (LC 973) — identical to k-smallest with a squared-distance comparator; heap or quickselect both apply. (Compare squared distances — never call `sqrt`.)
- **Top K Frequent Words** (LC 692) — adds a lexicographic tie-break, forcing a compound comparator (higher frequency first, then smaller word).
- **Sort of everything** — the honest baseline. For small n, or when the interviewer wants the output *sorted* anyway, `sort` then slice is O(n log n), five lines, and bug-free. Name it, then improve on it.

| Approach | Time | Space | Stream? | Best when |
|---|---|---|---|---|
| Full sort | O(n log n) | O(1)–O(n) | no | small n, or sorted output required anyway |
| Heapify + pop k | O(n + k log n) | O(n) | no | k close to n; PQ already needed |
| Size-k heap | O(n log k) | O(k) | **yes** | streams, huge/unbounded n, k ≪ n |
| Quickselect | O(n) avg / O(n²) worst | O(1) | no | in-memory array, mutation allowed, one-shot |
| Bucket sort (freq) | O(n) | O(n) | no | Top-K-*Frequent* with bounded counts |

> **Deep dive:** The size-k heap is asymptotically *worse* than quickselect (log k factor) yet more useful, because its cost model is per-element and bounded-memory. This is the recurring lesson of top-k: the best complexity on paper is not the best fit once the input becomes a stream or spans machines.

## Where It Shows Up in Interviews

- **Top K Frequent Elements** and **K Closest Points** are high-frequency phone/onsite screens across Meta, Amazon, and Google.
- The classic **follow-up ladder**: array → stream → "n doesn't fit in memory" → "n is spread across 100 machines." Each rung eliminates a route. Quickselect dies at "stream" (needs random access and mutation of the whole array); the size-k heap survives to the distributed rung, where each machine computes a local top-k and a coordinator merges them (a k-way merge — see [K-Way Merge](/courses/dsa-daa/heaps-and-greedy/k-way-merge/)).
- The distributed version is a full system-design problem in its own right: see [Design a Top-K Service](/courses/system-design/infrastructure-problems/design-a-top-k-service/) for approximate heavy-hitters, Count-Min Sketch, and merge-of-local-top-k at scale.

## Trade-offs & Failure Modes

- **Min-heap vs max-heap sign flip.** The signature bug: using a max-heap for "k largest." A max-heap of size k pops the *largest* on overflow, so you throw away exactly the elements you want to keep. For k largest → min-heap; for k smallest → max-heap.
- **Quickselect's O(n²) cliff.** Sorted or adversarial input with a naive first-element pivot degrades to quadratic. Randomize the pivot (or use median-of-medians for a hard guarantee). When the interviewer wants a *guaranteed* bound, offer the size-k heap instead — O(n log k) has no bad case.
- **Forgetting bucket sort for frequency problems.** Reaching for a heap when counts are bounded leaves an easy O(n) on the table; interviewers probing "can you do better than O(n log k)?" are fishing for buckets.
- **`sqrt` in K-Closest.** Comparing actual distances invites floating-point error and wasted cost; compare squared distances.
- **Ordering assumptions on quickselect output.** The top-k set it produces is *unordered*; if the problem wants them sorted, that is an extra O(k log k).

## Interview Follow-up Questions

- **"Why a min-heap for the k largest elements?"** The root is the smallest of the current top-k — the weakest survivor. Comparing each newcomer against the root in O(1) and evicting only when it wins is what keeps the heap at size k and the per-element cost at O(log k). A max-heap would evict the largest, destroying the answer.

- **"The input is a stream of billions of items — which approach survives and why?"** Only the size-k heap. It processes one element at a time and holds O(k) memory. Quickselect needs the full array in memory with random access and mutation; full sort and heapify-then-pop both need all n materialized.

- **"Can you beat O(n log k) for Top K Frequent Elements?"** Yes — bucket sort by count. Counts are bounded by n, so index n+1 buckets by frequency and sweep from the top; O(n) time and space, no comparisons between frequencies.

- **"Quickselect is O(n) average — what's the catch, and how do you handle it?"** Worst case is O(n²) on adversarial pivots. Randomize the pivot for expected O(n), or median-of-medians for a deterministic O(n) guarantee at a higher constant. If a hard worst-case bound matters, the size-k heap's O(n log k) is the safer offer.

- **"The data lives on 100 machines — how do you get the global top-k?"** Each machine computes its local top-k with a size-k heap; a coordinator merges the 100 sorted top-k lists via a k-way merge and takes the global top-k. For approximate answers at extreme scale, replace exact counts with a Count-Min Sketch per shard and merge the sketches.

- **"k equals n — is a size-k heap still the right call?"** No. At k ≈ n the size-k heap degenerates toward O(n log n) and you may as well sort, or use heapify-then-pop at O(n + k log n). The size-k heap only shines when k ≪ n.

- **"How do you break ties in Top K Frequent Words?"** Use a compound comparator: order primarily by frequency, then by lexical order. Be careful that the heap's ordering and the final output ordering agree — a min-heap for top-k must invert *both* keys consistently.

## Resources

- [LeetCode 215 — Kth Largest Element in an Array (official editorial)](https://leetcode.com/problems/kth-largest-element-in-an-array/editorial/) — walks the heap and quickselect solutions side by side with complexity.
- [LeetCode 347 — Top K Frequent Elements (editorial)](https://leetcode.com/problems/top-k-frequent-elements/editorial/) — the heap-vs-bucket-sort comparison in one place.
- [CP-Algorithms: K-th order statistic in O(n)](https://cp-algorithms.com/sequences/k-th.html) — quickselect and the median-of-medians guarantee, with proofs.
- [Sedgewick & Wayne, Algorithms — Priority Queues](https://algs4.cs.princeton.edu/24pq/) — heap mechanics and the heapify O(n) bound from first principles.
- [Count-Min Sketch (original paper, Cormode & Muthukrishnan)](http://dimacs.rutgers.edu/~graham/pubs/papers/cm-full.pdf) — the streaming heavy-hitters structure to name-drop on the "billions of items" follow-up.
- [Design a Top-K Service](/courses/system-design/infrastructure-problems/design-a-top-k-service/) — the system-design counterpart: distributed local-top-k merges and approximate counting at scale.
