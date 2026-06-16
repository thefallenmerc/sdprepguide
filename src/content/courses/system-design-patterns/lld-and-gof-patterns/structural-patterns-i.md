---
title: "Structural Patterns I (Adapter, Decorator, Facade)"
description: "Wrapping and composing objects: interface translation, layered behavior, and simplified fronts."
order: 4
status: stub
chapterType: pattern
difficulty: intermediate
tags: [gof, structural, adapter, decorator, facade]
companies: [Amazon, Netflix, Razorpay, Salesforce]
---

## What & Why

- Three wrappers with different intents: Adapter changes an interface, Decorator adds behavior behind the same interface, Facade simplifies many interfaces into one.
- The trio behind every integration layer and middleware stack you've used.

## How It Works

- Adapter: object vs class adapter; wrapping a legacy/3rd-party API (PaymentGatewayAdapter for Stripe vs Razorpay).
- Decorator: recursive composition — java.io streams, coffee-with-toppings, HTTP client middleware chains.
- Facade: one entry point over a subsystem; how it differs from a god-class (delegates, owns nothing).

## Variations & Alternatives

- Adapter vs Facade vs Proxy confusion matrix — intent, not structure, distinguishes them.
- Decorator vs inheritance vs mixins; functional middleware (compose) as the modern decorator.

## Where It Shows Up in Interviews

- Pizza/coffee pricing (Decorator classic), multi-provider payment/notification integration (Adapter), library API design (Facade).
- Code-comprehension rounds on java.io or HTTP middleware.

## Trade-offs & Failure Modes

- Decorator: many small objects, ordering sensitivity, identity issues (equals through wrappers).
- Facade drifting into a monolithic seam that hides needed capability.

## Interview Follow-up Questions

- 5-8 pushes: decorator ordering semantics, adapter for a streaming vs blocking API, testing through facades, when subclassing beats decorating.

## Resources

- GoF structural chapters, refactoring.guru, java.io design retrospectives, "Head First" decorator chapter (Starbuzz example).
