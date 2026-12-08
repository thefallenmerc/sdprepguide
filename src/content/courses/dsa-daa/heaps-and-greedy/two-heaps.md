---
title: "Two Heaps (Running Median)"
description: "A max-heap and min-heap splitting the stream in half: Find Median from Data Stream, rebalancing invariants, and sliding-window medians."
order: 3
status: complete
chapterType: concept
difficulty: advanced
tags: [heap, two-heaps, median, streaming]
companies: [Google, Amazon, Meta, Microsoft, Bloomberg]
---

## What & Why

A median is the middle of a sorted set — but re-sorting on every insertion is O(n log n) per element, and a single sorted array costs O(n) per insert to keep order. The **two-heaps** pattern keeps the *middle* cheap without keeping the whole set sorted: a **max-heap holds the lower half** and a **min-heap holds the upper half**. The median is then always at one (or both) heap tops, O(1) away, while each insertion is O(log n).

The recognition trigger is: *"I need a boundary statistic — median, or the k-th element from a moving split — maintained under a stream of inserts (and maybe deletes)."* Any "value at the dividing line between two halves" problem fits this mold. The complexity win is real: O(log n) insert / O(1) query versus O(n) per query for a naive scan or O(n) per insert for a sorted structure.

| Structure | Insert | Median query | Notes |
|-----------|--------|--------------|-------|
| Sorted array | O(n) | O(1) | shifting kills inserts |
| Balanced BST / order-statistic tree | O(log n) | O(log n) | general, heavier to code |
| **Two heaps** | O(log n) | O(1) | perfect when you only need the middle |
| Counting buckets | O(1) | O(range) | only for small bounded integer domains |

> **Interview tip:** State the two invariants *before* writing code: (1) every element in the max-heap `<=` every element in the min-heap, and (2) the sizes differ by at most one. Every line you write afterward is just preserving those two facts.

## How It Works

**Find Median from Data Stream** (LC 295) is the canonical hard. Call the max-heap `lo` (lower half) and the min-heap `hi` (upper half). Maintain the size invariant `0 <= |lo| - |hi| <= 1` — `lo` is allowed to carry the extra element on odd counts.

The subtlety is that you cannot push a new value straight into whichever heap looks smaller: it might belong on the *other* side of the boundary and violate invariant (1). The fix is **push-then-route**: always push into `lo` first, pop `lo`'s max into `hi` (this guarantees ordering, since `hi` now receives the largest of the lower group), then if `hi` grew too big, move its min back to `lo` to restore the size balance.

```text
addNum(x):
    lo.push(x)                 # tentatively into lower half (max-heap)
    hi.push(lo.pop_max())      # hand the largest of lo up to hi -> keeps ordering
    if len(hi) > len(lo):      # rebalance sizes: lo may hold the extra
        lo.push(hi.pop_min())

findMedian():
    if len(lo) > len(hi): return lo.top()          # odd count
    return (lo.top() + hi.top()) / 2.0             # even count
```

Walk it through with the stream `5, 15, 1, 3`:

- `add 5`: push to `lo` → `lo=[5]`; move up → `hi=[5], lo=[]`; `|hi|>|lo|` so move back → `lo=[5], hi=[]`. Median 5.
- `add 15`: `lo=[5,15]`→ move max → `lo=[5], hi=[15]`. Balanced. Median (5+15)/2 = 10.
- `add 1`: `lo=[5,1]` → move max(5) up → `lo=[1], hi=[5,15]`; `|hi|>|lo|` → move min(5) back → `lo=[5,1], hi=[15]`. Median 5.
- `add 3`: `lo=[5,1,3]` → move max(5) up → `lo=[3,1], hi=[5,15]`. Balanced. Median (3+5)/2 = 4.

`addNum` is O(log n) (a constant number of heap ops), `findMedian` is O(1), space O(n).

