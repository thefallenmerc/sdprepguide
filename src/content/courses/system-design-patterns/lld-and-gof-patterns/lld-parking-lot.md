---
title: "LLD: Parking Lot"
description: "Senior LLD walkthrough: vehicle/spot fitment, ticketing, pluggable pricing and allocation strategies, and the last-spot race condition."
order: 9
status: complete
chapterType: problem
difficulty: beginner
tags: [lld, ood, strategy-pattern, factory-pattern, concurrency]
companies: [Amazon, Flipkart, Ola, Goldman-Sachs, Uber]
---

## Problem Statement

Design the software for a **multi-floor parking lot**. Vehicles of different
sizes enter through one of several gates, are assigned a compatible spot, and
receive a ticket. On exit they pay a fee computed from the parked duration and
vehicle type. The design must let a business tune **pricing** and **allocation
policy** without editing core logic, and must correctly handle two cars racing
for the last free spot.

This is the canonical LLD warm-up. Interviewers use it to see whether you can
turn a fuzzy real-world object into a clean class model, apply the right GoF
patterns *by name and for a reason*, and reason about thread safety — not to
see whether you can enumerate every feature of a real garage.

> **Interview tip:** Spend the first two minutes nailing scope out loud. "I'll
> model one physical lot, in-process, multi-threaded, with pluggable pricing
> and allocation. I'll skip license-plate OCR and the payment-gateway
> integration behind an interface." Bounding the problem is itself a signal.

## Functional Requirements

- Park a vehicle (motorcycle, car, truck/van) into a **compatible** spot type
  and issue a `Ticket`.
- Unpark on ticket presentation: compute the fee, take payment, free the spot,
  and return a `Receipt`.
- Support multiple **entry and exit gates** operating concurrently.
- Report real-time availability per spot type / per floor ("Lot Full" sign).
- Admin operations: add floors and spots, change the pricing strategy, change
  the allocation strategy.

**Out of scope (state explicitly):** reservations, EV charging, valet, and the
external payment processor internals — all left as extension points below.

## Non-Functional Requirements

- **Extensible (OCP):** new vehicle types, spot types, pricing rules, and
  allocation strategies must plug in without modifying existing classes.
- **Thread-safe:** concurrent `park` calls from different gates must never
  double-assign one spot.
- **Low latency:** assignment is an O(1)–O(log n) operation, never a full scan
  of every spot on every request.
- **Testable:** pricing and allocation are pure, injectable units.

## Capacity Estimation

For LLD, "capacity" means **object counts, concurrency, and data-structure
sizing**, not QPS math.

- **Scale:** ~5 floors × ~200 spots = ~1,000 `ParkingSpot` objects. Trivially
  fits in memory; no database needed for the core model. In a real system the
  spot inventory and tickets would live in Postgres/Redis — call that out as
  the boundary where this in-process design ends.
- **Concurrency:** assume a single process, multi-threaded, with one thread per
  gate — say 4 entry + 4 exit gates → **8 concurrent mutators** of shared spot
  state. This is small, so a coarse lock is *correct*; the interesting question
  is how to keep it from becoming a bottleneck (see Deep Dives).
- **Availability index:** to answer "any car spot free?" in O(1), keep a
  per-`SpotType` count or a free-list, updated under the same lock that assigns
  spots. Roughly 3 spot types × 5 floors = 15 counters — negligible.
- **Ticket volume:** even at 1,000 spots turning over every 30 min, that's
  ~48k tickets/day — an in-memory `ConcurrentHashMap<ticketId, Ticket>` is
  fine; archival is a separate concern.

## API Design

The public surface is a small facade plus injectable strategies.

