---
title: "Intervals (Merge, Sweep, Meeting Rooms)"
description: "Sort-and-merge, sweep line with event counting, and the Meeting Rooms family — the interval toolkit for scheduling questions."
order: 5
status: complete
chapterType: concept
difficulty: intermediate
tags: [intervals, sorting, sweep-line, scheduling]
companies: [Google, Meta, Amazon, Microsoft, Bloomberg, Uber]
---

## What & Why

Interval problems are the most "real-world" array pattern: calendars, bookings, reservations, CPU scheduling, and genome ranges all reduce to a list of `[start, end]` pairs. The recognition trigger is simple — *the input is a set of ranges and the question asks about overlap, coverage, or concurrency.* Almost every one of these collapses to **sort once, then sweep left-to-right holding one invariant.** Choosing that invariant is the entire game; the code around it is short.

The naive approach compares every interval against every other — O(n²) — and still gets overlap logic subtly wrong. Sorting by start (or by endpoint events) makes overlap a local, O(1) test between adjacent items, so the whole problem drops to O(n log n) dominated by the sort.

| Task | Sort key | Invariant carried across the pass |
|------|----------|-----------------------------------|
| **Merge** overlapping | by start | current merged block `[curStart, curEnd]` |
| **Max concurrency** (Meeting Rooms II) | endpoints as events | running count of open intervals |
| **Insert** into sorted list | already sorted | three phases: before / overlapping / after |
| **De-overlap** (max non-overlapping) | by end | end of last kept interval |

> **Interview tip:** Before writing a line, ask "are intervals closed `[a,b]` or half-open `[a,b)`?" It decides whether `[1,2]` and `[2,3]` overlap, and it changes both your merge condition and your event tie-breaking. Stating this out loud reads as senior.

## How It Works

### Merge Intervals

Sort by start. Walk the list holding one "current" block; for each next interval, either it overlaps (extend the end) or it doesn't (emit the current block and start a new one).

```text
sort(intervals by start)
cur = intervals[0]
result = []
for iv in intervals[1:]:
    if iv.start <= cur.end:          # overlap (closed intervals)
        cur.end = max(cur.end, iv.end)   # NOT just iv.end — nesting!
    else:
        result.append(cur)
        cur = iv
result.append(cur)                   # don't forget the last block
return result
```

Two bugs cost most candidates points: using `iv.end` instead of `max(cur.end, iv.end)` (a fully nested interval like `[1,10]` then `[2,3]` would wrongly shrink the block), and forgetting the final `append` after the loop. Complexity is O(n log n) time, O(n) output (O(1) if merging in place).

### Sweep line: Meeting Rooms II

"What is the maximum number of intervals overlapping at any instant?" Don't think in intervals — think in **events**. Each interval contributes a `+1` at its start and a `-1` at its end. Sort all events by time; a running counter's peak is the answer (minimum rooms needed).

```text
events = []
for [s, e] in intervals:
    events.append((s, +1))
    events.append((e, -1))
sort(events by time; on tie, -1 before +1)   # a meeting ending frees the room
cur = 0; peak = 0
for (t, delta) in events:
    cur += delta
    peak = max(peak, cur)
return peak
```

The tie-break is the whole subtlety. With closed-vs-half-open semantics where a meeting ending at time `t` frees the room for one starting at `t`, process the `-1` before the `+1`. If touching meetings *do* conflict, process `+1` first. Getting this backwards flips answers on adjacent intervals.

```mermaid
flowchart LR
  A["Split each interval<br/>into +1 start, -1 end"] --> B["Sort events by time<br/>(tie: end before start)"]
  B --> C["Sweep left to right<br/>cur += delta"]
  C --> D["peak = max(peak, cur)"]
  D --> E["peak = max concurrency"]
```

### Insert Interval without re-sorting

Given an already-sorted, non-overlapping list and one new interval, a three-phase linear scan beats re-sorting: copy all intervals ending before the new one starts, merge every interval that overlaps the new one into it, then copy the rest. O(n), no sort.

## Variations & Alternatives

**Min-heap on end times** is the other Meeting Rooms II solution. Sort intervals by start; keep a min-heap of end times of currently-open meetings. For each meeting, pop every end `<= start` (those rooms freed), then push the current end. Heap size peaks at the room count. Same O(n log n), but it naturally extends to *returning which room* each meeting uses — pair each heap entry with a room id. This is the [k-way-merge](/courses/dsa-daa/heaps-and-greedy/k-way-merge/) mindset applied to time.

**Interval scheduling greedy** flips the sort key to *end time*. To keep the maximum number of non-overlapping intervals (or equivalently erase the fewest — **Non-overlapping Intervals**, LC 435), greedily keep the interval that finishes earliest, then skip everything overlapping it. **Minimum Number of Arrows to Burst Balloons** (LC 452) is the same greedy: sort by end, shoot an arrow at each newly-required end. The exchange-argument proof of why earliest-finish is optimal lives in [greedy-correctness](/courses/dsa-daa/analysis-and-design/greedy-correctness-and-exchange-arguments/).

**My Calendar I/II/III** escalates from pairwise checks (I: reject if the new booking overlaps any existing — a sorted map / balanced BST lookup) to booking-count sweeps (III: a `+1/-1` difference map keyed by time, querying the running max). This connects directly to [prefix-sums-and-difference-arrays](/courses/dsa-daa/arrays-and-strings/prefix-sums-and-difference-arrays/), where a difference array *is* a sweep.

