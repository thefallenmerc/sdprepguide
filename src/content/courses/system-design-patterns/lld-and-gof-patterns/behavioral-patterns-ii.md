---
title: "Behavioral Patterns II (State, Template Method, Chain of Responsibility)"
description: "State machines as classes, skeleton algorithms with hooks, and request pipelines that pass work along a chain."
order: 7
status: complete
chapterType: pattern
difficulty: intermediate
tags: [gof, behavioral, state, template-method, chain-of-responsibility]
companies: [Amazon, Razorpay, Zomato, Cisco, Atlassian]
---

## What & Why

These three structure the *workflow-shaped* LLD problems — vending machines, elevators, order lifecycles, approval flows, request pipelines. They answer three recurring questions: how do I model an object that behaves differently depending on its mode (**State**), how do I fix an algorithm's outline while letting the details vary (**Template Method**), and how do I let a request flow through a series of handlers until someone deals with it (**Chain of Responsibility**)?

- **State** replaces a sprawling `if/switch` over a status enum with *one class per state*, each owning its own transitions. The behavior of the object changes with its internal state, and — crucially — the object appears to change its class.
- **Template Method** locks the *sequence* of steps in a base class and defers individual steps to subclasses via overridable **hooks**. It's inheritance's answer to "same recipe, different ingredients."
- **Chain of Responsibility (CoR)** decouples sender from receiver by passing a request along a chain of handlers; each decides to handle it, pass it on, or both. Middleware stacks, servlet filters, and log-level routing are its industrial forms.

> **Interview tip:** These patterns signal seniority precisely because juniors solve the same problems with nested conditionals. If you can say "I'll model this as a state machine so transitions are explicit and illegal ones are impossible," you've already differentiated yourself from the `switch(status)` answer.

They lean on the Open/Closed and Single-Responsibility principles from [SOLID in practice](/courses/system-design-patterns/lld-and-gof-patterns/solid-principles-in-practice/).

## How It Works

### State — the "class per state" machine

**Intent:** Allow an object to alter its behavior when its internal state changes; the object delegates state-specific behavior to a state object and swaps that object on transition.

```mermaid
classDiagram
    class VendingMachine {
        -State current
        +setState(State)
        +insertCoin(Coin)
        +selectItem(Item)
        +dispense()
    }
    class State {
        <<interface>>
        +insertCoin(Coin)
        +selectItem(Item)
        +dispense()
    }
    class IdleState {
        +insertCoin(Coin)
    }
    class HasMoneyState {
        +selectItem(Item)
    }
    class DispensingState {
        +dispense()
    }
    VendingMachine o--> State
    State <|.. IdleState
    State <|.. HasMoneyState
    State <|.. DispensingState
```

```java
interface State {
    void insertCoin(VendingMachine m, Coin c);
    void selectItem(VendingMachine m, Item i);
    void dispense(VendingMachine m);
}

class IdleState implements State {
    public void insertCoin(VendingMachine m, Coin c) {
        m.addBalance(c);
        m.setState(new HasMoneyState());     // transition lives WITH the state
    }
    public void selectItem(VendingMachine m, Item i) {
        throw new IllegalStateException("insert money first");
    }
    public void dispense(VendingMachine m) {
        throw new IllegalStateException("nothing selected");
    }
}
```

**The State-vs-if-else argument.** The naive design is one `switch(status)` inside every method — `insertCoin`, `selectItem`, `dispense` each branch on the current status. Adding a state (say `MaintenanceState`) means editing *every* method and hoping you covered every branch. With State, a new state is one new class; the compiler and the interface force you to define every transition, and illegal transitions become explicit exceptions rather than silently-missing `case` labels. The behavior for one mode is *co-located* instead of smeared across a dozen switches.

