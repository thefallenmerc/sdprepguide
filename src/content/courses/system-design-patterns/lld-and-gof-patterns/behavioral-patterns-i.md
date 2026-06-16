---
title: "Behavioral Patterns I (Strategy, Observer, Command)"
description: "The three most-used behavioral patterns: swappable algorithms, event notification, and requests as objects."
order: 6
status: stub
chapterType: pattern
difficulty: intermediate
tags: [gof, behavioral, strategy, observer, command]
companies: [Amazon, Uber, Swiggy, PayPal]
---

## What & Why

- Strategy, Observer, and Command are the workhorses — they appear in 80% of LLD solutions.
- Each kills a specific smell: switch-on-type (Strategy), polling/tight coupling (Observer), inline verbs you can't undo/queue (Command).

## How It Works

- Strategy: interface + interchangeable implementations injected at runtime (pricing, routing, payment selection).
- Observer: subject maintains subscriber list, notifies on change — push vs pull payload, sync vs async dispatch.
- Command: encapsulate request + receiver + params; enables queues, undo/redo stacks, macro commands.

## Variations & Alternatives

- Strategy via lambdas/higher-order functions; Observer vs pub-sub brokers vs reactive streams.
- Command vs plain closures; event sourcing as Command's distributed cousin.

## Where It Shows Up in Interviews

- Splitwise split strategies, notification systems (Observer), text editor / remote control undo (Command).
- The follow-up "add a new pricing rule without touching existing code" is a Strategy test.

## Trade-offs & Failure Modes

- Observer: notification storms, ordering dependencies, memory leaks from unremoved listeners.
- Strategy explosion for trivial variation; Command boilerplate without undo/queue needs.

## Interview Follow-up Questions

- 5-8 pushes: strategy selection logic placement, observer error isolation (one listener throws), implementing undo with Command, async observer ordering.

## Resources

- GoF behavioral chapters, Head First (Strategy duck & Observer weather station), refactoring.guru, Game Programming Patterns command chapter.
