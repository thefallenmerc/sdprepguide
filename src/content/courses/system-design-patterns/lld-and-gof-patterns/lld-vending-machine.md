---
title: "LLD: Vending Machine"
description: "The State-pattern showcase: coins, inventory, dispensing, and change-making."
order: 11
status: stub
chapterType: problem
difficulty: beginner
tags: [lld, state-pattern, inventory, machine-coding]
companies: [Amazon, PayPal, Samsung, Zeta]
---

## Problem Statement

- Design a vending machine accepting coins/notes, letting a user select a product, dispensing it, and returning change.

## Functional Requirements

- Insert money, select product, dispense, refund/cancel; admin restock and cash collection.
- Reject selection on insufficient funds or out-of-stock; compute optimal change.

## Non-Functional Requirements

- Illegal transitions impossible by construction (can't dispense from Idle); extensible payment types (card, UPI).

## Capacity Estimation

- Trivial scale (one machine, ~50 SKUs) — note that the design focus is correctness of the state machine, not throughput.

## API Design

- `insertMoney(denomination)`, `selectProduct(code)`, `dispense()`, `cancel()`, admin: `restock(code, qty)`, `collectCash()`.

## Data Model

- Class diagram outline: VendingMachine (context), VendingMachineState hierarchy (Idle, HasMoney, Dispensing, OutOfService), Inventory, Product, CashRegister.
- Change-making: denomination counts in CashRegister; greedy vs DP for change.

## High-Level Design

- Key classes/interfaces: State interface with per-state handlers, Inventory with slot codes, PaymentProcessor abstraction.
- Mermaid classDiagram: context-state relationship, inventory composition; plus a state-transition diagram bullet.

## Deep Dives & Bottlenecks

- Why State beats a switch: each state class handles only legal events, others throw/ignore uniformly.
- Change-making edge: exact change unavailable — reject early or dispense and owe?

## Trade-offs

- State-per-class overhead vs enum-with-switch for a 4-state machine; greedy change (fails for some denomination sets) vs DP.

## Interview Follow-up Questions

- 5-8 pushes: adding card payment without touching states, concurrent access (is it needed?), persistence across power loss, telemetry/restock alerts.

## Resources

- refactoring.guru State pattern, Head First state chapter (gumball machine — the same problem), awesome-low-level-design vending solutions, coin-change algorithm refresher.
