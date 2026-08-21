---
title: "Line Sweep"
description: "Event-driven scanning generalized: The Skyline Problem, rectangle overlap counting, and sweeping with an active-set structure."
order: 4
status: complete
chapterType: concept
difficulty: advanced
tags: [line-sweep, events, skyline, intervals]
companies: [Google, Meta, Amazon, Microsoft, Bloomberg]
---

## What & Why

Line sweep is the grown-up version of the interval-event trick. Instead of reasoning about intervals as pairs, you break every object into **events** at coordinates, sort those events, and drag an imaginary line across the axis while maintaining an **active set** that answers one question: *what is alive right now?* Everything interesting happens the instant an object is born or dies, so you only ever stop at those coordinates.

The recognition trigger in an interview is: *"I have a pile of intervals, rectangles, or points, and I want a running answer — max overlap, total covered length, the outline — as I move along one axis."* The naive approach compares every pair (O(n²)) or samples every coordinate (huge or unbounded). A sweep touches each of the 2n endpoints once and pays only for the active-set update, collapsing the work to O(n log n).

Every sweep is two independent design decisions, and separating them is how you keep the code clean:

| Decision | Question | Typical answer |
|----------|----------|----------------|
| **Events** | What coordinates matter, and what does each one do? | `(x, +1)` start / `(x, -1)` end; or `(x, height)` |
| **Active set** | What structure answers "alive right now"? | integer counter, max-heap, ordered multiset, covered-length tree |

> **Interview tip:** Say the two halves out loud — "my events are start/end at each x, and my active set is a multiset of heights so I can read the max in O(log n)." It signals you've internalized the pattern rather than memorized one problem.

## How It Works

### The general template

```text
events = []
for each object:
    events.push( (start_pos, ENTER, payload) )
    events.push( (end_pos,   EXIT,  payload) )
sort events by (pos, tie_break)     # tie-breaks are where bugs live
active = empty structure
for e in events:
    apply e to active               # insert/remove payload
    record answer from active state # e.g. current max, current count
```

The entire craft is in two lines: the **tie-break** in the sort, and what "record answer" reads from the active set.

### Counter sweeps: the degenerate, most common case

When you only need *how many are overlapping*, the active set is a single integer. **Meeting Rooms II** (minimum rooms = max simultaneous meetings) is the archetype:

```text
events = []
for (s, e) in meetings:
    events.push((s, +1)); events.push((e, -1))
sort by (pos, delta)      # at equal pos, -1 (end) before +1 (start)
cur = best = 0
for (pos, delta) in events:
    cur += delta
    best = max(best, cur)
return best
```

The tie-break `end-before-start` encodes that a room freed at time `t` is reusable by a meeting starting at `t`. Flip it and you over-count. This is exactly the difference-array idea from [prefix-sums-and-difference-arrays](/courses/dsa-daa/arrays-and-strings/prefix-sums-and-difference-arrays/), just event-sorted instead of index-bucketed — which is what lets it handle sparse or huge coordinates.

### The Skyline Problem: the canonical hard sweep

Given buildings `(left, right, height)`, output the outline as key points where the max height changes. Events are `(x, height)`: an ENTER carries `+height`, an EXIT carries `-height`. The active set is a **multiset of live heights**; after each x we read its maximum.

```text
events = []
for (L, R, H) in buildings:
    events.push((L, -H))   # negative height marks a start (sorts first, tallest first)
    events.push((R, +H))   # positive height marks an end
sort events by (x, signed_height)
live = multiset({0})       # ground level
prev_max = 0
for (x, h) in events:
    if h < 0: live.add(-h)      # start: insert height
    else:     live.remove(h)    # end: remove height
    cur_max = live.max()
    if cur_max != prev_max:
        output (x, cur_max)
        prev_max = cur_max
```

The sign encoding pulls off all four tie-breaks at once. At equal `x`: starts (negative) sort before ends (positive) so a building beginning where another ends doesn't create a phantom dip; among starts, the more-negative (taller) one comes first so we never emit a short-lived low point; among ends, the smaller removal comes first. Complexity is O(n log n) with an ordered multiset; a lazy-deletion max-heap gives the same bound amortized.

```mermaid
flowchart LR
  A["Buildings (L,R,H)"] --> B["Emit events: (L,-H) start, (R,+H) end"]
  B --> C["Sort by (x, signed height)"]
  C --> D["Sweep: update live-height multiset"]
  D --> E{"max height changed?"}
  E -->|yes| F["Output key point (x, newMax)"]
  E -->|no| D
  F --> D
```

## Variations & Alternatives

**Rectangle Area II** (union area of axis-aligned rectangles) is the 2D escalation. Sweep along x; the active set tracks the **total covered length on the y-axis**. Between consecutive x-events, area added = covered-y-length × Δx. Because y-coordinates are real values, you first **coordinate-compress** them into indices, then maintain covered length with a count array (or a segment tree for larger inputs). Coordinate compression is the enabler that turns an unbounded plane into O(n) buckets.

**Number of Flowers in Full Bloom** admits two routes. The sweep merges bloom/wither events and person-queries into one sorted stream. The often-cleaner route is *two binary searches*: sort starts and ends separately, and for query `t` the answer is `(starts ≤ t) − (ends < t)`. When queries are given up front, sorting-plus-binary-search sidesteps the active set entirely.

**Plane sweep** generalizes to genuine geometry: closest pair of points sweeps x while keeping a y-ordered window of candidates within the current best distance, and segment-intersection sweeps a status structure of active segments. These are usually name-drops in a coding round — worth recognizing, rarely worth coding live.

