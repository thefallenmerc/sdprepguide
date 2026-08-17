---
title: "SOLID Principles in Practice"
description: "SRP, OCP, LSP, ISP, DIP with a concrete before/after refactor each, the smell every one fixes, and how interviewers probe them via 'now add a new type'."
order: 2
status: complete
chapterType: pattern
difficulty: beginner
tags: [solid, oop, clean-code, refactoring, ood]
companies: [Microsoft, Amazon, Flipkart, PhonePe, Atlassian]
---

## What & Why

SOLID is five design principles (coined by Robert C. Martin) that together answer one practical question: **when the requirements change — and they will, live, in your interview — does your code bend or shatter?** They are the vocabulary interviewers use to explain *why* a design is good, and the seams they attack when they say "now add a new payment method." Knowing the acronym is table stakes; the signal comes from applying them under pressure and, crucially, knowing when *not* to.

| Letter | Principle | The smell it fixes |
| --- | --- | --- |
| **S** | Single Responsibility | A class with many reasons to change (god class) |
| **O** | Open/Closed | Editing existing code to add a variant (`if/else` sprawl) |
| **L** | Liskov Substitution | A subtype that breaks its parent's contract |
| **I** | Interface Segregation | Fat interfaces forcing no-op method stubs |
| **D** | Dependency Inversion | High-level policy hard-wired to low-level detail |

The reason these dominate LLD rounds specifically: an LLD problem *is* a moving target. The first design is never the graded one — the extension is. SOLID is the toolkit for making the extension a new class instead of a scar across old ones. They also sit underneath the GoF catalog — most patterns are just SOLID crystallized into a named shape (Strategy embodies OCP, the whole thing runs on DIP).

## How It Works

### S — Single Responsibility Principle

*A class should have one reason to change.* The classic violation bundles unrelated concerns:

```java
// Before: three reasons to change (rules, gateway, comms)
class PaymentProcessor {
  void process(Order o) {
    if (o.total() <= 0) throw new IllegalArgumentException(); // validation
    stripe.charge(o.card(), o.total());                       // charging
    smtp.send(o.email(), "Payment received");                 // notification
  }
}
```

If the tax rules change, the email template changes, *and* the gateway changes, three teams edit one class and collide in code review. Split by reason-to-change:

```java
class PaymentValidator { void validate(Order o) { /* ... */ } }
class PaymentGateway   { void charge(Order o)   { /* ... */ } }
class ReceiptNotifier  { void notify(Order o)   { /* ... */ } }

class PaymentProcessor {          // now only orchestrates
  PaymentProcessor(PaymentValidator v, PaymentGateway g, ReceiptNotifier n) { ... }
  void process(Order o) { v.validate(o); g.charge(o); n.notify(o); }
}
```

> **Pitfall:** SRP does *not* mean one method per class. Taken to absurdity it produces a dust of anemic single-method classes and *more* coupling, not less. "One reason to change" is about actors and axes of change, not method count.

### O — Open/Closed Principle

*Open for extension, closed for modification.* The tell is a growing `switch` you edit for every new variant:

```java
// Before: every new method reopens this class
Money fee(String type, Money amt) {
  switch (type) {
    case "CARD":   return amt.times(0.02);
    case "UPI":    return Money.ZERO;
    case "WALLET": return amt.times(0.01);
    // add PAYLATER → edit here again
  }
}
```

Invert it behind an interface so new variants *add* code:

```java
interface FeePolicy { Money fee(Money amt); }
class CardFee   implements FeePolicy { public Money fee(Money a){ return a.times(0.02);} }
class UpiFee    implements FeePolicy { public Money fee(Money a){ return Money.ZERO;} }
// PayLaterFee is a NEW class — nothing above changes
```

This is exactly the [Strategy pattern](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-i/), and OCP is the reason interviewers *love* the "now add a new type" follow-up — it directly measures whether you closed the class or left a switch.

### L — Liskov Substitution Principle

*Subtypes must be substitutable for their base type without surprising callers.* The textbook trap is Rectangle/Square:

```java
class Rectangle { void setWidth(int w){...} void setHeight(int h){...} }
class Square extends Rectangle {   // "a square IS-A rectangle", right?
  void setWidth(int w){ this.w = w; this.h = w; }   // forces height too
  void setHeight(int h){ this.w = h; this.h = h; }
}
// Caller: r.setWidth(5); r.setHeight(4); assert r.area()==20;
// Passes for Rectangle, FAILS for Square → LSP violation
```

