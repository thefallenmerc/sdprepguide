---
title: "Creational Patterns (Factory, Abstract Factory, Builder, Singleton, Prototype)"
description: "The five GoF creational patterns: when object creation itself is the design problem."
order: 3
status: stub
chapterType: pattern
difficulty: intermediate
tags: [gof, creational, factory, builder, singleton]
companies: [Amazon, Adobe, Flipkart, Oracle]
---

## What & Why

- Creational patterns decouple what gets created from where it's used — the foundation of OCP-compliant designs.
- Interview reality: Factory Method and Builder appear in almost every LLD solution; Singleton appears in every criticism.

## How It Works

- Factory Method vs Abstract Factory: one product vs families of related products (UI toolkit example).
- Builder: telescoping-constructor escape, fluent APIs, immutable objects with many optional fields.
- Singleton done right (thread-safe lazy init, enum in Java) and Prototype (clone-based creation, registry of prototypes).

## Variations & Alternatives

- Static factory methods, DI containers replacing hand-rolled factories, object pools vs Prototype.
- Singleton alternatives: DI-scoped instances — why testability pushed the industry away.

## Where It Shows Up in Interviews

- VehicleFactory in parking lot, PieceFactory in chess, NotificationFactory in every messaging LLD.
- Builder for Order/Pizza/HttpRequest construction questions.

## Trade-offs & Failure Modes

- Singleton: global mutable state, hidden dependencies, test pollution — say this before the interviewer does.
- Factory sprawl for two concrete types; Builder boilerplate where a constructor suffices.

## Interview Follow-up Questions

- 5-8 pushes: Factory Method vs Abstract Factory line, making Singleton thread-safe without locks on read, Builder for immutability, replacing switch-on-type with a registry.

## Resources

- GoF book creational chapters, refactoring.guru pattern pages, Effective Java items on builders/singletons/static factories, Head First Design Patterns factory chapter.
