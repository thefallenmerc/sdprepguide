---
title: "How to Approach an LLD Interview"
description: "A repeatable 45-minute framework: clarify, extract nouns and verbs, sketch the class diagram, apply patterns only where they earn their place, then walk an interaction."
order: 1
status: complete
chapterType: pattern
difficulty: beginner
tags: [lld, machine-coding, interview-strategy, ood, class-design]
companies: [Flipkart, Uber, Swiggy, Atlassian, PhonePe]
---

## What & Why

The low-level design (LLD) round — also called machine coding, object design, or OOD — asks one question: **can you turn a vague, two-sentence prompt into a clean set of classes that a teammate could extend next quarter without cursing your name?** It is not an algorithms round. Nobody cares about your Big-O here. They care whether "Design a parking lot" produces a `ParkingLot` god-class with a 300-line `park()` method, or a small graph of collaborators each with one clear job.

The distinction from high-level design (HLD) matters and interviewers watch for candidates who confuse them:

| Dimension | High-Level Design (HLD) | Low-Level Design (LLD) |
| --- | --- | --- |
| Unit of thought | Services, queues, databases, caches | Classes, interfaces, methods |
| Primary artifact | Boxes-and-arrows deployment diagram | Class diagram + working code |
| Scaling concern | QPS, sharding, replication, latency | Extensibility, coupling, testability |
| Failure you avoid | Single point of failure, hot partition | God class, rigid `if/else`, tight coupling |
| Typical prompt | "Design Twitter's timeline" | "Design the tweet composer's rate limiter" |

> **Interview tip:** In the first minute, say which round you think this is. "This looks like a class-design problem, so I'll focus on responsibilities and extensibility rather than capacity math — stop me if you'd rather I estimate throughput." Naming the frame builds trust and prevents you from solving the wrong problem.

What graders actually score, in rough priority order: (1) a **working core flow** — the happy path runs end to end; (2) **clean separation of concerns** — each class has one reason to change; (3) **extensibility** — adding the next feature touches new code, not old; (4) **naming and cohesion**; and only then (5) appropriate use of design patterns. Notice that patterns are last. Reaching for a Visitor before you have a single working method is a classic senior-candidate self-inflicted wound.

## How It Works

Treat the 45 minutes as a budget you defend out loud. A workable split:

```mermaid
flowchart LR
  A["Clarify<br/>5 min"] --> B["Entities / nouns<br/>10 min"]
  B --> C["Responsibilities<br/>+ interfaces<br/>5 min"]
  C --> D["Code the core<br/>20 min"]
  D --> E["Walk an interaction<br/>+ extend<br/>5 min"]
```

**1. Clarify requirements (5 min).** Convert the fuzzy prompt into a short list of use cases. Ask about scope boundaries, not exotic edge cases: for a parking lot — "Multiple floors? Multiple vehicle sizes? Do we compute pricing, or just track occupancy? Is payment in scope?" Write the agreed use cases in a corner of the board; they are your contract and your demo script. Nail down 3-5 core behaviors and explicitly defer the rest ("I'll assume single-currency payment, no refunds — flag if you want those").

**2. Identify core entities — the nouns (10 min).** This is the noun-verb extraction technique. Underline every noun in the requirements; each strong noun is a candidate class or field. Cluster synonyms, drop UI words, and keep the domain concepts. Nouns become **classes and value objects**; the relationships between them (has-a, is-a, uses-a) become **fields and associations**.

**3. Define responsibilities — the verbs (5 min).** Every verb in the requirements is a candidate method, and it must live on the noun that owns the relevant data. "The system *assigns* a spot" — who owns the spot inventory? The `ParkingLot`, so `assignSpot()` lives there, not on `Ticket`. This is where you prevent god classes: if one class collects every verb, split it. Tell-don't-ask is your guide — push behavior to the object that holds the state.

**4. Sketch the class diagram (part of steps 2-3).** A quick UML sketch makes coupling visible before you commit to code. Draw the classes, their key fields, and the arrows.

**5. Code the core (20 min).** Implement the happy path for your top use case first — end to end, compiling if it's a machine-coding round. Stub the rest. A running `park() → getTicket() → unpark() → pay()` beats a beautiful, half-declared class hierarchy that does nothing.

