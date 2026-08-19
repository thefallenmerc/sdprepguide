---
title: "Monotonic Deque & Sliding Window Maximum"
description: "A deque that evicts from both ends: O(n) sliding window max/min and window-constrained optimization beyond what heaps do cleanly."
order: 3
status: complete
chapterType: concept
difficulty: advanced
tags: [monotonic-deque, sliding-window, queue]
companies: [Google, Amazon, Meta, Bloomberg, Uber]
---

## What & Why

A monotonic deque is the answer to a question a plain [monotonic stack](/courses/dsa-daa/stacks-queues-hashing/monotonic-stack/) can't handle: *what is the maximum (or minimum) of a window that slides forward, discarding elements from the back as new ones arrive?* A stack only removes from one end, so it can't expire the oldest element of a window. A deque removes from **both** ends, and that second exit is exactly what a sliding window needs.

The recognition trigger: **you're computing an extremum over every fixed-length (or expanding-then-shrinking) window, and you want O(n) rather than O(n log n).** The naive approach recomputes the max per window in O(k) for O(nk) total; a heap gets you O(n log n); a monotonic deque gets you O(n) with O(k) space.

The core structure for **Sliding Window Maximum** (LC 239): a deque holding **indices** whose values are in **strictly decreasing** order from front to back. The front index always holds the current window's maximum. Two evictions, two distinct reasons:

| Eviction | End | Reason | Condition |
|----------|-----|--------|-----------|
| **Dominated** | back | a smaller/equal value can never be the max while a larger newer one exists | `a[back] <= a[i]` |
| **Expired** | front | the max fell out of the left edge of the window | `front <= i - k` |

> **Interview tip:** Lead with the heap solution — "I can do O(n log n) with a max-heap and lazy deletion" — then offer "but I can get O(n) with a monotonic deque." Naming both, and knowing when the simpler one is acceptable, reads as senior.

## How It Works

Store indices, not values, so you can detect expiry against the window boundary. Process each `i`:

```text
dq = deque()                     # indices; a[dq] strictly decreasing front->back
result = []
for i in range(n):
    # 1. back-pop dominated values: they can't be a future max
    while dq and a[dq[-1]] <= a[i]:
        dq.pop()                 # remove from back
    dq.append(i)
    # 2. front-pop the expired index (left edge slid past it)
    if dq[0] <= i - k:
        dq.popleft()
    # 3. once the first full window exists, front is its max
    if i >= k - 1:
        result.append(a[dq[0]])
return result
```

**Why is back-popping safe?** When `a[i]` arrives, any index `j` already in the deque with `a[j] <= a[i]` is now useless: `j` is older (further left) than `i`, so every future window that still contains `j` also contains `i`, and `a[i]` is at least as large. `j` can never again be a window maximum, so it leaves permanently.

**Why front-pop only one, and only by index?** The deque is ordered by index (we append increasing `i`), so at most the single front element can be the one that just expired. We compare its **index** to `i - k`, never its value — a value comparison can't tell you whether an element is still inside the window.

### A trace on `a = [1, 3, -1, -3, 5, 3, 6, 7]`, `k = 3`

```text
i=0 v=1  : dq=[0]                        (no window yet)
i=1 v=3  : pop 0 (1<=3); dq=[1]
i=2 v=-1 : dq=[1,2]           front=1 -> max=3
i=3 v=-3 : dq=[1,2,3]  expire? 1<=0? no  front=1 -> max=3
i=4 v=5  : pop 3,2,1 all <=5; dq=[4]     front=4 -> max=5
i=5 v=3  : dq=[4,5]           front=4 -> max=5
i=6 v=6  : pop 5,4 (<=6); dq=[6]         front=6 -> max=6
i=7 v=7  : pop 6; dq=[7]                 front=7 -> max=7
=> [3,3,5,5,6,7]
```

```mermaid
flowchart TD
  A["element a[i] arrives"] --> B{"back value<br/>&le; a[i]?"}
  B -->|yes| C["pop back<br/>(dominated)"]
  C --> B
  B -->|no| D["append index i"]
  D --> E{"front index<br/>&le; i - k?"}
  E -->|yes| F["popleft<br/>(expired)"]
  E -->|no| G["window ready?<br/>record a[front] as max"]
  F --> G
```

**Complexity:** every index is appended once and removed once (from either end), so total deque operations are ≤ 2n → **O(n) time, O(k) space.** The min-variant is the mirror image: keep values **increasing** and back-pop when `a[back] >= a[i]`.

## Variations & Alternatives

**Running max and min together.** **Longest Continuous Subarray With Absolute Diff ≤ Limit** (LC 1438) maintains two deques — one decreasing (window max), one increasing (window min). Expand the right edge; while `maxDeque.front - minDeque.front > limit`, shrink from the left, popping either deque's front if it falls out. This is the general "window valid iff max−min ≤ limit" shape, and it composes cleanly with the [sliding-window](/courses/dsa-daa/arrays-and-strings/sliding-window/) two-pointer skeleton.

**Prefix sums with negatives.** **Shortest Subarray with Sum at Least K** (LC 862) is where plain sliding windows *break*: with negative numbers, growing the window doesn't monotonically grow the sum, so the two-pointer invariant collapses. The fix is a monotonic deque over the **prefix-sum array** `P`. For each `i`, front-pop while `P[i] - P[front] >= K` (record the length; that front can never give a shorter answer for a later `i`), then back-pop while `P[back] >= P[i]` (a larger-or-equal earlier prefix is dominated because a smaller starting prefix yields a bigger sum and is closer). O(n).

**Heap alternative.** A max-heap of `(value, index)` with lazy deletion — pop the top whenever its index has expired — gives O(n log n). Simpler to write under pressure and often the right first offer, but strictly worse asymptotically.