The subtype breaks a contract the caller relied on. The fix is usually *not inheritance*: a `Square` isn't a behavioral `Rectangle`, so model them as separate `Shape` implementations, or make the objects immutable so the mutating contract never exists. The Bird/Penguin version is the same shape — `Penguin extends Bird` then throws from `fly()` breaks any code that calls `fly()` on a `Bird`.

> **Interview tip:** LSP violations hide until runtime. When you propose an `extends`, say the substitution test out loud: "anywhere a `Bird` is used, a `Penguin` must work — since it can't fly, `fly()` doesn't belong on `Bird`; I'll split `FlyingBird`." That one sentence signals senior instincts.

### I — Interface Segregation Principle

*No client should depend on methods it doesn't use.* Fat interfaces force embarrassing stubs:

```java
interface Worker { void code(); void attendStandup(); void deploy(); }
class Contractor implements Worker {
  public void code(){...}
  public void attendStandup(){ throw new UnsupportedOperationException(); } // no-op smell
  public void deploy(){ throw new UnsupportedOperationException(); }
}
```

Split into role interfaces so each client implements only what it needs: `Coder`, `Deployer`, `MeetingAttendee`. A class composes the ones that apply. The `UnsupportedOperationException` stub — the same smell as LSP's Penguin — is the giveaway that an interface is too fat.

### D — Dependency Inversion Principle

*High-level modules depend on abstractions, not on low-level details — and details depend on the abstraction.* This is the keystone; OCP and testability both ride on it.

```mermaid
classDiagram
  direction LR
  class OrderService {
    -PaymentGateway gateway
    +checkout(Order)
  }
  class PaymentGateway {
    <<interface>>
    +charge(Order)
  }
  class StripeGateway {
    +charge(Order)
  }
  class RazorpayGateway {
    +charge(Order)
  }
  OrderService --> PaymentGateway : depends on abstraction
  StripeGateway ..|> PaymentGateway : implements
  RazorpayGateway ..|> PaymentGateway : implements
```

Both the high-level `OrderService` (policy) and the low-level `StripeGateway` (detail) point *at* the `PaymentGateway` interface — the dependency arrow is inverted from the naive "service calls Stripe directly." You inject the concrete gateway at the composition root (a `main()`, a factory, or a DI container). This is precisely the port-and-adapter structure of [Hexagonal & Clean Architecture](/courses/system-design-patterns/architecture-patterns/hexagonal-and-clean-architecture/): the domain owns the interface, the adapter implements it.

> **Deep dive:** DIP needs no framework. "Dependency inversion" (the design principle — depend on abstractions) is not "dependency injection" (the mechanism — pass collaborators in) and neither requires Spring or Guice. Constructor injection by hand — `new OrderService(new StripeGateway())` — satisfies both. Mentioning this distinction cleanly is a reliable senior signal.

## Variations & Alternatives

SOLID isn't the only lens, and staff-level candidates cite the counterweights:

- **Composition over inheritance** — most LSP and OCP problems dissolve if you compose behavior (a `Vehicle` *has-a* `FuelStrategy`) instead of subclassing. Inheritance is the tool that most often violates LSP.
- **Tell, don't ask** — push behavior to the object that owns the data; prevents the god classes SRP warns about.
- **YAGNI / KISS** — the essential counterweight. SOLID's failure mode is *over*-application: an interface for every class "in case" a second implementation appears. YAGNI says add the abstraction when the second implementation is real or clearly imminent, not before.

Language nuance matters and interviewers at polyglot shops probe it:

| Aspect | Java / C# | Go / Python |
| --- | --- | --- |
| Interfaces | Explicit `implements`, often large | Small, implicit (duck typing / structural typing) |
| ISP | Deliberate splitting needed | Idiomatic — "accept interfaces, return structs" |
| DIP | Often via DI container | Often plain function/constructor args |

Go's "the bigger the interface, the weaker the abstraction" is ISP as a cultural default.

## Where It Shows Up in Interviews

- **The OCP test is hidden in every LLD problem.** "Add a new payment method / pricing rule / vehicle type / notification channel" is the single most common follow-up, and it grades OCP directly: did the addition require a new class, or an edit to a switch?
- **Code-review rounds** hand you a smelly class and ask "what's wrong?" — the expected answer names the violated principle ("this `Report` class both computes and formats — SRP; the format switch violates OCP").
- **Design-justification** — when you introduce an interface, interviewers ask "why the indirection?" A crisp "DIP, so I can test with a fake and swap gateways" beats hand-waving; a weak "best practice" invites the YAGNI counter-question.