**6. Apply patterns where they earn their place.** As you code, some seams naturally invite a pattern: multiple pricing rules → **Strategy**; families of related objects (a `VehicleFactory`) → **Factory**; notifying displays when a spot frees up → **Observer**. Apply them *silently* — write the interface because it's the right shape, and name the pattern only when the interviewer asks "what's this called?" or when you're justifying a choice. See [Creational Patterns](/courses/system-design-patterns/lld-and-gof-patterns/creational-patterns/) and [Behavioral Patterns I](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-i/) for the catalog.

**7. Walk an interaction and extend (5 min).** Trace one use case through your objects out loud — this catches missing methods. Then invite the extensibility test yourself: "If we added electric-vehicle charging spots, I'd add an `ElectricSpot` subtype and an `EvChargingStrategy` — no existing class changes." This preempts the interviewer's inevitable "now add feature X."

### A worked mini-example: noun-verb on a parking lot

Prompt: *"Design a parking lot. It has multiple floors and spots of different sizes. A vehicle enters, gets a ticket, parks in a fitting spot, and pays on exit based on duration."*

- **Nouns (→ classes/fields):** parking lot, floor, spot (size), vehicle, ticket, payment, duration.
- **Verbs (→ methods):** enters/parks (`ParkingLot.assignSpot(vehicle)`), gets a ticket (`issueTicket`), fits (`Spot.canFit(vehicle)`), pays (`PaymentProcessor.charge(ticket)`), computes duration/fee (`PricingStrategy.price(ticket)`).

That yields a first-cut class diagram:

```mermaid
classDiagram
  class ParkingLot {
    -List~Floor~ floors
    +assignSpot(Vehicle) Ticket
    +vacate(Ticket) Fee
  }
  class Floor {
    -List~Spot~ spots
    +findFreeSpot(VehicleSize) Spot
  }
  class Spot {
    -VehicleSize size
    -boolean occupied
    +canFit(Vehicle) boolean
  }
  class Vehicle {
    <<abstract>>
    +VehicleSize size()
  }
  class Ticket {
    -Spot spot
    -Instant entryTime
  }
  class PricingStrategy {
    <<interface>>
    +price(Ticket) Money
  }
  ParkingLot "1" --> "*" Floor
  Floor "1" --> "*" Spot
  Spot --> Vehicle : holds
  ParkingLot --> Ticket : issues
  ParkingLot --> PricingStrategy : uses
```

Notice `PricingStrategy` is an interface, not a method stuffed with `if hourly / if flat / if weekend`. That single decision demonstrates OCP and sets you up to answer "add surge pricing" with one new class. That is the whole game.

## Variations & Alternatives

The round comes in three common flavors, and you should ask which one you're in:

| Flavor | What's expected | Where common |
| --- | --- | --- |
| **Machine coding** | Compiling, runnable code with a `main()`/tests, 90-120 min | Flipkart, Swiggy, Uber, many Indian product firms |
| **Discussion / whiteboard OOD** | Class diagram + pseudocode, reasoned aloud, 45 min | FAANG object-design rounds |
| **Pair-extension** | You extend an existing codebase live | Atlassian, some startups |

The design *thinking* is identical; only the deliverable changes. In machine coding, ruthlessly prioritize a running demo path and leave `// TODO` stubs. In discussion rounds, spend proportionally more time on the class diagram and trade-off narration since there's no compiler to reward you.

An alternative framing some interviewers prefer is **CRC cards** (Class-Responsibility-Collaborator) instead of UML — same noun-verb spirit, just index cards listing each class, what it does, and who it talks to. If UML feels heavy on a whiteboard, CRC is a fast substitute.

## Where It Shows Up in Interviews

- **Standalone LLD round** in most Indian product companies (Flipkart, PhonePe, Swiggy, Razorpay) and increasingly at mid-size firms — usually the classic problems: parking lot, elevator, BookMyShow, Splitwise, vending machine.
- **Folded into a coding round** at many US companies, where "design the classes for X, then implement one method" tests the same skill under a coding banner.
- **The live extension follow-up** is universal: after your first design compiles, the interviewer says "now add feature X." Your grade is largely *how much existing code you touch* to add it. A design where the new feature is a new class behind an existing interface scores far above one where you edit three enums and a switch.

> **Deep dive:** Interviewers deliberately choose the follow-up that stresses your weakest seam. Hardcoded pricing invites "add a loyalty discount." A concrete-typed notifier invites "also send SMS." Anticipate this: wherever you wrote a concrete branch, that's exactly where the extension will land, so put an interface there preemptively.

## Trade-offs & Failure Modes

