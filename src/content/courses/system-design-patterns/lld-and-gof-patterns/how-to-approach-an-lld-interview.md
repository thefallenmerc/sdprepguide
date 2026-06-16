---
title: "How to Approach an LLD Interview"
description: "A repeatable 45-minute framework: requirements → entities → interfaces → patterns → working code."
order: 1
status: stub
chapterType: concept
difficulty: beginner
tags: [lld, machine-coding, interview-strategy, ood]
companies: [Flipkart, Uber, Swiggy, Atlassian]
---

## What & Why

- LLD/machine-coding rounds test whether you can turn fuzzy requirements into clean, extensible classes — not algorithms.
- What graders actually score: working core flow, separation of concerns, extensibility hooks, naming.

## How It Works

- The 45-min budget: 5 min requirements + use cases, 10 min entities/relationships, 5 min interface sketch, 20 min code, 5 min walkthrough.
- Noun-verb extraction for entities; drive design from use cases, not from pattern names.
- When to mention patterns: apply silently, name them only when asked or when justifying a choice.

## Variations & Alternatives

- Discussion-only LLD (class diagram on whiteboard) vs machine coding (compiling code required) vs pair-extension rounds.
- Company flavors: Flipkart/Swiggy machine coding vs FAANG object-design discussions.

## Where It Shows Up in Interviews

- Standalone LLD round in most Indian product companies; folded into coding rounds elsewhere.
- Follow-up pattern: "now add feature X" — the design's extensibility gets tested live.

## Trade-offs & Failure Modes

- Over-engineering (7 interfaces before one working flow) fails as hard as god-classes.
- Common rejections: no working demo path, hardcoded logic where a strategy was obvious, ignoring stated constraints.

## Interview Follow-up Questions

- 5-8 pushes: how you'd add persistence, making it thread-safe, testing strategy, handling a new requirement that breaks an assumption.

## Resources

- "Head First Design Patterns" intro chapters, Grokking the Object Oriented Design Interview, awesome-low-level-design GitHub repo, machine-coding round guides (workat.tech).
