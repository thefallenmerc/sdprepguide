---
title: "LLD: Elevator System"
description: "Multi-elevator dispatching: state machines, scheduling algorithms, and request queues."
order: 10
status: stub
chapterType: problem
difficulty: intermediate
tags: [lld, state-pattern, scheduling, strategy-pattern]
companies: [Microsoft, Uber, Adobe, Directi]
---

## Problem Statement

- Design a system controlling N elevators in a building: hall calls (up/down), car calls (floor buttons), and efficient dispatch.

## Functional Requirements

- Handle external requests (floor + direction) and internal requests (destination); move, stop, open/close doors.
- Dispatch the best elevator per request; support maintenance/out-of-service mode.

## Non-Functional Requirements

- Pluggable scheduling algorithm; deterministic state transitions; responsive under bursts (morning rush).

## Capacity Estimation

- Scale sanity: 16 elevators × 50 floors, request rate tens/sec — the interesting cost is algorithmic (dispatch), not storage.

## API Design

- `requestElevator(floor, direction)`, `selectFloor(elevatorId, floor)`, `getStatus(elevatorId)`; controller admin APIs.

## Data Model

- Class diagram outline: ElevatorController, Elevator (state: direction, currentFloor, door), Request hierarchy (HallRequest/CarRequest), Door, Button.
- Elevator state machine: Idle, MovingUp, MovingDown, DoorOpen, Maintenance.

## High-Level Design

- Key classes/interfaces: ElevatorController (mediator), SchedulingStrategy (nearest-car, SCAN/LOOK, destination dispatch), ElevatorState (State pattern), per-elevator request queues (min/max heaps).
- Mermaid classDiagram: controller → elevators, strategy interface, state hierarchy, request types.

## Deep Dives & Bottlenecks

- SCAN/LOOK vs FCFS: starvation and average wait; destination-dispatch (input floor before boarding) as the modern variant.
- Concurrency: requests arriving while elevators move — event loop per elevator vs synchronized controller.

## Trade-offs

- Central controller (global optimum, SPOF-ish) vs decentralized bidding per elevator; simplicity vs wait-time optimality.

## Interview Follow-up Questions

- 5-8 pushes: starvation proof for SCAN, weight/capacity limits, priority floors (VIP/freight), simulating for testing, failure of one elevator mid-trip.

## Resources

- Grokking OOD elevator chapter, elevator scheduling algorithm papers/summaries (destination dispatch), State-pattern refresher, awesome-low-level-design elevator solutions.
