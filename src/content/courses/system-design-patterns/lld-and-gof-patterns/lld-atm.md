---
title: "LLD: ATM"
description: "Card sessions, PIN auth, cash dispensing with denomination management, and transaction atomicity."
order: 12
status: stub
chapterType: problem
difficulty: intermediate
tags: [lld, state-pattern, chain-of-responsibility, transactions]
companies: [Goldman-Sachs, Visa, HDFC-Bank, Amazon]
---

## Problem Statement

- Design an ATM: card insert → PIN auth → balance/withdraw/deposit → cash dispense → receipt, backed by a bank service.

## Functional Requirements

- Authenticate via card + PIN (limited attempts); withdraw with denomination availability check; balance inquiry, mini statement.
- Session lifecycle: timeout, cancel, card ejection ordering.

## Non-Functional Requirements

- Atomicity: never dispense without debit, never debit without dispense (or auto-reverse); audit log of every step.
- Security: PIN never stored in plain text; session isolation.

## Capacity Estimation

- One machine, low TPS — the estimation muscle here is cash inventory math (denominations × capacity) and reversal windows.

## API Design

- `insertCard(card)`, `enterPin(pin)`, `withdraw(amount)`, `checkBalance()`, `ejectCard()`; BankService interface: `authorize`, `debit`, `reverse`.

## Data Model

- Class diagram outline: ATM (context), ATMState hierarchy (Idle, CardInserted, Authenticated, TransactionInProgress), Card, Account, CashDispenser, Transaction.
- Denomination inventory: count per note type in CashDispenser.

## High-Level Design

- Key classes/interfaces: State pattern for session, Chain of Responsibility for dispensing notes (2000→500→100 handlers), TransactionLog, BankService proxy.
- Mermaid classDiagram: ATM-state relationship, dispense chain, bank service boundary.

## Deep Dives & Bottlenecks

- Failure atomicity: debit succeeded but dispenser jammed — reversal protocol and pending-transaction reconciliation.
- Dispense chain: exact combination when a denomination runs out (greedy failure cases).

## Trade-offs

- State pattern rigor vs simpler procedural session; local queue-and-forward vs synchronous-only bank calls when the network drops.

## Interview Follow-up Questions

- 5-8 pushes: three wrong PINs mid-session, powering off mid-dispense, cardless (UPI) withdrawal extension, concurrent balance updates from other channels, audit requirements.

## Resources

- Grokking OOD ATM chapter, CoR refresher for the dispense chain, ISO 8583 overview (real ATM messaging, skim), awesome-low-level-design ATM solutions.
