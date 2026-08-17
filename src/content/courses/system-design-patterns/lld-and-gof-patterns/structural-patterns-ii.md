---
title: "Structural Patterns II (Proxy, Composite, Bridge, Flyweight)"
description: "Access stand-ins, uniform tree structures, dimension splitting, and shared intrinsic state for memory."
order: 5
status: complete
chapterType: pattern
difficulty: intermediate
tags: [gof, structural, proxy, composite, bridge, flyweight]
companies: [Google, Adobe, Atlassian, Intuit, Uber]
---

## What & Why

The second half of the structural patterns tackles four independent problems:

- **Proxy** — you want to *control access* to an object: defer its creation, guard it, or reach it remotely — without the client noticing.
- **Composite** — you want to treat *individual objects and groups of objects uniformly* so a tree behaves like a single node.
- **Bridge** — you have *two independent dimensions of variation* and refuse to let their product become an N×M class explosion.
- **Flyweight** — you have *a huge number of similar objects* and need to slash memory by sharing the parts they have in common.

Where the [first structural chapter](/courses/system-design-patterns/lld-and-gof-patterns/structural-patterns-i/) was about adapting and wrapping single objects, these four are about *access control, hierarchy, decoupling, and scale*.

> **Interview tip:** Proxy and Decorator share a structure (both wrap and forward). The tell is intent: Decorator *adds behavior*, Proxy *controls access* (may add nothing to the result, only gate/defer/relay it). Say which one and why.

## How It Works

### Proxy

**Intent:** Provide a surrogate or placeholder for another object to control access to it. The proxy implements the same interface as the real subject, so clients can't tell they're talking to a stand-in.

```mermaid
classDiagram
    class Image {
        <<interface>>
        +display()
    }
    class RealImage {
        -loadFromDisk()
        +display()
    }
    class ImageProxy {
        -RealImage real
        -String path
        +display()
    }
    Image <|.. RealImage
    Image <|.. ImageProxy
    ImageProxy o-- RealImage : lazily creates
```

The four flavours interviewers expect you to enumerate:

- **Virtual proxy (lazy loading):** defers creating an expensive object until first use. `ImageProxy` loads the bitmap from disk only on the first `display()`. The lived example is an **ORM lazy-loading proxy** — Hibernate hands you a proxy for a related entity and hits the DB only when you touch a field.
- **Protection proxy (authorization):** checks permissions before forwarding. `if (!user.canRead()) throw; return real.get();`
- **Remote proxy (RPC stub):** a local stand-in for an object living in another process/machine; it marshals the call over the network. gRPC/RMI stubs are remote proxies.
- **Caching proxy:** returns a memoized result on repeat calls; a rate-limiting or smart-reference proxy is the same idea guarding a resource.

```java
class ImageProxy implements Image {
    private final String path;
    private RealImage real;                 // created lazily
    public void display() {
        if (real == null) real = new RealImage(path);  // virtual proxy
        real.display();
    }
}
```

**When to use:** you need lazy initialization, access control, remoting, or caching *transparently* behind an existing interface. **When it's overkill:** the guarding/deferral logic is trivial and local — an `if` at the call site or a simple lazy field may be clearer than a whole proxy class.

> **Deep dive:** The industrial form of Proxy is the **dynamic proxy** — Java's `java.lang.reflect.Proxy` and CGLIB generate proxy classes at runtime. This is how Spring AOP implements `@Transactional`, `@Cacheable`, and security: your bean is wrapped in a generated proxy that runs cross-cutting logic before/after delegating. Naming this connects the GoF pattern to a framework the interviewer uses daily.

### Composite

**Intent:** Compose objects into tree structures to represent part-whole hierarchies, letting clients treat individual objects (leaves) and compositions (nodes) uniformly through a single component interface.

```mermaid
classDiagram
    class FileSystemNode {
        <<interface>>
        +size() long
        +print(indent)
    }
    class File {
        +size() long
    }
    class Directory {
        -List~FileSystemNode~ children
        +add(node)
        +size() long
    }
    FileSystemNode <|.. File
    FileSystemNode <|.. Directory
    Directory o-- FileSystemNode : contains
```

