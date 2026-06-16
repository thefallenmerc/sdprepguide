---
title: "Structural Patterns II (Proxy, Composite, Bridge, Flyweight)"
description: "Stand-ins, tree structures, dimension splitting, and shared intrinsic state."
order: 5
status: stub
chapterType: pattern
difficulty: intermediate
tags: [gof, structural, proxy, composite, flyweight]
companies: [Google, Adobe, Atlassian, Intuit]
---

## What & Why

- Proxy controls access to an object; Composite makes trees uniform; Bridge splits abstraction from implementation; Flyweight shares heavy immutable state.
- Together they cover lazy loading, file-system-like hierarchies, and memory-bound designs.

## How It Works

- Proxy flavors: virtual (lazy), protection (authz), remote (RPC stubs), caching — ORMs' lazy-loading proxies as the lived example.
- Composite: leaf + composite implementing one component interface; directory trees, org charts, UI hierarchies, nested comments.
- Bridge (Shape × Renderer matrix collapse) and Flyweight (glyphs, chess pieces, tree instances in games — intrinsic vs extrinsic state).

## Variations & Alternatives

- Proxy vs Decorator (control vs augmentation); dynamic proxies / AOP as the industrial form.
- Flyweight vs simple caching/interning; Bridge vs Strategy structural overlap.

## Where It Shows Up in Interviews

- File system LLD (Composite), rate-limited or cached API client (Proxy), text editor memory question (Flyweight).
- "Support N shapes on M platforms without N×M classes" (Bridge).

## Trade-offs & Failure Modes

- Composite: operations that don't make sense on leaves; parent-pointer maintenance.
- Flyweight: complexity of externalizing state, thread-safety of the shared pool.

## Interview Follow-up Questions

- 5-8 pushes: proxy for lazy DB loading, composite size/search operations, spotting a Bridge in JDBC drivers, quantifying flyweight memory savings.

## Resources

- GoF structural chapters, refactoring.guru, java.lang.reflect.Proxy docs, game-dev flyweight write-ups (Game Programming Patterns).
