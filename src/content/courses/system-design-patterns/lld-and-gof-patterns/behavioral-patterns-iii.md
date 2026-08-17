---
title: "Behavioral Patterns III (Iterator, Mediator, Memento, Visitor)"
description: "The long tail of GoF behavioral patterns: traversal abstraction, hub coordination, state snapshots, and double dispatch."
order: 8
status: complete
chapterType: pattern
difficulty: advanced
tags: [gof, behavioral, iterator, mediator, memento, visitor]
companies: [Google, JetBrains, Adobe, Bloomberg, Atlassian]
---

## What & Why

These four are lower-frequency in interviews than Strategy/Observer/State — but two of them (Visitor and Mediator) are exactly the patterns that *separate* strong senior candidates on the right problem. Reach for them and you signal that you've read past the first five patterns everyone memorizes.

- **Iterator** decouples *how you traverse* a collection from *what the collection is*, so client code walks a tree, a list, or a paged API the same way and the structure's internals stay hidden.
- **Mediator** takes an N×N tangle of objects that all reference each other and refactors it into a *star*: every object talks only to a central hub. It converts many-to-many coupling into many-to-one.
- **Memento** captures an object's internal state into a snapshot that can restore it later — *without* exposing or breaking the object's encapsulation. It's the storage half of undo.
- **Visitor** lets you add new *operations* to a class family without editing those classes, using a double-dispatch trick. It's the pattern with the sharpest, most-quotable trade-off in all of GoF: the **expression problem**.

> **Interview tip:** You rarely *lead* with these. You reach for them when a specific pain appears: "these objects all reference each other" → Mediator; "I need to snapshot and restore" → Memento; "I keep adding operations over a fixed type hierarchy" → Visitor; "expose iteration without exposing internals" → Iterator. Naming the pain first is the tell of someone who understands the pattern, not just its name.

## How It Works

### Iterator — traversal decoupled from structure

**Intent:** Provide a way to access the elements of an aggregate sequentially without exposing its underlying representation.

```mermaid
classDiagram
    class Iterable~T~ {
        <<interface>>
        +iterator() Iterator~T~
    }
    class Iterator~T~ {
        <<interface>>
        +hasNext() boolean
        +next() T
    }
    class BstCollection {
        +iterator() Iterator~T~
    }
    class InorderIterator {
        -Deque~Node~ stack
        +hasNext() boolean
        +next() T
    }
    Iterable <|.. BstCollection
    Iterator <|.. InorderIterator
    BstCollection ..> InorderIterator : creates
```

```java
class BstCollection<T> implements Iterable<T> {
    private Node<T> root;
    public Iterator<T> iterator() {          // hides that it's a tree
        return new InorderIterator<>(root);
    }
}

class InorderIterator<T> implements Iterator<T> {
    private final Deque<Node<T>> stack = new ArrayDeque<>();
    InorderIterator(Node<T> root) { pushLeft(root); }
    public boolean hasNext() { return !stack.isEmpty(); }
    public T next() {
        Node<T> n = stack.pop();
        pushLeft(n.right);
        return n.value;                      // caller sees values, never nodes
    }
}
```

**External vs internal iteration.** *External* iteration puts the client in control (`while (it.hasNext()) it.next()`) — flexible, pausable, composable. *Internal* iteration hands the loop to the collection (`collection.forEach(fn)`) — less control, but no chance to misuse the cursor. Language-native forms — Java's `Iterable`/`Iterator` and enhanced-`for`, Python generators (`yield`), C# `IEnumerable`/`yield return` — are Iterator baked into the runtime.

**Iterating composites.** Iterator pairs naturally with the Composite pattern: one iterator can flatten a whole tree (file system, org chart, UI widget hierarchy) into a linear walk, so clients traverse arbitrarily nested structures uniformly.

**Concrete real-world use:** JDK collections (`ArrayList`, `HashMap` iterators), database cursors and JDBC `ResultSet`, paginated API clients that expose "next page" as `hasNext()`, streaming file readers.

**When to use:** you expose a custom collection and want traversal without leaking internals, or you need multiple simultaneous/independent traversals of the same structure. **When overkill:** the collection is already a standard `List`/`Map` — use the built-in iterator, don't hand-roll one. Writing an `Iterator` for a plain `ArrayList` is reinventing the language.

### Mediator — the many-to-many → star refactor

**Intent:** Define an object that encapsulates how a set of objects interact, promoting loose coupling by keeping objects from referring to each other explicitly.

```mermaid
classDiagram
    class ChatRoom {
        <<interface>>
        +send(msg, from)
        +join(User)
    }
    class ChatRoomImpl {
        -List~User~ users
        +send(msg, from)
        +join(User)
    }
    class User {
        -ChatRoom room
        +send(msg)
        +receive(msg, from)
    }
    ChatRoom <|.. ChatRoomImpl
    ChatRoomImpl o--> User
    User --> ChatRoom : talks only to hub
```

