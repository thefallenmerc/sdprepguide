---
title: "LLD: BookMyShow"
description: "Movie ticket booking: show/seat modeling, concurrent seat locking, and payment-window expiry."
order: 15
status: stub
chapterType: problem
difficulty: advanced
tags: [lld, concurrency, seat-locking, booking]
companies: [BookMyShow, Paytm, Amazon, MakeMyTrip]
---

## Problem Statement

- Design a movie ticketing system: browse shows, select seats, hold them during payment, confirm or release — without double-booking.

## Functional Requirements

- Search movies/theatres/shows; seat map per show; temporary seat lock during checkout; booking confirmation and cancellation.
- Pricing by seat category; concurrent bookings across many shows.

## Non-Functional Requirements

- Correctness under contention: a seat is sold at most once, ever; locks expire (e.g., 10 min) automatically.
- The seat-locking section must be demonstrably thread-safe in code.

## Capacity Estimation

- Hot-show math: 500 seats, 50k users clicking at open — contention profile, lock table size, and why per-show granularity matters.

## API Design

- `getShows(movie, city, date)`, `getSeatMap(showId)`, `lockSeats(showId, seatIds, userId) -> Hold`, `confirmBooking(holdId, payment)`, `cancel(bookingId)`.

## Data Model

- Class diagram outline: Movie, Theatre → Screen → Seat, Show (screen + time), ShowSeat (per-show seat state: AVAILABLE/LOCKED/BOOKED), Booking, Payment, SeatLock.
- Key insight: Seat is physical, ShowSeat carries state per show.

## High-Level Design

- Key classes/interfaces: SeatLockProvider (in-memory with expiry; pluggable), BookingService, PaymentService, ShowService.
- Mermaid classDiagram: theatre composition, show-seat state, lock provider interface.

## Deep Dives & Bottlenecks

- Locking strategies: synchronized per-show map vs optimistic version check at confirm; lock expiry via scheduled sweep or lazy check.
- Payment race: payment succeeds after lock expired — compensation choices.

## Trade-offs

- Pessimistic hold (good UX, capacity held idle) vs optimistic booking (no holds, confirm-time failures); lock granularity per seat vs per request.

## Interview Follow-up Questions

- 5-8 pushes: scaling locks beyond one JVM (Redis), preventing bots hoarding holds, seat-adjacency suggestions, dynamic pricing hook, partial payment failure for a multi-seat booking.

## Resources

- BookMyShow engineering talks on inventory, distributed-lock patterns with Redis (Redlock caveats), awesome-low-level-design BMS solutions, optimistic-locking refresher.
