---
title: "LLD: Elevator System"
description: "Senior LLD walkthrough: elevator State machine, pluggable SCAN/LOOK scheduling, hall vs car calls, multi-car dispatch, and request-queue thread safety."
order: 10
status: complete
chapterType: problem
difficulty: intermediate
tags: [lld, state-pattern, scheduling, strategy-pattern, concurrency]
companies: [Microsoft, Uber, Adobe, Directi, Google]
---

## Problem Statement

Design the control software for a bank of **N elevators** in a building with
**M floors**. People press **hall buttons** (up/down on a floor) and **car
buttons** (destination inside a car). The system must move cars efficiently,
open/close doors, and — the interesting part — **dispatch the best car** to each
hall call so average wait time stays low without starving any floor.

This problem tests two things at once: modelling a **finite state machine**
cleanly (the State pattern), and modelling a **swappable algorithm** cleanly
(the Strategy pattern) — plus the thread safety of a request queue that's
mutated by button presses while a control loop drains it.

> **Interview tip:** Separate the two axes immediately: "Each car is a *state
> machine* — that's the State pattern. Choosing *which* car serves a hall call
> and *what order* a car visits floors is a *scheduling algorithm* — that's a
> Strategy. Keeping them separate is the whole design." Interviewers are
> listening for exactly that split.

## Functional Requirements

- Accept **external / hall requests**: `(floor, direction)`.
- Accept **internal / car requests**: `(carId, destinationFloor)`.
- Move each car, stop at requested floors, open/close doors with a dwell time.
- **Dispatch**: assign each hall call to the best-suited car.
- Support **out-of-service / maintenance** mode per car.
- Report live status: current floor, direction, door state per car.

## Non-Functional Requirements

- **Pluggable scheduling** (SCAN/LOOK, nearest-car, destination-dispatch) with
  no change to the elevator or controller (OCP).
- **Deterministic, illegal-transition-proof** car state — you cannot open doors
  while moving.
- **Responsive under bursts** (morning up-rush): dispatch is cheap, no O(N·M)
  rescans per button press.
- **Thread-safe** request intake: presses arrive from many threads while a
  control loop consumes them.

## Capacity Estimation

For LLD, size the **objects, queues, and concurrency**, not QPS.

- **Scale:** up to ~16 cars × ~50 floors. So ~16 `Elevator` objects, ~16 per-car
  request queues, and a controller holding pending hall calls. All in-memory.
- **Request rate:** tens of presses per second at peak — trivial in volume. The
  cost is **algorithmic** (which car, what order), not storage or throughput.
- **Per-car queue size:** bounded by floor count (~50). A car's pending stops
  fit in two small sorted sets (up-set and down-set), so "next stop in current
  direction" is O(log n).
- **Concurrency model:** assume a single process. Each car runs its own **control
  loop thread** (a state machine tick); button presses run on request threads.
  So ~16 consumer threads + a shared, thread-safe intake — a classic
  producer/consumer setup. A blocking queue or lock-guarded `TreeSet` per car
  is the right primitive.

## API Design

```java
interface ElevatorController {          // the dispatcher / mediator
    void requestElevator(int floor, Direction dir);   // hall call
    void selectFloor(int carId, int destination);     // car call
    ElevatorStatus getStatus(int carId);
    void setSchedulingStrategy(SchedulingStrategy s);
    void setOutOfService(int carId, boolean down);
}

interface SchedulingStrategy {          // "which car serves this hall call?"
    Elevator chooseCar(List<Elevator> cars, HallRequest req);
}

interface ElevatorState {               // per-car State pattern
    void moveTo(int floor);
    void openDoors();
    void closeDoors();
    ElevatorState next(Elevator ctx);   // transition on each tick
}
```

The **inside-car direction order** (LOOK) is a property of how the car drains
its own queue and is separate from `chooseCar`. Keep them as two seams.

## Data Model

