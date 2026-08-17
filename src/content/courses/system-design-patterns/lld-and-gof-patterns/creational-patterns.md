---
title: "Creational Patterns (Factory, Abstract Factory, Builder, Singleton, Prototype)"
description: "The five GoF creational patterns: when object construction itself becomes the design problem."
order: 3
status: complete
chapterType: pattern
difficulty: intermediate
tags: [gof, creational, factory, builder, singleton, prototype]
companies: [Amazon, Adobe, Flipkart, Oracle, Uber]
---

## What & Why

Creational patterns answer one question: **who decides which concrete class gets instantiated, and how?** The naive answer — `new ConcreteThing()` scattered across your code — hard-wires every call site to a specific implementation. The moment you need a second implementation, an interviewer's favourite follow-up ("now support a third vehicle type / payment provider / notification channel"), every `new` becomes an edit. Creational patterns pull that decision into one place so the rest of the system programs against an interface.

The five GoF creational patterns split cleanly by *what varies*:

- **Factory Method** and **Abstract Factory** vary the *class* being created (one product vs. a family of related products).
- **Builder** varies the *construction process* when an object has many parts or optional fields.
- **Prototype** varies creation by *cloning* an existing configured instance instead of building from scratch.
- **Singleton** varies *how many* instances exist — exactly one.

> **Interview tip:** In an LLD round, name the pattern *and* the principle it serves. Factories exist to satisfy the [Open/Closed and Dependency Inversion principles](/courses/system-design-patterns/lld-and-gof-patterns/solid-principles-in-practice/) — new types extend the system without editing existing call sites. Saying "this keeps the client OCP-compliant" scores more than reciting the class diagram.

## How It Works

### Factory Method

**Intent:** Define an interface for creating an object, but let subclasses (or a method) decide which concrete class to instantiate. The client depends on the product interface, never the concrete type.

```mermaid
classDiagram
    class VehicleFactory {
        <<interface>>
        +createVehicle(type) Vehicle
    }
    class Vehicle {
        <<interface>>
        +park()
    }
    class Car
    class Truck
    class Bike
    VehicleFactory ..> Vehicle : returns
    Vehicle <|.. Car
    Vehicle <|.. Truck
    Vehicle <|.. Bike
```

A canonical form is a single factory method that centralizes the `switch`:

```java
Vehicle create(VehicleType type) {
    return switch (type) {
        case CAR   -> new Car();
        case TRUCK -> new Truck();
        case BIKE  -> new Bike();
    };
}
```

**Real-world use:** `VehicleFactory` in a parking-lot design, `NotificationFactory` returning an `EmailNotifier` / `SmsNotifier` / `PushNotifier`, `java.util.Calendar.getInstance()` picking a locale-specific calendar.

**When to use:** you have a family of subtypes selected at runtime by a key (enum, config string, feature flag), and you want the selection logic in exactly one place. **When it's overkill:** exactly one concrete type exists and there's no near-term second one — a plain constructor is honest; a factory is speculative generality.

> **Pitfall:** The `switch`-in-a-factory is fine, but it still violates OCP for the *factory itself* — adding a type edits the switch. The staff-level upgrade is a **registry**: `Map<VehicleType, Supplier<Vehicle>>` that concrete types register into, so adding a type is a registration, not an edit. Mention this progression; it's the exact follow-up interviewers push toward.

### Abstract Factory

**Intent:** Provide an interface for creating *families of related objects* without specifying their concrete classes, guaranteeing the products are compatible with each other.

The distinction from Factory Method is the number of products. Factory Method makes *one* product; Abstract Factory makes a *matched set*. The classic example is a cross-platform UI toolkit: a `WindowsFactory` produces a `WindowsButton` **and** a `WindowsCheckbox` that visually agree; a `MacFactory` produces the Mac equivalents. The client can't accidentally mix a Windows button with a Mac checkbox.

