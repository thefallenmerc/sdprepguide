---
title: "LLD: Live Scoreboard (Cricbuzz-style)"
description: "Ball-by-ball cricket scoring: event-driven score updates, observers for display, and stats derivation."
order: 19
status: stub
chapterType: problem
difficulty: intermediate
tags: [lld, observer-pattern, event-driven, sports]
companies: [Cricbuzz, Dream11, Hotstar, ESPN]
---

## Problem Statement

- Design a live cricket scoreboard: record ball-by-ball events, maintain innings/player stats, and push updates to multiple display views.

## Functional Requirements

- Record ball events (runs, wicket types, extras — wide/no-ball/byes with their scoring rules); over and innings progression.
- Derived views: team score, batsman/bowler stats, current over, commentary feed; corrections to a recorded ball.

## Non-Functional Requirements

- Event-sourced core: every stat derivable by replaying ball events (enables corrections); new stat views addable without touching ingestion.

## Capacity Estimation

- One match: ~600 balls, trivial data — but fan-out sanity (1M viewers per update) frames the observer-vs-broker boundary.

## API Design

- `recordBall(matchId, BallEvent)`, `getScorecard(matchId)`, `getPlayerStats(matchId, playerId)`, `subscribe(matchId, listener)`, `correctBall(matchId, ballId, BallEvent)`.

## Data Model

- Class diagram outline: Match, Innings, Over, BallEvent hierarchy (or event with type + extras), Player, BattingStats/BowlingStats, Scorecard.
- Append-only ball log as source of truth; stats as projections.

## High-Level Design

- Key classes/interfaces: MatchScorer (applies cricket rules per event), ScoreboardObserver interface (TV view, app view, commentary), StatsProjector, event bus between them.
- Mermaid classDiagram: match composition, event hierarchy, observer registrations.

## Deep Dives & Bottlenecks

- Cricket-rule edge cases as the differentiator: no-ball + run out, retired hurt, strike rotation on extras, DLS hooks.
- Correction handling: replay from the corrected ball vs compensating deltas.

## Trade-offs

- Event-sourced replay (correct, slower corrections) vs mutable running totals (fast, correction bugs); in-process Observer vs pub-sub for real fan-out.

## Interview Follow-up Questions

- 5-8 pushes: adding a new stat (e.g., partnership) without schema change, multi-match concurrency, out-of-order event arrival, undo of a wicket, extending to football.

## Resources

- Observer + event-sourcing refreshers, Cricbuzz/ESPNcricinfo engineering talks, cricket scoring rules reference (MCC laws summary), awesome-low-level-design scoreboard variants.
