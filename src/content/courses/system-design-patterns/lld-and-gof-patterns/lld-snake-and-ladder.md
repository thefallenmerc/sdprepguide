---
title: "LLD: Snake and Ladder"
description: "The machine-coding speed round: a clean board model, a pluggable dice/rules abstraction, and a fully testable game loop."
order: 17
status: complete
chapterType: problem
difficulty: beginner
tags: [lld, game-design, machine-coding, ood, strategy-pattern]
companies: [Flipkart, Swiggy, Zomato, Juspay, Uber]
---

## Problem Statement

Design a configurable Snake and Ladder game engine. The board is an `N×N` grid numbered `1…N²` in boustrophedon (snake-wise) order. Snakes and ladders connect two cells; players take turns rolling one or more dice, advance along the numbered path, and follow any snake or ladder whose mouth/foot they land on. First player to reach the final cell wins.

This is the archetypal **machine-coding warm-up**: trivial domain, so the interviewer is grading your *modeling instinct*, not your algorithms. The single highest-signal move here is recognizing that a snake and a ladder are the **same object** — a `Jump` with a start and an end — with direction implied by whether `end < start` or `end > start`. Candidates who write separate `Snake` and `Ladder` classes with duplicated logic have already lost a point.

> **Interview tip:** Open by stating the collapse out loud: "A snake is just a jump where the destination is lower; a ladder is a jump where it's higher. I'll model one `Jump` type." It signals you optimize for abstraction, not literal transcription of the problem.

## Functional Requirements

