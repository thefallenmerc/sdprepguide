---
title: "LLD: Live Scoreboard (Cricbuzz-style)"
description: "Ball-by-ball cricket scoring: an event-driven core, Observer fan-out to displays, and stats derived as projections."
order: 19
status: complete
chapterType: problem
difficulty: intermediate
tags: [lld, observer-pattern, event-driven, sports, event-sourcing]
companies: [Cricbuzz, Dream11, Hotstar, ESPN, Sportradar]
---

## Problem Statement

Design the in-process object model for a **live cricket scoreboard** (think Cricbuzz's ball-by-ball feed). A scorer records events one ball at a time; the system maintains the match state (innings, overs, batsman/bowler stats, team totals), streams a commentary feed, and **pushes every update to many display views** — a TV overlay, a mobile app card, a stats panel — the instant a ball is recorded. It must support corrections to an already-recorded ball and run multiple matches at once.

The two design pillars the interviewer is probing:

1. **Observer for fan-out** — displays must *not* poll the match. When a ball is applied, the match notifies its subscribers. This is the required pattern and the spine of the design.
2. **Event-sourced core** — the append-only ball log is the source of truth; every stat (a batsman's runs, a bowler's economy, the run rate) is a **projection** derived by folding over events. This is what makes corrections and new stat views cheap.

> **Interview tip:** Say early: "The ball log is the source of truth; scores are projections over it, and displays are Observers of the match." That one sentence frames the entire design and pre-empts the "how do you add a new stat?" push.

## Functional Requirements

- Record ball events: runs (0–6), wicket (with dismissal type), extras (wide, no-ball, bye, leg-bye) — each with correct cricket scoring semantics.
- Progress balls → overs (6 legal deliveries) → innings → match; handle strike rotation.
- Derive views: live team score (`runs/wickets`, overs), per-batsman stats (runs, balls, SR), per-bowler stats (overs, runs, wickets, economy), current-over sequence.
- Stream a commentary feed generated per ball.
- Push all of the above to registered display observers on every change.
- Correct a previously recorded ball (scorer mis-keyed a 4 as a 6).
- Run multiple concurrent matches, each isolated.

## Non-Functional Requirements

- **Event-sourced:** every stat must be reconstructable by replaying the ball log — this is what makes corrections *correct* rather than a patch-up.
- **Open for new views:** adding a "partnership" or "manhattan chart" stat must not touch the ingestion path — a new projection subscribes, nothing else changes (OCP).
- **Consistent fan-out:** all observers see a given ball's effect, in order; a slow observer must not corrupt state or block the scorer.
- **Thread-safe ingestion:** the scorer thread mutating a match must not race the notification fan-out.

## Capacity Estimation

The domain data is tiny; the *fan-out* is where the interesting boundary sits.

- **One match:** a T20 innings is `20 overs × 6 = 120` legal balls; a full match ≈ `240–300` legal deliveries, plus extras — call it **~600 ball events**. The entire event log for a match is a few hundred KB. In-memory is trivially fine.
- **Projections:** for one match, ~22 players × a handful of stats = a few hundred fields, all recomputable in microseconds. Replaying 600 events to rebuild any projection is negligible.
- **Fan-out — the real axis:** a popular match has **millions of concurrent viewers**. In-process `Observer` handles the *local* subscribers (the few view objects in this JVM: TV overlay, app renderer, commentary, stats panel — call it tens). It does **not** scale to a million sockets — that's a message broker's job. The clean boundary: `Observer` inside the process, a `BroadcastObserver` that publishes to Kafka/Redis at the edge for the millions. Stating this boundary is the senior signal.
- **Concurrency:** one scorer per match (writes are naturally serialized per match), many reader threads. Guard per-match state with a single lock or make the match the synchronization unit; different matches never share state, so they scale independently.

## API Design

```java
// Ingestion — the only write path
MatchId startMatch(MatchConfig config);
BallId  recordBall(MatchId match, BallEvent event);   // appends, applies, fans out
void    correctBall(MatchId match, BallId ball, BallEvent corrected);  // replay from ball

// Read models (projections)
Scorecard    getScorecard(MatchId match);
BattingStats getBatsmanStats(MatchId match, PlayerId player);
BowlingStats getBowlerStats(MatchId match, PlayerId player);
List<String> getCommentary(MatchId match, int lastN);

// Fan-out (Observer)
Subscription subscribe(MatchId match, ScoreObserver observer);
void         unsubscribe(Subscription sub);
```

`BallEvent` is an immutable value object: `{deliveryType, runsOffBat, extraType, extraRuns, wicket, striker, nonStriker, bowler}`. It is the atom that gets appended, applied, and — on correction — replayed.

## Data Model

```mermaid
classDiagram
    class Match {
        -MatchId id
        -List~BallEvent~ ballLog
        -List~Innings~ innings
        -List~ScoreObserver~ observers
        +recordBall(BallEvent)
        +correctBall(BallId, BallEvent)
        +subscribe(ScoreObserver)
        -notifyObservers(ScoreUpdate)
    }
    class Innings {
        -Team batting
        -Team bowling
        -List~Over~ overs
        -int totalRuns
        -int wickets
    }
    class Over {
        -int number
        -List~BallEvent~ balls
        +legalDeliveries() int
    }
    class BallEvent {
        <<immutable>>
        -DeliveryType deliveryType
        -int runsOffBat
        -ExtraType extraType
        -int extraRuns
        -Wicket wicket
        -PlayerId striker
        -PlayerId bowler
    }
    class ScoreObserver {
        <<interface>>
        +onScoreUpdate(ScoreUpdate)
    }
    class TvDisplay
    class AppDisplay
    class CommentaryFeed
    class BroadcastObserver
    class StatsProjector {
        +apply(BallEvent)
        +battingStats(PlayerId) BattingStats
        +bowlingStats(PlayerId) BowlingStats
    }
    class ScoreUpdate {
        <<immutable>>
    }
    class ExtraType {
        <<enumeration>>
        NONE
        WIDE
        NO_BALL
        BYE
        LEG_BYE
    }
    Match "1" o-- "*" Innings
    Match "1" o-- "*" BallEvent : ball log
    Innings "1" o-- "*" Over
    Over "1" o-- "*" BallEvent
    Match "1" --> "*" ScoreObserver : notifies
    ScoreObserver <|.. TvDisplay
    ScoreObserver <|.. AppDisplay
    ScoreObserver <|.. CommentaryFeed
    ScoreObserver <|.. BroadcastObserver
    ScoreObserver <|.. StatsProjector
    Match ..> ScoreUpdate
    BallEvent --> ExtraType
```

Note the elegant twist: `StatsProjector` is *itself* a `ScoreObserver`. Stats aren't special-cased in the match — they subscribe to ball updates exactly like a display does, keeping the match ignorant of every downstream view.

## High-Level Design

`Match` is the **Subject**. Its `recordBall` is the one write path and it does three things, in order:

1. **Append** the `BallEvent` to the immutable `ballLog` (the source of truth).
2. **Apply** the event to mutable read-model state (innings totals, over progression) using cricket rules encapsulated in a `MatchScorer`/rules component.
3. **Notify** all registered `ScoreObserver`s with a `ScoreUpdate`.

```mermaid
sequenceDiagram
    participant S as Scorer
    participant M as Match (Subject)
    participant P as StatsProjector (Observer)
    participant T as TvDisplay (Observer)
    participant B as BroadcastObserver (Observer)
    S->>M: recordBall(FOUR off bat, striker=Kohli)
    M->>M: append to ballLog
    M->>M: apply rules (total += 4, over++)
    M->>P: onScoreUpdate(update)
    M->>T: onScoreUpdate(update)
    M->>B: onScoreUpdate(update) --> Kafka topic
    Note over B: edge fan-out to millions
```

**GoF patterns applied:**

| Pattern | Where | Why |
| --- | --- | --- |
| **Observer** (required) | `Match` → `ScoreObserver`s | Decouples the match from displays/stats/broadcast; add a view without touching ingestion. |
| **Strategy** | `WicketRule` / extra-scoring rules | No-ball vs wide vs bye score differently; encapsulate each so `apply` doesn't become a rule switchboard. |
| **Command / Event** | `BallEvent` as an applyable, replayable record | Event sourcing: the log of commands *is* the state; corrections replay it. |
| **Factory** | `CommentaryFactory` turns a `BallEvent` into a commentary line | Keeps text templates out of the match core. |
| **Memento** (optional) | innings snapshot before a correction | Fast rollback point so replay starts from a checkpoint, not ball 1. |

Cross-references: [Behavioral Patterns I (Strategy, Observer, Command)](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-i/) covers Observer and Command; [Behavioral Patterns III (Iterator, Mediator, Memento, Visitor)](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-iii/) covers Memento; [Creational Patterns](/courses/system-design-patterns/lld-and-gof-patterns/creational-patterns/) covers the commentary Factory.

## Deep Dives & Bottlenecks

**Cricket-rule edge cases — the real differentiator.** These separate a scoring toy from a credible engine:

- **Wide / no-ball:** add 1 (or more) to the team but the delivery is *not* a legal ball — the over doesn't advance and the batsman faces no ball. `Over.legalDeliveries()` counts only legal deliveries; the over ends at 6 *legal* balls.
- **No-ball + runs off bat:** the no-ball penalty *and* the runs both count, but it's still not a legal delivery.
- **Byes / leg-byes:** runs go to the team (extras), **not** to the batsman's tally — but they *do* count as a legal ball faced.
- **Wicket + overthrows / run-out on the last ball:** a run-out can complete with runs already taken; the dismissed batsman and the run count both apply.
- **Strike rotation:** odd runs off the bat swap the strike; the end of an over swaps the strike. Compute this in the apply step, not the display.

Encapsulate each delivery type's scoring behind a small `Strategy` so `apply()` reads `deliveryScorer.score(event, state)` instead of a 40-line `if/else`.

**Corrections via replay.** The scorer keyed a 6 that was really a 4. Because the log is the truth: mutate the offending `BallEvent`, then **rebuild projections by replaying from a checkpoint** (or from the corrected ball forward). Contrast with compensating deltas ("subtract 2 runs everywhere") — deltas are `O(1)` but every derived stat needs its own correction logic, and bugs compound. Replay is `O(#events)` but *provably correct* and reuses the exact same `apply` code path. For 600 events, replay cost is irrelevant, so **prefer replay**; a `Memento` snapshot every over bounds the work.

**Fan-out safety.** Never let a slow observer block the scorer or corrupt state. Options, cheapest first:

- Synchronous notify (fine for a handful of in-process views).
- Copy-on-write observer list so subscribe/unsubscribe during notification is safe.
- Async hand-off: `notifyObservers` drops each `ScoreUpdate` onto a per-observer queue; a slow app renderer can't stall the TV overlay. This is where in-process Observer graduates to a broker.

> **Pitfall:** Mutating shared match state *inside* an observer callback. Observers must be read-only consumers of the `ScoreUpdate`. If an observer needs to react by recording another ball, that's a design smell — route it back through `recordBall`, never a callback side-effect.

**Out-of-order / duplicate ball arrival.** If events can arrive out of order (network scorer), give each ball a monotonic sequence number and reject/re-order on ingest. Idempotency: a resent `recordBall` with the same `BallId` is a no-op. This is where the LLD brushes the distributed system — flag it and defer the machinery to the HLD layer.

**Multi-match concurrency.** Each `Match` is an isolated aggregate. A `MatchRegistry` (`ConcurrentHashMap<MatchId, Match>`) routes calls; contention only exists *within* a single match's write path, so synchronize per-match, not globally. Matches scale out linearly.

## Trade-offs

| Decision | Option A | Option B | Verdict |
| --- | --- | --- | --- |
| State model | Mutable running totals | Event-sourced log + projections | **B** — corrections & new stats are trivial; A is fast but correction-bug-prone |
| Correction strategy | Compensating deltas | Replay from checkpoint | **B** — provably correct, reuses apply code; A only if events were huge |
| Fan-out | In-process Observer only | Observer + broker at the edge | **Both** — Observer for local views, broker for millions; know the boundary |
| Notify timing | Synchronous | Async per-observer queue | **Sync** for tens of views; async when a slow observer can stall others |
| Delivery scoring | `if/else` per type | `Strategy` per delivery type | **B** — extends cleanly to new formats (The Hundred's 5-ball overs) |
| Stats | Baked into Match | `StatsProjector` as an Observer | **B** — Match stays ignorant of view count (OCP) |

## Interview Follow-up Questions

1. **"Add a 'partnership' stat without schema changes."** — Write a `PartnershipProjector implements ScoreObserver`, subscribe it. It folds ball events for the current pair. Ingestion and `Match` are untouched — the event-sourcing + Observer payoff.

2. **"The scorer entered a wide as a legal ball; fix it."** — `correctBall` mutates that `BallEvent`'s type, replays projections from the last checkpoint. Over count self-corrects because `legalDeliveries()` recomputes from the log.

3. **"A million viewers, not four displays."** — In-process Observer stops at the process edge. Add a `BroadcastObserver` that publishes each `ScoreUpdate` to a Kafka topic; edge servers fan out to sockets. The match core is unchanged — you swapped one observer.

4. **"Two matches update simultaneously — any races?"** — No shared state between matches; each is a synchronization unit behind a `MatchRegistry`. Only concurrent writes to the *same* match need guarding, and there's one scorer per match.

5. **"Undo the last wicket."** — It's just a correction: replace the wicket ball with its corrected event (or drop it) and replay. Because dismissals live in the log, undo needs no special code path.

6. **"Ball events arrive out of order from a flaky network scorer."** — Attach a monotonic sequence number; buffer and apply in order, treat a repeated `BallId` as idempotent. Note this pushes into distributed-systems territory beyond the LLD boundary.

7. **"Extend this to football or basketball."** — The Subject/Observer/projection skeleton is sport-agnostic. Replace `BallEvent` with `GoalEvent`/`ScoringEvent` and the cricket `Strategy` rules with sport rules; displays and the fan-out mechanism are reused verbatim.

8. **"Where does this LLD end and the real Cricbuzz backend begin?"** — At the process edge: persistence, the Kafka fan-out to millions, CDN-cached scorecards, and multi-region replication are HLD. The object model here is the domain core those systems wrap — the same LLD-vs-HLD split as [Design WhatsApp](/courses/system-design/messaging-and-realtime/design-whatsapp/).

## Resources

- [refactoring.guru — Observer Pattern](https://refactoring.guru/design-patterns/observer) — the canonical subject/observer decoupling this whole design rests on; read before drafting.
- [Martin Fowler — Event Sourcing](https://martinfowler.com/eaaDev/EventSourcing.html) — why an append-only log as source of truth makes corrections and new projections cheap; the intellectual backbone of the core.
- [MCC — Laws of Cricket (scoring & extras summary)](https://www.lords.org/mcc/the-laws-of-cricket) — the authority for the edge cases (wides, no-balls, byes) that differentiate a credible engine.
- [Martin Fowler — CQRS](https://martinfowler.com/bliki/CQRS.html) — the read-model/write-model split that separates ingestion from the many projections here.
- [awesome-low-level-design](https://github.com/ashishps1/awesome-low-level-design) — scoreboard and pub/sub reference implementations to compare decomposition after your own draft.
- [Confluent — Kafka fan-out patterns](https://developer.confluent.io/patterns/event-processing/event-streaming-platform/) — where the in-process Observer boundary hands off to a broker for the million-viewer case.
