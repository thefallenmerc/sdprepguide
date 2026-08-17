---
title: "Behavioral Patterns I (Strategy, Observer, Command)"
description: "The three workhorse behavioral patterns: swappable algorithms, event notification, and requests as first-class objects."
order: 6
status: complete
chapterType: pattern
difficulty: intermediate
tags: [gof, behavioral, strategy, observer, command]
companies: [Amazon, Uber, Swiggy, PayPal, Stripe]
---

## What & Why

Behavioral patterns are about *responsibility and communication* — who does what, and how objects talk without hard-wiring themselves to each other. Strategy, Observer, and Command are the three you will reach for most; together they appear in a large majority of LLD solutions, and interviewers use them as a proxy for "does this candidate write extensible code or `switch` statements?"

Each one kills a specific smell:

- **Strategy** kills *switch-on-type*. When behavior varies along one axis (how to price, how to route, how to pay), you extract that axis into an interface and inject an implementation. This is the most direct expression of the Open/Closed Principle — you add behavior by adding a class, not by editing a ladder of `if`s.
- **Observer** kills *polling and tight coupling*. When one object's change must fan out to many others, the subject holds a subscriber list and notifies on change instead of everyone repeatedly asking "did it change yet?". This is the in-process ancestor of pub/sub.
- **Command** kills *inline, un-capturable verbs*. When a request must be queued, logged, retried, scheduled, or undone, you wrap "what to do" into an object with an `execute()` (and often `undo()`), decoupling the invoker from the receiver.

> **Interview tip:** Name the varying axis out loud before you reach for a pattern. "Payment method varies, everything else is stable" → Strategy. "One write, many reactions" → Observer. "I need undo and a queue" → Command. The pattern falls out of the axis, not the other way around.

See [SOLID principles in practice](/courses/system-design-patterns/lld-and-gof-patterns/solid-principles-in-practice/) for the OCP and DIP framing these three lean on.

## How It Works

### Strategy — the OCP workhorse

**Intent:** Define a family of interchangeable algorithms, encapsulate each one, and make them swappable at runtime so the client's behavior can change without the client changing.

```mermaid
classDiagram
    class PaymentContext {
        -PaymentStrategy strategy
        +setStrategy(PaymentStrategy)
        +checkout(Order)
    }
    class PaymentStrategy {
        <<interface>>
        +pay(amount) Receipt
    }
    class CardStrategy {
        +pay(amount) Receipt
    }
    class UpiStrategy {
        +pay(amount) Receipt
    }
    class WalletStrategy {
        +pay(amount) Receipt
    }
    PaymentContext o--> PaymentStrategy
    PaymentStrategy <|.. CardStrategy
    PaymentStrategy <|.. UpiStrategy
    PaymentStrategy <|.. WalletStrategy
```

```java
interface PricingStrategy {
    Money price(Cart cart);
}

class SurgePricing implements PricingStrategy {
    public Money price(Cart cart) {
        return cart.base().multiply(surgeMultiplier(cart.region()));
    }
}

class FlatPricing implements PricingStrategy {
    public Money price(Cart cart) { return cart.base(); }
}

// Context knows nothing about which algorithm it holds.
class Checkout {
    private final PricingStrategy pricing;
    Checkout(PricingStrategy pricing) { this.pricing = pricing; }
    Money total(Cart cart) { return pricing.price(cart).add(tax(cart)); }
}
```

**Concrete real-world use:** ride-hailing fare computation (surge vs flat vs subscription), Splitwise split algorithms (equal / exact / percentage), payment method selection at checkout, compression codec selection.

**When to use:** the behavior varies along one clear axis, variants are selected at runtime, and you expect the set to grow. **When overkill:** there are exactly two variants that will never grow — a boolean and an `if` is honest and cheaper. Strategy earns its keep when the *third* variant shows up.

### Observer — event notification and the pub/sub ancestor

**Intent:** Define a one-to-many dependency so that when the subject changes state, all registered observers are notified automatically.

```mermaid
classDiagram
    class Subject {
        -List~Observer~ observers
        +subscribe(Observer)
        +unsubscribe(Observer)
        +notifyAll()
    }
    class Observer {
        <<interface>>
        +update(Event)
    }
    class ScoreBoard {
        +update(Event)
    }
    class PushNotifier {
        +update(Event)
    }
    Subject o--> Observer
    Observer <|.. ScoreBoard
    Observer <|.. PushNotifier
```

```java
interface Observer { void update(MatchEvent e); }

class Match {                             // Subject
    private final List<Observer> subs = new CopyOnWriteArrayList<>();
    public void subscribe(Observer o)   { subs.add(o); }
    public void unsubscribe(Observer o) { subs.remove(o); }

    void onGoal(Team t) {
        MatchEvent e = MatchEvent.goal(t);
        for (Observer o : subs) {
            try { o.update(e); }
            catch (RuntimeException ex) { log.warn("observer failed", ex); }
        }
    }
}
```