- Configurable board size (`N×N`, default `10×10` = 100 cells) and an arbitrary set of jumps (snakes + ladders).
- 2 or more players moving in a fixed turn order.
- Roll one or more dice → advance → resolve any jump at the landing cell (jumps may chain: a ladder that lands on a snake's mouth).
- Detect and announce the winner; the game ends when someone reaches the last cell.
- Pluggable rules: exact-finish vs overflow-allowed, extra turn on a six, dice count.

**Explicitly out of scope for LLD:** networking, persistence, UI rendering, matchmaking. We model the in-process object graph.

## Non-Functional Requirements

The grader's real checklist for a ~45-minute round:

- **A working demo end-to-end** — a `main()` that plays a full game and prints turns. Nothing else matters if it doesn't run.
- **Clean, single-responsibility entities** — `Board` knows geometry, `Dice` knows randomness, `Game` orchestrates.
- **Swappable rules without touching the loop** — dice behavior and win rules sit behind interfaces (Strategy).
- **Deterministic testability** — inject the `Dice` so a test can force a fixed sequence and assert the outcome. A game that can only be tested by luck is a design smell.
- **Config validation up front** — reject overlapping jump heads or a jump that leaves the board before play starts.

## Capacity Estimation

Trivial runtime scale, so the interesting axis is the **configuration space** your validation must survive, not QPS.

- **Board:** `N` from 5 to (interviewer's favorite curveball) 1000. A `1000×1000` board is `10⁶` cells — the reason you must store jumps in a `Map<Integer, Integer>`, **never** a materialized `cell[]` array of jump objects. Sparse storage keeps memory `O(#jumps)` regardless of `N`.
- **Jumps:** typically 5–15, but validation is `O(#jumps)`: no two jumps may share a `start` cell (ambiguous landing), no jump may start on cell 1 or end on the final cell, and `start ≠ end`.
- **Players:** 2–8 in practice; a `Queue`/list rotation is `O(1)` per turn.
- **Concurrency:** the classic single-process game is **single-threaded** — turns are inherently sequential, so no locking is needed. (A multi-table server that runs many games is the extension; each `Game` instance is independent state and the *only* shared thing worth guarding is a game registry — see Deep Dives.)

## API Design

The public surface is small and intention-revealing:

```java
// Construction via a Builder — variable knobs, immutable result
Game game = new GameBuilder()
    .boardSize(10)
    .addLadder(2, 38).addLadder(4, 14)
    .addSnake(16, 6).addSnake(48, 26)
    .dice(new StandardDice(1))        // Strategy: 1 six-sided die
    .winRule(WinRule.EXACT_FINISH)    // Strategy: must land exactly
    .players("Alice", "Bob")
    .build();                          // validates config, throws on bad input

GameResult result = game.play();       // runs to completion, returns winner + move log

// Turn-granular API (for tests / step-through UIs)
TurnResult turn = game.takeTurn();     // advances the current player one turn
boolean over = game.isOver();
Player  winner = game.getWinner();     // null until over
```

`TurnResult` is a small immutable record — `{player, rolls, fromCell, afterRoll, finalCell, jumpApplied, extraTurn}` — so callers (UI, logger, test) read the outcome without reaching into game internals.

## Data Model

```mermaid
classDiagram
    class Game {
        -Board board
        -Deque~Player~ turnOrder
        -Dice dice
        -WinRule winRule
        -GameState state
        +play() GameResult
        +takeTurn() TurnResult
        +isOver() boolean
    }
    class Board {
        -int size
        -Map~int,Jump~ jumps
        +lastCell() int
        +jumpFrom(int cell) Jump
        +validate()
    }
    class Jump {
        -int start
        -int end
        +isLadder() boolean
        +isSnake() boolean
    }
    class Player {
        -String name
        -int position
    }
    class Dice {
        <<interface>>
        +roll() DiceRoll
    }
    class StandardDice {
        -int count
        +roll() DiceRoll
    }
    class DiceRoll {
        -int total
        -boolean allSame
    }
    class WinRule {
        <<interface>>
        +nextPosition(int current, int roll, int last) int
    }
    class TurnResult
    class GameState {
        <<enumeration>>
        NOT_STARTED
        IN_PROGRESS
        FINISHED
    }
    Game "1" o-- "1" Board
    Game "1" o-- "*" Player
    Game "1" --> "1" Dice
    Game "1" --> "1" WinRule
    Game --> GameState
    Board "1" o-- "*" Jump
    Dice <|.. StandardDice
    Dice ..> DiceRoll
    Game ..> TurnResult
```

The keystone: **`Jump` is one class**. `isSnake()` returns `end < start`; `isLadder()` returns `end > start`. The `Board` stores them as `Map<Integer, Jump>` keyed by `start`, so resolving a landing is an `O(1)` lookup, board-size-independent.

## High-Level Design

The collaboration is a clean orchestration hierarchy. `Game` owns the loop; it delegates every *decision* to a collaborator so the loop itself is dumb and stable:

1. `Game` pops the current `Player` from the turn queue.
2. Asks `Dice.roll()` → `DiceRoll`.
3. Asks `WinRule.nextPosition(current, roll, lastCell)` — this encapsulates the overflow-vs-exact question.
4. Asks `Board.jumpFrom(landingCell)`; if a `Jump` exists, apply it (looping, since a jump's end may itself be another jump's start).
5. Updates the player's position, builds a `TurnResult`, checks win, and (unless an extra-turn rule fired) rotates the queue.

```mermaid
sequenceDiagram
    participant G as Game
    participant D as Dice
    participant W as WinRule
    participant B as Board
    G->>D: roll()
    D-->>G: DiceRoll(total=6, allSame=true)
    G->>W: nextPosition(current=10, roll=6, last=100)
    W-->>G: 16
    G->>B: jumpFrom(16)
    B-->>G: Jump(16 -> 6)  // a snake
    G->>G: position = 6, build TurnResult(extraTurn=true)
    G->>G: check win, DO NOT rotate (rolled a six)
```

**GoF patterns applied — and why:**

| Pattern | Where | Why it earns its place |
| --- | --- | --- |
| **Strategy** | `Dice`, `WinRule` | Swap crooked dice, multi-dice, exact vs bounce-back finish without editing `Game`. This is the extension the interviewer *will* ask for. |
| **Builder** | `GameBuilder` | Many optional knobs (size, jumps, dice, rule, players); validate-on-`build()` gives an always-valid `Game`. |
| **State** (lightweight) | `GameState` enum | Guards illegal calls (`takeTurn` after `FINISHED`); a full State class is overkill for three states. |
| **Iterator / rotation** | turn queue | `Deque` rotation cleanly models "next player," avoiding brittle index arithmetic. |

See [Behavioral Patterns I (Strategy, Observer, Command)](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-i/) for Strategy, [Behavioral Patterns II (State, Template Method, Chain of Responsibility)](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-ii/) for State, and [Creational Patterns](/courses/system-design-patterns/lld-and-gof-patterns/creational-patterns/) for Builder.

> **Deep dive:** Resist pattern-stuffing. This is a *beginner* OOD problem; two Strategy seams plus a Builder is the right amount. Bolting on a Factory for a single dice type or an Observer for a two-line print statement reads as cargo-culting, and good interviewers deduct for it. Clean modeling beats a bingo card of patterns.

## Deep Dives & Bottlenecks

**Chained jumps.** Landing on a ladder that deposits you on a snake's mouth must resolve fully. Loop the lookup:

```java
int resolveJumps(int cell) {
    Jump j;
    while ((j = board.jumpFrom(cell)) != null) {
        cell = j.end();
    }
    return cell;
}
```

Config validation must guarantee this terminates: a valid board is acyclic in jump chains (no `A→B→A`). Reject cycles at `build()` time so the loop can never spin.

**Overflow rule behind the interface.** `EXACT_FINISH.nextPosition` returns `current` unchanged when `current + roll > last` (you "waste" the roll). `OVERFLOW_BOUNCE` returns `last - (current + roll - last)` (bounce back off the end). Because both live behind `WinRule`, the loop never branches on rule type — the textbook Strategy payoff.

**Extra-turn / three-sixes rules.** `DiceRoll.allSame` lets `Game` grant a re-roll on a six and enforce the "three consecutive sixes forfeits the turn" rule with a small per-player six-counter. Keeping this in `Game` (not `Dice`) is correct: dice produce numbers; the *game* interprets them.

**Deterministic testing.** Inject a `ScriptedDice implements Dice` that returns a fixed queue of rolls. Now a unit test asserts: "Alice rolls 2 → climbs ladder 2→38; Bob rolls 4 → climbs 4→14; …" with zero randomness. This is the single most valuable thing to demonstrate — it proves your seams are real.

**Large boards.** For `N = 1000`, the sparse `Map<Integer, Jump>` keeps memory at `O(#jumps)`. A naive `Cell[N²]` array of objects would allocate a million cells for a dozen jumps — call this out; it's the classic scale curveball.

**Multi-game server (the extension trap).** If asked to host many concurrent games, wrap each independent `Game` in a `GameRegistry` (a `ConcurrentHashMap<GameId, Game>`). Each game stays single-threaded; you only synchronize the registry, or shard games across worker threads with one game pinned per thread. Never introduce locks *inside* `Game` — turns are serial by nature.

## Trade-offs

| Decision | Option A | Option B | Verdict |
| --- | --- | --- | --- |
| Snake vs Ladder modeling | Separate `Snake`/`Ladder` classes | One `Jump`, direction by sign | **B** — the whole point; zero duplication |
| Jump storage | `Cell[]` array with embedded jumps | `Map<start, Jump>` | **B** for large `N`; A only tempting at tiny fixed sizes |
| Turn rotation | Index `i = (i+1) % n` | `Deque` rotate | **B** — cleaner with skips/extra turns; A fine if rules are trivial |
| Config errors | Fail lazily during play | Validate in `build()` | **B** — fail fast, game object is always valid |
| Win/overflow rule | `if/else` in the loop | `WinRule` Strategy | **B** — extensible; A acceptable only if rules are truly fixed |
| Dice randomness | `Math.random()` inline | Injected `Dice` interface | **B** — required for deterministic tests |

## Interview Follow-up Questions

1. **"Add a new rule live: rolling a six grants an extra turn."** — Add `allSame` to `DiceRoll`; in the loop, skip the queue rotation when the roll was a six. No new class, one branch — demonstrates the seams already exist.

2. **"Support a 1000×1000 board."** — Nothing changes except confirming jumps live in a `Map`, not an array. Memory stays `O(#jumps)`; the loop is unaffected.

3. **"Support two dice, or crooked dice that never rolls 1."** — Both are new `Dice` implementations (`StandardDice(count=2)`, `CrookedDice`). `Game` is untouched — the Strategy payoff.

4. **"Replay a finished game from a log."** — Record each `TurnResult` (or just the roll sequence). Replay = feed the roll list into a `ScriptedDice` and re-run; the engine is already deterministic given its inputs.

5. **"Kill-and-restart: landing on an occupied cell sends the occupant back to start."** — Give `Game` a `Map<Cell, Player>` occupancy index; on landing, check for a resident and reset them. This is a new rule the loop consults, ideally behind a `CollisionRule` Strategy if the interviewer wants it toggleable.

6. **"How would you unit-test that snakes actually send you down?"** — Inject `ScriptedDice`, place a snake at the exact landing cell, assert final position equals the snake's tail. Deterministic, no flakiness.

7. **"Run a best-of-N tournament across many games."** — Wrap `Game` in a `Tournament` that instantiates fresh `Game`s and tallies wins. Each game is independent state; nothing in `Game` needs to change.

8. **"Where's the boundary between this LLD and a real online multiplayer game?"** — Everything above the object model: WebSocket transport, server-authoritative state, matchmaking, persistence. The `Game` class becomes the domain core a network layer drives — the same LLD-vs-HLD split covered in [Design WhatsApp](/courses/system-design/messaging-and-realtime/design-whatsapp/).

## Resources

- [workat.tech — Snake and Ladder machine coding](https://workat.tech/machine-coding/practice/snake-and-ladder-problem-ihm6hi9dcbtl) — the exact prompt as posed in Indian product-company machine-coding rounds, with the expected entity list.
- [refactoring.guru — Strategy Pattern](https://refactoring.guru/design-patterns/strategy) — the cleanest explanation of the dice/win-rule seams; internalize the intent, not just the UML.
- [awesome-low-level-design — Snake & Ladder](https://github.com/ashishps1/awesome-low-level-design) — reference implementations to compare your class decomposition against after you've drafted your own.
- [Game Programming Patterns — Game Loop](https://gameprogrammingpatterns.com/game-loop.html) — Bob Nystrom on structuring a loop that stays stable while rules churn; overkill for turn-based but sharpens the instinct.
- [Effective Java — Item 2: Builder pattern](https://www.oreilly.com/library/view/effective-java/9780134686097/) — Bloch's canonical case for a Builder when a constructor has many optional parameters, exactly our config situation.