```java
interface ParkingLotService {
    Ticket park(Vehicle vehicle) throws NoSpotAvailableException;
    Receipt unpark(String ticketId, PaymentMethod method);
    int availableCount(SpotType type);           // for the "Full" sign
}

// Strategy seams (set at construction or via admin)
interface SpotAllocationStrategy {
    Optional<ParkingSpot> allocate(List<Floor> floors, Vehicle v);
}
interface PricingStrategy {
    Money price(Ticket ticket, Instant exitTime);
}

// Admin
interface ParkingLotAdmin {
    void addFloor(Floor floor);
    void setPricingStrategy(PricingStrategy s);
    void setAllocationStrategy(SpotAllocationStrategy s);
}
```

A `Ticket` is an immutable value object: `{ticketId, spotId, vehicleType,
entryGateId, entryTime}`. The exit flow reads it, prices it, and produces a
`Receipt`.

## Data Model

```mermaid
classDiagram
    class ParkingLotService {
        -List~Floor~ floors
        -SpotAllocationStrategy allocation
        -PricingStrategy pricing
        -Map~String,Ticket~ activeTickets
        +park(Vehicle) Ticket
        +unpark(String, PaymentMethod) Receipt
        +availableCount(SpotType) int
    }
    class Floor {
        -int level
        -List~ParkingSpot~ spots
    }
    class ParkingSpot {
        -String id
        -SpotType type
        -boolean occupied
        -Vehicle current
        +tryOccupy(Vehicle) boolean
        +vacate() void
    }
    class Vehicle {
        <<abstract>>
        -String plate
        +type() VehicleType
    }
    class Motorcycle
    class Car
    class Truck
    class Ticket {
        <<value object>>
        -String ticketId
        -String spotId
        -Instant entryTime
    }
    class Receipt
    class SpotType {
        <<enum>>
        SMALL
        MEDIUM
        LARGE
    }
    class VehicleType {
        <<enum>>
        MOTORCYCLE
        CAR
        TRUCK
    }
    class SpotAllocationStrategy {
        <<interface>>
        +allocate(List~Floor~, Vehicle) Optional~ParkingSpot~
    }
    class PricingStrategy {
        <<interface>>
        +price(Ticket, Instant) Money
    }
    class VehicleFactory {
        +create(VehicleType, String) Vehicle
    }

    ParkingLotService "1" o-- "*" Floor : composition
    Floor "1" o-- "*" ParkingSpot : composition
    ParkingSpot "0..1" --> "0..1" Vehicle : holds
    Vehicle <|-- Motorcycle
    Vehicle <|-- Car
    Vehicle <|-- Truck
    ParkingLotService --> SpotAllocationStrategy : uses
    ParkingLotService --> PricingStrategy : uses
    ParkingLotService ..> Ticket : issues
    ParkingLotService ..> Receipt : issues
    VehicleFactory ..> Vehicle : creates
    ParkingSpot --> SpotType
    Vehicle --> VehicleType
```

**Fitment** is the one modelling decision worth defending. Two options:

1. **Polymorphic** — each `Vehicle` exposes `canFitIn(SpotType)`.
2. **Data-driven** — a compatibility matrix `Map<VehicleType, Set<SpotType>>`.

Prefer the **matrix**: a motorcycle fits SMALL/MEDIUM/LARGE, a car fits
MEDIUM/LARGE, a truck fits LARGE only. Encoding it as data means adding a new
vehicle or spot type is a config change, not a code change — cleanly honoring
OCP. Polymorphism scatters the same knowledge across N subclasses.

## High-Level Design

The `ParkingLotService` is a **Facade** over floors, spots, and strategies. The
`park` flow:

1. `VehicleFactory` constructs the right `Vehicle` subtype from the gate input.
2. `SpotAllocationStrategy.allocate()` picks a compatible free spot.
3. The service atomically occupies it, issues a `Ticket`, decrements the
   availability counter.

The `unpark` flow reverses it: look up the ticket, `PricingStrategy.price()`,
take payment, `vacate()` the spot, increment the counter, return a `Receipt`.

**GoF patterns applied — say each by name and justify it:**

