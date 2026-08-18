---
title: "Boundaries on Indexes (First/Last Occurrence)"
description: "One correct binary search template, lower/upper bound semantics, and Find First and Last Position — killing off-by-one bugs for good."
order: 1
status: complete
chapterType: concept
difficulty: beginner
tags: [binary-search, boundaries, lower-bound, upper-bound, templates]
companies: [Google, Meta, Amazon, Microsoft, Bloomberg]
---

## What & Why

Nearly every binary search bug you will ever write is a boundary bug: an infinite loop, a skipped answer, an off-by-one that returns the neighbor of the cell you wanted. The root cause is almost never the "big idea" — halving the search space is obvious — it is the fiddly interaction between the loop condition (`lo < hi` vs `lo <= hi`), the midpoint rounding, and the two update rules (`lo = mid + 1` vs `hi = mid`). Memorizing three separate templates for "find exact," "find first," and "find last" is how people stay bad at this: under interview pressure they reach for the wrong one.

The senior move is to collapse the whole family into **one primitive with a stated invariant**, and derive everything else from it. That primitive is `lower_bound`: the index of the first element `>= target` (equivalently, the leftmost position where `target` could be inserted while keeping the array sorted). Its sibling `upper_bound` returns the first element strictly `> target`. From just these two you get exact search, first occurrence, last occurrence, count of occurrences, insertion point, and floor/ceiling — with zero new logic.

> **Interview tip:** Say "I'll implement `lower_bound` and express the answer in terms of it" before you write code. It signals you think in invariants, and it pre-empts the off-by-one follow-up because your boundary is defined, not guessed.

The reason this matters beyond passing a single problem: `lower_bound` semantics reappear everywhere — event scheduling (first event ending after time `t`), rate limiters (first token slot free), leaderboard rank queries, and the boundary step inside [binary search on the answer space](/courses/dsa-daa/binary-search/binary-search-on-the-answer-space/). Once your boundary discipline is airtight, those become one-liners.

## How It Works

### The single template: half-open `[lo, hi)`

Commit to a half-open interval. `lo` is the first index that might be the answer; `hi` is one past the last index that might be the answer. The search space is `[lo, hi)`, and the loop runs while that interval is non-empty.

```text
lower_bound(nums, target):
    lo, hi = 0, len(nums)          # note: hi = n, one PAST the last index
    while lo < hi:
        mid = lo + (hi - lo) // 2   # floors toward lo; never overflows
        if nums[mid] < target:
            lo = mid + 1            # mid is too small — answer is strictly right
        else:                       # nums[mid] >= target
            hi = mid               # mid might BE the answer — keep it in range
    return lo                       # == hi; first index with nums[i] >= target
```

**The invariant, stated once:** everything in `[0, lo)` is `< target`, and everything in `[hi, n)` is `>= target`. The loop only ever shrinks the ambiguous middle. When `lo == hi`, the ambiguity is gone and `lo` is exactly the first index that is `>= target`. That single sentence is what you recite to the interviewer.

**Why it cannot infinite-loop:** each iteration strictly shrinks `hi - lo`. Because `mid` floors toward `lo`, `mid < hi` always, so `hi = mid` makes real progress; and `lo = mid + 1` obviously does. There is no `mid` value that leaves the interval unchanged — the classic hang (from pairing `lo <= hi` with `hi = mid`) is structurally impossible here.

### `upper_bound` is one character different

```text
upper_bound(nums, target):
    lo, hi = 0, len(nums)
    while lo < hi:
        mid = lo + (hi - lo) // 2
        if nums[mid] <= target:     # the ONLY change: < becomes <=
            lo = mid + 1
        else:
            hi = mid
    return lo                        # first index with nums[i] > target
```

Flipping `<` to `<=` slides equal elements into the "go right" branch, so the boundary lands *after* the run of equals instead of *before* it. Internalize this: **`lower_bound` treats equals as "keep looking left," `upper_bound` treats equals as "go right."**

### Everything else is a derivation

| Query | Expression in terms of the primitives |
|---|---|
| Is `target` present? | `i = lower_bound(target); return i < n and nums[i] == target` |
| First occurrence of `target` | `lower_bound(target)` (verify it equals target) |
| Last occurrence of `target` | `upper_bound(target) - 1` |
| Count of `target` | `upper_bound(target) - lower_bound(target)` |
| Insertion point (Search Insert Position) | `lower_bound(target)` — the answer *is* where `lo` lands |
| Floor (largest `<= target`) | `upper_bound(target) - 1` |
| Ceiling (smallest `>= target`) | `lower_bound(target)` |

