---
title: "LLD: BookMyShow"
description: "Movie ticket booking as a class-design problem: show/seat modeling, the hold-then-book flow, and provably thread-safe in-process seat locking."
order: 15
status: complete
chapterType: problem
difficulty: advanced
tags: [lld, concurrency, seat-locking, state-pattern, booking, machine-coding]
companies: [BookMyShow, Paytm, Amazon, MakeMyTrip, Uber]
---

## Problem Statement

Design the object model and booking logic for a movie ticketing system. Users browse theatres and shows, view a seat map for a show, **select seats, hold them while they pay, and either confirm or release** them — all without ever double-booking a seat. The concurrency star here is the **hold-then-book flow**: two users clicking the same seat at the same instant, and holds that must expire if payment stalls.

This chapter deliberately stays at **LLD scope**: the class model and *in-process* seat locking. For the distributed inventory, global load balancing, and datastore version of this problem, see the HLD chapter [Design Ticketmaster](/courses/system-design/commerce-and-transactions/design-ticketmaster/) — we'll contrast the two throughout.

> **Interview tip:** The first thing to say is the modeling insight: a `Seat` is *physical* furniture in a screen; a `ShowSeat` is that seat's *state for one show*. Almost every double-booking bug traces back to conflating them.

## Functional Requirements

- Browse: movies → theatres/cities → shows (a screen at a time), and a **seat map per show** with per-seat availability.
- Select seats and place a **temporary hold** during checkout; the hold auto-expires (e.g. 10 minutes).
- Confirm a booking (hold + successful payment → `BOOKED`), or cancel/release.
- Pricing by seat category (regular / premium / recliner).
- Support many concurrent bookings across many shows; a hot show has heavy contention on a few hundred seats.

## Non-Functional Requirements

- **Correctness under contention is non-negotiable:** a seat is sold **at most once, ever**. Two concurrent holds on the same seat → exactly one wins.
- Holds **expire automatically** so abandoned checkouts free inventory.
- The seat-locking code must be **demonstrably thread-safe** — this is the section the interviewer will stress-test.
- Low latency on seat-map reads (users refresh constantly).
- The lock mechanism must be **pluggable** so it can be swapped from an in-memory map to Redis without touching booking logic.

## Capacity Estimation

LLD "capacity" = concurrency profile, object counts, lock-table sizing.

- **Hot-show math:** a screen has ~500 seats. On a blockbuster on-sale, tens of thousands of users hit that one show in the first minute. Effective contention is bounded by **seat count, not user count** — at most 500 seats can be contended, and most collisions cluster on the best ~50 seats. This is why **per-show lock granularity** matters: locking the whole `ShowService` would serialise every show in the country; locking per-`ShowSeat` (or a striped lock keyed by show) confines contention to the actual hot rows.
- **Lock table size:** one entry per *actively held* seat, not per seat. Even at full contention that's ≤ 500 entries per show; with a TTL sweep the table self-trims. Trivial memory.
- **Object counts:** Theatre (thousands) → Screen (~5–10 each) → Seat (~200–500 each) → Show (screen × showtime, tens of thousands live). `ShowSeat` = shows × seats is the large table (millions live), but each is a tiny state record.
- **Throughput target:** a single JVM with per-seat CAS/lock handles thousands of hold attempts/sec; the bottleneck is payment latency (seconds), which is exactly why we *hold* rather than lock through payment.

## API Design

```java
interface BookingService {
    List<Show>   getShows(MovieId movie, City city, LocalDate date);
    SeatMap      getSeatMap(ShowId showId);                 // seat -> AVAILABLE/HELD/BOOKED
    Hold         lockSeats(ShowId showId, List<SeatId> seats, UserId user);  // throws SeatUnavailable
    Booking      confirmBooking(HoldId holdId, PaymentInfo payment);
    void         cancel(BookingId bookingId);
}

// The pluggable concurrency seam (in-memory now, Redis later)
interface SeatLockProvider {
    boolean lock(ShowId show, List<SeatId> seats, UserId user, Duration ttl);
    void    unlock(ShowId show, List<SeatId> seats, UserId user);
    boolean isLocked(ShowId show, SeatId seat);
}
```

`lockSeats` returns a `Hold` with an expiry; `confirmBooking` only succeeds if the hold is still valid and owned by the same user.

## Data Model

