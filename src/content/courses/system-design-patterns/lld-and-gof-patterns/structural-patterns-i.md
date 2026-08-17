---
title: "Structural Patterns I (Adapter, Decorator, Facade)"
description: "Three wrappers, three intents: translate an interface, layer behavior, or simplify a subsystem."
order: 4
status: complete
chapterType: pattern
difficulty: intermediate
tags: [gof, structural, adapter, decorator, facade]
companies: [Amazon, Netflix, Razorpay, Salesforce, Stripe]
---

## What & Why

Structural patterns are about *how objects compose*. This first trio are the three wrappers most people confuse, because they look structurally similar — object A holds a reference to object B and forwards calls — but their **intent** is completely different, and interviewers grade on intent:

- **Adapter** — object B's interface is wrong for the client; A translates it. Same behavior, *different interface*.
- **Decorator** — object B's interface is right; A adds behavior around it and preserves the interface so wrappers stack. *Same interface, more behavior.*
- **Facade** — a whole subsystem is too complicated; A offers one simple front over many objects. *Many interfaces reduced to one.*

Memorize the one-liner: **Adapter changes an interface, Decorator adds responsibility behind the same interface, Facade hides a subsystem.** This trio underlies every integration layer, middleware stack, and SDK "client" object you've used.

> **Interview tip:** When you reach for one of these, say the *intent* sentence out loud ("I need a Decorator here because I want to stack optional behaviors without a class explosion") before drawing the diagram. Structural patterns are graded on whether you picked the right intent, not on UML accuracy.

## How It Works

### Adapter

**Intent:** Convert the interface of a class into another interface the client expects, letting classes with incompatible interfaces work together. It's the power-plug converter of software.

