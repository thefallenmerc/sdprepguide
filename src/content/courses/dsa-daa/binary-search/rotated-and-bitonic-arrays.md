---
title: "Rotated & Bitonic Arrays"
description: "Search in Rotated Sorted Array, minimum-in-rotation, duplicates ruining guarantees, and peak finding in bitonic (mountain) arrays."
order: 3
status: complete
chapterType: concept
difficulty: intermediate
tags: [binary-search, rotated-array, bitonic, mountain-array, duplicates]
companies: [Amazon, Microsoft, Meta, Google, Bloomberg]
---

## What & Why

A sorted array that has been rotated — `[4,5,6,7,0,1,2]` from `[0,1,2,4,5,6,7]` — looks like it should defeat binary search: there is no single global order to bisect against. The insight that rescues it is local, not global: **around any midpoint, at least one of the two halves is still perfectly sorted.** In `[4,5,6,7,0,1,2]` with `mid` at index 3 (`7`), the left half `[4,5,6,7]` is sorted; in a different rotation the right half would be. Identify the sorted half, decide with a simple range check whether the target lives inside it, and recurse into the correct side. The array's order is broken, but the *decidability* per step survives — which is all binary search needs.

This family — rotated search, minimum-in-rotation, peak/bitonic search — is a favorite at senior loops precisely because it separates people who *memorized* `lower_bound` from people who understand that binary search is really "maintain a decidable invariant and halve." Each variant is the same skeleton with a different comparison anchoring the decision. Get the anchor right and justify it, and you are done; wave your hands and you will trip over the rotation pivot or the duplicates edge case that these problems are *designed* to expose.

> **Interview tip:** For any rotated-array problem, open with the load-bearing sentence: "One half around `mid` is always sorted; I'll find that half, check whether the target falls inside its known range, and recurse accordingly." It frames the whole solution and pre-empts the "how do you handle the pivot?" follow-up.

## How It Works

### Search in Rotated Sorted Array (LC 33)

Distinct values, one rotation, find `target`'s index or `-1`. The decision each step:

```text
search(nums, target):
    lo, hi = 0, len(nums) - 1
    while lo <= hi:
        mid = lo + (hi - lo) // 2
        if nums[mid] == target:
            return mid
        if nums[lo] <= nums[mid]:              # LEFT half [lo..mid] is sorted
            if nums[lo] <= target < nums[mid]:
                hi = mid - 1                   # target is in the sorted left
            else:
                lo = mid + 1                   # target must be in the right
        else:                                  # RIGHT half [mid..hi] is sorted
            if nums[mid] < target <= nums[hi]:
                lo = mid + 1                   # target is in the sorted right
            else:
                hi = mid - 1                   # target must be in the left
    return -1
```

The key comparison is `nums[lo] <= nums[mid]`: if the leftmost element is `<=` the middle, the left segment never wrapped past the pivot, so it is sorted and its range is exactly `[nums[lo], nums[mid]]`. Now a plain range check decides whether `target` is inside the *sorted* half (bisect normally) or must be in the messy half (recurse there, where the pivot lives). Only ever range-check against the half you *know* is sorted — checking the unsorted half is where people introduce bugs. O(log n).

```mermaid
flowchart TD
  A["mid computed"] --> B{"nums[lo] <= nums[mid]?"}
  B -->|"yes: left half sorted"| C{"nums[lo] <= target < nums[mid]?"}
  C -->|"yes"| D["hi = mid - 1 (go left)"]
  C -->|"no"| E["lo = mid + 1 (go right)"]
  B -->|"no: right half sorted"| F{"nums[mid] < target <= nums[hi]?"}
  F -->|"yes"| G["lo = mid + 1 (go right)"]
  F -->|"no"| H["hi = mid - 1 (go left)"]
```

### Find Minimum in Rotated Sorted Array (LC 153)

Here the anchor changes — and *why* it changes is the interview question. You compare `nums[mid]` to `nums[hi]`, **not** `nums[lo]`:

```text
find_min(nums):
    lo, hi = 0, len(nums) - 1
    while lo < hi:                             # half-open: converge to the min
        mid = lo + (hi - lo) // 2
        if nums[mid] > nums[hi]:
            lo = mid + 1                       # min is strictly right of mid
        else:                                  # nums[mid] <= nums[hi]
            hi = mid                           # min is at mid or left of it
    return nums[lo]
```

