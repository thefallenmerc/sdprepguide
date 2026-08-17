---
title: "LLD: Logging Framework"
description: "Design log4j-lite: levels, the appender Chain of Responsibility, Strategy formatters, the Singleton logger factory nuance, async producer-consumer logging, and thread safety."
order: 23
status: complete
chapterType: problem
difficulty: intermediate
tags: [lld, chain-of-responsibility, strategy-pattern, singleton, async, machine-coding]
companies: [Atlassian, Uber, Flipkart, Datadog, Google]
---

## Problem Statement

Design a **logging library** in the spirit of log4j / Logback / SLF4J: named leveled loggers, multiple output destinations (console, file, network), pluggable message formats, hierarchical configuration, and non-blocking async delivery. The API must be trivial for callers (`log.info("started")`) while the internals stay open to new levels, sinks, and formats.

This is a **machine-coding / LLD** problem, not a distributed-systems one. The interviewer is looking for a clean pattern vocabulary: **Chain of Responsibility** for routing a record through filters and sinks, **Strategy** for formatting, a *justified* **Singleton** for the logger registry, and a **producer-consumer** buffer for async. The explicit contrast is with the HLD version of this problem — see [Design a Distributed Logging System](/courses/system-design/infrastructure-problems/design-distributed-logging/), which is about shipping logs across a fleet (agents, Kafka, indexing, retention). Here we design the *library that runs inside one process*.

> **Interview tip:** Open by naming the two axes: "A log call has to be *filtered* by level and then *routed* to one or more sinks. I'll model the level threshold as a guard, and the sinks as a Chain of Responsibility so each appender independently decides whether to handle the record." Naming the pattern up front is half the grade on this problem.

## Functional Requirements

- **Levels** `TRACE < DEBUG < INFO < WARN < ERROR < FATAL`, each with **threshold filtering**: a logger set to `WARN` drops `INFO` and below.
- **Named, hierarchical loggers**: `com.app.db` inherits its level and appenders from `com.app` unless overridden (dotted-name hierarchy, like log4j).
- **Multiple appenders per logger**: the same record can go to console *and* a file *and* a network sink.
- **Formatters**: plain text, JSON, or a pattern layout — swappable per appender.
- **Runtime configuration**: change a logger's level or add an appender without a restart.
- **Async delivery**: expensive I/O happens off the caller's thread.

## Non-Functional Requirements

- **Near-zero overhead for suppressed levels.** `log.debug(() -> expensive())` must not build the message when `DEBUG` is disabled — **lazy evaluation** via a supplier.
- **Logging must never crash or block the host app.** An appender failure (disk full, network down) is swallowed/reported, not propagated; async delivery keeps the hot path off I/O.
- **Thread safety.** Concurrent loggers produce **interleaved but never corrupted** lines — no half-written or intermixed records.
- **Ordering** within a single logical stream should be preserved (mostly) even when async.

## Capacity Estimation

For LLD this heading is **Scale & Constraints** — the numbers justify *why async*, and the object model must be thread-safe by construction.

```
Peak volume ........ 100,000 log events/sec
Avg record size .... ~200 bytes
Byte throughput .... 100k × 200 B = ~20 MB/sec sustained

Synchronous file write latency ~ tens of microseconds, but under
lock contention on the hot path it serializes every thread ->
throughput collapses and the app's request latency inherits disk jitter.

Async buffer sizing:
  burst headroom = 100k events/sec × 0.5 s absorbed = 50,000 slots
  at 200 B/event -> ~10 MB ring buffer to ride out a 500 ms I/O stall
```

- The math is the argument: **synchronous I/O on the hot path is untenable at 100k/sec**, so a bounded queue + dedicated consumer thread is mandatory, and its size is a burst-absorption decision.
- **Thread-safety scope:** the logger registry (shared map), each appender's write, and the async queue are the contended objects; everything else is per-call stack state.
- **Object counts:** one `LogManager` (singleton), N loggers (one per distinct name, cached), a handful of appenders shared across loggers.

## API Design

```java
// Acquire a logger (cached by name in the registry):
Logger log = LogManager.getLogger("com.app.db");

// Eager and lazy call sites:
log.info("connection pool warm");
log.error("query failed", throwable);
log.debug(() -> "row dump: " + expensiveToString());   // supplier: skipped if DEBUG off

// Configuration (runtime-mutable):
log.setLevel(Level.WARN);
log.addAppender(new FileAppender("app.log", new JsonFormatter()));
log.addAppender(new AsyncAppender(new HttpAppender(endpoint)));  // wrap any sink
```