## Trade-offs & Failure Modes

- **Principle absolutism.** Interface-for-everything indirection with no second implementation in sight — abstraction that adds ceremony and hides the one concrete path, buying nothing. This reads as poor judgment, not rigor.
- **SRP to dust.** Splitting until every class has one method multiplies coupling and obscures the flow. Cohesion is the goal, not minimal method count.
- **LSP violations that hide until runtime.** The compiler happily accepts `Penguin extends Bird`; the failure surfaces only when a caller invokes `fly()`. Reason about substitutability at design time, out loud.
- **Confusing the two DIs.** Claiming you "need dependency injection" when you mean the design principle, or assuming a framework is required — a common tell that a candidate learned the buzzwords but not the idea.
- **Retrofitting all five onto a toy.** Not every 45-minute problem needs a ports-and-adapters cathedral. Apply the principle the *extension* will test, and note the rest as "if this grew, I'd..."

## Interview Follow-up Questions

**Q: Point to a concrete SRP split in a design you'd draw.**
In a parking lot, I keep `PricingStrategy` (fee rules), `TicketRepository` (persistence), and `ParkingLot` (allocation) separate — three independent reasons to change. Bundling pricing and allocation into `ParkingLot` means a fee-rule change risks the allocation logic.

**Q: Defend an OCP choice you made.**
I put pricing behind a `FeePolicy` interface because the prompt already mentioned two rules (weekday vs weekend), so a second implementation exists *today*. Adding surge pricing is then a new class, and I never reopen tested code — the value is concrete, not speculative.

**Q: When would you knowingly violate a principle?**
When there's exactly one implementation and no signal of a second, I'll inline the logic and skip the interface (YAGNI) — the indirection would cost readability for zero flexibility. I'd say aloud "this becomes a Strategy the moment a second rule appears."

**Q: How do you achieve DIP without a DI framework?**
Constructor injection by hand: the domain declares the interface, and `main()` (the composition root) constructs the concrete adapter and passes it in. Frameworks like Spring only automate that wiring; the principle is just "high-level code imports the interface, never the concrete class."

**Q: Give an LSP violation that isn't Rectangle/Square.**
A `ReadOnlyList` that `extends ArrayList` but throws on `add()` violates LSP — any code that adds to a `List` breaks. The fix is to not inherit a mutable contract you can't honor; expose a narrower `ReadableList` interface instead (which is also ISP).

**Q: How does SOLID map to the GoF patterns?**
Strategy and Template Method embody OCP; Factory and Abstract Factory apply DIP to object creation; Decorator adds behavior without modifying the class (OCP) via composition; the Adapter exists to preserve LSP/ISP across a boundary. Most patterns are SOLID with a name — see [Structural Patterns I](/courses/system-design-patterns/lld-and-gof-patterns/structural-patterns-i/) and [Creational Patterns](/courses/system-design-patterns/lld-and-gof-patterns/creational-patterns/).

**Q: Isn't ISP just SRP for interfaces?**
They're related but distinct: SRP is about a *class* having one reason to change; ISP is about a *client* not being forced to depend on methods it ignores. A single-responsibility class can still expose a fat interface to different clients — ISP splits the interface even when the class stays whole.

## Resources

- **"Design Principles and Design Patterns" & "Agile Software Development, Principles, Patterns, and Practices" (Robert C. Martin)** — the original source where SOLID was assembled; read the DIP and OCP chapters for the reasoning behind the acronym.
- **Refactoring Guru — SOLID sections** — concise, diagram-first before/after examples you can mentally replay mid-interview.
- **"Practical Object-Oriented Design in Ruby" (Sandi Metz)** — the best book on *when to apply* these principles and when not to; her "duplication is cheaper than the wrong abstraction" is the YAGNI counterweight in one line.
- **Sandi Metz — "All the Little Things" (RailsConf talk)** — a live refactoring that shows SRP and the squint test in action, and when to *stop* abstracting.
- **"Clean Architecture" (Robert C. Martin)** — extends DIP into full dependency-rule architecture; pairs directly with the hexagonal chapter.
- **Go Proverbs / "Accept interfaces, return structs" (Rob Pike, Jack Lindamood)** — shows ISP and DIP as idiomatic defaults in a structurally-typed language, useful for polyglot interviews.