```java
class ChatRoomImpl implements ChatRoom {     // the mediator
    private final List<User> users = new ArrayList<>();
    public void join(User u) { users.add(u); }
    public void send(String msg, User from) {
        for (User u : users)
            if (u != from) u.receive(msg, from);   // hub routes; users don't know each other
    }
}

class User {
    private final ChatRoom room;              // knows the hub, not other users
    void send(String msg)               { room.send(msg, this); }
    void receive(String msg, User from) { display(from, msg); }
}
```

**The refactor.** Without a mediator, *n* colleagues that all talk to each other form up to *n(n−1)* references — a combinatorial tangle where every new participant touches every existing one. Route all interaction through a hub and the topology becomes a star: *n* references, and a new colleague only needs to know the hub. Coordination logic that was smeared across colleagues now lives in one auditable place.

**Concrete real-world use:** [chat rooms](/courses/system-design-patterns/lld-and-gof-patterns/lld-chat-application/) (users never hold references to each other — the room routes), air-traffic control (planes talk to the tower, not to each other), UI dialog coordination (a form controller enabling/disabling fields based on others), and workflow orchestrators.

**When to use:** several components have grown a web of mutual references and the interaction logic is worth centralizing. **When overkill:** two or three loosely-coupled objects — a mediator adds a middleman for no benefit. And beware the opposite failure: the mediator swelling into a god object (below).

### Memento — snapshots without breaking encapsulation

**Intent:** Capture and externalize an object's internal state so it can be restored later, without violating encapsulation.

```mermaid
classDiagram
    class Editor {
        -String content
        +save() Memento
        +restore(Memento)
    }
    class Memento {
        -String state
        +getState() String
    }
    class History {
        -Deque~Memento~ stack
        +push(Memento)
        +pop() Memento
    }
    Editor ..> Memento : creates
    History o--> Memento : caretaker holds
```

Three roles: the **originator** (owns the state and knows how to snapshot/restore it), the **memento** (an opaque snapshot — only the originator can read its guts), and the **caretaker** (holds mementos, e.g. an undo stack, but never inspects them).

```java
class Editor {                               // originator
    private String content;
    Memento save()            { return new Memento(content); }
    void restore(Memento m)   { this.content = m.state(); }
}

record Memento(String state) {}              // opaque to everyone but Editor

class History {                              // caretaker
    private final Deque<Memento> stack = new ArrayDeque<>();
    void backup(Editor e) { stack.push(e.save()); }
    void undo(Editor e)   { if (!stack.isEmpty()) e.restore(stack.pop()); }
}
```

The encapsulation guarantee matters: the caretaker can store and hand back mementos but *cannot* read or tamper with the state, so undo doesn't force the originator to expose its internals publicly.

**Concrete real-world use:** editor/IDE undo (pairs with **Command** — Command captures the *action*, Memento captures the *state to restore*), database savepoints and transaction rollback, game save points, and form draft/restore.

**When to use:** you need checkpoints and rollback and want to keep the originator's fields private. **When overkill:** state is trivial or already public, or a Command's inverse operation can undo without a snapshot — reversible commands are cheaper than snapshots when they exist.

### Visitor — double dispatch and the expression problem

**Intent:** Represent an operation to be performed on the elements of an object structure. Visitor lets you define a new operation without changing the classes of the elements on which it operates.

```mermaid
classDiagram
    class Expr {
        <<interface>>
        +accept(Visitor) R
    }
    class NumberExpr {
        +accept(Visitor) R
    }
    class AddExpr {
        +accept(Visitor) R
    }
    class Visitor~R~ {
        <<interface>>
        +visitNumber(NumberExpr) R
        +visitAdd(AddExpr) R
    }
    class EvalVisitor
    class PrintVisitor
    Expr <|.. NumberExpr
    Expr <|.. AddExpr
    Visitor <|.. EvalVisitor
    Visitor <|.. PrintVisitor
    NumberExpr ..> Visitor : accept calls visitNumber
```

**The double-dispatch trick.** A single virtual call dispatches on *one* type (the receiver). Visitor achieves dispatch on *two* — the element type *and* the operation type — by bouncing the call twice: the client calls `element.accept(visitor)`, the element (knowing its own concrete type) calls back `visitor.visitConcreteType(this)`. The first call resolves the element type; the second resolves the operation. That's how you get the right (element, operation) pair without `instanceof` chains.

