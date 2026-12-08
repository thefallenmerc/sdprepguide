---
title: "Sliding Window (Fixed & Variable)"
description: "Fixed-size and grow/shrink windows with frequency maps: the expand-contract invariant behind Longest Substring Without Repeating Characters, Minimum Window Substring, and the at-most-K trick."
order: 2
status: complete
chapterType: concept
difficulty: intermediate
tags: [sliding-window, arrays, strings, hash-map, two-pointers]
companies: [Amazon, Google, Meta, Microsoft, Uber]
---

## What & Why

Sliding window is the specialization of two same-direction pointers to *contiguous* subarray/substring problems. Whenever a question asks for the longest, shortest, or count of contiguous spans satisfying an "at most / at least / exactly K" condition, a window turns the O(n²) "check every subarray" brute force into a single O(n) sweep. The magic is amortization: the right edge visits each index once as it expands, and the left edge visits each index at most once as it contracts, so total pointer movement is 2n.

The recognition trigger: **"contiguous" + "a monotone-ish validity condition."** Monotone-ish means growing the window can only make it *more* invalid (a duplicate stays a duplicate as you add more chars) and shrinking can only make it *more* valid — that monotonicity is what lets the left edge chase the right without backtracking.

> **Interview tip:** Before coding, classify the window as **fixed** (window length is given, e.g. "size-k") or **variable** (you're optimizing the length). Fixed windows never shrink conditionally; variable windows live or die by the shrink condition. Naming which one you're in prevents the most common bug.

## How It Works

### Fixed-size template

The window length `k` is constant; slide it and maintain a rolling aggregate.

```text
add first k elements to window state
record answer from window state
for right in range(k, n):
    add a[right]; remove a[right - k]    # slide by one
    record answer from window state
```

**Maximum Average Subarray I** is a pure rolling sum. **Find All Anagrams in a String** and **Permutation in String** are fixed windows over a 26-length count array: the window matches when its char counts equal the pattern's counts (track a `matches` counter to check in O(1) instead of comparing arrays each step).

### Variable-size template: the expand–contract invariant

This is the workhorse. Expand `right` unconditionally; while the window is invalid, contract `left`; update the answer at the right moment.

```text
left = 0
for right in range(n):
    add a[right] to window state
    while window is INVALID:
        remove a[left] from window state
        left += 1
    update answer with window [left, right]   # window is now valid
```

**Longest Substring Without Repeating Characters** (LC 3): invalid means "the char at `right` now appears twice." Shrink from the left until the duplicate is gone, then the window `[left, right]` is the longest valid window *ending at right*. The max over all right is the answer.

The subtle part is *when* to update the answer. For **longest-valid** problems you update *after* restoring validity (the window is valid). For **shortest-valid** problems (Minimum Window Substring) you update *inside* the shrink loop, right before the window would become invalid, because you want the tightest valid window.

### Window state as a frequency map + counter: Minimum Window Substring

**Minimum Window Substring** (LC 76): find the shortest window of `s` containing all chars of `t` with multiplicity. Keep `need` (counts required) and a `have`/`formed` counter of how many distinct required chars are currently satisfied.

```text
if not t: return ""                     # empty target has an empty answer
need = counts(t); required = len(need); formed = 0
window = {}
left = 0
for right in range(n):
    c = s[right]; window[c] += 1
    if c in need and window[c] == need[c]: formed += 1
    while formed == required:            # valid → try to shrink
        update best with (right - left + 1)
        d = s[left]; window[d] -= 1
        if d in need and window[d] < need[d]: formed -= 1
        left += 1
```

`formed == required` is the validity test in O(1). Each source index enters and leaves the window at most once. With expected O(1) hash-map operations, time is O(len(s) + len(t)); building `need` also counts. Space is O(number of distinct characters stored). A fixed-alphabet array gives deterministic constant-time updates.

```mermaid
flowchart LR
  A["right++ (expand)"] --> B["update window state"]
  B --> C{"valid?"}
  C -->|"no"| A
  C -->|"yes"| D["record answer"]
  D --> E["left++ (contract)<br/>while still valid, for shortest"]
  E --> C
```

## Variations & Alternatives

**"Exactly K" = "at most K" − "at most K−1".** Many counting problems (**Subarrays with K Different Integers**, **Binary Subarrays With Sum**) have no clean single-window formulation for *exactly* K, but a clean one for *at most* K. Write `atMost(k)` as a variable window that counts subarrays, then subtract. This identity is worth memorizing — it converts a hard exact-count into two easy at-most counts.

**Longest Repeating Character Replacement** (LC 424) introduces the **non-shrinking window** trick: the window is valid when `windowLen - maxFreq ≤ k` (replaceable chars fit the budget). Instead of shrinking back to valid, you shrink by exactly one when invalid and *never re-grow past* the best length. The window can stay technically-invalid but never shrinks below the historical best, so the answer is just the final window size. This confuses people; be ready to explain that you don't need `maxFreq` to be perfectly current because you only care about the maximum ever achieved.

**When windows fail:** if the constraint isn't monotone, the window breaks. **Subarray sum equals K with negative numbers** is the classic trap — adding an element can decrease the sum, so "shrink while too big" is unsound. Fall back to [prefix-sums + hash map](/courses/dsa-daa/arrays-and-strings/prefix-sums-and-difference-arrays/). Likewise, window *maximum/minimum* queries need a [monotonic deque](/courses/dsa-daa/stacks-queues-hashing/monotonic-deque-and-sliding-window-maximum/), not a plain window, because a plain aggregate can't cheaply "remove" the element that was the max.

> **Pitfall:** All-positive sum constraints (Minimum Size Subarray Sum, LC 209) are monotone and window-friendly. The instant negatives are possible, re-derive from scratch — do not assume the window still holds.

## Where It Shows Up in Interviews

- **Longest Substring Without Repeating Characters** (LC 3): variable window, per-char last-seen or count map; O(n).
- **Minimum Window Substring** (LC 76): shortest-valid variable window with need/formed counting; O(n).
- **Find All Anagrams in a String** (LC 438) / **Permutation in String** (LC 567): fixed window over 26-count arrays; O(n).
- **Longest Repeating Character Replacement** (LC 424): non-shrinking window with `len − maxFreq ≤ k`; O(n).
- **Fruit Into Baskets** (LC 904) / **Max Consecutive Ones III** (LC 1004): "longest window with at most K" family; O(n).
- **Minimum Size Subarray Sum** (LC 209): shortest window with sum ≥ target, positives only; O(n).
- **Subarrays with K Different Integers** (LC 992): the atMost(K) − atMost(K−1) identity; O(n).

This chapter is the direct sibling of [two-pointers](/courses/dsa-daa/arrays-and-strings/two-pointers/): a variable window *is* two same-direction pointers. When the window must report an extremum rather than a sum/count, escalate to the [monotonic deque](/courses/dsa-daa/stacks-queues-hashing/monotonic-deque-and-sliding-window-maximum/).

## Trade-offs & Failure Modes

- **`while` vs `if` on the shrink.** Variable windows almost always need `while` — one expansion can create multiple violations to unwind. Using `if` silently leaves the window invalid.
- **Updating the answer at the wrong moment.** Longest problems update *after* the shrink loop (window valid); shortest problems update *inside* the shrink loop (tightest valid). Swapping these is a classic silent bug.
- **Assuming monotonicity that isn't there.** Negative numbers, or constraints where growing can help *and* hurt, break the pattern. Verify the monotone direction before trusting the window.
- **Map-based state cost.** A general hash-map window is O(n) with constant-ish map ops, but a naive re-scan of the map each step degrades to O(n·alphabet). Keep an incremental counter (`formed`, `distinct`) instead of recomputing.
- **Fixed-window off-by-one.** Remove `a[right - k]`, not `a[right - k + 1]`; seed the first window before the loop or the first `k−1` answers are wrong.

## Interview Follow-up Questions

**"Why can't sliding window handle 'subarray sum equals K' when values can be negative?"**
The shrink rule assumes that removing left elements moves the aggregate monotonically toward validity. Negatives break that — a longer window can have a *smaller* sum — so "shrink while too big" is unsound. Prefix sum + hash map handles it in O(n) regardless of sign.

**"Your window uses a hash map — can it degrade to O(nk), and does it matter here?"**
Yes. Re-scanning up to k map entries per step costs O(nk); adversarial hash collisions can also degrade lookup time. Incremental counters avoid re-scans, giving expected O(n) processing with expected O(1) hash operations. For a fixed alphabet, arrays provide deterministic O(1) updates.

**"Explain the non-shrinking window in Character Replacement — why is a stale `maxFreq` fine?"**
You only ever want the largest valid window seen. The window shrinks by one whenever `len − maxFreq > k` and never re-expands below its best, so even if `maxFreq` isn't recomputed downward, the recorded answer (the max window length) is still correct.

**"Derive the exactly-K count from at-most windows."**
`exactly(K) = atMost(K) − atMost(K−1)`. Each `atMost` is a variable window that, for every right, adds `right − left + 1` valid subarrays ending at right. The subtraction cancels everything with ≤ K−1 distinct, leaving exactly K.

**"Prove the O(n) bound."**
`right` advances exactly n times. `left` only ever advances and never passes `right`, so it advances at most n times total across the whole run. Total pointer moves ≤ 2n → O(n), independent of window size.

**"When would you switch from a window to a monotonic deque?"**
When the window must answer max/min (Sliding Window Maximum). A plain window can't cheaply evict the current extremum when it leaves; a monotonic deque maintains candidates in O(1) amortized per step.

## Resources

- [LeetCode Explore — Sliding Window](https://leetcode.com/explore/learn/card/array-and-string/) — the introductory card with fixed vs variable framing.
- [Sliding Window template (LeetCode discuss, "template that solves most problems")](https://leetcode.com/problems/minimum-window-substring/solutions/26808/here-is-a-10-line-template-that-can-solve-most-substring-problems/) — the classic have/need/formed skeleton reused across a dozen problems.
- [Minimum Window Substring — NeetCode](https://www.youtube.com/watch?v=jSto0O4AJbM) — animates the need/formed counters and the shrink-for-shortest logic.
- [Longest Repeating Character Replacement — NeetCode](https://www.youtube.com/watch?v=gqXU1UyA8pk) — the clearest explanation of why the stale-maxFreq non-shrinking window is correct.
- [Subarrays with K Different Integers editorial](https://leetcode.com/problems/subarrays-with-k-different-integers/editorial/) — the atMost(K) − atMost(K−1) identity worked in full.