```mermaid
flowchart LR
  X["new value x"] --> A["lo.push(x)"]
  A --> B["hi.push(lo.pop_max)"]
  B --> C{"|hi| > |lo| ?"}
  C -->|yes| D["lo.push(hi.pop_min)"]
  C -->|no| E["done"]
  D --> E
  E --> F["median = lo.top (odd)\nor avg of tops (even)"]
```

Two heaps are close cousins of the priority-queue machinery in [top-k-patterns](/courses/dsa-daa/heaps-and-greedy/top-k-patterns/) — there a single heap tracks one boundary; here two heaps pin the boundary from both sides.

## Variations & Alternatives

**Sliding Window Median** (LC 480): the same two-heap split, but the window drops an old element each step. Since binary heaps have no O(log n) arbitrary-delete, use **lazy deletion** — record the outgoing value in a "to-delete" multiset (hash map of counts) and only physically pop a top when it's stale. Before every median read, purge stale tops from both heaps. Track *effective* sizes (raw size minus pending deletions) to rebalance correctly. The clean alternative is an **order-statistics multiset** (a balanced BST / indexed skip list), which supports O(log k) insert, erase, and k-th lookup directly and sidesteps the lazy bookkeeping.

> **Pitfall:** Logical window size k does not guarantee physical heap size O(k). Lazy-deleted values buried below the top can accumulate to O(n) over n inputs, giving O(n) space and an O(n log n) bound for a naive implementation. To claim O(k) space and O(n log k) time (for k≥2), use indexed deletion, a balanced ordered structure, or rebuild from live entries whenever physical size exceeds a constant multiple of k. Track live identities carefully when duplicates occur.

**IPO** (LC 502): two heaps used *oppositely*. A **min-heap by capital** holds all projects; a **max-heap by profit** holds the currently affordable ones. Each round, unlock every project whose capital requirement `<= W` from the min-heap into the max-heap, then greedily take the max-profit affordable project. Projects "flow" from the capital heap into the profit heap as your budget grows — a greedy that needs both a gating order and a selection order at once.

**Alternatives for special inputs:** if values are bounded integers (the classic "99% are below 100" follow-up), a **counting array / Fenwick tree** gives O(1)–O(log range) median lookup independent of `n`. At massive scale where exactness isn't required, **t-digest** or **reservoir-style** sketches approximate quantiles in bounded memory. For window k-th more generally, a [segment tree or Fenwick tree](/courses/dsa-daa/trees-and-tries/segment-trees-and-fenwick-trees/) over the value domain answers order-statistic queries directly.

## Where It Shows Up in Interviews

- **Find Median from Data Stream** (LC 295): the canonical two-heap design-coding hard; expect to state invariants and defend O(log n)/O(1).
- **Sliding Window Median** (LC 480): adds expiry — lazy deletion or an order-statistics multiset.
- > **Pitfall:** Logical window size k does not guarantee physical heap size O(k). Lazy-deleted values buried below the top can accumulate to O(n) over n inputs, giving O(n) space and an O(n log n) bound for a naive implementation. To claim O(k) space and O(n log k) time (for k≥2), use indexed deletion, a balanced ordered structure, or rebuild from live entries whenever physical size exceeds a constant multiple of k. Track live identities carefully when duplicates occur.

**IPO** (LC 502): dual heaps by capital and profit; a greedy unlock-then-select.
- **Find Median from Data Stream — bounded-value follow-up**: "99% of values are below 100 — exploit it" pushes you toward counting buckets / Fenwick.
- **Sort Characters By Frequency** (LC 451) / **Top K Frequent** (LC 347): single-heap warmups that set up the two-heap escalation.
- **Maximize Capital / project-scheduling variants**: rephrasings of IPO's affordable-set greedy.
- **Kth Largest Element in a Stream** (LC 703): the one-heap boundary version — a good contrast for why median needs *two*.

## Trade-offs & Failure Modes