**Why `nums[hi]` and not `nums[lo]`?** The invariant you want is "the minimum is always within `[lo, hi]`." Comparing to `nums[hi]` gives a clean two-way decision: if `nums[mid] > nums[hi]`, the rotation pivot (the minimum) must lie *after* `mid`, because a sorted run cannot have a middle bigger than its end — so `lo = mid + 1`. Otherwise `mid` could be the minimum or the min is to its left, so `hi = mid` (keep `mid`, it is a candidate). Comparing to `nums[lo]` instead is *ambiguous*: in a non-rotated array `nums[mid] >= nums[lo]` always holds, giving you no information about which side the minimum is on. The asymmetry is not arbitrary — `nums[hi]` is the anchor that stays informative under rotation.

### Find Peak Element / Bitonic (Mountain) Arrays (LC 162, LC 852)

A bitonic array strictly ascends then strictly descends. To find the peak, follow the ascending slope by comparing `mid` to `mid + 1`:

```text
find_peak(nums):
    lo, hi = 0, len(nums) - 1
    while lo < hi:
        mid = lo + (hi - lo) // 2
        if nums[mid] < nums[mid + 1]:
            lo = mid + 1                       # ascending here → peak is right
        else:
            hi = mid                           # descending (or peak) → peak is here/left
    return lo                                  # lo == hi == peak index
```

This is `lower_bound` over the predicate "`nums[i]` begins the descent." If `nums[mid] < nums[mid+1]` you are climbing, so the peak is strictly right; otherwise you are at or past the peak, so keep the left side. Because `mid` floors toward `lo`, `mid + 1 <= hi` always, so the access is safe. Works for LC 162 (peak vs neighbors, any peak) and LC 852 (guaranteed single mountain peak) with identical code. O(log n).

## Variations & Alternatives

- **Search in Rotated Sorted Array II (LC 81) — duplicates.** When `nums[lo] == nums[mid] == nums[hi]`, you genuinely cannot tell which half is sorted (e.g. `[1,1,1,0,1,1]`). The fix is to shrink the ambiguity one step at a time: `lo += 1; hi -= 1` and retry. This degrades the worst case to **O(n)** — provably, and by design.
- **Find in Mountain Array (LC 1095).** Three composed binary searches: (1) find the peak, (2) binary-search the strictly ascending left side normally, (3) if not found, binary-search the strictly descending right side (reverse the comparison). Each is O(log n), so the whole thing stays O(log n), typically with a limited-access `MountainArray.get()` API you must call sparingly.
- **Single Element in a Sorted Array (LC 540).** A cousin trick: every element appears twice except one. Use **parity** — before the unique element, the first of each pair sits at an even index; after it, that alignment shifts by one. Binary-search on `mid` paired to `mid ^ 1` (its partner index) to decide which half holds the singleton. O(log n), no rotation involved but the same "decidable predicate" spirit.
- **Rotation count / pivot index.** The index of the minimum *is* the number of rotations, so LC 153's answer doubles as "how many times was it rotated." Occasionally asked directly.

> **Pitfall:** Do not mix `nums[lo]` and `nums[hi]` anchors within one function because you half-remember two solutions. Rotated *search* (LC 33) anchors decisions on `nums[lo] <= nums[mid]` to find the sorted half; rotated *minimum* (LC 153) anchors on `nums[mid]` vs `nums[hi]`. Each is correct for its problem; blending them produces subtle wrong answers on specific rotations.

## Where It Shows Up in Interviews

**Search in Rotated Sorted Array (LC 33)** is a perennial top-frequency medium at Amazon, Microsoft, Meta, and Google — one of the most-asked binary search problems in circulation. The standard progression: solve it with distinct values first, then the interviewer asks the follow-up chain.

**The follow-up chain that reveals depth:**
1. Solve LC 33 with no duplicates — expected to be crisp and O(log n).
2. "What changes with duplicates?" → LC 81, and the honest admission that the worst case becomes O(n).
3. "Prove the O(n) worst case." → construct the adversarial input (below).
4. "Find the minimum instead." → LC 153, and defend the `nums[hi]` anchor.

**Find Minimum in Rotated Sorted Array (LC 153)** and **Find Peak Element (LC 162)** frequently appear standalone. The peak problem is popular because many candidates default to a linear scan; producing the O(log n) "follow the slope" solution is a clear signal.

Interviewers are watching for: a stated invariant, a *justified* choice of anchor (not a memorized incantation), correct boundary handling on the `mid + 1` access, and awareness of the duplicates degradation.

## Trade-offs & Failure Modes

