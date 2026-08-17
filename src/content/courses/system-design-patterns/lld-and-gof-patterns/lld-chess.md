---
title: "LLD: Chess"
description: "A clean chess engine model: a polymorphic piece hierarchy, move validation with self-check detection, and Command/Memento-based undo."
order: 16
status: complete
chapterType: problem
difficulty: intermediate
tags: [lld, polymorphism, command-pattern, memento, state-machine, game-design]
companies: [Google, Adobe, Directi, Rippling, Uber]
---

## Problem Statement

Design a two-player chess game: represent the board and pieces, validate that a move is legal for the piece being moved *and* doesn't leave your own king in check, track whose turn it is, detect check / checkmate / stalemate, and support undo and replay of the move history.

The design signal interviewers hunt for is **avoiding a giant `switch (pieceType)`**. Move rules must live *with each piece* via polymorphism, and undo must be a first-class object — not a re-derivation. Get those two right and the rest of the model falls out cleanly.

> **Interview tip:** State up front that a `Move` is a *reversible object*, not a pair of coordinates. That single decision gives you undo, replay, PGN export, and clean special-move handling for free.

## Functional Requirements

- 8×8 board; standard piece set and starting position.
- **Per-piece movement**: King, Queen, Rook, Bishop, Knight, Pawn — each validates its own moves, including **special moves**: castling, en passant, and pawn promotion.
- Move validation rejects: off-board, blocked path, capturing own piece, and any move that leaves the mover's king in check.
- Game lifecycle: alternating turns, resign, offer/accept draw.
- **Move history** enabling `undo()` and replay; export to PGN-ish notation.
- Detect `CHECK`, `CHECKMATE`, `STALEMATE`, `DRAW`.

## Non-Functional Requirements

- **Extensible to variants** (different board sizes, fairy pieces like the Chancellor) — movement logic must *not* live in a central switch; adding a piece = adding a class.
- Deterministic and side-effect-free move generation (generating legal moves must not mutate the board).
- Undo must restore *exact* prior state (including castling rights, en-passant target, captured piece) — not an approximation.

## Capacity Estimation

Chess LLD is **compute-bound, not data-bound** — "capacity" means per-turn work.

- **Branching factor:** ~35 legal moves in a typical middlegame position; the theoretical max is ~218. So `getLegalMoves` returns tens of moves.
- **Move generation cost:** pseudo-legal generation is `O(pieces × squares-per-piece)` — at most 16 pieces × ~27 squares (a queen) ≈ a few hundred candidate squares per turn.
- **Legality filter:** each candidate is filtered by "does this leave my king in check?", which costs another attack scan. Naively that's `O(moves × board-scan)` ≈ tens of thousands of cheap operations per turn — sub-millisecond, entirely fine for a UI-driven game.
- **`perft` as the sizing yardstick:** counting leaf nodes to depth *d* (`perft(5)` from the start = 4,865,609) is how engine authors benchmark move generators. Mention it to show you know where the real cost is — and why an LLD model, unlike an engine, does **not** need bitboards.
- **Memory:** the board is 64 cells; history is a stack of `Move` objects (a full game ~80–120 plies). Negligible.

## API Design

```java
interface Game {
    MoveResult   makeMove(Position from, Position to);   // validates, applies, flips turn
    MoveResult   makeMove(Position from, Position to, PieceType promoteTo);
    List<Move>   getLegalMoves(Position from);
    void         undo();                                 // pops + reverses last move
    GameStatus   getStatus();                            // ACTIVE / CHECK / CHECKMATE / ...
    List<Move>   history();
}
```

`MoveResult` reports success plus the resulting status (`CHECK`, `CHECKMATE`, illegal-move reason).

## Data Model