- **Rebalance bug: pushing directly into the target heap.** Skipping the push-then-route step lets a small value land in the upper half (or vice versa), silently breaking invariant (1) so the tops are no longer the true middle. Always route the new element through the opposite heap first.
- **Size-invariant drift.** Off-by-one in the rebalance condition (`>` vs `>=`) makes the heaps differ by two and corrupts the median formula. Pick which heap holds the extra element and keep it consistent.
- **Max-heap-by-negation sign errors.** In languages with only a min-heap, the lower half is stored as negated values; forgetting to negate on the way *out* (or in the median average) is the classic silent bug. A comparator/wrapper is safer than scattering minus signs.
- **Integer overflow in the even-count average.** `(lo.top() + hi.top())` can overflow 32-bit ints for large values — average as `lo.top() + (hi.top() - lo.top()) / 2` or in a wider type.
- **Lazy-deletion staleness.** In the windowed variant, a heap top may be a value already logically deleted; validate and purge stale tops *before* reading or rebalancing, and always compare *effective* sizes, not raw heap lengths.
- **When two heaps are the wrong tool.** If you need arbitrary-position deletes, order statistics for *many* different k, or range queries, a balanced BST / Fenwick tree is cleaner than bolting lazy deletion onto heaps.

> **Pitfall:** The window variant's bugs almost never show on small tests — they surface when a deleted value happens to be a heap top mid-stream. Explicitly test a window whose median element leaves the window.

## Interview Follow-up Questions

**"Walk me through the invariants — why is the median always at a heap top?"**
Because every element in `lo` is `<=` every element in `hi`, the two tops straddle the exact center of the sorted order. With sizes balanced to within one, either `lo` holds the extra (its top *is* the median) or the sizes are equal (the median is the average of the two tops).

**"Why push through one heap first instead of directly into the smaller one?"**
A raw value's rank isn't known yet — it could belong on either side of the boundary. Routing it through the opposite heap and moving that heap's extreme back guarantees ordering (invariant 1) is preserved before you fix sizes.

**"How would you support deleting an arbitrary value?"**
Lazy deletion: keep a hash map of pending deletions, decrement effective sizes on removal, and purge stale tops before any read or rebalance. If deletes are frequent or arbitrary k is needed, switch to an order-statistics balanced BST for clean O(log n) erase.

**"99% of values are below 100 — can you exploit that?"**
Yes — a counting array (or Fenwick tree) over the small value domain gives O(1) inserts and O(range) or O(log range) median lookup, independent of stream length, beating the heaps' O(log n) per op and using bounded memory.

**"How do you rebalance the sliding-window heaps after both an insert and a delete?"**
Do the lazy-delete accounting first, then insert with the usual push-then-route, then compare *effective* sizes and shuffle one element across if they differ by more than one — purging any stale top you encounter on the way.

**"Prove your addNum is O(log n)."**
It performs a constant number of heap operations — at most one push and one pop on each heap — and each is O(log n) on a binary heap of size ≤ n, so the total is O(log n).

**"What breaks if the two heaps use the same orientation?"**
You lose the straddling property — both tops would be on the same side of center, so neither is the median. The lower half *must* be a max-heap and the upper half a min-heap so their tops meet at the boundary.

## Resources

- [Find Median from Data Stream editorial](https://leetcode.com/problems/find-median-from-data-stream/editorial/) — the two-heap invariants and the push-then-route rebalance, with the counting-buckets follow-up discussed.
- [Two Heaps pattern — educative/Grokking overview](https://www.educative.io/courses/grokking-the-coding-interview/) — frames the family of "boundary between two halves" problems the pattern solves.
- [Sliding Window Median editorial](https://leetcode.com/problems/sliding-window-median/editorial/) — the lazy-deletion technique and effective-size bookkeeping in full.
- [IPO editorial](https://leetcode.com/problems/ipo/editorial/) — the dual capital/profit heaps and why the greedy unlock order is correct.
- [Binary heap (Wikipedia)](https://en.wikipedia.org/wiki/Binary_heap) — the O(log n) push/pop guarantees and why arbitrary delete isn't native.
- [NeetCode — Find Median from Data Stream](https://www.youtube.com/watch?v=itmhHWaHupI) — animates the balancing dance element by element.