This is why the mental model beats memorization: **Find First and Last Position of Element in Sorted Array** is not a new problem, it is `[lower_bound(t), upper_bound(t) - 1]` with a not-found check, and **Search Insert Position** is `lower_bound` verbatim.

```mermaid
flowchart TD
  A["Sorted array + a target"] --> B{"What do I need?"}
  B -->|"exact / present?"| C["lower_bound(t), check nums[i]==t"]
  B -->|"first occurrence"| D["lower_bound(t)"]
  B -->|"last occurrence"| E["upper_bound(t) - 1"]
  B -->|"count"| F["upper_bound(t) - lower_bound(t)"]
  B -->|"insert position"| G["lower_bound(t)"]
  B -->|"floor / ceiling"| H["upper_bound(t)-1  /  lower_bound(t)"]
```

## Variations & Alternatives

### The closed-interval `[lo, hi]` template

Some people prefer inclusive bounds. It is equally correct — the rule is **pick one and never mix them in the same function**:

```text
lower_bound_closed(nums, target):
    lo, hi = 0, len(nums) - 1       # hi is the LAST valid index
    ans = len(nums)                  # default: not found → insertion at end
    while lo <= hi:                  # <= because [lo, hi] includes hi
        mid = lo + (hi - lo) // 2
        if nums[mid] >= target:
            ans = mid                # candidate; look for something earlier
            hi = mid - 1
        else:
            lo = mid + 1
    return ans
```

Notice the tells that must move together: inclusive `hi = n - 1`, loop `lo <= hi`, and updates `hi = mid - 1` / `lo = mid + 1` (never `hi = mid`, which would loop forever here). The half-open version has fewer moving parts and no separate `ans` variable, which is why most competitive programmers standardize on it. **Do not blend `lo <= hi` with `hi = mid`** — that single mismatch is the most common infinite loop in interviews.

### Midpoint overflow

`mid = (lo + hi) / 2` overflows when `lo + hi` exceeds the integer type's max — the famous bug that sat in the JDK's `Arrays.binarySearch` for nearly a decade. Always write `lo + (hi - lo) // 2`. In Python integers are arbitrary precision so it is cosmetic, but write it anyway: interviewers in Java/C++/Go shops watch for it, and it costs nothing.

### Built-in library functions

`bisect_left` / `bisect_right` (Python), `std::lower_bound` / `std::upper_bound` (C++), `Arrays.binarySearch` (Java, though it returns `-(insertion point) - 1` on miss — read the contract), and `sort.Search` (Go) are exactly these primitives. Most interviewers are happy for you to call them once you have demonstrated you can implement one from scratch — leading with "I'd use `bisect_left` in production, here's the hand-rolled version" is a strong opener. When the predicate is custom (not a plain value comparison), `sort.Search`-style "find first index where predicate is true" generalizes cleanly.

### Predicate framing (the generalization)

The deepest reframe: binary search finds the boundary in a monotonic boolean sequence `[false, false, ..., false, true, true, ..., true]`. `lower_bound(target)` is "first index where `nums[i] >= target` is true." Once you see the array as a predicate, you can binary-search things that are not literal arrays at all — which is the entire premise of the [answer-space chapter](/courses/dsa-daa/binary-search/binary-search-on-the-answer-space/).

## Where It Shows Up in Interviews

**Find First and Last Position of Element in Sorted Array (LC 34)** — the canonical boundary drill. Approach: return `[lower_bound(t), upper_bound(t) - 1]`, or `[-1, -1]` if `lower_bound(t)` is out of range or not equal to `t`. Two calls, no special-casing. O(log n).

**Search Insert Position (LC 35)** — literally `lower_bound(target)`. The "answer is where `lo` lands" model makes it trivial; the point is to recognize it *is* `lower_bound`, not to write fresh logic.

**First Bad Version (LC 278)** — boundary search wearing an API costume. `isBadVersion(v)` is a monotonic predicate (`false...false true...true`); you want `lower_bound` of "true." Same template, the comparison is a function call instead of an array index. Minimize calls to the API — that is what they are grading.

**Peak Index in a Mountain Array (LC 852) / Find Peak Element (LC 162)** — compare `mid` to `mid + 1` as the boundary condition. If `nums[mid] < nums[mid+1]` you are on the ascending slope, so the peak is at `mid + 1` or later (`lo = mid + 1`); otherwise `hi = mid`. It is `lower_bound` over the predicate "`nums[i]` starts the descent."

**Count occurrences in O(log n)** — `upper_bound(t) - lower_bound(t)`. A frequent follow-up to LC 34.

> **Pitfall:** A plain "is it present" binary search that returns as soon as `nums[mid] == target` gives you *an* occurrence, not the *first* one. With duplicates present, that is a wrong answer for first/last queries. Always route first/last through the bound primitives, which deliberately keep searching past a match.