| Pattern | Where | Why |
|---|---|---|
| **Strategy** | `PricingStrategy` (hourly, flat, tiered, surge), `SpotAllocationStrategy` (nearest, random, floor-fill) | The two policies most likely to change per-business; swapping them must not touch the lot. See [Behavioral Patterns I](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-i/). |
| **Factory Method** | `VehicleFactory` (and optionally a `SpotFactory`) | Centralizes construction so gates don't `switch` on type. See [Creational Patterns](/courses/system-design-patterns/lld-and-gof-patterns/creational-patterns/). |
| **Singleton** | `ParkingLotService` — one instance per physical lot | Contentious; discussed below. Covered in [Creational Patterns](/courses/system-design-patterns/lld-and-gof-patterns/creational-patterns/). |
| **Facade** | `ParkingLotService` itself | Hides floors/spots/strategy wiring behind `park`/`unpark`. See [Structural Patterns I](/courses/system-design-patterns/lld-and-gof-patterns/structural-patterns-i/). |

> **Deep dive:** The Strategy seam is the whole point of the problem. A junior
> writes `if (peakHour) fee *= 1.5` inside `unpark`. A senior injects a
> `SurgePricingStrategy` that *decorates* the base strategy — so surge, EV
> surcharge, and loyalty discounts compose instead of tangling into one method.

## Deep Dives & Bottlenecks

### The last-spot race (the headline concurrency question)

Two cars arrive at two gates when exactly one spot remains. Both allocation
calls read `occupied == false`, both proceed to occupy — a double-assignment
bug. The fix must make **check-and-set atomic**.

**Option A — CAS on the spot (fine-grained, preferred).** Make occupancy a
compare-and-set:

```java
class ParkingSpot {
    private final AtomicReference<Vehicle> current = new AtomicReference<>(null);
    boolean tryOccupy(Vehicle v) { return current.compareAndSet(null, v); }
    void vacate() { current.set(null); }
}
```

Allocation iterates candidate spots and calls `tryOccupy`; the loser's CAS
fails and it moves to the next candidate. No global lock, so gates on different
floors never contend.

**Option B — coarse lock.** A single `synchronized`/`ReentrantLock` around the
whole `allocate + occupy` block. Correct and dead simple; at 8 gates the
contention is negligible. Perfectly defensible for this scale — say so, then
mention you'd shard the lock per floor if the lot were 50× larger.

**Option C — concurrent free-list.** Keep a `ConcurrentLinkedQueue<ParkingSpot>`
of free spots per `SpotType`; `poll()` is atomic. Elegant, but you lose
"nearest spot" ordering unless the queue is kept sorted.

> **Pitfall:** Guarding the availability *counter* with an atomic but the spot
> occupancy with a separate lock creates a torn state — the counter can say
> "1 free" after the spot is taken. Update both under the *same* atomic action,
> or derive the count from the spots rather than storing it twice.

### Other edge cases

- **Lost ticket:** can't compute duration. Charge a flat penalty (a
  `LostTicketPricingStrategy`) using the max daily rate from `entryTime` unknown
  → assume worst-case since lot open.
- **Payment fails at exit:** keep the spot occupied and the ticket open; do not
  vacate until payment settles. Model payment behind a `PaymentProcessor`
  interface so retries/refunds live outside the state flow.
- **Overstay / no spot on entry:** `park` throws `NoSpotAvailableException`; the
  gate shows "Lot Full" driven by `availableCount`.

### Extension points ("now add X")

- **EV charging spots:** new `SpotType.EV` + a matrix row; a
  `ChargingSpot` may add a `startCharging()` hook. No core change.
- **Reservations:** an allocation strategy that reserves against a hold table;
  the seam already exists.
- **Multi-lot federation:** wrap N `ParkingLotService` instances behind a
  router that picks a lot by geography — the Facade composes upward cleanly.

## Trade-offs

