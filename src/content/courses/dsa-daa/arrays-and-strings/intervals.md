---
title: "Intervals (Merge, Sweep, Meeting Rooms)"
description: "Sort-and-merge, sweep line with event counting, and the Meeting Rooms family — the interval toolkit for scheduling questions."
order: 5
status: stub
chapterType: concept
difficulty: intermediate
tags: [intervals, sorting, sweep-line, scheduling]
---

## What & Why

- Interval problems reduce to sorting plus a linear pass with the right invariant — recognizing which invariant is the whole game
- Calendars, bookings, and resource allocation make this the most "real-world" array pattern

## How It Works

- Merge Intervals: sort by start, extend or emit — and the overlap condition stated precisely
- Sweep line: convert intervals to +1/-1 events, sort, running count = concurrent load (Meeting Rooms II)
- Insert Interval without re-sorting: three-phase scan

## Variations & Alternatives

- Min-heap on end times as the alternative Meeting Rooms II solution
- Erasing to de-overlap = interval scheduling greedy (Non-overlapping Intervals, Minimum Number of Arrows to Burst Balloons)
- My Calendar I-III: from pairwise checks to a booking-count map

## Where It Shows Up in Interviews

- Meeting Rooms I/II as the canonical screen question at many companies
- Employee Free Time and merging k sorted interval lists

## Trade-offs & Failure Modes

- Touching endpoints: does [1,2] overlap [2,3]? — clarify closed vs half-open before coding
- Event-sort tie-breaking: processing ends before starts (or not) flips answers

## Interview Follow-up Questions

- "Intervals arrive as a stream — how does your approach change?" (interval trees / sorted map)
- "Return the actual room assignments, not just the count"

## Resources

- Sweep-line pattern guides with the events-and-counter template
- Editorial comparisons of heap vs sweep for Meeting Rooms II
