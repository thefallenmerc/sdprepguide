---
title: "Line Sweep"
description: "Event-driven scanning generalized: The Skyline Problem, rectangle overlap counting, and sweeping with an active-set structure."
order: 4
status: stub
chapterType: concept
difficulty: advanced
tags: [line-sweep, events, skyline, intervals]
---

## What & Why

- Line sweep upgrades the interval event trick: sort events, sweep a line across, maintain an active set answering "what's alive right now"
- The design has two halves: what the events are, and what structure the active set needs (counter, heap, ordered map)

## How It Works

- The general template: convert geometry/intervals to (position, type, payload) events, sort with careful tie-breaks, process
- The Skyline Problem: start/end events + a max-height multiset (or lazy-deletion heap); output when the max changes
- Counter-based sweeps as the degenerate case: Meeting Rooms II, Population Year — connecting back to the intervals chapter

## Variations & Alternatives

- Rectangle Area II: sweep one axis, maintain covered length on the other — coordinate compression as the enabler
- Number of Flowers in Full Bloom: sweep vs two-binary-searches on sorted starts/ends
- 2D sweeps and the plane-sweep family (closest pair) as name-drops

## Where It Shows Up in Interviews

- The Skyline Problem is the canonical hard; My Calendar III's booking-count map is the accessible version
- Employee Free Time and merged-busy-time questions in design-flavored phrasing

## Trade-offs & Failure Modes

- Tie-breaking rules (starts before ends at equal x, taller first at equal position) — Skyline's entire difficulty concentrates here
- Heap deletion: lazy removal with validity checks vs an ordered multiset — code complexity trade

## Interview Follow-up Questions

- "At equal x, why must a start event process before an end event — and is that always true?"
- "Buildings stream in unsorted — what breaks, and what would you buffer?"

## Resources

- Skyline editorials enumerating the tie-break cases explicitly
- Coordinate compression + sweep write-ups for union-of-rectangles problems