## Trade-offs & Failure Modes

- **Condition/update mismatch → infinite loop or skipped answer.** `lo <= hi` demands `hi = mid - 1`; `lo < hi` demands `hi = mid`. Mixing `lo <= hi` with `hi = mid` hangs forever (when `lo == hi == mid`); mixing `lo < hi` with `hi = mid - 1` can skip the answer. This is the single highest-frequency binary search failure.
- **Duplicates and "found it" searches.** As above — an early-return-on-equality search returns an arbitrary index. Correct for "present?", wrong for "first/last."
- **Off-by-one on the not-found path.** `lower_bound` can return `n` (target larger than everything). Any subsequent `nums[lower_bound(t)]` access must bounds-check first — a classic crash on the "target not present" test case.
- **Rounding direction.** Flooring `mid` toward `lo` is what makes `hi = mid` safe. If you ever need to move `lo = mid` (some max-boundary formulations), you must round *up* (`mid = lo + (hi - lo + 1) // 2`) or you loop forever. Almost always you can avoid this by sticking to the `lower_bound` shape.
- **Unsorted input.** Binary search assumes sorted (or monotone-predicate) data. If you sort first, that O(n log n) dominates and may make a linear scan or hash set the better tool — say so.

## Interview Follow-up Questions

**"State your loop invariant — what is true about everything left of `lo`?"**
Everything in `[0, lo)` is `< target` and everything in `[hi, n)` is `>= target`. The loop shrinks the ambiguous middle; when `lo == hi` the ambiguity is gone and `lo` is the first index `>= target`. Reciting this is the fastest way to prove correctness without tracing examples.

**"Count occurrences of `target` in O(log n)."**
`upper_bound(target) - lower_bound(target)`. Each bound is O(log n); their difference is the length of the equal run. No linear scan needed.

**"Your `lo <= hi` loop hangs. Why?"**
Because it is paired with `hi = mid` (or `lo = mid`) instead of `hi = mid - 1`. With an inclusive interval, when `lo == hi == mid`, `hi = mid` leaves the interval unchanged and iterates forever. Fix: use `hi = mid - 1`, or switch to the half-open `lo < hi` / `hi = mid` template.

**"How do first- and last-occurrence differ by exactly one character?"**
`lower_bound` uses `nums[mid] < target` (equals go left, giving the first). `upper_bound` uses `nums[mid] <= target` (equals go right, so subtracting one gives the last). The equality handling is the entire difference.

**"Implement floor and ceiling of a value in a sorted array."**
Ceiling (smallest `>= x`) is `lower_bound(x)`. Floor (largest `<= x`) is `upper_bound(x) - 1`. Bounds-check both against `[0, n)` for the not-present cases.

**"When is a linear scan actually better?"**
When the array is unsorted (sorting first costs O(n log n) > O(n)), when `n` is tiny (cache effects and constant factors dominate), or when you need every match anyway. Binary search wins only on sorted or monotone-predicate data queried repeatedly.

**"Why `lo + (hi - lo) // 2` instead of `(lo + hi) // 2`?"**
To avoid integer overflow when `lo + hi` exceeds the type maximum — the real bug that lived in `java.util.Arrays.binarySearch` and `Collections.binarySearch` until 2006. Harmless in Python's bignums, but the correct habit in every other language.

## Resources

- [Neetcode — Binary Search](https://neetcode.io/courses/dsa-for-beginners/8) — clean walkthrough of the template and the LC 34 / LC 35 derivations, with the invariant made explicit.
- [CP-Algorithms — Binary search](https://cp-algorithms.com/num_methods/binary_search.html) — the predicate/monotone-boundary framing that generalizes to the answer-space chapter; rigorous and language-agnostic.
- [Python `bisect` documentation](https://docs.python.org/3/library/bisect.html) — the reference semantics for `bisect_left` / `bisect_right` (i.e. `lower_bound` / `upper_bound`); worth reading once so library calls match your hand-rolled version.
- [Google Research — "Nearly All Binary Searches and Mergesorts Are Broken"](https://research.google/blog/extra-extra-read-all-about-it-nearly-all-binary-searches-and-mergesorts-are-broken/) — the overflow-bug post-mortem; the story that makes the `lo + (hi - lo) / 2` habit stick.
- [LeetCode Explore — Binary Search Card](https://leetcode.com/explore/learn/card/binary-search/) — a structured problem ladder (exact → boundary → insertion) to drill the discipline until it is automatic.
- [Errichto — Binary Search (YouTube)](https://www.youtube.com/watch?v=GU7DpgHINWQ) — the "find the first true in a monotone predicate" mental model taught by a competitive-programming coach.
