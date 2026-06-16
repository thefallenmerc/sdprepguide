---
title: "Conflict Resolution & CRDTs"
description: "When replicas disagree: LWW, version vectors, application merge, and CRDTs that make convergence automatic."
order: 8
status: stub
chapterType: pattern
difficulty: advanced
tags: [crdt, conflict-resolution, lww, version-vectors, collaborative-editing]
companies: [Amazon, Figma, Redis, Automerge]
---

## What & Why

- Where conflicts come from: multi-leader and leaderless writes accepting concurrent updates to the same key
- The resolution ladder: last-write-wins → detect-and-surface siblings → application merge → CRDTs (merge by construction)
- Why CRDTs are hot in interviews: collaborative editors (Figma, Google Docs adjacent), offline-first apps, Redis Enterprise geo-replication

## How It Works

- LWW mechanics and its data-loss window under clock skew; version vectors for detecting (not resolving) concurrency
- CRDT foundations: commutative, associative, idempotent merge; state-based (join semilattice) vs operation-based delivery requirements
- A tour of core types: G-Counter, PN-Counter, LWW-Register, OR-Set — with the OR-Set add/remove semantics worked through

## Variations & Alternatives

- Sequence CRDTs for text (RGA, Yjs/Automerge internals at a high level) vs Operational Transformation
- Delta-CRDTs to cut state-shipping bandwidth
- Server-arbitrated merge (single ordering point) as the pragmatic alternative when you can afford it

## Where It Shows Up in Interviews

- Design a collaborative editor / offline-capable notes app — CRDT vs OT is the expected discussion
- The shopping-cart merge question straight from the Dynamo paper
- Follow-up: why removing from a set is hard (tombstones, observed-remove)

## Trade-offs & Failure Modes

- Metadata growth: tombstones and version vectors accumulating unboundedly without GC
- CRDT semantics may not match business intent (concurrent seat-booking cannot be "merged")
- LWW simplicity vs silent write loss — when it's acceptable (metrics) and when it's not (money)

## Interview Follow-up Questions

- 6-8 pushes: merge two cart replicas, design a distributed like-counter, why CRDTs can't solve inventory oversell
- Each with a 1-3 sentence model answer

## Resources

- Shapiro's CRDT survey (skim), crdt.tech, the Figma multiplayer engineering post
- Automerge/Yjs internals write-ups and the Dynamo shopping-cart section