**Constrained-window DP.** **Jump Game VI** (LC 1696) is `dp[i] = a[i] + max(dp[i-k..i-1])`. That inner "max over the last k dp values" is a sliding-window maximum, so a monotonic deque over the dp array turns an O(nk) recurrence into O(n) — a clean example of a deque accelerating a DP transition.

| Approach | Time | Space | Handles negatives? | Notes |
|----------|------|-------|--------------------|-------|
| Recompute per window | O(nk) | O(1) | yes | baseline |
| Max-heap + lazy delete | O(n log n) | O(k) | yes | easiest optimal-ish |
| Monotonic deque | O(n) | O(k) | yes | expected optimal |
| Plain two-pointer window | O(n) | O(1) | **no** (sum problems) | fails on Shortest Subarray w/ neg. |

## Where It Shows Up in Interviews

- **Sliding Window Maximum** (LC 239): the archetype; deque of indices, front is the max. The expected O(n) answer after a heap.
- **Sliding Window Median** (LC 480): the deque doesn't help (needs order stats) — a good "know when it *doesn't* apply" foil, solved with two heaps.
- **Shortest Subarray with Sum at Least K** (LC 862): monotonic deque over prefix sums; the negative-numbers twist that defeats plain windows.
- **Longest Continuous Subarray With Absolute Diff ≤ Limit** (LC 1438): dual deques for simultaneous max and min.
- **Jump Game VI** (LC 1696): sliding-window-max over DP values inside the recurrence.
- **Constrained Subsequence Sum** (LC 1425): `dp[i] = a[i] + max(0, window max of dp[i-k..i-1])`; deque over dp.
- **Max Value of Equation** (LC 1499): reframe `yi + yj + |xi - xj|` (with `xj - xi ≤ k`) as a windowed maximum of `yi - xi`.

## Trade-offs & Failure Modes

- **Storing values instead of indices.** The single most common bug: without indices you cannot test the front for expiry against `i - k`, so the whole structure breaks the moment the max should slide out.
- **Expiry check using value, not boundary.** The front-pop condition must compare the front *index* to the window boundary. Comparing values ("pop if front value is small") is meaningless for expiry.
- **Off-by-one on the window edge.** `front <= i - k` (not `< i - k`): when the window is `[i-k+1 .. i]`, index `i-k` is exactly the one that just left.
- **Wrong pop inequality for duplicates.** For max, back-pop on `<=` (drop equal older values so the newest representative survives and expiry timing stays correct); flipping to `<` keeps stale equal indices around and can report a max after it has expired.
- **Using it where order statistics are needed.** A deque gives you the extremum, not the median or the k-th value — for those, reach for two heaps or a balanced BST, not a deque.

## Interview Follow-up Questions

**"Why can a smaller element sitting behind a larger one never matter again?"**
Because it is also *older*. Any future window that still contains the smaller element also contains the larger one (which entered later, so it expires later), and the larger value dominates it. It can never be a maximum for any remaining window, so evicting it loses nothing.

**"When would you accept the O(n log n) heap version in production?"**
When k is small or n is modest, when readability and lower bug risk matter more than the log factor, or when the codebase already has a heap utility and the input sizes make the asymptotic difference immaterial. The deque wins clearly only at large n with tight latency budgets.

**"Why do plain sliding windows fail on Shortest Subarray with Sum at Least K, and how does the deque fix it?"**
Negative numbers break monotonicity: extending the window can *decrease* the sum, so the two-pointer "shrink while valid" invariant no longer holds. Working over the prefix-sum array and keeping it increasing in a deque restores a valid eviction rule — dominated prefixes (larger-or-equal and earlier) are popped, and satisfied fronts are popped as they can't improve.

**"Give me the minimum over each window — what changes?"**
Mirror the invariant: keep values strictly increasing front-to-back and back-pop while `a[back] >= a[i]`. The front is then the window minimum. Everything else — index storage, expiry, amortized O(n) — is identical.

**"Prove the O(n) bound given the inner while loop."**
Each index is appended to the deque exactly once and removed exactly once, from either end. Total operations across the run are therefore at most 2n regardless of how pops cluster on any iteration — an amortized argument identical to the [monotonic stack's](/courses/dsa-daa/analysis-and-design/amortized-analysis/).

**"How would you handle a window defined by a value range instead of a fixed count k?"**
Pair the deque with a moving left pointer and expire from the front by the range predicate rather than an index offset — exactly the LC 1438 pattern, where both a max-deque and a min-deque gate how far the left edge must advance.

## Resources

- [Sliding Window Maximum editorial](https://leetcode.com/problems/sliding-window-maximum/editorial/) — derives the deque invariant and contrasts it with the heap solution.
- [NeetCode — Sliding Window Maximum](https://www.youtube.com/watch?v=DfljaUwZsOk) — animates both evictions so the two exit points click.
- [Shortest Subarray with Sum at Least K editorial](https://leetcode.com/problems/shortest-subarray-with-sum-at-least-k/editorial/) — the definitive explanation of why simpler windows fail with negatives.
- [CP-Algorithms — Minimum stack / minimum queue](https://cp-algorithms.com/data_structures/stack_queue_modification.html) — builds the min-queue from two stacks, the theory behind the deque trick.
- [USACO Guide — Sliding Window](https://usaco.guide/gold/sliding-window) — competitive-programming framing with the deque and monotonic-set variants.
- [Monotonic Queue explained (LeetCode discuss)](https://leetcode.com/problems/sliding-window-maximum/solutions/65885/) — community write-up generalizing the deque as a reusable "MonotonicQueue" class.
