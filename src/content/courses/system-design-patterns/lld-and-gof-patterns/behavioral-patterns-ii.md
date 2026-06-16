---
title: "Behavioral Patterns II (State, Template Method, Chain of Responsibility)"
description: "State machines as classes, skeleton algorithms, and request pipelines."
order: 7
status: stub
chapterType: pattern
difficulty: intermediate
tags: [gof, behavioral, state, template-method, chain-of-responsibility]
companies: [Amazon, Razorpay, Zomato, Cisco]
---

## What & Why

- State replaces if-else ladders over an enum with one class per state; Template Method fixes an algorithm's skeleton; CoR passes a request along handlers until one handles it.
- These three structure the "workflow-y" LLD problems: vending machines, order lifecycles, approval flows.

## How It Works

- State: context delegates to current state object; transitions return/set the next state (VendingMachine: Idle → HasMoney → Dispensing).
- Template Method: abstract base defines steps, subclasses fill hooks — and its composition-based rival (Strategy per step).
- CoR: handler chain with pass-or-handle semantics; middleware stacks and servlet filters as the industrial form.

## Variations & Alternatives

- Table-driven state machines / state-machine libraries vs the pattern; enum-with-behavior hybrid.
- CoR variants: first-handler-wins vs all-handlers-process (pipeline); interceptors.

## Where It Shows Up in Interviews

- Vending machine, elevator, and order-status LLDs (State); logging framework and approval-workflow LLDs (CoR).
- Framework-design questions: "how would you let users customize step 3?" (Template Method).

## Trade-offs & Failure Modes

- State: class-per-state overhead for small machines; transition logic scattered across states.
- CoR: request silently falling off the chain end; debugging who handled what.

## Interview Follow-up Questions

- 5-8 pushes: persisting state across restarts, adding a state without touching others, guaranteeing a CoR terminal handler, Template Method vs Strategy choice.

## Resources

- GoF behavioral chapters, refactoring.guru state/CoR pages, Spring interceptor & servlet filter docs as CoR case studies, Stateless/state-machine library docs.
