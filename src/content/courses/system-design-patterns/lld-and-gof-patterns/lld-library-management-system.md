---
title: "LLD: Library Management System"
description: "Catalog, copies vs titles, checkout/reservation flows, and fine calculation."
order: 13
status: stub
chapterType: problem
difficulty: beginner
tags: [lld, ood, catalog, machine-coding]
companies: [Amazon, Oracle, TCS, Walmart]
---

## Problem Statement

- Design a library system: search catalog, issue/return/renew books, reservations, and member fines.

## Functional Requirements

- Search by title/author/subject; issue and return with due dates; reserve when all copies are out; fine overdue returns.
- Member management with borrowing limits per member type.

## Non-Functional Requirements

- Clean separation of BookTitle vs BookCopy (the classic modeling trap); extensible fine and limit policies.

## Capacity Estimation

- Scale sanity: 100k titles, 300k copies, 10k members — in-memory maps fine for the round; note index choices for search.

## API Design

- `search(query) -> List<BookTitle>`, `issueBook(copyId, memberId)`, `returnBook(copyId)`, `reserve(titleId, memberId)`, `computeFine(loanId)`.

## Data Model

- Class diagram outline: BookTitle 1—* BookCopy, Member hierarchy (Student/Faculty), Loan, Reservation, Fine, Librarian.
- Catalog indexes: maps by title/author/subject.

## High-Level Design

- Key classes/interfaces: Library (facade), Catalog, LendingService, ReservationService (Observer to notify on availability), FinePolicy (Strategy).
- Mermaid classDiagram: title-copy split, loan associations, policy interfaces.

## Deep Dives & Bottlenecks

- Reservation queue semantics: hold window after notification, expiry, next-in-line.
- Concurrency: two librarians issuing the last copy simultaneously.

## Trade-offs

- Rich domain objects vs anemic model + services; per-member-type subclassing vs policy objects for limits.

## Interview Follow-up Questions

- 5-8 pushes: multi-branch libraries and transfers, e-books (no copy scarcity), barcode/RFID integration point, waitlist fairness, fine forgiveness rules.

## Resources

- Grokking OOD library chapter, awesome-low-level-design solutions, Fowler on domain models vs transaction scripts, Observer refresher for reservations.
