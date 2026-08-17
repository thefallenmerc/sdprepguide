---
title: "LLD: Car Rental System"
description: "Search availability over date ranges, prevent double-booking on overlapping intervals, and price with pluggable Strategy."
order: 18
status: complete
chapterType: problem
difficulty: intermediate
tags: [lld, reservation, inventory, strategy-pattern, concurrency]
companies: [Zoomcar, Uber, Amazon, Avis, "Booking.com"]
---

## Problem Statement

Design a **car rental platform**: an inventory of vehicles across multiple branches and categories (economy, SUV, luxury), searchable by branch and **date range**; customers reserve a vehicle for a time window, pick it up, and return it (possibly to another branch), with billing that varies by duration and season and can add damage charges.

Two things make this harder than a static catalog LLD and are where the interview lives: the **reservation-overlap problem** (a vehicle can't be booked for two overlapping windows) and the **concurrency race** (two customers trying to book the same car for overlapping dates at the same instant). Pricing is the natural home for the **Strategy** pattern (daily/weekly/seasonal).

## Functional Requirements

- **Search** available vehicles by branch, type/category, and `[from, to]` date range.
- **Reserve / modify / cancel** a booking for a date range.
- **Pickup** and **return**, potentially at a different branch (one-way rental).
- **Billing**: base rate by type and duration, seasonal surcharge, late-return fee, add-ons (insurance, GPS, child seat), damage assessment at return.
- **Membership**: loyalty tiers with discounts.

## Non-Functional Requirements

- **No double-booking**: overlapping reservations on the same physical vehicle are impossible, even under concurrent requests.
- **Extensible pricing**: new pricing schemes (weekend, holiday, corporate) addable without editing existing code.
- **Extensible vehicle types**: adding a category shouldn't ripple through search and billing.
- **Consistency over availability** at the moment of booking — better to reject a racing second booking than to confirm two.

## Capacity Estimation

"Scale & Constraints" for LLD = object counts, index design, and concurrency.

- **Objects**: ~100 branches × ~200 vehicles ≈ 20k vehicles; reservations accumulate over time (say 1–2M/year) but only *active/future* ones matter for availability checks.
- **The core query is (vehicle, date-range) overlap.** A linear scan of all reservations per search is O(reservations); instead keep, **per vehicle**, a sorted structure of its booked intervals (a `TreeMap` keyed by start time, or an interval tree). Overlap check is then O(log n) — find the neighbor interval and test boundaries.
- **Search granularity**: category-level search fans out across many vehicles; index reservations by `(branchId, category)` first to prune, then interval-check the survivors.
- **Concurrency hotspot**: a single popular vehicle (or a scarce category at a branch) over a peak weekend. Two bookings for overlapping windows must be serialized on that vehicle's calendar. See [optimistic vs pessimistic locking](/courses/system-design-patterns/concurrency-patterns/optimistic-vs-pessimistic-locking/).

## API Design

```java
interface SearchService {
  List<Vehicle> searchAvailable(BranchId branch, VehicleType type,
                                DateRange range);
}

interface ReservationService {
  Reservation create(VehicleId vehicle, UserId user, DateRange range);
  Reservation reserveCategory(BranchId b, VehicleType t, DateRange range); // assign unit later
  void        modify(ReservationId id, DateRange newRange);
  void        cancel(ReservationId id);
}

interface RentalLifecycle {
  void    pickup(ReservationId id);                 // -> ACTIVE
  Invoice returnVehicle(ReservationId id, DamageReport dmg); // -> COMPLETED
}

interface PricingStrategy {                          // Strategy
  Money price(Vehicle v, DateRange range, Membership m);
}

// Value object with the overlap primitive
record DateRange(LocalDate from, LocalDate to) {
  boolean overlaps(DateRange o) {
    return from.isBefore(o.to) && o.from.isBefore(to);   // half-open [from,to)
  }
}
```

## Data Model

```mermaid
classDiagram
  class RentalSystem {
    +searchAvailable()
    +createReservation()
    +pickup()
    +returnVehicle()
  }
  class Branch {
    -BranchId id
    -Location location
    -List~Vehicle~ fleet
  }
  RentalSystem "1" --> "*" Branch
  Branch "1" --> "*" Vehicle

  class Vehicle {
    -VehicleId id
    -VehicleType type
    -VehicleStatus status
    -VehicleCalendar calendar
    -int version
  }
  class VehicleCalendar {
    -TreeMap~LocalDate,Reservation~ intervals
    +isFree(DateRange) bool
    +book(Reservation)
  }
  Vehicle "1" --> "1" VehicleCalendar

  class Reservation {
    -ReservationId id
    -Vehicle vehicle
    -User user
    -DateRange range
    -ReservationStatus status
  }
  Vehicle "1" --> "*" Reservation
  User "1" --> "*" Reservation

  class PricingStrategy {
    <<interface>>
    +price(Vehicle, DateRange, Membership) Money
  }
  PricingStrategy <|.. DailyPricing
  PricingStrategy <|.. WeeklyPricing
  PricingStrategy <|.. SeasonalPricing
  Reservation --> PricingStrategy

  class Invoice {
    -Money base
    -Money addOns
    -Money lateFee
    -Money damage
  }
  Reservation --> Invoice

  class VehicleType {
    <<enumeration>>
    ECONOMY
    SUV
    LUXURY
    VAN
  }
  class ReservationStatus {
    <<enumeration>>
    PENDING
    CONFIRMED
    ACTIVE
    COMPLETED
    CANCELLED
    NO_SHOW
  }
```

## High-Level Design

**Reservation lifecycle is a state machine.** A booking moves `PENDING → CONFIRMED → ACTIVE → COMPLETED`, with `CANCELLED` and `NO_SHOW` as terminal off-ramps. `pickup` gates `CONFIRMED → ACTIVE`; `returnVehicle` gates `ACTIVE → COMPLETED` and produces the invoice. Modeling it explicitly (State pattern, or a guarded enum transition table) prevents illegal moves like returning a vehicle that was never picked up. See [Behavioral Patterns II — State](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-ii/).

```mermaid
stateDiagram-v2
  [*] --> PENDING
  PENDING --> CONFIRMED: payment ok
  PENDING --> CANCELLED: user cancels
  CONFIRMED --> ACTIVE: pickup
  CONFIRMED --> NO_SHOW: window elapsed
  CONFIRMED --> CANCELLED: user cancels
  ACTIVE --> COMPLETED: returnVehicle + invoice
  COMPLETED --> [*]
```

**Strategy for pricing.** Daily, weekly, and seasonal schemes are interchangeable `PricingStrategy` implementations selected at booking time; a `SeasonalPricing` can decorate a base daily rate with a surcharge. Adding "holiday" or "corporate" pricing is a new class, no edits — the Open/Closed payoff. Membership discounts layer on as another strategy or a decorator. See [Behavioral Patterns I — Strategy](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-i/).

**Factory for vehicles.** A `VehicleFactory` builds the right subtype/attributes per `VehicleType`, keeping construction logic out of the services. See [Creational Patterns — Factory](/courses/system-design-patterns/lld-and-gof-patterns/creational-patterns/). A `RentalSystem` **Facade** ([Structural Patterns I](/courses/system-design-patterns/lld-and-gof-patterns/structural-patterns-i/)) fronts search, reservation, and lifecycle.

**The availability check** lives in `VehicleCalendar`. Each vehicle owns a sorted map of its booked intervals; `isFree(range)` finds the nearest interval by start date and tests `overlaps`. Search prunes by branch+type, then filters survivors by `isFree`.

```java
boolean isFree(DateRange r) {
  var lower = intervals.floorEntry(r.from());   // latest booking starting <= r.from
  var higher = intervals.ceilingEntry(r.from());// earliest booking starting >= r.from
  return (lower == null  || !lower.getValue().range().overlaps(r))
      && (higher == null || !higher.getValue().range().overlaps(r));
}
```

## Deep Dives & Bottlenecks

**Interval overlap under concurrency — the headline problem.** Two customers call `create(vehicleV, ...)` for overlapping windows at the same instant. Both `isFree` checks pass *before* either writes, and both book — a double-booking. Two correct fixes:

- **Pessimistic**: lock the specific vehicle's calendar (`synchronized` on the `VehicleCalendar`, or a `SELECT ... FOR UPDATE` row lock on the vehicle) for the check-then-write. Simple, correct, and fine because contention is *per vehicle* — you're not locking the whole fleet. The risk is holding the lock across a slow payment call; keep the lock around the calendar mutation only, and confirm payment before or after under a short-lived `PENDING` hold.
- **Optimistic**: give each vehicle a `version`; the booking writes with `WHERE version = :seen`. The racing loser's update affects 0 rows, detects the conflict, and retries or fails. Best when raw contention is low and you want to avoid lock holds.

> **Deep dive:** Lock (or version) the **vehicle**, not the branch or the whole inventory. The overlap invariant is per physical unit, so that's the correct and cheapest granularity. Locking the branch serializes unrelated bookings; locking nothing double-books.

**Category-level booking with late assignment.** Customers usually reserve "an SUV," not VIN #7. Model the reservation against a `(branch, type)` bucket with a *count* of confirmed reservations vs. fleet size for the window; assign a concrete `Vehicle` at pickup (or by a nightly allocation pass). This is more flexible and improves utilization, but the concurrency invariant shifts to "confirmed overlapping reservations ≤ available units of that type in that window" — an aggregate check that must be atomic (a conditional counter update or a serialized allocation). Unit-level booking is simpler and rigid; category-level is realistic and needs the allocation logic — name the trade explicitly.

**One-way rentals and repositioning.** If pickup and return branches differ, the vehicle's *home* branch changes and its post-return availability is at the return branch, not the origin. The calendar must reflect where the car will physically be; repositioning (moving cars back) becomes a background concern that can block availability windows.

**Modify/cancel races.** Modifying a reservation to a new range is a `cancel-old-interval + book-new-interval` that must be atomic on the calendar, or a shrink/extend that re-checks overlap against neighbors. Cancellation frees the interval and may trigger waitlist promotion.

**No-show and maintenance.** A `CONFIRMED` reservation whose pickup window elapses transitions to `NO_SHOW`, freeing the calendar (possibly with a fee). Maintenance is just a reservation the system owns, blocking the vehicle for a window — reusing the same overlap machinery.

## Trade-offs

| Decision | Option A | Option B | Choose |
| --- | --- | --- | --- |
| Booking granularity | Unit-level (specific vehicle) | Category-level + late assignment | **Depends** — unit is simpler; category is realistic and boosts utilization |
| Overlap concurrency | Pessimistic lock per vehicle | Optimistic version + retry | **Pessimistic** for high per-vehicle contention; **optimistic** when contention is rare |
| Lock granularity | Per vehicle calendar | Per branch / whole inventory | **Per vehicle** — matches the invariant, maximizes parallelism |
| Overlap index | Per-vehicle sorted intervals (TreeMap/interval tree) | Scan all reservations | **Sorted intervals** — O(log n) overlap check |
| Pricing | Strategy (+ decorator for surcharges) | `switch` on type/season | **Strategy** — new schemes are additive |
| Vehicle types | Enum + attributes / Factory | Deep subclass hierarchy | **Enum + Factory** — data-driven, avoids class sprawl |

> **Interview tip:** State the overlap predicate precisely — `from < other.to && other.from < to` on half-open ranges — before discussing concurrency. Getting the boundary condition right (back-to-back rentals sharing an endpoint must be allowed) shows rigor.

> **Pitfall:** Checking availability and writing the booking in two separate steps without a lock or version is the double-booking bug. The check and the write must be one atomic operation on the vehicle.

## Interview Follow-up Questions

1. **Two customers book the same car for overlapping dates simultaneously — how do you guarantee one wins?** Serialize the check-and-write on that vehicle: a per-vehicle lock (or `SELECT ... FOR UPDATE`) so the second sees the first's booking, or an optimistic `version` where the loser's conditional write matches 0 rows and retries. Lock the vehicle, not the branch.

2. **Support one-way rentals (pick up in A, return in B).** Track the vehicle's location as time-varying; after return it's available at branch B. Add a repositioning process to rebalance the fleet, and let one-way rentals carry a drop-off fee. Availability search must consider where the car will be, not just where it is.

3. **Add seasonal/dynamic pricing.** A new `SeasonalPricing` (or a decorating strategy) computes a surcharge over the base rate for holiday windows. Because pricing is already a Strategy, nothing in booking or billing changes — you inject a different implementation.

4. **Model maintenance windows that block availability.** Represent maintenance as a system-owned reservation on the vehicle for the window; the same `overlaps` check then naturally excludes the car from search — no special-casing.

5. **Handle no-shows.** A `CONFIRMED` reservation past its pickup grace period transitions to `NO_SHOW`, releasing the interval (optionally charging a fee). A sweeper drives the transition on elapsed windows.

6. **Reserve a category, not a specific car — how does allocation work?** Book against a `(branch, type, window)` bucket bounded by available units; assign a concrete VIN at pickup or via a nightly allocation pass. The invariant becomes "overlapping confirmed reservations ≤ units available," enforced atomically.

7. **How do loyalty discounts stack with promotions?** Compose them as ordered decorators over the base `PricingStrategy` (base → seasonal surcharge → membership discount → promo), with explicit rules for whether discounts stack or the best-single wins. Keeping each as a discrete layer makes the stacking policy inspectable.

## Resources

- **Grokking the Object-Oriented Design Interview — Car Rental** — the canonical class model; extend it with the interval-index and concurrency depth here.
- **Refactoring.Guru — Strategy** — the pattern behind pluggable pricing; the clearest short reference.
- **Interval scheduling / interval trees (CLRS or competitive-programming notes)** — grounds the O(log n) overlap check that makes availability search efficient.
- **Martin Kleppmann — "Designing Data-Intensive Applications," Ch. 7 (concurrency control)** — the definitive treatment of the optimistic-vs-pessimistic choice behind double-booking prevention.
- **awesome-low-level-design (GitHub) — Car Rental solutions** — multiple implementations to compare class boundaries and lifecycle modeling.
- **Refactoring.Guru — State pattern** — for modeling the reservation lifecycle as guarded transitions rather than status flags.
