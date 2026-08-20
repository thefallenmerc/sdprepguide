---
title: "K-Way Merge"
description: "A heap of per-source heads merging k sorted inputs: Merge k Sorted Lists, Kth Smallest in a Sorted Matrix, Smallest Range, and the external-sort connection."
order: 2
status: complete
chapterType: concept
difficulty: intermediate
tags: [heap, k-way-merge, sorted-lists, external-sort, priority-queue]
companies: [Google, Amazon, Meta, Microsoft, Bloomberg, LinkedIn]
---

## What & Why

Two-way merge — the merge step of merge sort — walks two sorted inputs with two pointers and always advances the one with the smaller head. K-way merge generalizes this to *k* sorted inputs at once, and the key insight is what replaces the two-pointer comparison: a **min-heap holding one "head" from each source**. The heap answers "which of the k current heads is smallest?" in O(log k) instead of the O(k) a linear scan would cost.

Every element flows through the heap exactly once — pushed when it becomes a candidate, popped when it is emitted — and each push/pop is O(log k). With **n** total elements across all sources, the merge is **O(n log k) time and O(k) space**. That log-k (not log-n) factor is the whole point: you pay for the *number of sources*, not the *total size*, so merging 5 lists of a million elements each costs the same per-element as merging 5 lists of ten.

This is not a toy pattern. It is exactly how databases and MapReduce-style systems perform **external sort**: data too large for RAM is split into sorted "runs" written to disk, then k-way merged back in a single streaming pass. The heap is the beating heart of `sort -m`, Postgres's on-disk sort, and the merge phase of every LSM-tree compaction.

> **Interview tip:** Frame it as "two-pointer merge, but k pointers, and a heap picks the winner." That one sentence signals you understand *why* the heap is there rather than pattern-matching to "problem has k sorted things → use heap."

## How It Works

### The heap-of-heads template

Seed the heap with the first element of each non-empty source, tagged with which source it came from (and, for arrays, the index within that source). Then repeatedly: pop the minimum, emit it, and push the *next* element from that same source. Stop when the heap empties (full merge) or after k pops (k-th smallest queries).

```mermaid
flowchart TB
  subgraph Sources
    A["list A: 1 → 4 → 7"]
    B["list B: 2 → 5 → 8"]
    C["list C: 3 → 6 → 9"]
  end
  A -.head.-> H[("min-heap of\ncurrent heads")]
  B -.head.-> H
  C -.head.-> H
  H -->|pop min| O["output: 1, 2, 3, ..."]
  O -.->|push next from\nsame source| H
```

```
# K-way merge of k sorted sources (language-agnostic)
heap = min-heap()                       # entries: (value, source_id, index)
for s in range(k):
    if not empty(source[s]):
        push(heap, (source[s][0], s, 0))

result = []
while not empty(heap):
    (val, s, i) = pop(heap)             # smallest current head
    result.append(val)
    if i + 1 < len(source[s]):          # advance that source
        push(heap, (source[s][i+1], s, i+1))
return result
```

The heap never holds more than k entries — one live head per source — which is where the **O(k) space** comes from. Compare this to the beginner's mistake of dumping all n elements into one heap: that is O(n) space and O(n log n) time, and it discards the sortedness you were handed.

> **Pitfall:** In your interview language, make sure the heap can compare entries when the leading values *tie*. If you push raw `(value, node)` tuples in Python and two values are equal, it will try to compare the nodes and throw. Include a strictly-ordering tiebreaker (the source id, or a monotonic counter) in the tuple.

### Merge k Sorted Lists — the canonical form

**Merge k Sorted Lists** (LC 23) applies the template directly to linked lists: push the head node of each list, pop the smallest, attach it to the output tail, and push `popped.next`. Handle empty lists at seed time. Result is O(n log k). This is the flagship of the [linked-list merging](/courses/dsa-daa/linked-lists/merging-and-reordering/) family; the heap variant is what interviewers expect once k > 2.

> **Deep dive:** There is an elegant heap-free alternative for lists — **divide and conquer**: pair up the k lists and two-way merge each pair, halving the count each round. That is log k rounds, each touching all n elements, so also O(n log k) — same bound, O(1) extra space (no heap), and often the cleaner code. Knowing both, and that they share the bound, is a strong signal.

### Kth Smallest in a Sorted Matrix

In **Kth Smallest Element in a Sorted Matrix** (LC 378), each row is one of the k sorted sources. Seed the heap with the first element of each row, then pop k times, pushing the next element in the row after each pop. The k-th popped value is the answer — you never merge the whole matrix. This is O(k log n) with the heap.

## Variations & Alternatives

- **Find K Pairs with Smallest Sums** (LC 373) — the pairs form a *virtual* sorted matrix (`nums1[i] + nums2[j]`). Materializing all n·m pairs is wasteful; instead seed the heap with pairs involving the first few indices and lazily expand neighbors as you pop. Same heap-of-heads idea over an implicit grid.
- **Smallest Range Covering Elements from K Lists** (LC 632) — run the k-way merge but track the current *maximum* among the k heads alongside the heap's minimum. At every step the window `[heap_min, running_max]` covers one element from each list; shrink the recorded best range whenever `running_max − heap_min` improves. The merge advances the list that owns the minimum, which is the only move that can shrink the range.
- **Binary-search-on-value** — for Kth Smallest in a Sorted Matrix, an alternative counts how many entries are ≤ `mid` (walking from a corner in O(n)) and binary-searches the value range: **O(n log(max−min))**, O(1) space. It beats the heap when k is large relative to the matrix, and trades the log-k heap factor for a log-of-value-range factor.
- **Tournament tree (loser tree)** — the classic external-sort refinement of the heap. A tournament tree over k sources finds the next-smallest with a *single* leaf-to-root path update (log k comparisons) and better cache/branch behavior than a binary heap. Same O(n log k) bound, lower constant — this is what production sort-merge actually uses.