A `Directory.size()` recurses over children; a `File.size()` returns its own bytes. The client calls `size()` on *any* node without knowing which it holds:

```java
long size() {                    // Directory
    return children.stream().mapToLong(FileSystemNode::size).sum();
}
```

**Real-world use:** file systems (files + directories), org charts, UI view hierarchies (a panel contains buttons and other panels), the DOM, arithmetic-expression and menu trees, and nested comments. Any "a thing can contain more of the same thing" structure is Composite.

**When to use:** genuine part-whole tree where clients should apply operations uniformly regardless of node type. **When it's overkill:** a flat, one-level collection — a `List` is enough; you don't need the recursive component interface.

> **Pitfall:** Not every operation makes sense on a leaf. `add(child)` / `remove(child)` belong on the composite but not the file. GoF's "transparent" variant puts them on the shared interface (uniform, but leaves throw `UnsupportedOperation`); the "safe" variant keeps them off the leaf (type-safe, but clients must downcast). State the trade-off. Also mention parent-pointer maintenance if you support upward traversal.

### Bridge

**Intent:** Decouple an abstraction from its implementation so the two can vary independently. Bridge is the antidote to a class hierarchy that's trying to vary along *two* axes at once.

The motivating disaster: you have `Shape` × `Renderer`. With inheritance you get `VectorCircle`, `RasterCircle`, `VectorSquare`, `RasterSquare`... an N×M explosion. Bridge splits the two dimensions into separate hierarchies and connects them with a reference (the "bridge"):

```mermaid
classDiagram
    class Shape {
        <<abstract>>
        -Renderer renderer
        +draw()
    }
    class Circle
    class Square
    class Renderer {
        <<interface>>
        +renderShape()
    }
    class VectorRenderer
    class RasterRenderer
    Shape <|-- Circle
    Shape <|-- Square
    Shape o-- Renderer : bridge
    Renderer <|.. VectorRenderer
    Renderer <|.. RasterRenderer
```

Now `Circle` holds *a* `Renderer`; adding a `Triangle` is one class, adding an `SvgRenderer` is one class — N+M classes instead of N×M, and you compose them freely at runtime (`new Circle(new RasterRenderer())`).

**Real-world use:** the classic **JDBC** design — `Connection`/`Statement` (abstraction) bridge to vendor `Driver` implementations (Postgres, MySQL, Oracle); GUI toolkits separating a window abstraction from OS-specific windowing; a `Notification` abstraction (Alert, Reminder) bridged to `MessageSender` implementations (Email, SMS, Push).

**When to use:** two (or more) dimensions vary independently and you can see the N×M explosion coming; you want to swap implementations at runtime. **When it's overkill:** only one dimension varies — that's just Strategy or plain inheritance; Bridge's second hierarchy is dead weight.

> **Interview tip — Bridge vs. Adapter:** Both hold a reference to another object, so they look alike. **Adapter is retrofit:** you make two *existing, incompatible* interfaces work together *after the fact*. **Bridge is up-front design:** you *deliberately* split abstraction from implementation *before* writing them so both can evolve. Adapter reacts to a mismatch; Bridge prevents one.

### Flyweight

**Intent:** Use sharing to support huge numbers of fine-grained objects efficiently by separating **intrinsic state** (shared, immutable — stored in the flyweight) from **extrinsic state** (unique per use — passed in by the client).

The canonical example is a **text editor rendering a document**. A million characters on screen, but only ~100 distinct glyphs. Instead of a million `Character` objects each holding font, bitmap, and metrics, you store one shared `Glyph` per character *value* (intrinsic: the shape, the font outline) and pass the *position* (extrinsic: x, y, current style) at draw time.

