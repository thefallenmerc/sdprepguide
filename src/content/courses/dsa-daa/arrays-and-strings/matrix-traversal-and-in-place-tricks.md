---
title: "Matrix Traversal & In-Place Tricks"
description: "Spiral and diagonal orders, transpose-and-reverse rotation, and O(1)-space state encoding: Rotate Image, Set Matrix Zeroes, Game of Life."
order: 7
status: stub
chapterType: concept
difficulty: intermediate
tags: [matrix, arrays, in-place, simulation]
---

## What & Why

- 2D array questions test careful index management more than algorithmic insight — boundary discipline is the skill
- In-place variants add the senior twist: encode extra state inside the existing cells

## How It Works

- Spiral Matrix: four shrinking boundaries and the exit conditions that prevent double-visiting
- Rotate Image: transpose then reverse rows (90° clockwise), and why layer-by-layer four-way swaps also work
- Set Matrix Zeroes: first row/column as marker storage instead of O(m + n) sets

## Variations & Alternatives

- Game of Life: two-bit cell encoding (old state + new state) for simultaneous update
- Diagonal Traverse's direction flip; Search a 2D Matrix II's staircase walk from a corner

## Where It Shows Up in Interviews

- Spiral Matrix as a pure carefulness screen — interviewers watch for boundary bugs, not cleverness
- Rotate Image with the "no extra memory" constraint stated up front

## Trade-offs & Failure Modes

- Single-row/column and non-square inputs — where spiral loops double-print
- Marker-encoding collisions: choosing sentinel values that can't appear in real data

## Interview Follow-up Questions

- "Rotate counterclockwise instead — what changes in your transpose approach?"
- "Why does using the first row and column as flags need two extra booleans?"

## Resources

- Animated spiral and rotation traversals
- In-place state-encoding write-ups for Game of Life