**Push vs pull:** in *push*, the subject hands the observer the changed data (`update(event)`); in *pull*, it hands a reference and the observer queries what it needs (`update(subject)`). Push is leaner but couples the observer to a payload shape; pull is flexible but chattier.

**Observer → pub/sub:** Observer is pub/sub *without a broker*. The subject holds direct references to subscribers, dispatch is in-process and usually synchronous, and delivery is best-effort within one JVM. Promote it to a message broker (Kafka, SNS/SQS, Redis pub/sub) when you need cross-process fan-out, durability, replay, or back-pressure — the [publish-subscribe](/courses/system-design-patterns/messaging-and-eda/publish-subscribe/) chapter picks up exactly where in-process Observer stops.

**Concrete real-world use:** live scoreboards pushing to clients, UI data-binding, cache invalidation listeners, a domain object notifying an audit logger and an email service on state change.

**When to use:** one state change must trigger several independent reactions, and the subject shouldn't know who reacts. **When overkill:** a single, always-present dependency — just call it directly. Observer's cost is indirection; pay it only for genuine fan-out.

### Command — requests as objects

**Intent:** Encapsulate a request as an object, so you can parameterize clients with different requests, queue or log them, and support undo.

```mermaid
classDiagram
    class Command {
        <<interface>>
        +execute()
        +undo()
    }
    class Invoker {
        -Deque~Command~ history
        +run(Command)
        +undoLast()
    }
    class AddTextCommand {
        -Document doc
        -String text
        +execute()
        +undo()
    }
    Invoker o--> Command
    Command <|.. AddTextCommand
```

```java
interface Command { void execute(); void undo(); }

class TransferCommand implements Command {
    private final Account from, to; private final Money amount;
    TransferCommand(Account from, Account to, Money amount) { ... }
    public void execute() { from.debit(amount); to.credit(amount); }
    public void undo()    { to.debit(amount);  from.credit(amount); }
}

class CommandBus {                       // Invoker
    private final Deque<Command> history = new ArrayDeque<>();
    void submit(Command c) { c.execute(); history.push(c); }
    void undo()            { if (!history.isEmpty()) history.pop().undo(); }
}
```

**Concrete real-world use:** text-editor / IDE undo-redo stacks, remote controls and macro keys, job queues where each queued item is a serialized command, transactional outbox rows, and `@Transactional` retry wrappers. Multiple commands compose into a *macro command* (a composite) for "do all of these as one".

**When to use:** you need to queue, schedule, log, retry, or undo operations, or decouple the thing that triggers an action from the thing that performs it. **When overkill:** a straight method call you will never queue or reverse — wrapping it in a Command class is pure ceremony.

## Variations & Alternatives

- **Strategy via lambdas / higher-order functions.** In languages with first-class functions, a single-method Strategy interface collapses to a function value: `Function<Cart, Money> pricing`. This is the same pattern with less boilerplate; keep the named interface when the strategy carries state or multiple methods.
- **Strategy vs polymorphism.** If the varying behavior naturally belongs *to the type itself* (a `Circle` knows its own `area()`), that's plain polymorphism, not Strategy. Strategy is for behavior injected *into* an object from outside.
- **Observer vs reactive streams.** RxJava / Reactor / `Flow` generalize Observer with back-pressure, composition operators, and completion/error signals. They are Observer grown up for streams of events.
- **Observer vs broker-based pub/sub.** Cross the process boundary and you want Kafka/SNS, not in-JVM listeners — durability and replay are the deciding factors.
- **Command vs plain closures.** A closure captures behavior but not `undo`/`serialize`/`describe`. Use a Command *object* when you need those extra capabilities; a lambda when you only need deferred execution.
- **Command's distributed cousin: event sourcing.** Persisting the stream of commands/events and replaying them to rebuild state is Command scaled to a distributed log — see [event sourcing](/courses/system-design-patterns/messaging-and-eda/event-sourcing/).

## Where It Shows Up in Interviews

- **[Splitwise](/courses/system-design-patterns/lld-and-gof-patterns/lld-splitwise/)** — the split algorithm (equal / exact / percentage / shares) is the canonical Strategy question; "add a new split type without touching existing code" is a direct OCP probe.
- **[Chess](/courses/system-design-patterns/lld-and-gof-patterns/lld-chess/)** — per-piece move generation is often modeled as a movement Strategy, and a move-with-undo is a Command.
- **[Live scoreboard](/courses/system-design-patterns/lld-and-gof-patterns/lld-live-scoreboard/)** and **[chat application](/courses/system-design-patterns/lld-and-gof-patterns/lld-chat-application/)** — pushing updates to many subscribers is textbook Observer (and the bridge to pub/sub).
- **Text editor / remote control / job scheduler** — undo-redo and queued actions are Command.
- The classic push: *"add a new pricing rule without modifying the checkout class."* If you extend an `enum` and edit a `switch`, you've failed OCP; if you add a `PricingStrategy` class, you've passed.