```mermaid
classDiagram
    class Movie { +String id +String title +int durationMin }
    class Theatre { +String id +String name +City city +List~Screen~ screens }
    class Screen { +String id +List~Seat~ seats }
    class Seat { +String id +int row +int col +SeatCategory category }
    class Show { +String id +Screen screen +Movie movie +Instant startTime }
    class ShowSeat {
        +String id
        +Seat seat
        +ShowSeatStatus status
        +Money price
        +UserId heldBy
        +Instant holdExpiry
    }
    class Hold { +String id +UserId user +List~ShowSeat~ seats +Instant expiresAt }
    class Booking { +String id +UserId user +List~ShowSeat~ seats +BookingStatus status +Payment payment }
    class Payment { +String id +Money amount +PaymentStatus status }
    class SeatLockProvider { <<interface>> +lock() +unlock() }
    class InMemorySeatLockProvider
    class BookingService

    class ShowSeatStatus { <<enumeration>> AVAILABLE HELD BOOKED }
    class BookingStatus { <<enumeration>> PENDING CONFIRMED CANCELLED EXPIRED }

    Theatre "1" *-- "many" Screen
    Screen "1" *-- "many" Seat
    Show "1" *-- "many" ShowSeat
    ShowSeat --> Seat
    Hold "1" *-- "many" ShowSeat
    Booking "1" *-- "many" ShowSeat
    Booking "1" --> "1" Payment
    SeatLockProvider <|.. InMemorySeatLockProvider
    BookingService ..> SeatLockProvider
```

**The load-bearing distinction:** `Seat` is immutable physical furniture. `ShowSeat` carries `status`, `price`, `heldBy`, and `holdExpiry` for *one* show. All concurrency lives on `ShowSeat`.

## High-Level Design

The `ShowSeat` moves through a small **state machine**, which is a natural fit for the **State** pattern ([Behavioral Patterns II](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-ii/)) — each transition is guarded so illegal moves (e.g. `BOOKED → HELD`) are impossible by construction.

```mermaid
stateDiagram-v2
    [*] --> AVAILABLE
    AVAILABLE --> HELD: lockSeats (win)
    HELD --> BOOKED: confirmBooking (payment ok)
    HELD --> AVAILABLE: expiry / release / payment fail
    BOOKED --> AVAILABLE: cancel + refund
```

