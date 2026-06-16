---
title: "LLD: Chess"
description: "Board and piece hierarchy, move validation and generation, game state, and check detection."
order: 16
status: stub
chapterType: problem
difficulty: intermediate
tags: [lld, inheritance, polymorphism, game-design]
companies: [Google, Adobe, Directi, Rippling]
---

## Problem Statement

- Design a two-player chess game: board representation, legal-move validation per piece, turns, check/checkmate/stalemate detection.

## Functional Requirements

- Piece-specific movement (including castling, en passant, promotion); move validation rejects illegal and self-check moves.
- Game lifecycle: turns, resign, draw offers, move history for undo/replay.

## Non-Functional Requirements

- Extensible to variants (different board sizes, fairy pieces) — movement logic must not live in a giant switch.

## Capacity Estimation

- Compute-bound, not data-bound: move-generation cost per turn, check-detection cost — note perft counts as the sizing exercise.

## API Design

- `makeMove(from, to) -> MoveResult`, `getLegalMoves(square)`, `undo()`, `getGameStatus()`; PGN-ish move history export.

## Data Model

- Class diagram outline: Game, Board (8×8 Cell grid), Piece hierarchy (King…Pawn) with `getLegalMoves(board, pos)`, Move (captures state for undo), Player, GameStatus enum.
- Move as Command object enabling undo/replay.

## High-Level Design

- Key classes/interfaces: MovementStrategy per piece (Strategy vs subclass polymorphism), GameController, CheckDetector, MoveHistory stack.
- Mermaid classDiagram: piece hierarchy, board composition, command-style Move.

## Deep Dives & Bottlenecks

- Self-check validation: simulate-move-then-test vs attack-map computation; where pinned pieces complicate it.
- Special moves as first-class Move subtypes (castling touches two pieces, en passant removes a non-target pawn).

## Trade-offs

- Piece subclasses (classic OOP) vs data-driven movement tables (engines use bitboards — say why LLD rounds don't want them).

## Interview Follow-up Questions

- 5-8 pushes: adding a timer/clock, threefold-repetition detection, AI-player interface seam, network play state sync, supporting variants.

## Resources

- Grokking OOD chess chapter, Chess Programming Wiki (move generation, perft), Command-pattern refresher for undo, awesome-low-level-design chess solutions.