Signature choices to defend:
- `getLogger(name)` returns a **cached** instance — same name, same object — so configuration is shared and cheap.
- The `Supplier<String>` overload is the lazy-evaluation seam that makes suppressed logs free.
- `error(msg, throwable)` takes the throwable separately so formatters can render stack traces structurally (and JSON can nest them).
- `AsyncAppender` **wraps** another appender (Decorator) rather than being a distinct sink type — async is a property you add to any destination.

## Data Model

```mermaid
classDiagram
    class LogManager {
        <<Singleton>>
        -Map~String, Logger~ registry
        -Logger root
        +getLogger(String) Logger
    }
    class Logger {
        -String name
        -Level level
        -List~Appender~ appenders
        -Logger parent
        -boolean additive
        +log(Level, Supplier) void
        +setLevel(Level) void
        +addAppender(Appender) void
    }
    class LogRecord {
        +Level level
        +Instant timestamp
        +String threadName
        +String loggerName
        +String message
        +Throwable error
    }
    class Level {
        <<enumeration>>
        TRACE
        DEBUG
        INFO
        WARN
        ERROR
        FATAL
    }
    class Appender {
        <<interface>>
        -Level threshold
        -Formatter formatter
        +append(LogRecord) void
    }
    class ConsoleAppender
    class FileAppender
    class RollingFileAppender
    class HttpAppender
    class AsyncAppender {
        -BlockingQueue~LogRecord~ buffer
        -Appender delegate
    }
    class Formatter {
        <<interface>>
        +format(LogRecord) String
    }
    class PlainFormatter
    class JsonFormatter
    LogManager *-- Logger : registers
    Logger o-- Appender : writes to
    Logger --> Logger : parent
    Logger ..> LogRecord : creates
    Appender <|.. ConsoleAppender
    Appender <|.. FileAppender
    Appender <|.. RollingFileAppender
    Appender <|.. HttpAppender
    Appender <|.. AsyncAppender
    AsyncAppender o-- Appender : delegate
    Appender o-- Formatter
    Formatter <|.. PlainFormatter
    Formatter <|.. JsonFormatter
```

> **Pitfall:** Build the `LogRecord` **once**, at the call site, capturing the timestamp, thread name, and any mutable context *immediately*. If you defer capture to the async consumer thread, the thread name is wrong (it's the consumer's) and mutable MDC context may have changed. Capture early, format late.

## High-Level Design

A log call flows through four stages: **level check → record creation → routing → format + write.**

**1. Level check (the cheap guard).** `logger.info(...)` first compares `INFO` against the logger's effective level (inherited from its parent chain). If suppressed, it returns *before* building anything — and with the supplier overload, before evaluating the message. This is the near-zero-overhead requirement.

**2. Routing — Chain of Responsibility.** The surviving `LogRecord` walks a chain of appenders. Each appender is a handler that (a) checks its *own* threshold, (b) if it passes, formats and writes, and (c) passes the record along the chain. This is the **required** pattern for this problem — it lets each sink decide independently (console at `INFO`, file at `DEBUG`, network at `ERROR`) and lets you add sinks without touching the logger.

```mermaid
flowchart LR
    Call["log.info(msg)"] --> Guard{level >= threshold?}
    Guard -- no --> Drop[return, no alloc]
    Guard -- yes --> Rec[build LogRecord]
    Rec --> A1["ConsoleAppender<br/>thresh=INFO"]
    A1 --> A2["FileAppender<br/>thresh=DEBUG"]
    A2 --> A3["AsyncAppender -> HttpAppender<br/>thresh=ERROR"]
    A1 -. handles .-> Out1[(stdout)]
    A2 -. handles .-> Out2[(app.log)]
    A3 -. queues .-> Out3[(network)]
```

**3. Formatting — Strategy.** Each appender owns a `Formatter`. `PlainFormatter` renders `2026-08-17 10:55:03 [main] INFO com.app.db - msg`; `JsonFormatter` emits structured objects; a `PatternFormatter` interprets a layout string. Swapping formats is swapping a strategy object — the appender code is unchanged.

**4. The registry — a *justified* Singleton.** `LogManager` is one of the rare places Singleton is correct: there must be exactly one logger registry per process so `getLogger("x")` always returns the same configured instance, and configuration is global. Implement it safely — an eager static holder or the initialization-on-demand holder idiom — never a lazy double-checked lock you get subtly wrong.