- **God classes.** One `Manager`/`Service`/`System` class owns all data and all verbs. The fix is the verb-ownership rule: every method migrates to the class holding its data.
- **Over-patterning (the senior trap).** Seven interfaces, an `AbstractFactoryFactory`, and a Visitor before a single method runs. This signals poor judgment as loudly as a god class. Apply YAGNI: introduce an abstraction only when you can point to the second implementation it enables.
- **No working demo path.** Beautiful hierarchies that never produce output. In machine coding this is often an automatic fail. Always get one use case running first.
- **Ignoring concurrency and edge cases.** For shared-resource problems (parking lot, ticket booking, LRU cache), interviewers expect you to at least *name* the race: "Two cars race for the last spot — I'd guard `assignSpot` with a lock or a compare-and-set on the spot's `occupied` flag." You don't need a full concurrency implementation, but silence reads as blindness.
- **Analysis paralysis in clarification.** Asking twenty questions before drawing anything. Timebox clarification to five minutes and start sketching.
- **Premature persistence/framework talk.** Reaching for Spring, JPA, or a database when the round wants in-memory objects. Keep it plain until asked.

> **Pitfall:** Silence while you think. The interviewer can't grade an empty whiteboard and a quiet candidate. Narrate: "I'm choosing composition here over inheritance because a vehicle's size and its fuel type vary independently." Thinking aloud is half the score.

## Interview Follow-up Questions

**Q: How would you make this design thread-safe?**
Identify the shared mutable state — usually the spot/seat inventory — and protect the smallest critical section. Prefer a compare-and-set on a per-spot flag or a concurrent map over one coarse lock on the whole lot, which would serialize all parking. Name the race explicitly before proposing the guard.

**Q: How would you add persistence without rewriting the core?**
Introduce a repository interface (`SpotRepository`, `TicketRepository`) that the domain depends on, and inject a concrete JDBC/in-memory implementation. The domain classes never import a database driver — this is the Dependency Inversion Principle and mirrors the ports-and-adapters idea in [Hexagonal & Clean Architecture](/courses/system-design-patterns/architecture-patterns/hexagonal-and-clean-architecture/).

**Q: You designed pricing as a strategy — when is that over-engineering?**
When there's genuinely one pricing rule and no stated hint of variation, a plain method is fine; I'd inline it and mention "if pricing rules multiply, this becomes a Strategy." The interface earns its place only once a second rule exists or is clearly coming.

**Q: How do you test this design?**
Because collaborators sit behind interfaces, I can unit-test `ParkingLot` with a fake `PricingStrategy` and in-memory repositories — no database or clock dependency. Injecting a `Clock` makes duration-based fees deterministic in tests.

**Q: A new requirement breaks a core assumption — say spots can now be reserved in advance. What changes?**
I'd introduce a `Reservation` entity and a `SpotState` (FREE/RESERVED/OCCUPIED) rather than a boolean `occupied`. The state transition lives on `Spot`; `assignSpot` consults it. Ideally only `Spot` and the assignment method change — a good sign the original boundaries were right.

**Q: Why did you use an abstract `Vehicle` instead of an enum of types?**
An enum forces every size-specific behavior into switch statements scattered across the code (OCP violation). A `Vehicle` hierarchy lets each type answer `size()` and future methods polymorphically, so adding `Motorcycle` adds a class, not switch arms.

**Q: How do you decide what's out of scope in the first five minutes?**
I anchor on the smallest end-to-end use case that demonstrates the design and defer everything else explicitly — payment gateways, receipts, multi-currency — stating the assumption aloud so the interviewer can pull anything back into scope.

## Resources

- **Grokking the Object Oriented Design Interview (DesignGurus/Educative)** — the canonical set of worked LLD problems (parking lot, library, ATM) with class diagrams; closest thing to the real question bank.
- **Head First Design Patterns (Freeman & Robson), intro chapters** — teaches the "favor composition, program to interfaces" instincts that drive good LLD before any specific pattern.
- **workat.tech — Machine Coding round guide** — India-specific machine-coding expectations, time management, and evaluation rubrics; matches the Flipkart/Swiggy flavor exactly.
- **awesome-low-level-design (GitHub, ashishps1)** — a large, free collection of LLD problems with solutions and UML; excellent for drilling the noun-verb extraction on many problems.
- **Refactoring Guru — Design Patterns** — clean, diagram-first explanations you'll reach for when a seam in your design wants a pattern mid-interview.
- **"A Philosophy of Software Design" by John Ousterhout** — deep, short book on cohesion, deep vs shallow modules, and reducing complexity — the judgment LLD graders reward.