```mermaid
classDiagram
    class ElevatorController {
        -List~Elevator~ cars
        -SchedulingStrategy strategy
        -Queue~HallRequest~ pending
        +requestElevator(int, Direction) void
        +selectFloor(int, int) void
        +getStatus(int) ElevatorStatus
    }
    class Elevator {
        -int id
        -int currentFloor
        -Direction direction
        -ElevatorState state
        -NavigableSet~Integer~ upStops
        -NavigableSet~Integer~ downStops
        +addStop(int) void
        +step() void
        +setState(ElevatorState) void
    }
    class ElevatorState {
        <<interface>>
        +next(Elevator) ElevatorState
        +openDoors() void
    }
    class IdleState
    class MovingUpState
    class MovingDownState
    class DoorsOpenState
    class MaintenanceState
    class SchedulingStrategy {
        <<interface>>
        +chooseCar(List~Elevator~, HallRequest) Elevator
    }
    class NearestCarStrategy
    class ScanLookStrategy
    class DestinationDispatchStrategy
    class Request {
        <<abstract>>
        -int floor
    }
    class HallRequest {
        -Direction direction
    }
    class CarRequest {
        -int carId
    }
    class Direction {
        <<enum>>
        UP
        DOWN
        IDLE
    }

    ElevatorController "1" o-- "*" Elevator : manages
    ElevatorController --> SchedulingStrategy : uses
    Elevator --> ElevatorState : current
    ElevatorState <|.. IdleState
    ElevatorState <|.. MovingUpState
    ElevatorState <|.. MovingDownState
    ElevatorState <|.. DoorsOpenState
    ElevatorState <|.. MaintenanceState
    SchedulingStrategy <|.. NearestCarStrategy
    SchedulingStrategy <|.. ScanLookStrategy
    SchedulingStrategy <|.. DestinationDispatchStrategy
    Request <|-- HallRequest
    Request <|-- CarRequest
    Elevator --> Direction
```

### Car state machine

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> MovingUp : stop above requested
    Idle --> MovingDown : stop below requested
    MovingUp --> DoorsOpen : reached a stop
    MovingDown --> DoorsOpen : reached a stop
    DoorsOpen --> MovingUp : more stops above
    DoorsOpen --> MovingDown : more stops below
    DoorsOpen --> Idle : no pending stops
    Idle --> Maintenance : admin
    Maintenance --> Idle : back in service
```

## High-Level Design

Two collaborating abstractions:

- **`ElevatorController`** acts as a **Mediator**: hall buttons and cars never
  talk to each other directly. The controller receives every hall call, asks the
  `SchedulingStrategy` which car should take it, and pushes a stop onto that
  car's queue. This keeps the M×N button/car wiring out of the domain objects.
- **`Elevator`** is a **State machine**. Each `ElevatorState` handles only the
  events legal in that state and returns the next state on each tick. `Idle`
  ignores `openDoors` mid-shaft; `MovingUp` knows to keep climbing to the next
  `upStops` entry; `DoorsOpen` dwells, then decides up/down/idle.

Each car drains its own queue with **LOOK**: keep going in the current direction,
serving every stop, until none remain that way, then reverse. That's why the
queue is split into `upStops` / `downStops` `NavigableSet`s — "next stop this
direction" is `upStops.ceiling(currentFloor)` in O(log n).

**GoF patterns applied — by name, with justification:**

| Pattern | Where | Why |
|---|---|---|
| **State** | `ElevatorState` hierarchy | Illegal transitions become impossible by construction; each state is a small, testable class. See [Behavioral Patterns II](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-ii/). |
| **Strategy** | `SchedulingStrategy` (nearest-car, SCAN/LOOK, destination-dispatch) | Dispatch policy is the thing most likely to change / be A/B-tested; swap it without touching cars. See [Behavioral Patterns I](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-i/). |
| **Mediator** | `ElevatorController` | Decouples hall buttons from cars; centralizes dispatch decisions. See [Behavioral Patterns III](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-iii/). |
| **Command** | `Request` / `HallRequest` / `CarRequest` as objects on a queue | Requests are reified so they can be queued, prioritized, and logged. See [Behavioral Patterns I](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-i/). |

> **Deep dive:** People conflate "the SCAN algorithm" with "the state machine."
> They're orthogonal. SCAN/LOOK decides the *order of stops*; the state machine
> decides *what a car is physically doing right now*. A car in `MovingUp` runs
> LOOK to pick its next stop; changing the scheduler never changes the states.

## Deep Dives & Bottlenecks

### Request-queue thread safety (the headline concurrency question)

Button presses (producers, many threads) mutate a car's stop set while its
control loop (one consumer) drains it. Unguarded `TreeSet` mutation from two
threads corrupts the tree.

**Fix — guard each car's queue:**

```java
class Elevator {
    private final NavigableSet<Integer> upStops = new TreeSet<>();
    private final ReentrantLock lock = new ReentrantLock();