```mermaid
classDiagram
    class Game {
        -Board board
        -Player white
        -Player black
        -Player current
        -MoveHistory history
        +makeMove() MoveResult
        +undo()
    }
    class Board { -Cell[8][8] cells +pieceAt(Position) Piece +isPathClear() }
    class Cell { +Position position +Piece piece }
    class Position { +int row +int col }
    class Piece {
        <<abstract>>
        +Color color
        +boolean hasMoved
        +getCandidateMoves(Board, Position)* List~Position~
        +symbol()* char
    }
    class King
    class Queen
    class Rook
    class Bishop
    class Knight
    class Pawn
    class Move {
        <<abstract>>
        +Position from
        +Position to
        +Piece moved
        +Piece captured
        +execute(Board)*
        +undo(Board)*
    }
    class NormalMove
    class CastlingMove
    class EnPassantMove
    class PromotionMove
    class MoveHistory { -Deque~Move~ stack +push() +pop() }
    class CheckDetector { +isInCheck(Board, Color) boolean +isCheckmate() }
    class Player { +Color color +String name }
    class GameStatus { <<enumeration>> ACTIVE CHECK CHECKMATE STALEMATE DRAW }

    Game "1" *-- "1" Board
    Game "1" *-- "1" MoveHistory
    Game ..> CheckDetector
    Board "1" *-- "64" Cell
    Cell "0..1" --> Piece
    Piece <|-- King
    Piece <|-- Queen
    Piece <|-- Rook
    Piece <|-- Bishop
    Piece <|-- Knight
    Piece <|-- Pawn
    Move <|-- NormalMove
    Move <|-- CastlingMove
    Move <|-- EnPassantMove
    Move <|-- PromotionMove
    MoveHistory "1" *-- "many" Move
```

## High-Level Design

Two class hierarchies carry the whole design.

**1. `Piece` hierarchy — polymorphism, not a switch.** `Piece` is abstract with `getCandidateMoves(board, from)`. Each subclass implements its own geometry: `Bishop` walks diagonals until blocked, `Knight` returns its 8 L-shapes, `Pawn` handles the one/two-step + diagonal-capture + en-passant asymmetry. Sliding pieces (Rook/Bishop/Queen) share ray-walking logic via a **Template Method** or a shared `slide(directions)` helper ([Behavioral Patterns II](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-ii/)). Adding a fairy piece is a new subclass — the `Game` never changes. This is the single most important thing to get right; a `switch (type)` in `makeMove` is the anti-pattern being tested.

**2. `Move` hierarchy — Command + Memento for undo.** Each `Move` is a **Command** ([Behavioral Patterns I](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-i/)) with `execute(board)` / `undo(board)`, and it captures enough prior state — the captured piece, the pieces' `hasMoved` flags, the previous en-passant target — to reverse itself perfectly, which is the **Memento** idea ([Behavioral Patterns III](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-iii/)). Special moves are *subtypes*: `CastlingMove` moves king **and** rook; `EnPassantMove` removes a pawn that isn't on the destination square; `PromotionMove` swaps the pawn for a chosen piece. `MoveHistory` is just a stack of these commands — `undo()` pops and calls `move.undo(board)`.

```mermaid
sequenceDiagram
    actor P as White
    participant G as Game
    participant Pc as Piece(Bishop)
    participant CD as CheckDetector
    participant H as MoveHistory
    P->>G: makeMove(c1, f4)
    G->>Pc: getCandidateMoves(board, c1)
    Pc-->>G: [d2,e3,f4,g5,...]
    G->>G: f4 in candidates? yes
    G->>G: simulate move (Command.execute)
    G->>CD: isInCheck(board, WHITE)?
    CD-->>G: false  (legal)
    G->>H: push(NormalMove c1->f4)
    G->>CD: isInCheck(board, BLACK)? -> CHECK?
    G-->>P: MoveResult(ok, status=ACTIVE)
```

## Deep Dives & Bottlenecks

### Self-check validation (the correctness core)

A move is legal only if it doesn't leave *your own* king attacked. The clean, bug-resistant approach is **simulate-then-test**:

```java
boolean isLegal(Move m, Color side) {
    m.execute(board);                       // mutate
    boolean bad = checkDetector.isInCheck(board, side);
    m.undo(board);                          // restore exactly
    return !bad;
}
```