## Trade-offs & Failure Modes

| Pattern | Buys you | Costs you | Signature failure mode |
|---|---|---|---|
| Strategy | Runtime-swappable behavior, OCP compliance, testable in isolation | A class/interface per variant; someone must choose the strategy | Strategy explosion for trivial variation; selection logic sprawling across the codebase |
| Observer | Decoupled fan-out, dynamic subscribe/unsubscribe | Indirection; non-obvious control flow | Notification storms, listener ordering assumptions, memory leaks from never-unsubscribed observers |
| Command | Undo/redo, queueing, logging, retry | Boilerplate objects; state capture for `undo` is fiddly | Commands that can't truly undo (side effects already flushed); unbounded history |

- **Observer memory leaks** are the most common real bug: a long-lived subject holding references to short-lived observers (classic "lapsed listener"). Use weak references or a disciplined `unsubscribe` in teardown.
- **Observer error isolation:** if one observer throws, do the others still run? Wrap each `update` in a try/catch, or dispatch async — otherwise a single bad listener silently starves the rest.
- **Command undo correctness:** `undo` must restore *exactly* the prior state. If `execute` already emailed the customer or debited a real account, "undo" is a compensating action, not a rewind — say so explicitly.

> **Pitfall:** Synchronous Observer dispatch runs every listener on the caller's thread. A slow email-sending observer will block the goal-scoring transaction. If reactions can be slow or must not block, hand off to an executor or a queue — but then you inherit ordering and delivery-guarantee questions.

> **Deep dive:** Ordering under async Observer is subtle. If observer A must see event 1 before event 2, a thread-pool dispatch can reorder them. Solutions: a single-threaded dispatcher per subject, per-key sequencing, or sequence numbers the observer sorts on. Interviewers love pushing here because it's where in-process Observer and distributed pub/sub converge.

## Interview Follow-up Questions

1. **Where does the logic that *selects* a Strategy live?** Ideally in a factory or a small registry keyed by input (payment type, region), not scattered as `if`s at every call site. The context receives an already-chosen strategy; choosing is a separate responsibility.

2. **One Observer throws in the middle of `notifyAll` — what happens to the rest?** With a naive loop, they're skipped. Isolate each callback in try/catch and log/metric the failure, or dispatch asynchronously so one listener can't take down the fan-out. State this policy explicitly; it's a correctness decision, not an implementation detail.

3. **How do you prevent Observer memory leaks?** Enforce `unsubscribe` in lifecycle teardown, hold observers via weak references, or use a subscription handle (`Disposable`) the caller must close — the pattern RxJava and modern UIs adopt.

4. **Push vs pull payloads — which and why?** Push when the event is small and stable; pull when observers need different slices of a large subject and you want to avoid over-fetching. Pull trades chattiness for flexibility.

5. **Implement undo for a Command that has already produced external side effects.** You can't rewind a sent email or a settled payment; `undo` becomes a *compensating command* (send an apology, issue a refund). Distinguish reversible in-memory state from externally committed effects.

6. **How do you bound Command history for undo?** Cap the deque (e.g. last 100), or snapshot state periodically and store only deltas since the snapshot — the Memento trade-off covered in [Behavioral Patterns III](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-iii/).

7. **When does in-process Observer need to become a message broker?** When fan-out crosses process boundaries, or you need durability, replay, back-pressure, or consumer groups. That's the jump to [publish-subscribe](/courses/system-design-patterns/messaging-and-eda/publish-subscribe/).

8. **Strategy or Command — a pluggable action that also needs to be queued?** Command. Strategy answers "how do I compute this now?"; Command answers "here is an action I can store and run later." If you need to enqueue it, it's a Command.

## Resources

- **Gang of Four, *Design Patterns* — Behavioral chapters (Strategy, Observer, Command).** The primary source; the intent and "consequences" sections are still the sharpest available.
- **Head First Design Patterns — Strategy (the Duck/`SimUDuck` example) and Observer (the Weather Station).** The best intuition-builders for why these patterns exist before you see the UML.
- **refactoring.guru — Strategy, Observer, Command.** Clean diagrams and side-by-side "before/after" code; ideal for a fast pre-interview refresher.
- **Game Programming Patterns — "Command" chapter (Robert Nystrom, free online).** The clearest treatment of Command for undo/redo and input handling, with real game-loop motivation.
- **RxJava / Project Reactor documentation — Observable/Flux.** Shows how Observer generalizes into back-pressured reactive streams; read it to understand where the plain pattern stops.
- **Martin Fowler — "GUI Architectures" and the Observer discussion.** Grounds Observer in real UI data-binding and the lapsed-listener leak.
