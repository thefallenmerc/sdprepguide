---
title: "LLD: Car Rental System"
description: "Vehicle inventory across branches, search with filters, reservations spanning time ranges, and billing."
order: 18
status: stub
chapterType: problem
difficulty: intermediate
tags: [lld, reservation, inventory, ood]
companies: [Zoomcar, Uber, Amazon, Avis]
---

## Problem Statement

- Design a car rental platform: multiple branches, vehicle categories, time-range reservations, pickup/return, and billing with extras.

## Functional Requirements

- Search vehicles by branch, type, and date range; reserve/modify/cancel; pickup and return (possibly different branches).
- Billing: base rate by type/duration, late fees, add-ons (insurance, GPS).

## Non-Functional Requirements

- No double-booking across overlapping time ranges; extensible vehicle types and pricing policies.

## Capacity Estimation

- Scale sanity: 100 branches × 200 vehicles, reservation lookups by (vehicle, date-range) — motivates an interval index per vehicle.

## API Design

- `searchVehicles(branch, type, from, to)`, `createReservation(vehicleId, userId, from, to) -> Reservation`, `pickup(reservationId)`, `returnVehicle(reservationId) -> Invoice`.

## Data Model

- Class diagram outline: RentalSystem, Branch, Vehicle hierarchy (or type enum + attributes), Reservation (with status lifecycle), Invoice, PricingPolicy, User.
- Reservation calendar per vehicle: sorted intervals for overlap checks.

## High-Level Design

- Key classes/interfaces: ReservationService (interval-overlap logic), SearchService, PricingStrategy, VehicleFactory; reservation state machine (PENDING → CONFIRMED → ACTIVE → COMPLETED/CANCELLED).
- Mermaid classDiagram: branch-vehicle composition, reservation associations, strategy interfaces.

## Deep Dives & Bottlenecks

- Interval overlap under concurrency: locking per vehicle calendar vs optimistic conflict detection.
- Category-level booking (reserve "an SUV", assign a unit later) — the real-world model and its allocation pass.

## Trade-offs

- Unit-level reservation (simple, rigid) vs category-level with assignment (flexible, needs allocation logic); subclass-per-vehicle-type vs data-driven attributes.

## Interview Follow-up Questions

- 5-8 pushes: one-way rentals and repositioning, maintenance windows blocking availability, dynamic/seasonal pricing, no-show handling, loyalty discount stacking.

## Resources

- Grokking OOD car rental chapter, interval-scheduling refresher, awesome-low-level-design solutions, state-machine modeling for reservation lifecycle.