`isInCheck(board, side)` finds the king, then asks "does any enemy piece's candidate-move set include the king's square?" — reusing the very same polymorphic `getCandidateMoves`. This elegantly handles **pins** (a pinned piece's moves are auto-rejected because moving it exposes the king) with zero special-case code.

> **Deep dive:** The alternative is a precomputed **attack map** (mark every square each side attacks, then check only the king's square). It's faster for engines generating millions of nodes, but simulate-then-test is simpler, obviously correct, and plenty fast for an interview. Say you'd switch to attack maps only if profiling (`perft`) demanded it — premature bitboards are a red flag in an LLD round.

> **Pitfall:** Undo that forgets state. Reversing a capture isn't just moving the piece back; you must restore the captured piece, both pieces' `hasMoved` flags (castling rights!), and the previous en-passant target square. If `Move.undo` only swaps positions, castling and en passant break subtly after an undo. Store the full prior context in the `Move` (Memento) — never re-derive it.

### Special moves as first-class subtypes

- **Castling** — one `CastlingMove` relocates two pieces; validity needs king & rook unmoved, empty path, and the king not passing *through* an attacked square. Encapsulate all of it in the subtype so `Game` stays generic.
- **En passant** — `EnPassantMove` captures a pawn on an adjacent file, not on the destination square; only legal immediately after the victim's two-square advance, so the en-passant target must be part of game state.
- **Promotion** — `PromotionMove` carries the chosen `PieceType`; `undo` must restore the pawn.

### Checkmate vs stalemate

Both mean "no legal moves." The discriminator is check: **no legal moves + in check = checkmate; no legal moves + not in check = stalemate.** Compute by generating all of the side's moves and filtering through `isLegal`; if the filtered set is empty, branch on `isInCheck`.

### Extension points

- **Game clock / timer** → a `Clock` per player decremented per move; timeout ends the game — orthogonal to move rules.
- **AI player** → a `MovePlayer` interface with `HumanPlayer` and `AIPlayer(strategy)`; the AI consumes `getLegalMoves` — a clean seam.
- **Variants** → new `Piece` subclasses and a parameterised board size; nothing in `Game` hardcodes 8×8 if `Board` owns its dimensions.

## Trade-offs

| Decision | Option A | Option B | Choice & why |
|---|---|---|---|
| Move rules | `switch (pieceType)` | Polymorphic `Piece` subclasses | **Subclasses** — variants add classes, not switch arms |
| Sliding logic | Duplicated per piece | Shared `slide()` / Template Method | **Shared helper** — DRY, one place for ray-walking |
| Undo | Recompute from history | `Move` Command + Memento | **Command+Memento** — exact, `O(1)` reverse |
| Self-check | Attack-map precompute | Simulate-then-test | **Simulate-then-test** — simpler, handles pins free |
| Special moves | Flags on `NormalMove` | `Move` subtypes | **Subtypes** — castling/en-passant logic self-contained |
| Board rep | Bitboards | Object grid (`Cell[][]`) | **Object grid** — readable; bitboards are engine-tier over-engineering here |

## Interview Follow-up Questions

1. **How do you avoid a giant switch for move rules?** Make `Piece` abstract with `getCandidateMoves`; each piece implements its own geometry. `Game` calls the method polymorphically and never inspects the concrete type. New pieces = new subclasses.

2. **How does undo work, and why not recompute?** Each `Move` is a Command that stored its own reverse info (captured piece, `hasMoved`, en-passant target) — the Memento. `undo()` pops the history stack and calls `move.undo(board)` in `O(1)`. Recomputing from move 1 is `O(n)` and error-prone.

3. **How do you detect that a move leaves your own king in check?** Simulate the move, run `isInCheck(board, side)` (reusing each enemy piece's candidate moves against the king's square), then undo. This transparently rejects moving pinned pieces.

4. **Checkmate vs stalemate?** Both are "no legal moves." Checkmate if the king is in check, stalemate if not. Generate and legality-filter all moves; branch on the empty set.

5. **How are castling and en passant modeled cleanly?** As `Move` subtypes that encapsulate their multi-piece / off-target effects and their own validity rules, so the core loop treats them like any other command.

6. **How would you add threefold repetition or the 50-move rule?** Hash each position (Zobrist-style) into a count map in `MoveHistory`; a third occurrence triggers a draw. The 50-move rule is a ply counter reset on pawn moves/captures.

7. **Where does an AI player plug in?** Behind a `MovePlayer` interface consuming `getLegalMoves`; `Game` doesn't care if a move came from a human or a search. Turn management is unchanged.

8. **Why not bitboards like real engines?** Bitboards optimize million-node search; an LLD round rewards a readable, extensible object model. Mentioning `perft` shows you know where real cost lives without over-engineering.

## Resources

- **Chess Programming Wiki — Move Generation & `perft`** — the reference for legality nuances (pins, en passant) and the benchmarking mindset; know it exists even if you don't build bitboards.
- **Grokking the Object-Oriented Design Interview — Chess** — the canonical `Board`/`Piece`/`Move` class layout to compare your hierarchy against.
- **Refactoring.Guru — Command & Memento** — clean explanations of the two patterns powering undo/replay.
- **awesome-low-level-design (ashishps1) — Chess solution** — a working polymorphic piece hierarchy in Java to sanity-check your design.
- **FIDE Laws of Chess (castling, en passant, stalemate sections)** — the authoritative rule text when an interviewer probes a special-move edge case.
- **[Behavioral Patterns II](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-ii/) (State / Template Method)** — for the shared sliding logic and the game-status state machine used here.