> **Deep dive:** The general sweep-line technique — sort geometric events, process in order, maintain an active set — powers far more than intervals: rectangle union area, skyline, and segment intersection. See [line-sweep](/courses/dsa-daa/advanced-topics/line-sweep/) for the 2D generalizations.

## Where It Shows Up in Interviews

- **Merge Intervals** (LC 56): the base case; sort by start, extend-or-emit.
- **Insert Interval** (LC 57): the three-phase scan on a pre-sorted list; O(n) without re-sorting is the expected answer.
- **Meeting Rooms** (LC 252): can *anyone* attend all meetings? Sort by start, check any adjacent overlap — a one-pass warm-up.
- **Meeting Rooms II** (LC 253): max concurrency via sweep or min-heap; the canonical phone-screen at Google/Amazon.
- **Non-overlapping Intervals** (LC 435): erase fewest to de-overlap — earliest-end greedy.
- **Minimum Number of Arrows to Burst Balloons** (LC 452): same greedy, phrased as covering points.
- **Employee Free Time** (LC 759): merge k sorted interval lists, then report the gaps between merged blocks — a [k-way-merge](/courses/dsa-daa/heaps-and-greedy/k-way-merge/) plus complement.
- **My Calendar III** (LC 732): booking-count difference map, running max.
- **Interval List Intersections** (LC 986): two-pointer merge of two sorted lists, emitting `[max(starts), min(ends)]` when it's non-empty.

## Trade-offs & Failure Modes

- **Closed vs half-open confusion.** `[1,2]` and `[2,3]`: overlapping or adjacent? This single question changes your `<=` to `<` in the merge test and flips the sweep tie-break. Always clarify first.
- **Event-sort tie-breaking.** When a start and an end share a timestamp, whether you process the end or the start first determines whether touching meetings share a room. Encode the ordering explicitly in the sort key, not implicitly.
- **Forgetting the final emit.** The last merged block (or last active run) is produced *after* the loop, not inside it — a classic dropped-last-element bug.
- **Nested intervals in merge.** Extending with `iv.end` instead of `max(cur.end, iv.end)` breaks when a later interval is fully contained in the current block.
- **Wrong sort key for the wrong goal.** Merge/concurrency sort by start; max-non-overlapping greedy sorts by *end*. Using start-sort for the greedy silently produces suboptimal answers that pass small tests.

## Interview Follow-up Questions

**"Intervals arrive as a stream — how does your approach change?"**
You can no longer sort the whole input. Maintain a balanced BST / sorted map keyed by start (an interval tree), so each insert does an O(log n) neighbor lookup to test and merge overlaps. That's exactly the My Calendar I structure.

**"Return the actual room assignments, not just the count."**
Use the min-heap solution but store `(end_time, room_id)`. When you pop a freed room, reuse its id for the incoming meeting; if the heap is empty, allocate a new id. The peak id count equals the room count.

**"How do you find total covered length of a set of intervals?"**
Merge them first, then sum `end - start` over the merged blocks. Overlaps must be collapsed or you double-count; the merge pass does exactly that in O(n log n).

**"Why does sorting by end time (not start) give the optimal non-overlapping set?"**
Exchange argument: among all optimal solutions, one that includes the earliest-finishing interval exists — swapping in the earliest-finish interval never reduces the count because it leaves the most room for the rest. Greedily taking earliest-finish is therefore optimal.

**"Meeting Rooms II with millions of intervals but a small time range — cheaper option?"**
If timestamps are bounded small integers, skip sorting: build a difference array over the time axis (`+1` at start, `-1` at end), prefix-sum it, and take the max. That's O(n + T) instead of O(n log n).

**"Two people's busy schedules are each already sorted — find common free time."**
Two-pointer merge like Interval List Intersections, but track the complement: advance the pointer with the smaller end, and any gap where neither is busy is common free time.

**"Can you merge intervals in O(1) extra space?"**
Sort in place, then merge in place with a write pointer: keep a `last` index of the current block within the same array and overwrite forward — the read/write compaction from [two-pointers](/courses/dsa-daa/arrays-and-strings/two-pointers/). The sort dominates at O(n log n); the merge itself allocates nothing.

## Resources

- [Merge Intervals editorial](https://leetcode.com/problems/merge-intervals/editorial/) — the canonical sort-and-extend template with the nesting pitfall called out.
- [Meeting Rooms II editorial](https://leetcode.com/problems/meeting-rooms-ii/editorial/) — compares the sweep-line and min-heap solutions head to head.
- [CP-Algorithms — Sweep line / events](https://cp-algorithms.com/geometry/intersecting_segments.html) — the general events-and-active-set framing beyond calendars.
- [USACO Guide — Sweep Line](https://usaco.guide/plat/sweep-line) — competitive-programming treatment with the +1/-1 counting idiom and 2D extensions.
- [NeetCode — Meeting Rooms II](https://www.youtube.com/watch?v=FdzJmTCVyJU) — animates both approaches and the tie-break subtlety.
- [Interval Scheduling (Wikipedia)](https://en.wikipedia.org/wiki/Interval_scheduling) — the earliest-finish greedy with its optimality proof.
