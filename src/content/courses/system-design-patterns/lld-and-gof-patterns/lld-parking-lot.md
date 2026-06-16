---
title: "LLD: Parking Lot"
description: "The canonical LLD warm-up: vehicle hierarchy, spot allocation strategies, ticketing, and pricing."
order: 9
status: stub
chapterType: problem
difficulty: beginner
tags: [lld, ood, strategy-pattern, factory-pattern]
companies: [Amazon, Flipkart, Ola, Goldman-Sachs]
---

## Problem Statement

- Design a multi-floor parking lot supporting different vehicle and spot types, ticketing at entry, and payment at exit.

## Functional Requirements

- Park/unpark vehicles (bike, car, truck) into compatible spot types; issue and close tickets.
- Compute fees by duration and vehicle type; support multiple entry/exit gates.

## Non-Functional Requirements

- Extensible: new vehicle types, pricing rules, and allocation strategies without modifying core classes (OCP).
- Thread-safe spot allocation across concurrent gates.

## Capacity Estimation

- Object-scale sanity: ~5 floors × 200 spots; in-memory maps suffice — note where a DB would enter in a real system.

## API Design

- Public interface: `parkVehicle(vehicle) -> Ticket`, `unpark(ticket) -> Receipt`, `getAvailableCount(spotType)`.
- Admin operations: add floor/spot, set pricing strategy.

## Data Model

- Class diagram outline: ParkingLot → Floor → ParkingSpot (enum SpotType); Vehicle hierarchy; Ticket, Receipt, Payment.
- Relationships: composition for floors/spots, association Ticket↔Spot↔Vehicle.

## High-Level Design

- Key classes/interfaces: ParkingLot (facade), SpotAllocationStrategy (nearest/random), PricingStrategy (hourly/flat), VehicleFactory, Gate.
- Mermaid classDiagram: ParkingLot, Floor, ParkingSpot, Vehicle hierarchy, Ticket, strategies as interfaces with implementations.

## Deep Dives & Bottlenecks

- Concurrency: locking granularity for spot allocation (per-floor vs per-spot vs concurrent free-list).
- Patterns applied: Strategy (allocation, pricing), Factory (vehicles/spots), Singleton debate for ParkingLot.

## Trade-offs

- Spot-type compatibility matrix in data vs polymorphism; eager nearest-spot index vs scan-on-demand.

## Interview Follow-up Questions

- 5-8 pushes: add EV charging spots, dynamic pricing at peak, reservation support, multi-lot federation, handling a lost ticket.

## Resources

- Grokking OOD parking lot chapter, awesome-low-level-design solution, machine-coding reference implementations (GitHub), Strategy-pattern refresher (refactoring.guru).
