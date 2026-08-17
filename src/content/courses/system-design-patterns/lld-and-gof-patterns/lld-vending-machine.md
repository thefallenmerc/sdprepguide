---
title: "LLD: Vending Machine"
description: "The canonical State-pattern problem: idle/has-money/dispensing states as classes, inventory, coin handling and optimal change, and the State-vs-switch argument."
order: 11
status: complete
chapterType: problem
difficulty: beginner
tags: [lld, state-pattern, inventory, machine-coding, strategy-pattern]
companies: [Amazon, PayPal, Samsung, Zeta, Atlassian]
---

## Problem Statement

Design a **vending machine**: a user inserts coins/notes, selects a product, and
the machine dispenses it plus any change. If funds are insufficient the machine
waits; if a slot is empty it refuses that selection; an admin can restock and
collect cash. The design must make **illegal operations impossible** — you can't
dispense from an idle machine or insert money into one that's mid-dispense.

This is *the* textbook problem for the **State pattern**. The entire interview
hinges on whether you model the machine as a set of state classes that each
handle only their legal events — or as one method full of nested `if`s that you
then have to defend. Get the state machine right and everything else (inventory,
change-making) is straightforward.

> **Interview tip:** Lead with the state machine. Draw the states and legal
> transitions first, *then* hang inventory and payment off it. If you start with
> `insertMoney()` logic before naming the states, you've already lost the plot
> the interviewer is testing.

## Functional Requirements

- **Insert money** (coins/notes of allowed denominations), incrementally.
- **Select a product** by slot code; reject if out of stock or funds
  insufficient.
- **Dispense** the product and **return optimal change**.
- **Cancel / refund**: return all inserted money before dispensing.
- **Admin**: `restock(code, qty)`, `refillCoins`, `collectCash`.

## Non-Functional Requirements

- **Illegal transitions impossible by construction** — the type system / state
  object refuses `dispense()` from `Idle`, not a runtime `if`.
- **Extensible payment** (coins today; card/UPI later) without editing the state
  classes (OCP).
- **Correct change** for the machine's actual coin float, or a clean refusal.
- **Auditable**: cash in the register always reconciles with sales.

## Capacity Estimation

For LLD, "capacity" is the **object model and state space**, not throughput.

- **Scale:** one physical machine, ~30–50 SKUs (slots), a handful of coin
  denominations. Everything is in-memory; there is no QPS problem.
- **State space:** 5 states (`Idle`, `HasMoney`, `Dispensing`, `OutOfService`,
  and an implicit `NoStock`/reject handled within selection). Small enough to
  enumerate and test every transition exhaustively.
- **Concurrency:** a vending machine is **single-user by physics** — one person
  at the panel. So the design is effectively single-threaded; you do *not* need
  locks around the state, and saying so (rather than reflexively adding
  `synchronized`) is a maturity signal. The one caveat: an admin restock event
  could land while a user transacts — model that as an event the current state
  handles, not as shared-memory concurrency.
- **Register sizing:** denomination → count map, a dozen entries. Change-making
  runs over ≤ ~6 denominations, so even DP change is trivially cheap.

## API Design

The public surface is deliberately tiny — the *machine* delegates every call to
its current state.

```java
class VendingMachine {                 // the Context
    void insertMoney(Coin coin);
    void selectProduct(String code);
    void dispense();
    void cancel();                      // refund
    // admin
    void restock(String code, int qty);
    void collectCash();
    void setState(VendingState s);      // used by states to transition
}

interface VendingState {               // one method per possible event
    void insertMoney(Coin coin);
    void selectProduct(String code);
    void dispense();
    void cancel();
}
```

Every state implements all four events; states that shouldn't respond to an event
throw `IllegalStateException` or no-op **uniformly** — that uniformity is the
payoff over scattered `if`s.

## Data Model

```mermaid
classDiagram
    class VendingMachine {
        -VendingState state
        -Inventory inventory
        -CashRegister register
        -int balance
        -String selectedCode
        +insertMoney(Coin) void
        +selectProduct(String) void
        +dispense() void
        +cancel() void
        +setState(VendingState) void
    }
    class VendingState {
        <<interface>>
        +insertMoney(Coin) void
        +selectProduct(String) void
        +dispense() void
        +cancel() void
    }
    class IdleState
    class HasMoneyState
    class DispensingState
    class OutOfServiceState
    class Inventory {
        -Map~String,Slot~ slots
        +isAvailable(String) boolean
        +price(String) int
        +deduct(String) Product
        +restock(String, int) void
    }
    class Slot {
        -String code
        -Product product
        -int quantity
        -int price
    }
    class CashRegister {
        -Map~Coin,Integer~ float
        +canMakeChange(int) boolean
        +makeChange(int) List~Coin~
        +deposit(List~Coin~) void
    }
    class Product {
        -String name
    }
    class Coin {
        <<enum>>
        PENNY
        NICKEL
        DIME
        QUARTER
        DOLLAR
    }
    class PaymentStrategy {
        <<interface>>
        +collect(int) boolean
    }

    VendingMachine --> VendingState : current
    VendingState <|.. IdleState
    VendingState <|.. HasMoneyState
    VendingState <|.. DispensingState
    VendingState <|.. OutOfServiceState
    VendingMachine "1" o-- "1" Inventory
    VendingMachine "1" o-- "1" CashRegister
    Inventory "1" o-- "*" Slot
    Slot --> Product
    CashRegister --> Coin
    VendingMachine ..> PaymentStrategy : uses
```