```java
interface Expr { <R> R accept(Visitor<R> v); }

class AddExpr implements Expr {
    final Expr left, right;
    public <R> R accept(Visitor<R> v) { return v.visitAdd(this); }  // dispatch #2
}

interface Visitor<R> {
    R visitNumber(NumberExpr e);
    R visitAdd(AddExpr e);
}

class EvalVisitor implements Visitor<Integer> {          // one new operation = one new class
    public Integer visitNumber(NumberExpr e) { return e.value; }
    public Integer visitAdd(AddExpr e) {
        return e.left.accept(this) + e.right.accept(this);
    }
}
```

**The expression-problem trade-off.** Visitor makes one dimension cheap and the other expensive:

- **Adding an operation is easy** — write one new visitor class (`EvalVisitor`, `PrintVisitor`, `TypeCheckVisitor`), touch nothing else.
- **Adding an element type is hard** — a new `Expr` subclass forces a new `visitXxx` method on *every* existing visitor. That's the expression problem in the flesh.

So Visitor is the right call when the *type hierarchy is stable* but *operations keep multiplying* — the exact situation of a compiler AST (evaluate, pretty-print, type-check, optimize, generate code all over a fixed node set). It's the wrong call when new element types arrive often.

**Concrete real-world use:** compiler/interpreter AST passes (the canonical use), document object models applying export/render/validate operations, and static-analysis tools walking a syntax tree.

**When to use:** a stable set of element types with a growing set of operations you want to keep out of the element classes. **When overkill:** the type set changes frequently, or the language has *pattern matching over sealed types* (below), which does the same job with less ceremony.

## Variations & Alternatives

