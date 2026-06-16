---
title: "SOLID Principles in Practice"
description: "The five principles with refactoring examples — and how interviewers detect violations in your LLD."
order: 2
status: stub
chapterType: concept
difficulty: beginner
tags: [solid, oop, clean-code, refactoring]
companies: [Microsoft, Amazon, Flipkart, PhonePe]
---

## What & Why

- SRP, OCP, LSP, ISP, DIP — one refactoring example each, from violation to fix.
- Why they matter in LLD rounds: interviewers probe extensions specifically designed to expose violations.

## How It Works

- SRP: one reason to change (split PaymentProcessor doing validation + charging + emailing).
- OCP + DIP together: new behavior via new classes behind interfaces — the mechanism behind most GoF patterns.
- LSP and ISP: the square/rectangle trap; fat interfaces forcing no-op implementations.

## Variations & Alternatives

- SOLID vs simpler maxims: composition-over-inheritance, tell-don't-ask, YAGNI as the counterweight.
- Language nuance: SOLID in Go/Python (duck typing, small interfaces) vs Java/C#.

## Where It Shows Up in Interviews

- "Add a new payment method / pricing rule / vehicle type" — the OCP test hidden in every LLD problem.
- Code-review rounds: spotting violations in given code.

## Trade-offs & Failure Modes

- Principle absolutism: interface-for-everything indirection with no second implementation in sight.
- LSP violations hiding until runtime; SRP taken to one-method-per-class dust.

## Interview Follow-up Questions

- 5-8 pushes: a concrete SRP split in your design, defending an OCP choice, when you'd knowingly violate a principle, DIP without a DI framework.

## Resources

- Uncle Bob's original SOLID papers, "Agile Software Development, Principles, Patterns, and Practices", refactoring.guru SOLID sections, Sandi Metz talks (POODR).
