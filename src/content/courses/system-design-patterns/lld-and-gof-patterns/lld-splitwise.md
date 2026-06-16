---
title: "LLD: Splitwise"
description: "Expense sharing with equal/exact/percent splits, balance sheets, and debt simplification."
order: 14
status: stub
chapterType: problem
difficulty: intermediate
tags: [lld, strategy-pattern, graph, machine-coding]
companies: [Flipkart, CRED, Swiggy, Navi]
---

## Problem Statement

- Design an expense-sharing app: users add expenses in groups with different split types; the system tracks who owes whom and can simplify debts.

## Functional Requirements

- Add expense with EQUAL/EXACT/PERCENT splits; validate splits sum correctly; show per-user and pairwise balances.
- Groups, settle-up transactions, expense history.

## Non-Functional Requirements

- Money correctness: no floating-point drift (paise-level integers, deterministic rounding with remainder assignment).
- Extensible split types (shares, adjustments) via OCP.

## Capacity Estimation

- Scale sanity: group of 50, thousands of expenses — balance map is O(users²) worst case; simplification cost reasoning.

## API Design

- `addExpense(paidBy, amount, participants, splitType, splitDetails)`, `getBalances(userId)`, `settle(from, to, amount)`, `simplifyDebts(groupId)`.

## Data Model

- Class diagram outline: User, Group, Expense, Split hierarchy (EqualSplit/ExactSplit/PercentSplit), BalanceSheet (map user→map user→amount).
- Ledger vs derived balances: store expenses immutably, derive balances.

## High-Level Design

- Key classes/interfaces: ExpenseService, SplitStrategy (Strategy + Factory by type), BalanceSheet, DebtSimplifier.
- Mermaid classDiagram: expense-split composition, strategy interface, balance graph.

## Deep Dives & Bottlenecks

- Debt simplification: min-cash-flow greedy (max creditor vs max debtor) — why true minimum-transaction is NP-hard; whether simplification changes pairwise fairness.
- Rounding: distributing the leftover paisa deterministically.

## Trade-offs

- Storing net balances (fast reads, lossy history) vs recomputing from the expense ledger (auditability).

## Interview Follow-up Questions

- 5-8 pushes: concurrent expense additions to one group, multi-currency, recurring expenses, editing/deleting a past expense, notification hooks.

## Resources

- Min-cash-flow algorithm explainer (GfG), Splitwise's own simplify-debts blog post, awesome-low-level-design Splitwise solutions, money-handling best practices (Fowler's Money pattern).