- **Visitor vs pattern matching.** Modern languages (Java sealed classes + switch patterns, Kotlin sealed classes, Rust/Scala enums with `match`) let the compiler check exhaustiveness over a closed type hierarchy — giving you Visitor's "add an operation easily" benefit *and* compile-time completeness, without the `accept`/double-dispatch boilerplate. On a sealed hierarchy, pattern matching makes classic Visitor largely obsolete; mention this to show you know when *not* to use the pattern.
- **Mediator vs Observer / event bus.** Mediator centralizes *bidirectional coordination* (the hub knows the participants and orchestrates them); an event bus / [pub-sub](/courses/system-design-patterns/messaging-and-eda/publish-subscribe/) is *anonymous, one-directional broadcast* (publishers don't know subscribers). Use Mediator when interaction has logic and identity; use an event bus when it's fire-and-forget fan-out. See [Behavioral Patterns I](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-i/) for the Observer end of this spectrum.
- **Memento vs event-sourced undo.** Memento stores *snapshots* (restore = load a snapshot — fast to restore, heavy to store). [Event sourcing](/courses/system-design-patterns/messaging-and-eda/event-sourcing/) stores the *stream of changes* (restore = replay events — light to store, slower to restore, and it gives you a full audit log). Large states favor event/command logs with periodic snapshots to bound replay cost.
- **Iterator vs Streams / generators.** Java Streams and lazy sequences layer mapping, filtering, and short-circuiting on top of the raw Iterator contract — Iterator generalized into a pipeline.

## Where It Shows Up in Interviews

- **[Chat application](/courses/system-design-patterns/lld-and-gof-patterns/lld-chat-application/)** — the chat *room* as Mediator is the intended design; the follow-up "how do users avoid holding references to each other?" is the Mediator probe.
- **Text-editor undo** — **Memento + Command** together: Command for the action stream, Memento for the restorable state.
- **Compiler / expression-tree / calculator LLD** — Visitor for the AST passes, and the interviewer will almost always push the expression-problem trade-off.
- **"Iterate this custom structure without exposing its internals"** — a direct Iterator question, often over a tree or a custom paged source.

## Trade-offs & Failure Modes

| Pattern | Buys you | Costs you | Signature failure mode |
|---|---|---|---|
| Iterator | Uniform traversal, hidden internals, multiple concurrent walks | An iterator class per structure; state to maintain | `ConcurrentModificationException` — structure mutated mid-iteration |
| Mediator | N×N → star; coordination in one place | A central component that can grow | Mediator becomes a god object that knows too much |
| Memento | Undo/rollback with encapsulation intact | Memory for every snapshot | Unbounded memory for large/frequent snapshots |
| Visitor | Add operations without touching elements; double dispatch | `accept` boilerplate; rigid to new element types | New element type breaks every visitor (expression problem) |

- **Fail-fast iterators.** JDK collection iterators throw `ConcurrentModificationException` if the collection is structurally modified during iteration (detected via a `modCount`). It's a best-effort *bug detector*, not a concurrency guarantee. Alternatives: iterate a copy, use `CopyOnWriteArrayList` / concurrent collections (weakly-consistent iterators), or remove via the iterator's own `remove()`.
- **God-object Mediator.** The failure mode of Mediator is centralizing *too much* — the hub accretes every rule until it's an unmaintainable god class. Keep it to *coordination*; push domain logic back into the colleagues. If the mediator is huge, you've moved the tangle rather than removed it.
- **Memento memory growth.** Snapshotting a large object on every keystroke will blow up memory. Bound history (last N), store *diffs* rather than full snapshots, or snapshot periodically and replay commands in between (the event-sourcing hybrid).

> **Pitfall:** A common Visitor mistake in interviews is implementing "double dispatch" with an `instanceof` ladder inside a single visitor method. That defeats the entire point — you're back to type-switching, and adding a type means editing that ladder. Real double dispatch relies on `accept` calling back the type-specific `visitXxx`; the *language's* virtual dispatch does the type resolution, not your `if`s.

> **Deep dive:** Bounding undo history is a favorite follow-up. Naive per-action full snapshots are O(state size × actions) memory. Production undo systems combine techniques: cap the stack depth, coalesce rapid small edits into one undo unit (typing a word = one undo, not eight keystrokes), store deltas instead of snapshots, and checkpoint every K actions so you snapshot occasionally and replay commands to reach any point in between. This is precisely the snapshot-vs-log trade-off that reappears at scale in event sourcing.

## Interview Follow-up Questions

1. **Visitor or `instanceof` checks — what's the real difference?** `instanceof` ladders centralize type logic in a way the compiler can't check for completeness and that you must edit for every new operation *and* type. Visitor uses double dispatch so the language resolves the element type; adding an operation is a new class with no edits elsewhere. The trade is that Visitor makes adding *element types* expensive.

2. **Explain double dispatch concretely.** `element.accept(visitor)` resolves the element's concrete type (dispatch 1); inside `accept`, `visitor.visitConcreteType(this)` resolves the operation (dispatch 2). Two virtual calls select the (type, operation) pair that a single virtual call can't.

3. **When does modern pattern matching make Visitor obsolete?** When the hierarchy is *sealed*, `switch`/`match` over subtypes gives compile-time exhaustiveness plus easy operation-adding without `accept` boilerplate. Visitor still earns its place across module boundaries or in languages without sealed types + exhaustive matching.

4. **How do you bound Memento memory for large or frequent snapshots?** Cap history depth, store deltas instead of full snapshots, coalesce rapid edits into single undo units, and checkpoint periodically while replaying commands in between — the snapshot-vs-log trade-off.

5. **Memento or Command for undo?** Often both: Command records the *action* (and can undo via an inverse when one exists); Memento records the *state* to restore when no clean inverse exists (e.g. a formatting change that touched many fields). Use Memento when computing an inverse is harder than snapshotting.

6. **When does direct references between objects justify a Mediator?** When mutual references have grown into an N×N web and the interaction carries real coordination logic. Below a handful of loosely-coupled objects, a mediator is over-engineering; keep an eye on it not ballooning into a god object.

7. **How do fail-fast iterators behave under concurrent modification?** JDK iterators throw `ConcurrentModificationException` via a `modCount` check — a best-effort bug detector, not a thread-safety guarantee. For concurrent traversal use weakly-consistent iterators (`CopyOnWriteArrayList`, `ConcurrentHashMap`) or iterate a snapshot copy.

8. **Mediator vs event bus — which for a chat system, and why?** A room *Mediator* if the hub owns routing/membership/moderation logic and needs to know participants; an *event bus / pub-sub* if delivery is anonymous fan-out with no per-message coordination. Cross-process, durable, or replayable delivery pushes you to a broker regardless.

## Resources

- **Gang of Four, *Design Patterns* — Iterator, Mediator, Memento, Visitor.** The source for double dispatch and the originator/caretaker roles; the Visitor "consequences" section states the expression-problem trade-off precisely.
- **Robert Nystrom, *Crafting Interpreters* — "Representing Code" (the Visitor chapter, free online).** The best modern treatment of Visitor for ASTs, and honest about when pattern matching beats it.
- **Philip Wadler — "The Expression Problem" (the original note).** Short and foundational; frames the exact add-operations-vs-add-types tension Visitor embodies.
- **refactoring.guru — Iterator / Mediator / Memento / Visitor.** Clean diagrams and runnable examples; the fastest visual refresher for all four.
- **Java documentation — `Iterator`, `Iterable`, and `ConcurrentModificationException` / fail-fast semantics.** Authoritative on external iteration and the fail-fast contract interviewers probe.
- **Java sealed classes & pattern matching for `switch` (JEP 441) documentation.** Shows the modern alternative to Visitor with compiler-checked exhaustiveness — essential for the "when *not* to use Visitor" answer.