- **Inconsistent anchoring.** Using `nums[lo]` where the problem wants `nums[hi]` (or vice versa) breaks on specific rotations, often passing simple tests and failing edge cases. Pick the anchor deliberately and be able to say *why* it stays informative under rotation.
- **Assuming O(log n) survives duplicates.** It provably does not. When `nums[lo] == nums[mid] == nums[hi]`, no comparison distinguishes the halves, forcing a linear shrink. Claiming O(log n) for LC 81 is a correctness-of-reasoning red flag interviewers pounce on.
- **`mid + 1` out of bounds.** In the peak search, `mid` must floor toward `lo` so that `mid + 1 <= hi`. Rounding up, or using `lo <= hi` with `hi = mid`, can index past the end. Keep the half-open `lo < hi` / `hi = mid` template.
- **Equality handling in the range check.** In LC 33, whether the boundary uses `<` vs `<=` (`nums[lo] <= target < nums[mid]`) matters at the endpoints. Off-by-one here returns `-1` for a present target sitting exactly on a boundary.
- **Empty or single-element arrays.** Trivial but frequently forgotten; a single element with `lo == hi` should return immediately in the half-open templates.

## Interview Follow-up Questions

**"Why compare against `nums[hi]` rather than `nums[lo]` when finding the minimum?"**
Because `nums[hi]` yields an unambiguous decision. If `nums[mid] > nums[hi]`, a sorted run can't have its middle exceed its end, so the pivot (minimum) must be right of `mid`. Comparing to `nums[lo]` is uninformative: in a non-rotated stretch `nums[mid] >= nums[lo]` always holds, telling you nothing about where the minimum sits.

**"Why do duplicates break the O(log n) guarantee? Show the adversarial input."**
Take `[1,1,1,1,1,0,1,1,1,1]`. At `mid`, `nums[lo] == nums[mid] == nums[hi] == 1`, so you cannot tell which half is sorted and can only do `lo += 1; hi -= 1`. An adversary fills the array with one repeated value hiding a single different element, forcing you to peel off one element per step — Θ(n) in the worst case. The information-theoretic reason: equal endpoints carry no bit that separates the halves.

**"In rotated search, how do you know which half is sorted?"**
Compare `nums[lo]` to `nums[mid]`. If `nums[lo] <= nums[mid]`, the left segment didn't wrap the pivot, so it's sorted with range `[nums[lo], nums[mid]]`; otherwise the right segment `[nums[mid], nums[hi]]` is the sorted one. You then range-check the target only against the half you *know* is sorted.

**"Find a target in a mountain array with O(log n) calls to a restricted `get()` API."**
Three phases: binary-search for the peak (compare `mid` to `mid+1`), then binary-search the ascending left half normally, and if absent, binary-search the descending right half with the comparison reversed. Cache or minimize `get()` calls since the API access is the graded cost.

**"Solve Single Element in a Sorted Array in O(log n)."**
Exploit index parity. Before the unique element, each pair's first copy is at an even index; after it, the alignment flips. Compare `nums[mid]` with its partner `nums[mid ^ 1]`: if equal, the singleton is to the right (`lo = mid + 1`), else to the left (`hi = mid`). Converge to the odd one out.

**"Can you find the peak if the array isn't strictly bitonic (plateaus allowed)?"**
Plateaus (equal neighbors) break the strict `<`/`>` decision the same way duplicates break rotated search — you lose the informative comparison and degrade toward O(n). With strict inequalities guaranteed (as LC 162/852 promise), O(log n) holds.

## Resources

- [LeetCode 33 Editorial — Search in Rotated Sorted Array](https://leetcode.com/problems/search-in-rotated-sorted-array/editorial/) — the canonical case analysis for identifying the sorted half, with diagrams for each rotation case.
- [LeetCode 153 Editorial — Find Minimum in Rotated Sorted Array](https://leetcode.com/problems/find-minimum-in-rotated-sorted-array/editorial/) — the clearest justification of the `nums[hi]` anchor and the converge-to-minimum invariant.
- [Neetcode — Find Minimum in Rotated Sorted Array (video)](https://neetcode.io/problems/find-minimum-in-rotated-sorted-array) — visual walkthrough of the pivot logic that makes the anchor choice click.
- [LeetCode 81 Editorial — Search in Rotated Sorted Array II](https://leetcode.com/problems/search-in-rotated-sorted-array-ii/editorial/) — the duplicates variant with the O(n) worst-case argument and the `lo++/hi--` shrink.
- [CP-Algorithms — Binary search](https://cp-algorithms.com/num_methods/binary_search.html) — grounds all of these in the monotone-predicate view, so the peak-finding "follow the slope" search reads as `lower_bound` on a predicate.
- [Tech Interview Handbook — Binary Search patterns](https://www.techinterviewhandbook.org/algorithms/binary-search/) — concise pattern catalog placing rotated/bitonic search alongside the boundary and answer-space variants.