> **Deep dive:** The Singleton here is a **registry/factory**, not a god object. It owns the name→logger map and the root logger; it does *not* do formatting or I/O. That separation is what keeps a "justified Singleton" from decaying into the anti-pattern reviewers hate.

| Pattern | Role | Cross-reference |
| --- | --- | --- |
| **Chain of Responsibility** | Route a record through appenders/filters, each deciding independently | [Behavioral Patterns II — Chain of Responsibility](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-ii/) |
| **Strategy** | Pluggable `Formatter` (plain/JSON/pattern) | [Behavioral Patterns I — Strategy](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-i/) |
| **Singleton** | `LogManager` registry (the justified case) | [Creational Patterns — Singleton](/courses/system-design-patterns/lld-and-gof-patterns/creational-patterns/) |
| **Decorator** | `AsyncAppender` / buffering wraps any appender | [Structural Patterns I — Decorator](/courses/system-design-patterns/lld-and-gof-patterns/structural-patterns-i/) |
| **Factory Method** | `getLogger` creates + caches loggers | [Creational Patterns](/courses/system-design-patterns/lld-and-gof-patterns/creational-patterns/) |

## Deep Dives & Bottlenecks

### Async logging — the producer-consumer core

At 100k events/sec you cannot write inline. `AsyncAppender` is a classic **producer-consumer**: application threads (producers) enqueue `LogRecord`s onto a bounded `BlockingQueue`; a single dedicated **consumer thread** dequeues, formats, and writes. This is the same buffer pattern covered in messaging — see [Queues vs Streams](/courses/system-design-patterns/messaging-and-eda/queues-vs-streams/) for the delivery-semantics framing.

```mermaid
sequenceDiagram
    participant T1 as App thread A
    participant T2 as App thread B
    participant Q as Bounded queue
    participant C as Consumer thread
    participant S as Sink (file/net)
    T1->>Q: offer(record)   (non-blocking)
    T2->>Q: offer(record)
    C->>Q: take()
    C->>S: format + write (batched)
    Note over C,S: I/O off the hot path;<br/>producers never touch disk
```

The interesting design decision is **what happens when the queue is full**:

| Full-queue policy | Behavior | Use when |
| --- | --- | --- |
| **Block** | Producer waits for space | Durability matters more than latency; back-pressure acceptable |
| **Drop newest / oldest** | Discard to stay responsive | Latency-critical hot path; some loss tolerable |
| **Sample** | Keep 1-in-N under pressure | Very noisy loggers; preserve signal, shed volume |

> **Deep dive:** log4j2's async loggers use the **LMAX Disruptor** — a lock-free ring buffer — instead of a `BlockingQueue`, avoiding lock contention and garbage on the enqueue path. That's the reference "how do the fastest loggers do it" answer: pre-allocated ring, single-writer sequence, mechanical-sympathy cache-line padding. Name it; you don't have to implement it.

### File rotation without losing writes

`RollingFileAppender` rotates by size or time. The trap: rotating *while* writes are in flight can drop or split records. Serialize rotation with writes (the consumer thread owns the file handle, so rotation happens between records), and rename-then-reopen atomically. Time-based rollover uses the record's captured timestamp, not wall-clock at write time.

### Crash durability and flush-on-fatal

Async trades a durability window for speed: on a hard crash, records still in the buffer are lost. Mitigations: **flush the queue on `FATAL`** (and on shutdown via a hook) before the process dies, and offer a `synchronous` mode for audit logs where losing the tail is unacceptable. State the trade-off explicitly — it's the async/sync tension below.

### Thread safety

- The **registry map** must be a `ConcurrentHashMap` with `computeIfAbsent` so two threads racing `getLogger("x")` share one instance.
- A **synchronous** appender writing to a shared file must guard the write (a lock or a single-writer) so lines don't interleave mid-record.
- The **async** appender is naturally safe: the queue is the synchronization point, and one consumer owns the sink — no write lock needed on the I/O side.

### Extension points

- **MDC / context propagation:** a thread-local map (`requestId`, `userId`) captured into each `LogRecord` at creation; for async, capture at enqueue (early), and for thread-pool handoff, snapshot and restore explicitly.
- **Log injection defense:** formatters must escape newlines/control chars so an attacker can't forge fake log lines via user input.
- **Dynamic level change:** because level lives on the logger and is read on every call, a config watcher can flip it live — no restart.