    void addStop(int floor) {
        lock.lock();
        try { (floor > currentFloor ? upStops : downStops).add(floor); }
        finally { lock.unlock(); }
    }
    Integer nextStopUp() {
        lock.lock();
        try { return upStops.ceiling(currentFloor); }
        finally { lock.unlock(); }
    }
}
```

Per-car locking means cars never contend with each other — only a car's own
producers and its single consumer contend, and briefly. Alternatively, feed each
car a `BlockingQueue` of commands that the control loop drains, keeping all stop
mutation on one thread (the actor model) — no lock at all, at the cost of an
extra hop.

> **Pitfall:** Don't put one global lock around the whole controller. At 16 cars
> that serializes every button press behind every car's tick. Lock per car (or
> go lock-free per car with an actor mailbox).

### SCAN / LOOK vs FCFS — starvation and wait time

- **FCFS** serves requests in arrival order → the car yo-yos across the shaft,
  terrible average wait, but no starvation.
- **SCAN ("elevator algorithm")** sweeps to the top, then the bottom, serving
  everything en route. **LOOK** is SCAN that reverses as soon as no further
  stops exist in the current direction (doesn't run to the physical end).
  Bounded wait — every floor is visited each full sweep — so no starvation.
- **Destination dispatch** (modern high-rises): the passenger enters the
  destination *at the lobby panel before boarding*, so the controller groups
  passengers and assigns cars to minimize total travel. Higher throughput in
  up-rush; needs a different input model (a car call becomes known up front).

> **Deep dive — starvation:** Under LOOK, any pending stop is served within at
> most one full up-sweep plus one down-sweep, i.e. bounded by ~2M floor-steps.
> That's the argument that LOOK cannot starve a floor — state it as a bound, not
> a hand-wave.

### Dispatch: nearest-car vs cost-function

Naive "nearest car by floor distance" ignores direction: a car one floor below
but heading *up* is worse for a *down* call than a car three floors away already
heading down. A better `SchedulingStrategy` scores each car with a cost function:
distance + direction penalty + current load, and picks the min. This is where
`ScanLookStrategy` vs `DestinationDispatchStrategy` differ — same seam.

### Edge cases & extension points

- **Car fails mid-trip:** move it to `MaintenanceState`, then the controller
  **re-dispatches its pending hall calls** to other cars (car calls inside it are
  lost — passengers get out at the next safe floor).
- **Weight/capacity limit:** a full car skips further hall calls (stops only for
  car calls) until it lightens — a guard the scheduler consults.
- **Priority floors (VIP/freight):** a `PriorityScheduler` decorates the base
  strategy to pre-empt; the seam already exists.
- **Simulation for testing:** because a "tick" is explicit (`step()`), you can
  drive the whole system deterministically in tests with a virtual clock.

## Trade-offs

| Decision | Option A | Option B | Choice & reason |
|---|---|---|---|
| Car behavior modelling | `enum` + `switch` on state | State pattern classes | **State classes** — illegal transitions impossible, each state testable |
| Dispatch control | Central controller | Decentralized per-car bidding | **Central** for global optimum + simplicity; note it's a soft SPOF |
| Scheduling algorithm | FCFS | SCAN/LOOK / destination-dispatch | **LOOK default**, pluggable — bounded wait, no starvation |
| Queue concurrency | Global controller lock | Per-car lock / actor mailbox | **Per-car** — cars never contend; actor removes locks entirely |
| Stop storage | Single sorted set | Split up/down `NavigableSet` | **Split** — O(log n) "next stop in direction" for LOOK |

## Interview Follow-up Questions

1. **"Prove SCAN/LOOK won't starve a floor."**
   Every full sweep visits every floor in the swept direction, and LOOK reverses
   when no further stops remain. So any request is served within at most one
   up-sweep plus one down-sweep — a bound of ~2M steps, independent of how many
   requests arrive. Bounded wait ⇒ no starvation.

2. **"A button is pressed while the control loop is mid-move — data race?"**
   Guard each car's stop set with a per-car lock (or feed a `BlockingQueue` the
   loop drains, keeping all mutation single-threaded). Per-car isolation means
   cars never block each other.

3. **"Nearest car isn't always best — why, and what's better?"**
   Distance ignores direction and load. A car one floor away heading the wrong
   way is worse than a farther car already heading toward the call. Score cars
   with distance + direction penalty + load and pick the minimum — a different
   `SchedulingStrategy`, same seam.

4. **"Switch to destination dispatch without rewriting the cars."**
   Only the `SchedulingStrategy` and the input path change (destination entered
   at the lobby before boarding). The `Elevator` state machine is untouched
   because dispatch and state are orthogonal.

5. **"One car breaks down mid-trip — recover."**
   Transition it to `MaintenanceState` and have the controller re-dispatch its
   pending *hall* calls to healthy cars. Its internal car calls are dropped;
   passengers exit at the next serviced floor.

6. **"Add VIP/freight priority floors."**
   Wrap the base scheduler in a `PriorityScheduler` decorator that pre-empts or
   reserves a car for priority calls. No change to `Elevator` or existing
   strategies.

7. **"How do you unit-test something this stateful?"**
   Make `step()` an explicit tick driven by an injectable clock, so tests advance
   time deterministically and assert state transitions. State classes are small
   and independently testable.

8. **"Is the central controller a single point of failure?"**
   Yes, softly — it's the dispatch brain. In a real deployment you'd run a
   standby controller and keep per-car control loops autonomous enough to finish
   their current queue if the controller blips.

## Resources

- [Refactoring.Guru — State pattern](https://refactoring.guru/design-patterns/state) — the model for the car's `Idle/Moving/DoorsOpen/Maintenance` machine.
- [Refactoring.Guru — Strategy pattern](https://refactoring.guru/design-patterns/strategy) — for making SCAN/LOOK/destination-dispatch pluggable.
- [Wikipedia — Elevator (disk-scheduling) algorithm](https://en.wikipedia.org/wiki/Elevator_algorithm) — SCAN vs LOOK vs C-SCAN, the same math as disk head scheduling.
- [The Elevator Problem — destination dispatch overview (Otis/Kone explainers)](https://en.wikipedia.org/wiki/Destination_dispatch) — why modern high-rises take the destination before you board.
- [awesome-low-level-design — Elevator System](https://github.com/ashishps1/awesome-low-level-design/tree/main/solutions/java/src/elevatorsystem) — a reference class breakdown to compare against.
- [Java `BlockingQueue` docs](https://docs.oracle.com/en/java/javase/17/docs/api/java.base/java/util/concurrent/BlockingQueue.html) — the primitive behind the actor-style, lock-free request intake.