There are two forms. An **object adapter** (preferred) holds a reference to the adaptee and delegates; a **class adapter** inherits from both target and adaptee (needs multiple inheritance, so in Java it's limited to interfaces). Object adapter wins because composition lets you adapt a whole family and avoids fragile inheritance.

```mermaid
classDiagram
    class PaymentProcessor {
        <<interface>>
        +pay(amount) Receipt
    }
    class StripeAdapter {
        -StripeApi stripe
        +pay(amount) Receipt
    }
    class StripeApi {
        +createCharge(cents, currency)
    }
    PaymentProcessor <|.. StripeAdapter
    StripeAdapter o-- StripeApi : delegates
```

```java
class StripeAdapter implements PaymentProcessor {
    private final StripeApi stripe;               // adaptee, incompatible shape
    public Receipt pay(Money amount) {
        var charge = stripe.createCharge(amount.cents(), amount.currency());
        return new Receipt(charge.id(), charge.status());   // translate back
    }
}
```

**Real-world use:** wrapping a third-party or legacy API to your domain interface — `StripeAdapter` and `RazorpayAdapter` both implementing your `PaymentProcessor`; `java.util.Arrays.asList()` adapting an array to `List`; `InputStreamReader` adapting a byte stream to a char stream; SLF4J adapting Log4j/Logback behind one logging interface.

**When to use:** you must integrate an existing class whose interface you can't change (external SDK, legacy module) and want your code to depend only on your own interface. **When it's overkill:** you control both sides — then just design compatible interfaces instead of bolting on a translator.

### Decorator

**Intent:** Attach additional responsibilities to an object dynamically by wrapping it in an object of the same interface. Decorators provide a flexible alternative to subclassing for extending behavior — you compose behaviors at runtime instead of exploding the class hierarchy at compile time.

This is the pattern to know *cold*, because it's the most-asked structural pattern and the one with the most elegant mechanic: the **wrapping chain**. Both the concrete object and every decorator implement the same interface, and each decorator holds a reference to the next component in. Calls flow inward through the chain and results flow back out.

```mermaid
classDiagram
    class DataSource {
        <<interface>>
        +read() String
        +write(data)
    }
    class FileDataSource
    class DataSourceDecorator {
        -DataSource wrappee
    }
    class EncryptionDecorator
    class CompressionDecorator
    DataSource <|.. FileDataSource
    DataSource <|.. DataSourceDecorator
    DataSourceDecorator <|-- EncryptionDecorator
    DataSourceDecorator <|-- CompressionDecorator
    DataSourceDecorator o-- DataSource : wraps
```

The **Java I/O streams** hierarchy is the textbook lived example and a frequent code-comprehension question:

```java
InputStream in = new BufferedInputStream(   // adds buffering
                    new GZIPInputStream(     // adds decompression
                        new FileInputStream("data.gz")));  // concrete source
```

Each wrapper is a decorator: `FileInputStream` is the concrete component; `GZIPInputStream` and `BufferedInputStream` are decorators that add decompression and buffering while still being an `InputStream`. You can reorder or omit layers freely — that flexibility is the whole point. The Head First "Starbuzz" coffee example (a `Beverage` wrapped by `Milk`, `Mocha`, `Whip` decorators, each adding to `cost()`) is the same shape with pricing instead of bytes.

**Real-world use:** Java I/O streams; HTTP client middleware chains (auth, retry, logging, tracing each wrapping the next handler); UI component borders/scrollbars; and directly relevant to the [logging-framework LLD](/courses/system-design-patterns/lld-and-gof-patterns/lld-logging-framework/) — a base `Logger` wrapped by `TimestampDecorator`, `LevelFilterDecorator`, `AsyncDecorator`, each adding one concern while keeping the `Logger` interface.

**When to use:** you have many *optional, combinable* behaviors and subclassing would produce a combinatorial explosion (`BufferedGzipEncryptedFileStream`...). Decorators let callers assemble exactly the stack they need. **When it's overkill:** a single fixed behavior addition (just subclass or add a method) or when call *order* is subtle enough that a decorator chain becomes hard to reason about.

> **Pitfall:** Decorator order is behavior. `compress(encrypt(data))` and `encrypt(compress(data))` produce different bytes and wildly different compression ratios (encrypted data doesn't compress). Also, wrapping breaks object identity: a decorated object is not `equals()` to the inner one, and `instanceof SpecificType` fails through the wrapper. Call these out — they're the standard follow-ups.

### Facade

**Intent:** Provide a single, unified, higher-level interface to a set of interfaces in a subsystem, making the subsystem easier to use. The facade doesn't add behavior or hide capability permanently — it offers a convenient default entry point.

```mermaid
classDiagram
    class VideoConverterFacade {
        +convert(file, format) File
    }
    class Codec
    class BitrateReader
    class AudioMixer
    class Muxer
    VideoConverterFacade ..> Codec
    VideoConverterFacade ..> BitrateReader
    VideoConverterFacade ..> AudioMixer
    VideoConverterFacade ..> Muxer
```

```java
class VideoConverterFacade {
    File convert(File src, String targetFormat) {
        var codec  = CodecFactory.extract(src);
        var buffer = BitrateReader.read(src, codec);
        var result = AudioMixer.fix(Muxer.mux(buffer, targetFormat));
        return result;                      // caller never touches the 4 classes
    }
}
```

**Real-world use:** an SDK's top-level "client" object (`AmazonS3Client` fronting dozens of request/response classes), a checkout service coordinating inventory + payment + shipping + notification subsystems, `javax.faces` and JDBC's higher-level helpers.

**When to use:** a subsystem has many moving parts most callers combine the same way, and you want to reduce coupling between clients and internals. **When it's overkill:** the subsystem is already simple, or the facade grows into a **god class** that owns logic and state rather than delegating — that's the anti-pattern. A true facade *owns nothing*; it orchestrates and delegates, and the subsystem classes remain directly usable for advanced callers.

## Variations & Alternatives

- **Adapter vs. Facade vs. Proxy — the confusion matrix.** All three wrap. Adapter *changes* an interface (target interface differs from adaptee's). Facade *simplifies* many interfaces into one new convenience interface. [Proxy](/courses/system-design-patterns/lld-and-gof-patterns/structural-patterns-ii/) keeps the *same* interface but *controls access* (lazy load, auth, remoting). Intent, not structure, tells them apart.
- **Decorator vs. inheritance vs. mixins.** Inheritance fixes behavior at compile time and explodes combinatorially; decorators compose at runtime. Languages with mixins/traits offer a middle ground.
- **Functional middleware as modern Decorator.** In JS/Go/Kotlin, middleware is often `handler -> handler` function composition — the same wrapping-chain semantics as Decorator without the class boilerplate (Express middleware, Go `http.Handler` wrappers).
- **Adapter vs. Bridge.** Adapter is *retrofit* — make two existing, incompatible things work together after the fact. Bridge is *designed up front* to let an abstraction and its implementation vary independently. (Covered in the [next chapter](/courses/system-design-patterns/lld-and-gof-patterns/structural-patterns-ii/).)

## Where It Shows Up in Interviews

| Pattern | Classic prompt |
|---|---|
| Adapter | Multi-provider payment or notification integration (`Stripe`/`Razorpay` behind one `PaymentProcessor`); wrapping a legacy API |
| Decorator | Coffee/pizza pricing (Starbuzz); pluggable logging in the [logging framework](/courses/system-design-patterns/lld-and-gof-patterns/lld-logging-framework/); HTTP middleware; Java I/O code-reading rounds |
| Facade | "Design a clean public API over this messy subsystem"; a checkout/order-placement orchestrator |

Decorator dominates because it demonstrates OCP in action — you extend behavior without touching existing classes, the exact thing [SOLID](/courses/system-design-patterns/lld-and-gof-patterns/solid-principles-in-practice/) rounds probe.

## Trade-offs & Failure Modes

| Pattern | Primary benefit | Main risk |
|---|---|---|
| Adapter | Integrate incompatible/legacy code without touching it | Extra indirection; leaky translation if models don't map cleanly |
| Decorator | Combine optional behaviors at runtime; OCP-friendly | Many tiny objects; **order-sensitive**; identity/`equals`/`instanceof` break through wrappers; hard-to-read stacks |
| Facade | Decouples clients from subsystem internals | Drifts into a **god class**; can hide capabilities advanced callers need |

## Interview Follow-up Questions

**Q: Adapter vs. Decorator — they look identical, what's the difference?**
Intent. Adapter *changes* the interface so an incompatible class fits the client's expected type — it does not add behavior. Decorator *keeps* the same interface and *adds* behavior, and is designed to stack. If wrappers of it can nest and still be interchangeable with the base, it's a Decorator.

**Q: Why is Decorator order significant? Give an example.**
Each decorator transforms the data/call, so composition is non-commutative. `Buffer(Gzip(file))` decompresses then buffers; swapping changes semantics. `Encrypt` before `Compress` yields near-incompressible output — a real performance bug. Order is part of the contract.

**Q: How does Decorator break object identity, and why does it matter?**
A decorated object is a *different* object from the one it wraps, so `wrapped.equals(inner)` is false and `inner instanceof SomeDecoratorType` won't find it. Code that downcasts or compares identity through a wrapper chain breaks — a reason to expose an `unwrap()`/`getDelegate()` when needed.

**Q: When would you subclass instead of decorate?**
When the added behavior is single, fixed, and not meant to combine with others — one subclass is simpler than the Decorator machinery. Decorate when behaviors are optional and combinable and subclassing would explode into `A`, `B`, `AB`, `AC`, `ABC`... classes.

**Q: How do you adapt a blocking API to an async/streaming one (or vice versa)?**
An Adapter can bridge paradigms, not just method names: wrap the blocking call on an executor and expose a `CompletableFuture`/callback, or buffer a stream to satisfy a blocking `read()`. Note the cost — you've added a thread or a buffer, and back-pressure/cancellation semantics may not map cleanly.

**Q: How do you test code that sits behind a Facade?**
Test the subsystem classes directly with their own unit tests; test the facade with the subsystem mocked to verify orchestration (correct calls, correct order). Keeping the subsystem classes public (facade owns nothing) is what makes them independently testable.

**Q: When does a Facade become an anti-pattern?**
When it stops delegating and starts owning state and business logic, becoming a god class that everything depends on and that grows without bound. A healthy facade is thin, delegates to still-usable subsystem classes, and doesn't hide capabilities advanced callers legitimately need.

**Q: Give a real example of each pattern from the JDK.**
Adapter: `Arrays.asList()` / `InputStreamReader`. Decorator: `BufferedInputStream`/`GZIPInputStream` around a base stream. Facade: high-level helpers over JDBC, or an SDK client object fronting many request classes.

## Resources

- **Refactoring.Guru — Adapter, Decorator, Facade** (`refactoring.guru/design-patterns/structural-patterns`): best-in-class diagrams and the intent-first framing that separates these three lookalikes.
- **Head First Design Patterns — Decorator chapter (Starbuzz coffee):** the definitive intuition build for the wrapping chain and why inheritance explodes; read this before any Decorator question.
- **Gang of Four, *Design Patterns* — Structural chapter:** canonical intent statements for Adapter, Decorator, and Facade; quote these definitions verbatim.
- **Java source: `java.io` (`FilterInputStream`, `BufferedInputStream`, `GZIPInputStream`):** the reference Decorator hierarchy in production; trace a `new BufferedInputStream(new GZIPInputStream(...))` chain to see it live.
- **SLF4J documentation / source:** a real-world Adapter — one logging API fronting Log4j, Logback, and `java.util.logging` bindings.
- **Baeldung — "The Decorator Pattern in Java" and "Facade Pattern":** concise, code-first references with the ordering and god-class pitfalls called out.