```mermaid
classDiagram
    class Glyph {
        -char symbol
        -FontOutline outline
        +draw(x, y, style)
    }
    class GlyphFactory {
        -Map~char,Glyph~ pool
        +get(symbol) Glyph
    }
    class Document {
        -List~char~ chars
    }
    GlyphFactory o-- Glyph : pools/shares
    Document ..> GlyphFactory : requests
```

```java
class GlyphFactory {
    private final Map<Character, Glyph> pool = new HashMap<>();
    Glyph get(char c) {
        return pool.computeIfAbsent(c, Glyph::new);   // one instance per char value
    }
}
```

**Memory math to quote:** 1,000,000 characters × (say) 64 bytes per full object ≈ 64 MB. With Flyweight: 1,000,000 chars × 2 bytes (just the code point) + 100 glyphs × 64 bytes ≈ 2 MB + 6.4 KB. That's the ~30× reduction interviewers want you to *quantify*, not just assert.

**Real-world use:** text-editor glyphs; tree/particle instances in games (one shared mesh+texture, per-instance transform); `Integer.valueOf()` caching -128..127; interned strings; map tiles.

**When to use:** you'll create a very large number of objects, memory is the binding constraint, and most state is shareable/immutable. **When it's overkill:** modest object counts — the complexity of splitting state and managing a pool isn't worth it. Flyweight trades memory for indirection and CPU (you recompute or pass extrinsic state constantly).

> **Pitfall:** Flyweights *must be immutable* in their intrinsic state, because they're shared — mutating one corrupts every user. And the shared pool is global state: if multiple threads populate it, guard it (`ConcurrentHashMap` or synchronized `computeIfAbsent`).

## Variations & Alternatives

- **Proxy vs. Decorator:** same wrapping structure, different intent — control access vs. add behavior. Dynamic proxies / AOP are the industrial-strength Proxy.
- **Flyweight vs. caching/interning:** interning (`String.intern()`, `Integer` cache) is Flyweight specialized to whole immutable values. General Flyweight also externalizes *part* of the state, not just deduplicating whole objects.
- **Bridge vs. Strategy:** structurally identical (object holds a pluggable collaborator). Strategy swaps *one algorithm*; Bridge splits *two whole hierarchies* that each vary. Intent and the number of varying dimensions distinguish them.
- **Composite vs. Decorator:** both are recursive trees of a shared interface, but Composite has *many* children per node (branching tree) while Decorator has exactly *one* wrappee (a chain) and exists to add behavior.

## Where It Shows Up in Interviews

| Pattern | Classic prompt |
|---|---|
| Proxy | Rate-limited or cached API client; lazy DB/ORM loading; access-controlled resource |
| Composite | File-system LLD; org chart; nested menus/comments; UI hierarchy |
| Bridge | "Support N shapes on M render backends / N notifications on M channels without N×M classes"; spotting Bridge in JDBC |
| Flyweight | Text-editor memory question; chess-piece / game-entity sharing; "reduce memory for millions of objects" |

Flyweight appears in the [chess LLD](/courses/system-design-patterns/lld-and-gof-patterns/lld-chess/) (share piece *type* data, keep position extrinsic) and Composite/Proxy ideas surface in the [music player](/courses/system-design-patterns/lld-and-gof-patterns/lld-music-player/) (playlist trees, lazily-loaded tracks). All four reward naming the [SOLID principle](/courses/system-design-patterns/lld-and-gof-patterns/solid-principles-in-practice/) — especially DIP — that they uphold.

## Trade-offs & Failure Modes

| Pattern | Primary benefit | Main risk |
|---|---|---|
| Proxy | Transparent lazy load / access control / remoting | Hidden latency and failure modes behind an innocent-looking call |
| Composite | Uniform treatment of leaves and trees | Leaf-invalid operations; parent-pointer bookkeeping; recursion cost |
| Bridge | Kills N×M explosion; runtime-swappable implementations | Over-engineering when only one dimension varies |
| Flyweight | Massive memory savings at scale | Immutability constraint; extrinsic-state plumbing; pool thread-safety |

## Interview Follow-up Questions

