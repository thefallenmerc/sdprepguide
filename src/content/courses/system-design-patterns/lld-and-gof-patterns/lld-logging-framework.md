---
title: "LLD: Logging Framework"
description: "Design log4j-lite: levels, appenders, formatters, chain of loggers, and async logging."
order: 23
status: stub
chapterType: problem
difficulty: intermediate
tags: [lld, chain-of-responsibility, singleton, async, machine-coding]
companies: [Atlassian, Uber, Flipkart, Datadog]
---

## Problem Statement

- Design a logging library (log4j/SLF4J-lite): leveled loggers, multiple destinations (console, file, remote), pluggable formats, and configuration.

## Functional Requirements

- Log levels (DEBUG < INFO < WARN < ERROR < FATAL) with threshold filtering; hierarchical named loggers with level inheritance.
- Multiple appenders per logger; formatters (plain, JSON); runtime config changes.

## Non-Functional Requirements

- Near-zero overhead for suppressed levels (lazy message evaluation); logging must never crash or block the host app.
- Thread safety: interleaved but never corrupted lines.

## Capacity Estimation

- Throughput math: 100k logs/sec × 200 bytes — why synchronous file I/O on the hot path fails and what buffer/queue sizes follow.

## API Design

- `Logger.getLogger(name)`, `logger.info(msg)` / `error(msg, throwable)` / lambda-based `debug(() -> expensive())`; config API: `setLevel`, `addAppender(appender)`.

## Data Model

- Class diagram outline: LogManager (registry), Logger (name, level, appenders, parent), LogRecord (level, timestamp, thread, message), Appender hierarchy, Formatter hierarchy.
- Logger hierarchy by dotted names ("com.app.db" inherits from "com.app").

## High-Level Design

- Key classes/interfaces: Appender (Strategy: Console/File/Rolling/Http), Formatter (Strategy), level-check as Chain of Responsibility variant, LogManager as the one justified Singleton, AsyncAppender wrapping any appender with a ring buffer + consumer thread.
- Mermaid classDiagram: manager-logger hierarchy, appender/formatter interfaces, async decorator.

## Deep Dives & Bottlenecks

- Async logging: bounded queue full — block, drop, or sample? (log4j2's LMAX Disruptor as the reference answer.)
- File rotation (size/time-based) without losing writes; flush-on-fatal and crash-time durability.

## Trade-offs

- Sync (ordered, durable, slow) vs async (fast, may lose tail on crash); formatting at call site vs in the consumer thread (capturing mutable state early).

## Interview Follow-up Questions

- 5-8 pushes: MDC/context propagation across threads, preventing log-injection, sampling noisy loggers, dynamic level change without restart, structured logging migration.

## Resources

- log4j2 architecture + Disruptor async docs, SLF4J design rationale, awesome-low-level-design logger solutions, Uber's Zap (Go) performance design notes.