```mermaid
classDiagram
    class WidgetFactory {
        <<interface>>
        +createButton() Button
        +createCheckbox() Checkbox
    }
    class WindowsFactory
    class MacFactory
    WidgetFactory <|.. WindowsFactory
    WidgetFactory <|.. MacFactory
    class Button {
        <<interface>>
    }
    class Checkbox {
        <<interface>>
    }
    WindowsFactory ..> Button
    WindowsFactory ..> Checkbox
    MacFactory ..> Button
    MacFactory ..> Checkbox
```

**Real-world use:** cross-platform UI kits, database-vendor abstraction (a `PostgresFactory` yielding a matching `Connection` + `Dialect` + `TypeMapper`), cloud-provider SDKs where an `AwsFactory` returns AWS-flavoured storage, queue, and compute clients.

**When to use:** you swap an entire family of implementations together (whole "theme" or "provider") and cross-family mixing must be impossible. **When it's overkill:** the products are independent — if a client needs a button but never a checkbox, one Abstract Factory forcing both is friction. Then two Factory Methods are cleaner.

### Builder

**Intent:** Separate the construction of a complex object from its representation, so the same construction process can build different representations — and so callers assemble an object step by step instead of through a giant constructor.

Builder's bread-and-butter interview use is killing the **telescoping constructor**. When an object has many fields, several optional, you end up with:

```java
new Pizza(12, true, false, true, false, true);  // what do these booleans mean?
```

A fluent builder replaces that unreadable positional call and, crucially, lets you build **immutable** objects (all fields `final`, no setters) while still supporting optional parameters:

```java
Pizza p = new Pizza.Builder(Size.LARGE)
        .cheese(true)
        .pepperoni(true)
        .mushroom(false)
        .build();   // validation happens here
```

```mermaid
classDiagram
    class Pizza {
        -Size size
        -boolean cheese
        -boolean pepperoni
    }
    class Builder {
        -Size size
        -boolean cheese
        +cheese(boolean) Builder
        +pepperoni(boolean) Builder
        +build() Pizza
    }
    Builder ..> Pizza : constructs
    Pizza *-- Builder : nested
```

**Real-world use:** `StringBuilder`, `HttpRequest.newBuilder()` in the JDK HTTP client, `Lombok @Builder`, protobuf message builders, `Order`/`Pizza` construction in LLD rounds.

**When to use:** four-plus constructor parameters, several optional, and/or you want immutability with readable call sites; also when building the object requires validation across fields (`build()` is the single validation point). **When it's overkill:** two or three required fields — a constructor or a small factory is less boilerplate than a whole builder class.

> **Deep dive:** GoF Builder and "Effective Java" Builder are subtly different. GoF emphasizes a *Director* orchestrating build steps to produce different representations (same steps, different `ConcreteBuilder` → HTML vs. PDF). Effective Java's builder is the fluent-immutability idiom most interviews mean. Know both; lead with the Effective Java form because it's what shows up in code.

### Singleton

**Intent:** Ensure a class has exactly one instance and provide a global access point to it.

Singleton is the pattern interviewers most want you to *criticize*. Get the mechanics right, then get the caveats right. The safest correct implementations in Java:

```java
// Enum singleton — thread-safe, serialization-safe, reflection-safe. Preferred.
enum Config { INSTANCE; /* fields, methods */ }

// Lazy holder idiom — thread-safe lazy init without synchronization on reads.
class Config {
    private Config() {}
    private static class Holder { static final Config I = new Config(); }
    static Config get() { return Holder.I; }
}
```

The `Holder` idiom exploits the JVM's guarantee that a nested class loads only on first reference and class initialization is thread-safe — you get lazy init with **no lock on the read path**, which is the answer to "make Singleton thread-safe without synchronizing every access." The older `synchronized getInstance()` works but locks every read; **double-checked locking** works only if the field is `volatile` (otherwise a partially-constructed object can leak).

**Real-world use:** `Runtime.getRuntime()`, a logger factory, a metrics registry, a connection pool handle, an app-wide config object.