### State transition diagram

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> HasMoney : insertMoney
    HasMoney --> HasMoney : insertMoney
    HasMoney --> Idle : cancel (refund)
    HasMoney --> Dispensing : selectProduct (funds ok, in stock)
    HasMoney --> HasMoney : selectProduct (insufficient / no change)
    Dispensing --> Idle : dispense + return change
    Idle --> OutOfService : admin / all slots empty
    OutOfService --> Idle : restock
```

## High-Level Design

`VendingMachine` is the **Context**. It holds the money balance, the selected
code, the `Inventory`, the `CashRegister`, and — crucially — a reference to its
**current `VendingState`**. Every public method is one line: delegate to the
state. The states drive transitions by calling `machine.setState(...)`.

Walk the happy path:

1. `Idle.insertMoney(coin)` → adds to balance, `setState(HasMoney)`.
2. `HasMoney.insertMoney(coin)` → keeps accumulating, stays `HasMoney`.
3. `HasMoney.selectProduct(code)` → checks stock + `balance >= price` +
   `register.canMakeChange(balance - price)`. If all pass → `setState(Dispensing)`.
4. `Dispensing.dispense()` → `inventory.deduct(code)`, `register.makeChange(...)`,
   return product + change, reset balance, `setState(Idle)`.

**GoF patterns applied — named and justified:**

| Pattern | Where | Why |
|---|---|---|
| **State** | `VendingState` hierarchy | The core of the problem: each state handles only its legal events; illegal ones are refused uniformly. See [Behavioral Patterns II](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-ii/). |
| **Strategy** | `PaymentStrategy` (coins, card, UPI); greedy-vs-DP change algorithm | New payment types and change algorithms plug in without touching states. See [Behavioral Patterns I](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-i/). |
| **Singleton** | one machine instance | Optional, and prefer a DI-managed single instance over `getInstance()`. See [Creational Patterns](/courses/system-design-patterns/lld-and-gof-patterns/creational-patterns/). |
| **Facade** | `VendingMachine` fronting inventory + register + state | Callers press buttons; wiring is hidden. See [Structural Patterns I](/courses/system-design-patterns/lld-and-gof-patterns/structural-patterns-i/). |

## Deep Dives & Bottlenecks

### The State-vs-nested-`if` argument (the headline question)

The interviewer *will* ask "why not just a `switch` on an enum?" Have the full
answer ready.

A naive version stores `enum Status` and every method opens with a giant
conditional:

```java
void dispense() {
    if (status == IDLE)        throw new IllegalStateException("no selection");
    else if (status == HAS_MONEY) throw new IllegalStateException("not selected");
    else if (status == DISPENSING) { /* real logic */ }
    // ...repeat this ladder in insertMoney, selectProduct, cancel
}
```

Problems that compound as the machine grows:

- **The transition logic is smeared across four methods.** To understand
  `Dispensing`, you read scattered branches in `insertMoney`, `selectProduct`,
  `dispense`, and `cancel`. With the State pattern, everything `Dispensing`
  does lives in one `DispensingState` class.
- **Adding a state (e.g. `Refunding`) means editing every method** and its
  `if`-ladder — a shotgun edit that risks the existing states (violates OCP).
  With State, you add one class and wire its transitions.
- **Illegal transitions are runtime `if`s you can forget.** With State, an event
  a state doesn't override falls to a base `IllegalStateException` — impossible
  to *silently* mishandle.

> **Deep dive:** The honest counterpoint — for a truly fixed, tiny machine
> (4 states, never changing), an `enum` + `switch` is *less* code and easier to
> read at a glance. State earns its keep when the state set grows or transitions
> get complex. Say this out loud: knowing *when the pattern is overkill* is a
> stronger signal than reflexively applying it.

### Change-making: greedy vs DP, and exact-change failure

Given change amount `C` and the register's coin float, return coins.

- **Greedy** (largest coin first) is correct for *canonical* systems (US coins:
  1/5/10/25) but **fails for arbitrary denomination sets** — e.g. coins {1, 3, 4}
  making 6: greedy gives 4+1+1 (3 coins), optimal is 3+3 (2 coins).
- **DP / bounded coin-change** handles arbitrary sets and respects **limited coin
  counts** in the float — which greedy ignores entirely.

The subtle, correct behavior: **check `canMakeChange(balance - price)` *before*
transitioning to `Dispensing`**, not after. If the register can't make change,
stay in `HasMoney` and tell the user to insert exact change or cancel — never
dispense and owe money.

> **Pitfall:** Deducting inventory *before* confirming change exists leaves a
> phantom "sold" item and a stuck transaction. Order the checks: stock →
> sufficient funds → change available → *then* dispense. All-or-nothing.

### Concurrency — the mature answer

A vending machine has one panel and one user; the state is **not** shared across
threads, so **no locks are needed** on the transaction path. The only cross-actor
event is an admin restock/collect. Model it as an event handled by the current
state (e.g. `restock` is legal from any state and just mutates inventory), not as
a memory-visibility problem. Volunteering "I don't need `synchronized` here, and
here's why" beats sprinkling locks defensively.

### Extension points ("now add X")

- **Card / UPI payment:** implement `PaymentStrategy`; `HasMoneyState` calls
  `strategy.collect(price)`. **No state class changes** — the transitions are
  identical, only the money source differs.
- **Persistence across power loss:** snapshot `{state, balance, selectedCode}`
  via a **Memento** so an interrupted transaction resumes or refunds on reboot.
  See [Behavioral Patterns III](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-iii/).
- **Telemetry / low-stock alerts:** attach an **Observer** to `Inventory.deduct`
  that fires a restock alert below a threshold. See [Behavioral Patterns I](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-i/).

## Trade-offs

| Decision | Option A | Option B | Choice & reason |
|---|---|---|---|
| State modelling | `enum` + `switch` | State pattern classes | **State** for growth/testability; concede `enum` wins for a fixed 4-state machine |
| Change algorithm | Greedy | DP / bounded coin-change | **DP** — correct for arbitrary denominations *and* limited float; greedy silently mis-serves |
| When to check change | After dispense | Before transition to `Dispensing` | **Before** — never dispense while owing change |
| Payment coupling | Money logic inside states | `PaymentStrategy` seam | **Strategy** — card/UPI added without touching states |
| Concurrency | Lock everything | No locks (single-user) | **No locks** — one panel, one user; state isn't shared |

## Interview Follow-up Questions

1. **"Why the State pattern over an `enum` and a `switch`?"**
   State co-locates all of one state's behavior in one class, makes adding a
   state an add-a-class (OCP) instead of a shotgun edit, and refuses illegal
   events via a base method instead of forgettable runtime `if`s. For a fixed
   tiny machine, though, `enum`+`switch` is legitimately simpler — I'd say so.

2. **"Add card payment without touching the state classes."**
   Introduce a `PaymentStrategy` interface; `HasMoneyState` calls
   `strategy.collect(price)`. Coins, card, and UPI are just different strategies
   — the transitions are unchanged, so no state class is modified.

3. **"The machine can't make exact change — what happens?"**
   Check `canMakeChange(balance - price)` *before* entering `Dispensing`. If it
   fails, stay in `HasMoney` and prompt for exact change or cancel. Never
   dispense while owing money.

4. **"Why can greedy change be wrong?"**
   Greedy is optimal only for canonical denominations. For sets like {1, 3, 4},
   making 6 greedily gives three coins (4+1+1) vs the optimal two (3+3). Greedy
   also ignores the *limited* coin counts in the float. DP handles both.

5. **"Do you need thread safety here?"**
   No — one physical panel means one user, so the transaction state isn't shared
   across threads and needs no locks. The only cross-actor event is admin
   restock, which I model as an event the current state handles.

6. **"Persist state across a power cut mid-transaction."**
   Snapshot `{state, balance, selectedCode}` with a Memento on each transition.
   On reboot, restore it and either resume or auto-refund, so no money or item
   is lost.

7. **"Alert operations when a slot runs low."**
   Attach an Observer to `Inventory.deduct`; when quantity crosses a threshold it
   emits a restock event. The inventory doesn't need to know who's listening.

8. **"Walk the transaction check order and defend it."**
   Stock available → funds sufficient → change makeable → *then* deduct and
   dispense. Any earlier deduction risks a phantom sale or a stuck transaction;
   the flow must be all-or-nothing.

## Resources

- [Refactoring.Guru — State pattern](https://refactoring.guru/design-patterns/state) — the definitive walkthrough; its example is essentially this machine.
- [Head First Design Patterns — Gumball Machine (State chapter)](https://www.oreilly.com/library/view/head-first-design/0596007124/) — the same problem, the clearest side-by-side of `switch` vs State.
- [Refactoring.Guru — Strategy pattern](https://refactoring.guru/design-patterns/strategy) — for the `PaymentStrategy` and change-algorithm seams.
- [Coin Change (DP) — problem & solution](https://leetcode.com/problems/coin-change/) — the exact algorithm behind optimal change with limited denominations.
- [awesome-low-level-design — Vending Machine](https://github.com/ashishps1/awesome-low-level-design/tree/main/solutions/java/src/vendingmachine) — a reference implementation to compare your state classes against.
