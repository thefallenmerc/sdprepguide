---
title: "Behavioral Patterns III (Iterator, Mediator, Memento, Visitor)"
description: "The long tail of GoF: traversal abstraction, hub coordination, snapshots, and double dispatch."
order: 8
status: stub
chapterType: pattern
difficulty: advanced
tags: [gof, behavioral, iterator, mediator, visitor]
companies: [Google, JetBrains, Adobe, Bloomberg]
---

## What & Why

- Iterator abstracts traversal; Mediator centralizes N×N object chatter; Memento captures state for undo; Visitor adds operations to a class family without editing it.
- Lower frequency in interviews, but Visitor and Mediator distinguish strong candidates on the right problems.

## How It Works

- Iterator: external vs internal iteration, language-native forms (Iterable, generators); iterating composites.
- Mediator: colleagues talk only to the hub (chat room, air-traffic control, UI dialog); Memento: snapshot without breaking encapsulation, originator/caretaker roles.
- Visitor: double dispatch via accept(visitor); AST operations (type-check, pretty-print) as the canonical use.

## Variations & Alternatives

- Visitor vs pattern matching (sealed types make Visitor mostly obsolete in modern languages).
- Mediator vs Observer/event bus; Memento vs event-sourced undo (replay vs snapshot).

## Where It Shows Up in Interviews

- Chat application LLD (Mediator for rooms), text editor undo (Memento + Command), compiler/expression-tree questions (Visitor).
- "Iterate this custom structure without exposing internals" (Iterator).

## Trade-offs & Failure Modes

- Visitor: adding a new element class breaks every visitor — the expression problem in person.
- Mediator becoming a god object; Memento memory growth for large states (need diffs/limits).

## Interview Follow-up Questions

- 5-8 pushes: Visitor vs instanceof checks, bounding undo history, mediator vs direct references threshold, fail-fast iterators under concurrent modification.

## Resources

- GoF behavioral chapters, refactoring.guru, "Crafting Interpreters" visitor usage, Java Iterator/ConcurrentModificationException docs.