> **Deep dive:** The sweep/active-set split maps cleanly onto data-structure choice. Need a running count? Integer. Need the extreme? Heap or ordered multiset. Need range-covered-length or range-max over compressed coordinates? A [segment tree](/courses/dsa-daa/trees-and-tries/segment-trees-and-fenwick-trees/). Pick the weakest structure that answers your "alive right now" query.

## Where It Shows Up in Interviews

- **The Skyline Problem** (LC 218): the canonical hard; signed-height events plus a max-multiset with the full tie-break minefield.
- **Meeting Rooms II** (LC 253): max concurrent intervals via a counter sweep; the end-before-start tie-break.
- **My Calendar III** (LC 732): running max booking count — a live difference-array/ordered-map sweep, the accessible cousin of Skyline.
- **Rectangle Area II** (LC 850): union area via x-sweep + covered-y-length with coordinate compression.
- **Number of Flowers in Full Bloom** (LC 2251): sweep vs two sorted-array binary searches for batched queries.
- **Employee Free Time** (LC 759): flatten all intervals into events, sweep to find gaps where the active count drops to zero.
- **Car Pooling** (LC 1094): difference-array sweep over pickup/dropoff to check a capacity ceiling.
- **Describe the Painting** (LC 1943): color-sum sweep with an ordered map keyed on coordinate.

This pattern is the event-driven sibling of [intervals](/courses/dsa-daa/arrays-and-strings/intervals/) — merge/insert are just simple sweeps — and when a fixed window replaces a growing active set you are back in [sliding-window](/courses/dsa-daa/arrays-and-strings/sliding-window/) territory.

## Trade-offs & Failure Modes

- **Tie-breaking is the whole difficulty of Skyline.** Starts before ends at equal x; taller starts first; and the sign-encoding trick collapses all cases — get one wrong and you emit phantom key points or duplicate heights.
- **Lazy heap deletion drift.** A max-heap can't remove an arbitrary interior height, so you either use an ordered multiset or a heap with a "to-delete" tally, popping stale tops before reading the max. Forgetting the staleness check reports heights of already-dead buildings.
- **Emitting redundant points.** Always compare `cur_max` against `prev_max` before outputting; consecutive buildings of equal height must produce one flat segment, not many.
- **Coordinate compression off-by-ones.** In Rectangle Area II, covered length is computed *between* compressed coordinates — index the gaps, not the points, or you shift every strip by one.
- **Wrong tool when coordinates are small and dense.** If positions are bounded small integers, a plain difference array over the index range is simpler and faster than sorting events; don't reach for a heap you don't need.

## Interview Follow-up Questions

**"At equal x, why must a start event process before an end event — and is that always true?"**
For Skyline and Meeting Rooms it must, because a building/meeting starting exactly where another ends should share that boundary without a gap. But it's problem-defined: if intervals were half-open the other way, you'd flip it. State your interval convention (closed vs half-open) first, then derive the tie-break from it.

**"Buildings stream in unsorted — what breaks, and what would you buffer?"**
The sweep's correctness depends on monotonic x, so you can't emit key points online. You'd buffer all events and sort, making it O(n log n) offline. If truly streaming and unbounded, you'd need an ordered structure keyed on x and only finalize points to the left of the earliest possible future event.

**"Skyline with a lazy-deletion heap — how do you avoid reading a dead height?"**
Push `(height, endX)` and keep a hash tally of heights pending deletion. Before reading the max, pop tops whose deletion is pending (decrement the tally). The max you finally read is guaranteed live. Amortized O(log n) per event since each height is pushed and popped once.

**"Rectangle Area II — why coordinate compression, and what's the complexity?"**
The plane is continuous, so you can't index raw coordinates. Compress the O(n) distinct y-values to indices, maintain covered length with a count array or segment tree, and multiply by Δx between x-events. That's O(n²) with a count array or O(n log n) with a segment tree.

**"When is a difference array strictly better than a sorted-event sweep?"**
When coordinates are small bounded integers. Bucketing `+1/−1` at indices and taking a prefix sum is O(range) with no sort and no active-set structure — Car Pooling over `0..1000` is the poster child.

**"How does a sweep find max overlap versus total covered length?"**
Max overlap reads the running counter's peak (a scalar active set). Covered length must ignore multiplicity — it's the measure of the union, so the active set tracks *which coordinates are covered at least once*, not how many times. Different questions, different active-set semantics over the same event stream.

## Resources

- [LC 218 Skyline editorial](https://leetcode.com/problems/the-skyline-problem/editorial/) — enumerates the tie-break cases and contrasts the heap vs multiset active sets explicitly.
- [CP-Algorithms — Sweep line](https://cp-algorithms.com/geometry/intersecting_segments.html) — the plane-sweep status-structure idea for segment intersection, the geometric generalization.
- [CP-Algorithms — Length of union of segments](https://cp-algorithms.com/geometry/length-of-segments-union.html) — the covered-length sweep behind Rectangle Area II, coordinate compression included.
- [LC 253 Meeting Rooms II editorial](https://leetcode.com/problems/meeting-rooms-ii/editorial/) — the counter sweep and the min-heap variant side by side.
- [USACO Guide — Sweep Line](https://usaco.guide/plat/sweep-line) — competitive-programming framing with rectangle-union and closest-pair applications.
- [Errichto — Sweep line & events (YouTube)](https://www.youtube.com/watch?v=RfsvExw6NLE) — clear animation of events, tie-breaks, and the active set as a running structure.