**When to use:** genuinely one shared resource with global reach (a hardware handle, one config source). **When it's overkill / an anti-pattern:** almost everywhere else. A Singleton is global mutable state with a nice name — it creates hidden dependencies (call sites don't declare what they touch), pollutes tests (state leaks between test cases, and you can't substitute a mock), and serializes concurrency around one object. The modern replacement is a **single instance managed by a DI container** (Spring `@Singleton`/default scope): one instance, but injected explicitly and swappable in tests.

> **Interview tip:** Volunteer the anti-pattern critique before the interviewer does: "I'll make this a Singleton for the single config instance, but I'd wire it through DI rather than a static `getInstance()` so it stays testable and dependencies stay explicit." That one sentence signals staff-level judgment.

### Prototype

**Intent:** Create new objects by cloning an existing, fully configured instance (the prototype) rather than constructing from scratch — useful when construction is expensive or the exact class is decided at runtime.

```mermaid
classDiagram
    class Prototype {
        <<interface>>
        +clone() Prototype
    }
    class Document
    class Shape
    Prototype <|.. Document
    Prototype <|.. Shape
    class PrototypeRegistry {
        -Map~String,Prototype~ items
        +get(key) Prototype
    }
    PrototypeRegistry o-- Prototype
```

**Real-world use:** duplicating a pre-configured object graph (a game entity with 40 tuned stats, a chess board's initial layout, a document template), a **prototype registry** that hands out clones of registered "starter" objects keyed by name. `Object.clone()` is Java's built-in hook, though most teams prefer a copy constructor or serialization round-trip for control.

**When to use:** creating a fresh instance is costly (heavy I/O, computation) or you need many near-identical objects seeded from a template. **When it's overkill:** cheap-to-construct objects — cloning adds a deep-vs-shallow-copy hazard (shared mutable references) for no benefit. Always state whether your clone is deep or shallow.

## Variations & Alternatives

- **Static factory methods** (Effective Java Item 1): `Optional.of(x)`, `List.of(...)`, `Integer.valueOf(int)`. Not the GoF Factory Method, but the same spirit — named, cacheable, can return a subtype. Often the right lightweight answer instead of a full factory class.
- **DI containers** (Spring, Guice, Dagger) subsume much of Factory and Singleton: the container *is* the factory and *is* the lifetime manager. In a Spring-heavy shop, hand-rolled singletons and factories are usually a smell.
- **Object pools** overlap with Prototype/Singleton when instances are expensive to create (DB connections, threads) — reuse rather than clone or recreate.
- **Registry over switch**: replace a `switch`-based Factory Method with a `Map<Key, Supplier<T>>` to restore OCP for the factory itself.

## Where It Shows Up in Interviews

| Pattern | Classic LLD prompt |
|---|---|
| Factory Method | `VehicleFactory` in [parking lot](/courses/system-design-patterns/lld-and-gof-patterns/lld-parking-lot/); `PieceFactory` in [chess](/courses/system-design-patterns/lld-and-gof-patterns/lld-chess/); notification-channel selection |
| Abstract Factory | Cross-platform UI kit; multi-vendor DB/cloud client families |
| Builder | `Order`/`Pizza`/`Product` assembly in [vending machine](/courses/system-design-patterns/lld-and-gof-patterns/lld-vending-machine/); `HttpRequest`; immutable value objects |
| Singleton | Config, logger, and pool objects — e.g. the config/appender registry in the [logging framework](/courses/system-design-patterns/lld-and-gof-patterns/lld-logging-framework/) |
| Prototype | Board setup in [snake & ladder](/courses/system-design-patterns/lld-and-gof-patterns/lld-snake-and-ladder/) / chess; game-entity and document templates |

You'll also meet these in code-comprehension rounds (`Calendar.getInstance()`, `StringBuilder`, `Runtime.getRuntime()`) where you must *name* the pattern from the API shape.

## Trade-offs & Failure Modes

| Pattern | Primary benefit | Main risk |
|---|---|---|
| Factory Method | One place to choose a type; OCP for clients | `switch` sprawl; factory itself violates OCP (use a registry) |
| Abstract Factory | Guarantees compatible product families | Rigid — adding a *product* changes every factory interface |
| Builder | Kills telescoping constructors; enables immutability | Boilerplate; overkill for few fields |
| Singleton | One shared instance, global access | Global mutable state, hidden deps, untestable — prefer DI |
| Prototype | Cheap creation of configured objects | Deep-vs-shallow clone bugs; `clone()` contract is fiddly |

The two failure modes interviewers probe hardest: **Singleton's testability tax** (state leaks, no mocking) and **Factory sprawl** (a factory per two-element enum where a constructor would do). Naming the smell yourself is the differentiator.

## Interview Follow-up Questions

**Q: In one sentence, Factory Method vs. Abstract Factory?**
Factory Method creates one product via a single overridable method; Abstract Factory creates a *family* of related products through an interface with multiple create-methods, guaranteeing the family members are compatible.

**Q: How do you make a Singleton thread-safe without locking on every read?**
Use the initialization-on-demand holder idiom (a static nested class): the JVM lazily and thread-safely initializes the holder on first access, so reads take no lock. Or use an `enum` singleton, which the language guarantees is single-instance and thread-safe.

**Q: Why is double-checked locking broken without `volatile`?**
Without `volatile`, the write publishing the new instance can be reordered so another thread sees a non-null but partially-constructed object. `volatile` establishes the happens-before ordering that prevents the leak.

**Q: Your Factory Method has a growing `switch`. How do you keep it Open/Closed?**
Replace the switch with a registry — `Map<Key, Supplier<Product>>` — that concrete products register into (statically or via DI). Adding a type becomes a registration, so the factory code stops changing.

**Q: When does Builder beat a constructor or a static factory?**
When there are many parameters, several optional, and you want immutability and readable call sites, or when construction needs cross-field validation collected in `build()`. For two or three required fields, a constructor or static factory is less code.

**Q: Prototype clone — deep or shallow, and why does it matter?**
State it explicitly. Shallow copy shares references to mutable sub-objects, so mutating the clone corrupts the original. Deep copy duplicates the graph but costs more and must handle cycles. Interviewers want you to name the hazard, not hand-wave `clone()`.

**Q: Why is Singleton called an anti-pattern if GoF endorsed it?**
It's global mutable state: hidden dependencies (call sites don't declare it), test pollution (state survives across tests, can't be mocked), and it hard-codes lifetime. The intent — one instance — is fine; achieve it with a DI-container-scoped instance rather than a static accessor.

**Q: Is `List.of()` the Factory Method pattern?**
No — it's a *static factory method* (an idiom), not the GoF Factory Method pattern (which relies on subclass/polymorphic selection). They share the goal of decoupling callers from concrete types, but the mechanism differs. Interviewers like this precision.

## Resources

- **Refactoring.Guru — Creational Patterns** (`refactoring.guru/design-patterns/creational-patterns`): the clearest diagrams and "problem → solution" framing for all five; skim before any LLD round.
- **Gang of Four, *Design Patterns* (1994), Creational chapter:** the canonical intent statements — quote these definitions to sound precise.
- **Effective Java, 3rd ed. (Bloch) — Items 1, 2, 3, 5:** the definitive treatment of static factories, the Builder idiom, enum/DI singletons, and dependency injection; this is what modern interviewers actually expect.
- **Head First Design Patterns — Factory chapter (Pizza store):** the best intuition-first walkthrough of Factory Method vs. Abstract Factory.
- **Java source: `java.lang.StringBuilder`, `java.net.http.HttpRequest.Builder`:** read real Builder implementations to see the fluent-immutable idiom in production code.
- **Baeldung — "Singleton in Java" and "Guide to the Builder Pattern":** concise, code-first references for the thread-safe singleton variants and builder boilerplate trade-offs.
