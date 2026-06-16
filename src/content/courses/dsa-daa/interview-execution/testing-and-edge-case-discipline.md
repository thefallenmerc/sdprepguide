---
title: "Testing & Edge-Case Discipline"
description: "The unprompted verification pass: dry-run tracing, an edge-case checklist by input type, and fixing bugs found live without spiraling."
order: 3
status: stub
chapterType: concept
difficulty: intermediate
tags: [testing, edge-cases, verification]
---

## What & Why

- Declaring "done" without verifying is the most common senior-level ding — the trace is expected, not optional
- Finding your own bug during a narrated dry run scores higher than never having written it

## How It Works

- The dry-run method: pick a small non-trivial input, trace variable states line by line in writing, compare against the hand-computed answer
- The edge-case checklist by type: empty/single-element arrays, duplicates, negatives and overflow, k > n, disconnected graphs, skewed trees, empty strings
- Bug-fix protocol: localize with the trace, state the hypothesis, fix once — no shotgun edits

## Variations & Alternatives

- Choosing trace inputs that exercise branches (a duplicate, a boundary hit) over convenient happy paths
- Assertion-style reasoning when time is short: state the invariant at each loop instead of full tracing
- Property-based thinking as a talking point: "for any sorted input, output length equals input length"

## Where It Shows Up in Interviews

- The closing minutes of every coding round — rushed candidates skip it and lose the verification signal
- Debugging-focused rounds where the bug is planted and the process is the entire evaluation

## Trade-offs & Failure Modes

- Tracing with a too-big example: five elements beats twelve — you'll abandon a long trace midway
- Fixing symptoms at the failing line while the cause lives upstream in state initialization

## Interview Follow-up Questions

- "What inputs would you test before shipping this?"
- "Your trace shows the wrong value at iteration 3 — what's your next step?"

## Resources

- Edge-case checklists organized by data structure
- Annotated debugging sessions showing hypothesis-driven fixes