Collaboration:
- `BookingService` is a **Facade** ([Structural Patterns I](/courses/system-design-patterns/lld-and-gof-patterns/structural-patterns-i/)) over `ShowService`, `SeatLockProvider`, and `PaymentService`.
- `SeatLockProvider` is a **Strategy** ([Behavioral Patterns I](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-i/)): in-memory now, Redis later, same interface.
- Bookings/holds are created via a **Factory**/**Builder** ([Creational Patterns](/courses/system-design-patterns/lld-and-gof-patterns/creational-patterns/)).

```mermaid
sequenceDiagram
    actor U1 as User A
    actor U2 as User B
    participant BS as BookingService
    participant L as SeatLockProvider
    U1->>BS: lockSeats(show, [S7], A)
    U2->>BS: lockSeats(show, [S7], B)
    BS->>L: lock(S7, A)  and  lock(S7, B)
    Note over L: only ONE CAS wins
    L-->>BS: A=true, B=false
    BS-->>U1: Hold (expires 10m)
    BS-->>U2: SeatUnavailable
    U1->>BS: confirmBooking(hold, payment)
    BS->>L: still owned by A & unexpired? yes
    BS-->>U1: Booking CONFIRMED
```

## Deep Dives & Bottlenecks

### Two users, one seat — provable thread safety

The whole problem reduces to an atomic compare-and-set on each `ShowSeat`. The cheapest correct approach in one JVM:

```java
// per ShowSeat: an atomic status holder
enum St { AVAILABLE, HELD, BOOKED }
AtomicReference<St> status = new AtomicReference<>(St.AVAILABLE);

boolean tryHold(UserId user, Duration ttl) {
    if (!status.compareAndSet(St.AVAILABLE, St.HELD)) return false; // someone won
    this.heldBy = user;
    this.holdExpiry = now().plus(ttl);
    return true;
}
```

`compareAndSet` guarantees exactly one thread transitions `AVAILABLE → HELD`; the loser sees `false` and gets `SeatUnavailable`. For a **multi-seat** hold (seats S5,S6,S7 together) you must acquire all-or-nothing: attempt each seat, and if any fails, **roll back** the ones already held. To avoid deadlock between two users grabbing overlapping seats in opposite order, **sort seat IDs before locking** so all callers acquire in a global order.

> **Deep dive:** Two valid concurrency strategies. **(1) Pessimistic hold** — CAS the seat to `HELD` up front (shown above); great UX, but capacity sits idle during payment. **(2) Optimistic** — no hold; at `confirmBooking` do a versioned check-and-set and fail late if someone beat you. Pessimistic is standard for ticketing because users hate losing a seat mid-payment. Name both and justify pessimistic.

### Hold expiry: sweep vs lazy

- **Scheduled sweep:** a background thread scans for `holdExpiry < now` and resets seats to `AVAILABLE`. Simple, but adds a timer and a scan.
- **Lazy check:** on any read/lock attempt, if the current holder's `holdExpiry` has passed, treat the seat as free and CAS it. No background thread, but a truly idle seat stays `HELD` until someone touches it.
- Production uses **both**: lazy for correctness on the hot path, a coarse sweep for cleanup and accurate seat-map display.

> **Pitfall:** The payment-after-expiry race. Payment is slow (seconds). A hold can expire, the seat gets re-held and booked by someone else, and *then* User A's payment callback returns success. Guard `confirmBooking` by re-validating **hold ownership AND non-expiry atomically** before flipping to `BOOKED`. If the seat is gone, you must **compensate**: refund A's payment. This is exactly the saga/compensation problem the HLD [Ticketmaster](/courses/system-design/commerce-and-transactions/design-ticketmaster/) chapter handles with a distributed reservation record.

### LLD vs HLD scope (say this explicitly)

| Concern | This LLD chapter | HLD Ticketmaster |
|---|---|---|
| Seat lock | `AtomicReference` / per-show `ConcurrentHashMap` in one JVM | Redis `SETNX` with TTL / DB row lock across nodes |
| Expiry | in-process timer + lazy check | Redis key TTL / reservation row with expiry job |
| Payment | interface stub | real gateway + saga compensation |
| Scale | one process, thread-safety | sharded by show, global LB, replication |

The `SeatLockProvider` interface is the seam that lets the *same booking logic* run in both worlds.

### Extension points

- **Bots hoarding holds** → rate-limit holds per user, cap concurrent holds, add CAPTCHA before hold.
- **Seat-adjacency suggestions** → a `SeatSuggester` over the seat grid; orthogonal to locking.
- **Dynamic pricing** → `ShowSeat.price` computed by a pricing Strategy at hold time.

## Trade-offs

| Decision | Option A | Option B | Choice & why |
|---|---|---|---|
| Booking flow | Pessimistic hold-then-book | Optimistic confirm-time check | **Pessimistic** — users must not lose a seat mid-payment |
| Lock granularity | Per-show lock | Per-`ShowSeat` CAS | **Per-seat CAS** — confines contention to hot seats |
| Expiry | Scheduled sweep only | Lazy check only | **Both** — lazy for correctness, sweep for display/cleanup |
| Seat identity | One `Seat` with status | Physical `Seat` + per-show `ShowSeat` | **Split** — state belongs to the show, not the furniture |
| Lock location | Hard-coded in service | `SeatLockProvider` interface | **Interface** — swap in Redis for the distributed version |
| Multi-seat locking | Any order | Sorted-order acquire + rollback | **Sorted + rollback** — prevents deadlock, keeps atomicity |

## Interview Follow-up Questions

1. **How do two users selecting the same seat resolve?** A single atomic `compareAndSet(AVAILABLE, HELD)` on the `ShowSeat`; exactly one thread wins, the other gets `SeatUnavailable`. No lost updates, no double-book.

2. **How do you scale locks beyond one JVM?** Swap `InMemorySeatLockProvider` for a Redis-backed one using `SET key value NX PX <ttl>` (atomic acquire + auto-expiry). Note Redlock's caveats under partitions; for strict correctness a DB row lock / conditional update is safer than a lock service. The booking logic is unchanged — that's the point of the interface.

3. **What if payment succeeds after the hold expired?** Re-validate ownership + expiry atomically at confirm; if the seat is no longer A's, refund via compensation. Never trust the hold to still be valid just because payment returned.

4. **How do you lock several seats atomically without deadlock?** Sort seat IDs, acquire in that global order, and roll back all acquired seats if any fails — all-or-nothing.

5. **How do you stop bots hoarding holds?** Cap concurrent holds per user, rate-limit hold requests, shorten TTL under load, and require a challenge before holding.

6. **How does a partial payment failure for a 3-seat booking behave?** The booking is atomic: on payment failure, release all held seats back to `AVAILABLE` and mark the booking `EXPIRED`/`CANCELLED`. No partially-booked group.

7. **Why `ShowSeat` instead of putting status on `Seat`?** A physical seat exists across thousands of shows; its availability is per-show. Status on `Seat` would make seat A booked for *every* show at once.

8. **Where would you add dynamic pricing?** A pricing Strategy that sets `ShowSeat.price` at hold time based on demand/time-to-show — isolated from the locking path.

## Resources

- **"BookMyShow — how we handle high-traffic on-sales"** — engineering talks on inventory and the hold model that motivate per-show granularity.
- **Redis docs — distributed locks & the Redlock analysis (Kleppmann's critique)** — essential reading before you claim "just use Redis locks" in the follow-up.
- **Grokking the Object-Oriented Design Interview — Movie Ticket Booking** — the canonical `Seat`/`ShowSeat`/`Booking` class layout to benchmark against.
- **awesome-low-level-design (ashishps1) — BookMyShow / Movie booking solution** — a working `SeatLockProvider` reference implementation.
- **Java `AtomicReference` / `compareAndSet` docs** — the primitive the thread-safety section stands on; know its memory-visibility guarantees.
- **[Design Ticketmaster (HLD)](/courses/system-design/commerce-and-transactions/design-ticketmaster/)** — the distributed counterpart; read it to articulate exactly where LLD stops and HLD begins.