**Q: Proxy vs. Decorator — how do you tell them apart in a code review?**
Structure is the same (wrap + forward). Look at intent: if the wrapper's job is to *gate, defer, or relay* access (auth, lazy load, remoting, caching) it's a Proxy; if it *enriches the result or behavior* while preserving the interface, it's a Decorator. Proxy often controls *whether/when* the real call happens; Decorator controls *what the result becomes*.

**Q: How would you implement lazy loading of a heavy DB object with a Proxy?**
A virtual proxy implementing the entity interface holds just the id; on the first method that needs real data it fetches from the DB, caches the real object, and delegates thereafter. This is exactly how ORMs like Hibernate return lazy proxies for associations — the query fires only when you touch the data.

**Q: In Composite, where do `add`/`remove` live, and what's the trade-off?**
Two choices. Put them on the shared component interface ("transparent") — uniform for clients, but leaves must throw on unsupported ops. Or keep them only on the composite ("safe") — type-safe, but clients must check/downcast before adding children. Name the tension between uniformity and type safety.

**Q: How is JDBC an example of Bridge?**
The abstraction (`Connection`, `Statement`, `ResultSet` — the JDBC API you code against) is decoupled from the implementation (vendor `Driver`s for Postgres/MySQL/Oracle). You can swap the driver without changing your code, and JDBC can add API features while drivers evolve independently — the two hierarchies vary separately, which is Bridge.

**Q: Bridge vs. Adapter — same structure, so what's the real difference?**
Timing and intent. Adapter is retrofit: you reconcile two *already-existing, incompatible* interfaces after the fact. Bridge is designed *before* implementation to keep an abstraction and its implementation independently extensible. Adapter fixes a mismatch; Bridge prevents an N×M explosion.

**Q: Quantify the savings from Flyweight in the text-editor case.**
Say 1M characters. Naive: 1M full objects × ~64 B ≈ 64 MB. Flyweight: 1M code points × 2 B ≈ 2 MB, plus ~100 shared glyphs × 64 B ≈ 6 KB. Roughly a 30× reduction — you turned per-character heavyweight objects into a shared glyph pool plus lightweight extrinsic position/style.

**Q: What must be true of a Flyweight's intrinsic state, and why?**
It must be immutable, because the object is shared across all uses — any mutation would corrupt every client holding that flyweight. All varying data (position, style) is extrinsic and passed in per call. If the pool is populated concurrently, it also needs thread-safe access.

**Q: Isn't Bridge just Strategy?**
They share the "hold a pluggable collaborator" structure. Strategy swaps a single interchangeable *algorithm* at runtime; Bridge splits *two full hierarchies* (abstraction and implementation) that each vary and evolve. If you have two independent dimensions of variation, it's Bridge; one swappable behavior, it's Strategy.

## Resources

- **Refactoring.Guru — Proxy, Composite, Bridge, Flyweight** (`refactoring.guru/design-patterns/structural-patterns`): the cleanest diagrams and intent framing for all four; the Bridge and Flyweight pages are especially good at motivating *why*.
- **Gang of Four, *Design Patterns* — Structural chapter:** canonical intent statements, and the original text-editor Flyweight and document Composite examples the interview questions descend from.
- **"Game Programming Patterns" by Robert Nystrom — Flyweight chapter** (free online, `gameprogrammingpatterns.com/flyweight.html`): the best real-world Flyweight write-up (terrain/entities), with the memory math made concrete.
- **Java docs & source: `java.lang.reflect.Proxy` and Spring AOP:** dynamic proxies in production — read how `@Transactional`/`@Cacheable` wrap a bean to see Proxy at industrial scale.
- **JDBC architecture overview (Oracle JDBC guide):** a live Bridge — the JDBC API decoupled from vendor drivers; excellent for the "spot the pattern in a real framework" round.
- **Head First Design Patterns — Composite & Proxy chapters:** intuition-first treatment of the tree-menu Composite and the remote/virtual Proxy, with the leaf-operation trade-off spelled out.