**Concrete real-world use:** [vending machine](/courses/system-design-patterns/lld-and-gof-patterns/lld-vending-machine/) (Idle → HasMoney → Dispensing → Idle), [elevator](/courses/system-design-patterns/lld-and-gof-patterns/lld-elevator-system/) (Moving/Idle/DoorOpen), order lifecycle (Placed → Paid → Shipped → Delivered / Cancelled), TCP connection states, media-player play/pause/stop.

**When to use:** an object has a well-defined set of modes, behavior differs sharply per mode, and transitions are a first-class concern. **When overkill:** two states and a boolean flag — `isOpen` doesn't need two classes. State pays off when the transition table gets non-trivial (roughly 3+ states with guarded transitions).

### Template Method — the hook pattern

**Intent:** Define the skeleton of an algorithm in a base method, deferring some steps to subclasses. Subclasses redefine steps without changing the algorithm's structure.

```mermaid
classDiagram
    class DataImporter {
        +run() final
        #open()*
        #parse()*
        #validate()
        #persist()*
    }
    class CsvImporter {
        #open()
        #parse()
        #persist()
    }
    class JsonImporter {
        #open()
        #parse()
        #persist()
    }
    DataImporter <|-- CsvImporter
    DataImporter <|-- JsonImporter
```

```java
abstract class DataImporter {
    // The template method: fixed sequence, marked final so subclasses can't reorder it.
    public final Report run(Source src) {
        var raw   = open(src);
        var rows  = parse(raw);
        if (shouldValidate()) validate(rows);   // hook with a default
        persist(rows);
        return report(rows);
    }
    protected abstract byte[] open(Source src);   // required step
    protected abstract List<Row> parse(byte[] raw);
    protected abstract void persist(List<Row> rows);
    protected void validate(List<Row> rows) {}    // optional hook, default no-op
    protected boolean shouldValidate() { return true; }  // hook to toggle a step
}
```

A **hook** is an overridable method with a sensible default — subclasses opt in only when they need to. The base class controls *when* steps run (the "Hollywood principle": don't call us, we'll call you); subclasses control *how*.