| Problem | Sources = ? | Stop condition | Complexity |
|---|---|---|---|
| Merge k Sorted Lists | the k lists | heap empty | O(n log k) |
| Kth Smallest in Sorted Matrix | the rows | after k pops | O(k log n) |
| K Pairs Smallest Sums | virtual grid rows | after k pops | O(k log k) |
| Smallest Range from K Lists | the k lists | any list exhausted | O(n log k) |

## Where It Shows Up in Interviews

- **Merge k Sorted Lists** is a top-frequency hard-leaning medium at Google, Amazon, and Microsoft — often the first "now generalize your two-way merge" follow-up after a warm-up.
- **Design-flavored rephrasings** are common in senior loops: "merge k sorted log streams by timestamp," "combine per-shard sorted results into one global order," "stream a merged view over k Kafka partitions." All are the heap-of-heads template wearing a systems costume.
- The **external-sort connection** is a favorite bridge into system design: "you have 1 TB to sort with 16 GB of RAM — how?" Answer: split into ~64 sorted runs on disk, then k-way merge them in one streaming pass with a heap. This links directly to LSM-tree compaction and `sort -m`.

## Trade-offs & Failure Modes

- **Pushing whole lists into the heap.** Dumping all n elements at once is O(n) space and throws away the per-source sortedness; the heap must never exceed k entries.
- **Missing tiebreakers in the comparator.** Equal leading values cause a same-language crash when the heap falls through to comparing non-comparable payloads (linked-list nodes, points). Always carry a strict tiebreaker in the tuple.
- **Empty sources at seed time.** Seeding a head from an empty list is the classic off-by-one; guard every source before the initial push.
- **Choosing the heap when binary-search-on-value is better.** For Kth-smallest-in-matrix with large k, the O(n log(range)) counting search can beat O(k log n) and uses O(1) space — recognizing when the heap is *not* the right tool is a senior signal.
- **Forgetting the divide-and-conquer alternative for lists.** It matches the bound with no heap and O(1) extra space; interviewers who dislike the heap solution often want to see it.

## Interview Follow-up Questions

- **"Why O(n log k) and not O(n log n)? Where exactly does the k come from?"** Every element is pushed and popped once, and each heap operation costs O(log(heap size)). The heap holds at most one live head per source, so its size is bounded by k, not n — hence log k per element and O(n log k) total.

- **"The k streams live on different machines — what does the merge look like?"** Each machine emits its sorted stream; a coordinator maintains a k-entry heap of the latest head from each machine (over the network), pops the global minimum, and requests the next element from that machine. This is exactly external merge, distributed — and is how you assemble a global top-k from per-shard results.

- **"How does this relate to sorting a file bigger than memory?"** External merge sort: read chunks that fit in RAM, sort each into a run written to disk, then k-way merge all runs in a single pass using a heap (or loser tree). The merge is I/O-bound and streaming — O(n log k) comparisons but sequential disk reads.

- **"Merge k lists without a heap — can you?"** Yes: pairwise divide-and-conquer merge. Two-way merge lists in pairs, halving the count each round; log k rounds × O(n) work per round = O(n log k), with O(1) extra space instead of a heap.

- **"For Kth smallest in a sorted matrix, is the heap optimal?"** Not always. Binary-searching the value range and counting entries ≤ mid (walking from a corner in O(n)) gives O(n log(max−min)) time and O(1) space, which wins when k approaches n². The heap wins for small k.

- **"What's a tournament tree and why would production use it over a binary heap?"** A loser tree over k sources replays only the leaf-to-root path of the just-emitted element to find the next minimum — log k comparisons with predictable, cache-friendly access and fewer branch mispredictions than sift-down. Same asymptotic bound, better constant; standard in real sort-merge engines.

- **"How do you find the smallest range covering one element from each list?"** K-way merge while tracking the max of the current heads. The window `[min (=heap top), max]` always covers all k lists; record it whenever it shrinks, then advance the list owning the minimum — the only move that can reduce the range.

## Resources

- [LeetCode 23 — Merge k Sorted Lists (editorial)](https://leetcode.com/problems/merge-k-sorted-lists/editorial/) — heap and divide-and-conquer solutions with the shared O(n log k) analysis.
- [LeetCode 632 — Smallest Range Covering Elements from K Lists (editorial)](https://leetcode.com/problems/smallest-range-covering-elements-from-k-lists/editorial/) — the merge-while-tracking-max technique, carefully justified.
- [Knuth, TAOCP Vol. 3 — External Sorting & Loser Trees](https://www-cs-faculty.stanford.edu/~knuth/taocp.html) — the definitive treatment of k-way merge and tournament trees.
- [CMU 15-445: External Sort-Merge (lecture notes)](https://15445.courses.cs.cmu.edu/) — how real databases k-way merge on-disk runs; ties the pattern to query execution.
- [GNU coreutils `sort` — merge (`-m`) and external sort](https://www.gnu.org/software/coreutils/manual/html_node/sort-invocation.html) — the pattern shipping in a tool you already use.
- [Linked-list merging patterns](/courses/dsa-daa/linked-lists/merging-and-reordering/) — the two-way merge foundation this chapter generalizes.