| Decision | Option A | Option B | Choice & reason |
|---|---|---|---|
| Fitment logic | Polymorphic `canFitIn` | Data matrix | **Matrix** — OCP for new types without new code |
| Spot assignment atomicity | Global lock | Per-spot CAS | **CAS** at scale, lock is fine at 8 gates — state the pivot point |
| Availability count | Stored counter | Derived from spots | **Stored, updated atomically** for O(1) reads; guard torn state |
| `ParkingLotService` lifecycle | Singleton | DI-managed single instance | **DI single instance** — testable, avoids global mutable state |
| Nearest-spot lookup | Scan on demand | Pre-sorted free-list index | **Index** if "nearest" matters; scan is fine for small lots |

> **Interview tip:** On Singleton, push back gracefully. "A physical lot is
> naturally one instance, but I'd rather inject a single instance via the
> container than hard-code `getInstance()` — it keeps the class testable and
> avoids hidden global state." That nuance separates SDE-3 from SDE-2.

## Interview Follow-up Questions

1. **"Two cars race for the last spot — walk me through your fix."**
   Make occupancy a compare-and-set (`AtomicReference<Vehicle>.compareAndSet`).
   The loser's CAS returns false and it tries the next candidate. No global lock
   needed, so different floors never contend.

2. **"Add surge pricing during peak hours without touching existing code."**
   Wrap the base `PricingStrategy` in a `SurgePricingDecorator` that multiplies
   the result within a time window. Because pricing is a Strategy behind an
   interface, this composes with existing rules — OCP satisfied.

3. **"How would you support EV charging spots?"**
   Add `SpotType.EV`, a matrix row, and optionally a `ChargingSpot` subclass
   with `startCharging()`. Allocation and pricing seams already exist, so core
   classes are untouched.

4. **"Is Singleton the right call for the lot?"**
   One physical lot is naturally single-instance, but hard-coded `getInstance()`
   creates global mutable state that's hard to test and fake. Prefer a single
   DI-managed instance; keep the *constraint* (one lot) without the *pattern's*
   downsides.

5. **"A customer loses their ticket — how do you charge them?"**
   Fall back to a `LostTicketPricingStrategy`: flat penalty plus the max rate
   since the lot opened (worst-case duration). The Strategy seam absorbs this
   without special-casing `unpark`.

6. **"How do you make availability O(1) instead of scanning?"**
   Keep a per-`SpotType` counter updated under the same atomic action that
   occupies/vacates a spot, so reads are O(1) and can never go torn.

7. **"How would you scale this to 500 floors?"**
   Shard the allocation lock per floor (or per spot type per floor), keep
   per-floor free-lists, and let each gate's allocation strategy pick a floor
   first. The CAS-per-spot design already scales; only the indexing changes.

8. **"Where does a database enter this design?"**
   Spot inventory, active tickets, and payments would move to durable storage
   (Postgres for tickets/payments, Redis for the availability index) once you
   need multi-process gates or crash recovery. The in-process model is the
   boundary you'd swap behind the same interfaces.

## Resources

- [Refactoring.Guru — Strategy pattern](https://refactoring.guru/design-patterns/strategy) — the cleanest explanation of the pricing/allocation seam, with runnable examples.
- [Refactoring.Guru — Factory Method](https://refactoring.guru/design-patterns/factory-method) — for the `VehicleFactory` decision and when a factory beats a `switch`.
- [awesome-low-level-design — Parking Lot](https://github.com/ashishps1/awesome-low-level-design/tree/main/solutions/java/src/parkinglot) — a widely-referenced reference implementation to compare your class breakdown against.
- [Java `AtomicReference` / `compareAndSet` docs](https://docs.oracle.com/en/java/javase/17/docs/api/java.base/java/util/concurrent/atomic/AtomicReference.html) — the exact primitive behind the lock-free last-spot fix.
- [Grokking the Object Oriented Design Interview — Parking Lot](https://www.designgurus.io/course/grokking-the-object-oriented-design-interview) — the canonical interview framing many companies base their prompt on.