## Trade-offs

| Decision | Option A | Option B | When to pick |
| --- | --- | --- | --- |
| Delivery | Synchronous (ordered, durable, slow) | Async (fast, may lose tail on crash) | Async by default; sync for audit/security logs |
| Full-queue policy | Block (back-pressure) | Drop / sample | Block for durability; drop/sample for latency-critical paths |
| Queue impl | `BlockingQueue` | Lock-free ring (Disruptor) | Ring buffer at extreme throughput; blocking queue is simpler and fine for most |
| Format timing | At call site | In consumer thread | Consumer thread (cheaper hot path) — but capture mutable context early |
| Registry | Singleton `LogManager` | DI-injected factory | Singleton is the pragmatic norm; DI when testability/isolation dominates |
| Routing | Chain of Responsibility | Hard-coded sink list | Chain — independent per-sink filtering and open extension |

**LLD vs HLD framing:** this chapter is the *in-process library*. The distributed version — shipping these records off-box through agents, buffering in Kafka, indexing in Elasticsearch/Loki, and handling retention and back-pressure across a fleet — is a different problem entirely: [Design a Distributed Logging System](/courses/system-design/infrastructure-problems/design-distributed-logging/). A strong candidate names the seam: the library's network appender is where the LLD hands off to the HLD pipeline.

## Interview Follow-up Questions

1. **Why Chain of Responsibility for appenders instead of a loop over a list?**
   Because each appender independently decides whether to handle *and* whether to pass on, and you add/remove sinks without touching the logger. The chain also composes with per-appender thresholds naturally — console at INFO, file at DEBUG, network at ERROR.

2. **How do you make suppressed `debug` calls free?**
   Check the level *before* building the message, and offer a `Supplier<String>` overload so an expensive message is only evaluated when the level is enabled. `log.debug(() -> costly())` costs one comparison when DEBUG is off.

3. **The async queue is full under a burst. Options?**
   Block (back-pressure, protects durability), drop newest/oldest (protects latency), or sample 1-in-N (preserves signal). Choice depends on whether the hot path or the log completeness matters more; audit logs block, request logs drop.

4. **Why is Singleton justified here when it's usually an anti-pattern?**
   The logger registry must be unique per process so `getLogger` returns the same configured instance everywhere, and config is genuinely global. Keep it a thin registry/factory — no I/O, no formatting — so it doesn't become a god object.

5. **How do you avoid interleaved / corrupted lines across threads?**
   Either write through a single consumer thread (async, the queue is the sync point) or guard the shared sink with a lock so each record's bytes are written atomically.

6. **You log `user=<input>` and an attacker injects newlines to forge entries. Fix?**
   Escape control characters and newlines in the formatter, or use structured (JSON) logging where the message is a field value that can't break the record framing.

7. **How is this different from a distributed logging system?**
   This is one process's library — levels, appenders, formatters, async buffer. Distributed logging is the fleet pipeline: agents, transport (Kafka), central indexing, retention, cross-service correlation. The network appender is the boundary between them.

8. **Propagate a request ID through async logging.**
   Capture the thread-local MDC into the `LogRecord` at enqueue time (early), because the consumer thread has a different thread-local; for thread-pool handoffs, snapshot and restore the context explicitly around the task.

## Resources

- **Apache Log4j 2 — Architecture & Async Loggers docs** — the reference model for loggers, appenders, layouts, and the LMAX Disruptor async path; directly mirrors this design.
- **LMAX Disruptor technical paper (Thompson et al.)** — why a lock-free ring buffer beats a `BlockingQueue` for the producer-consumer hot path; the "fastest logger" answer.
- **SLF4J manual & design rationale** — the facade-vs-implementation split and why parameterized/lazy logging matters for performance.
- **Logback documentation — Appenders, Filters, and Rolling policies** — practical treatment of chained filtering and safe file rotation.
- **Uber Engineering — "Zap" (Go) design notes** — how a zero-allocation, structured logger is engineered; great for the performance/thread-safety discussion.
- **Pattern refreshers:** [Behavioral Patterns II — Chain of Responsibility](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-ii/) and [Behavioral Patterns I — Strategy](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-i/).
- **Contrast (HLD):** [Design a Distributed Logging System](/courses/system-design/infrastructure-problems/design-distributed-logging/) — where the in-process library hands off to the fleet-scale pipeline.