**Concrete real-world use:** framework lifecycle callbacks (`onCreate`/`onStart`, JUnit's `setUp`/`tearDown`), `AbstractList`/`InputStream` skeletons in the JDK, ETL pipelines with a fixed extract-transform-load shape, and any "here's the flow, override the parts that differ" framework extension point.

**When to use:** several variants share an invariant sequence and differ only in specific steps, and you own the base class. **When overkill:** the steps are wildly different per variant, or you want composition over inheritance — then reach for Strategy (below).

### Chain of Responsibility — handler pipelines

**Intent:** Avoid coupling the sender of a request to its receiver by giving multiple objects a chance to handle it. Chain the receivers and pass the request along until one handles it (or all do).

```mermaid
classDiagram
    class Handler {
        <<abstract>>
        -Handler next
        +setNext(Handler) Handler
        +handle(Request)
    }
    class AuthHandler {
        +handle(Request)
    }
    class RateLimitHandler {
        +handle(Request)
    }
    class LoggingHandler {
        +handle(Request)
    }
    Handler <|-- AuthHandler
    Handler <|-- RateLimitHandler
    Handler <|-- LoggingHandler
    Handler o--> Handler : next
```

```java
abstract class Handler {
    private Handler next;
    Handler setNext(Handler n) { this.next = n; return n; }   // fluent chaining
    void handle(Request req) {
        if (next != null) next.handle(req);   // default: pass along
    }
}

class AuthHandler extends Handler {
    void handle(Request req) {
        if (!req.hasValidToken()) throw new Unauthorized();
        super.handle(req);                    // authorized → pass to next
    }
}

// Wiring: auth -> rateLimit -> logging -> controller
auth.setNext(rateLimit).setNext(logging).setNext(controller);
```

**Two flavors.** *First-handler-wins* (the classic: an expense-approval chain where the first manager with sufficient limit approves) versus *pipeline / all-handlers-process* (every middleware runs: auth, then rate-limit, then logging, then the handler). Web middleware and servlet filters are the pipeline form; support-ticket escalation is the first-wins form.

**Logging levels as CoR:** a logger chain where each handler processes messages at or above its level (`INFO` handler → `WARN` handler → `ERROR` handler) and passes the record onward is the canonical GoF CoR example — and exactly the [logging framework](/courses/system-design-patterns/lld-and-gof-patterns/lld-logging-framework/) LLD.

**Concrete real-world use:** Express/Koa/ASP.NET middleware, Java servlet `Filter` chains, Netty pipelines, approval workflows, event-handling bubbling in UIs, and log-appender routing.

**When to use:** multiple handlers might process a request, the set and order should be configurable, and the sender shouldn't know who ultimately handles it. **When overkill:** exactly one known handler — call it directly. A chain of length one is theater.

## Variations & Alternatives

- **Table-driven / library state machines.** For large machines, a transition *table* (`Map<(State, Event), State>`) or a library (Spring Statemachine, XState, `stateless` in .NET) beats hand-written classes — declarative, visualizable, and persistable. The GoF pattern shines when transitions carry rich behavior; tables shine when there are many states with thin transitions.
- **Enum-with-behavior hybrid.** In Java, an `enum` where each constant overrides abstract methods gives you per-state behavior *without* a class explosion — a lightweight middle ground for compact machines.
- **Template Method vs Strategy.** Template Method varies steps via *inheritance* (compile-time, one hierarchy); Strategy varies the *whole algorithm* via *composition* (runtime, swappable). Prefer Strategy when you want to change behavior at runtime or avoid a deep hierarchy; prefer Template Method when the sequence is the valuable, stable part and steps are genuinely subordinate. A common refactor is "Strategy per step" — inject each hook as a collaborator instead of subclassing.
- **CoR variants.** First-handler-wins vs pipeline (interceptors that wrap the next call, enabling *around* behavior like timing and transactions). Interceptors are CoR that can run code both before *and* after the rest of the chain.

## Where It Shows Up in Interviews

- **[Vending machine](/courses/system-design-patterns/lld-and-gof-patterns/lld-vending-machine/)** and **[elevator](/courses/system-design-patterns/lld-and-gof-patterns/lld-elevator-system/)** — the State machine is the expected core; interviewers explicitly probe "why not just a status enum and if-else?"
- **Order / payment lifecycle** — State, often with the follow-up "persist state across restarts" and "add a `Refunded` state without breaking existing ones."
- **[Logging framework](/courses/system-design-patterns/lld-and-gof-patterns/lld-logging-framework/)** and **approval workflows** — Chain of Responsibility, with level-based routing.
- **Framework-design rounds** — "how would you let users customize step 3 of the import without rewriting the pipeline?" is a Template Method (or Strategy-per-step) question.

## Trade-offs & Failure Modes

| Pattern | Buys you | Costs you | Signature failure mode |
|---|---|---|---|
| State | Explicit transitions, illegal states become impossible, per-mode logic co-located | Class-per-state overhead; transition logic distributed across states | Transitions scattered so the "map" of the machine is hard to see; forgetting to define a transition |
| Template Method | Enforced algorithm structure, minimal duplication, clear extension points | Inheritance lock-in; base/subclass coupling; hard to change at runtime | Fragile base class — a base-class edit silently breaks every subclass |
| CoR | Decoupled, reorderable, configurable handler pipeline | Indirection; request may traverse many handlers | Request falls off the end unhandled; hard to debug "who handled this?" |

- **State transition visibility.** The State pattern's weakness is that no single place shows the whole transition graph — it's spread across N classes. Mitigate with a documented state diagram (like the mermaid above) and centralizing the transition map if it grows.
- **Template Method fragile base class.** Because subclasses depend on the base's call order and protected surface, a base-class change can break subclasses that still compile. Keep the protected contract minimal and documented; mark the template method `final`.
- **CoR silent drop.** If no handler handles a request and there's no terminal handler, it vanishes silently. Always terminate the chain with a default handler that either handles-or-throws, so "unhandled" is loud, not silent.

> **Pitfall:** A CoR chain with no guaranteed terminal handler is a source of Heisenbugs — a request that should have been rejected instead passes through untouched. Make the last link a `DefaultHandler` that throws `UnhandledRequestException` (or returns 404), so falling off the end is an explicit, observable failure.

> **Deep dive:** Persisting a State machine across restarts. You don't serialize the state *object* — you serialize a state *identifier* (an enum or string) alongside the entity, then rehydrate the correct `State` instance on load via a factory. This keeps states stateless/flyweight-able and makes the durable representation a stable string that survives refactors. Interviewers push here for order-lifecycle problems where the process can crash mid-workflow.

## Interview Follow-up Questions

1. **Why State over a status enum and if-else?** Co-location (all logic for one mode in one place), compiler-enforced completeness (the interface forces every transition to be defined), and illegal transitions surfacing as explicit exceptions instead of missing `case` labels. Adding a state is additive (one new class) rather than invasive (editing every switch).

2. **Where do transitions live — in the state or the context?** Usually in the state itself (each state knows its legal next states), which keeps transition logic co-located. For large machines, centralize into a transition table so the whole graph is visible in one place. State the trade-off: co-location vs a single source of truth.

3. **How do you persist and restore a state machine across restarts?** Store a state identifier (enum/string) on the entity, not the object; rehydrate via a factory on load. Keep states stateless so they're cheap to recreate and the persisted form is a stable token.

4. **Add a new state without touching existing states.** With well-drawn boundaries, a new state is one new class; existing states only change if a transition *into* the new state must originate from them. If adding one state forces edits everywhere, your transitions are too centralized in the context.

5. **Template Method or Strategy for a customizable step?** Template Method if the sequence is the stable, valuable asset and you own the hierarchy; Strategy if you need runtime swapping, want to avoid inheritance, or the "step" is really a whole pluggable algorithm. Mention "Strategy per step" as the composition-friendly hybrid.

6. **What's the fragile base class problem and how do you contain it?** Subclasses depend on the base's call sequence and protected members, so a base change can break them while still compiling. Contain it: minimal protected surface, `final` template method, documented hook contracts, and favoring hooks with safe defaults.

7. **How do you guarantee a CoR request is always handled?** Terminate the chain with a default handler that handles-or-throws; never let a request fall off the end silently. Add tracing (a handled-by field or span) so "who handled this?" is answerable in production.

8. **First-handler-wins vs pipeline — how do you choose?** First-wins when exactly one handler should own the request (approval, escalation). Pipeline when every stage contributes (auth, rate-limit, logging). Interceptor-style CoR when stages need *around* behavior (timing, transactions) wrapping the rest of the chain.

## Resources

- **Gang of Four, *Design Patterns* — State, Template Method, Chain of Responsibility.** The definitive intent and consequences; the CoR logging example and the State "object changes its class" framing originate here.
- **refactoring.guru — State / Template Method / Chain of Responsibility.** Clear before/after refactors from if-else ladders to state classes; the fastest visual refresher.
- **Spring Framework docs — `HandlerInterceptor` and servlet `Filter`.** Production-grade CoR/interceptor pipelines; read them as real case studies of ordering and terminal handlers.
- **XState documentation (statecharts) / Spring Statemachine.** Shows the table-driven, library approach to state machines and where hand-rolled classes stop scaling — plus Harel statecharts (nested/parallel states) beyond plain GoF State.
- **Head First Design Patterns — State (the gumball machine) and Template Method (the coffee/tea `CaffeineBeverage`).** The two best teaching examples for why these patterns beat conditionals.
- **Effective Java (Bloch) — "Favor composition over inheritance" and the enum-with-behavior idiom.** Grounds the Template-Method-vs-Strategy and enum-state trade-offs in concrete Java guidance.
