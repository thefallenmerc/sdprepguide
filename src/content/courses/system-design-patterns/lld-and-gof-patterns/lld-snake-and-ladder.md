---
title: "LLD: Snake and Ladder"
description: "The machine-coding speed round: board entities, dice abstraction, and a clean game loop."
order: 17
status: stub
chapterType: problem
difficulty: beginner
tags: [lld, game-design, machine-coding, ood]
companies: [Flipkart, Swiggy, Zomato, Juspay]
---

## Problem Statement

- Design a configurable Snake and Ladder game: N×N board, arbitrary snakes/ladders, multiple players, dice rolls to a win condition.

## Functional Requirements

- Configurable board size, snake/ladder positions (validated: no cycles, no overlaps at same head), 2+ players in turn order.
- Roll → move → apply snake/ladder jumps (chained) → win at exact/overflow rule.

## Non-Functional Requirements

- The grader's real checklist: working demo in ~45 min, clean entities, easily swappable rules — optimize for that.

## Capacity Estimation

- Trivial scale — instead, enumerate the config space (board size, jump density) your validation must handle.

## API Design

- `Game(board, players, dice).play()`, `takeTurn(player) -> TurnResult`; config input parsing (stdin format common in machine coding).

## Data Model

- Class diagram outline: Game, Board, Jump (unifying Snake and Ladder as one entity with start/end), Player, Dice, TurnResult.
- Insight: Snake and Ladder are one `Jump` class with direction implied by start/end — interviewers reward this collapse.

## High-Level Design

- Key classes/interfaces: DiceStrategy (single, crooked, multiple dice), MovementRules (exact-win vs bounce-back), game loop in Game.
- Mermaid classDiagram: game composition, jump map on board, dice interface.

## Deep Dives & Bottlenecks

- Rule variations behind interfaces: extra turn on six, three-sixes penalty, kill-and-restart on landing.
- Deterministic testing: injected Dice makes the game fully unit-testable.

## Trade-offs

- Queue-based turn rotation vs index arithmetic; validating configs upfront vs failing at play time.

## Interview Follow-up Questions

- 5-8 pushes: add a new rule live (the standard extension test), 1000×1000 board storage (map not array), replay from a roll log, multi-game tournament wrapper.

## Resources

- Machine-coding round write-ups (workat.tech snake-and-ladder), awesome-low-level-design solutions, Strategy refresher for dice/rules, clean game-loop examples.
