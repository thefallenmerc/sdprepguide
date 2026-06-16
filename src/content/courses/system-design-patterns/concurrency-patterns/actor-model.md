---
title: "Actor Model"
description: "State + mailbox + sequential message processing: concurrency without shared memory, from Erlang to Akka to Orleans."
order: 8
status: stub
chapterType: pattern
difficulty: advanced
tags: [actor-model, erlang, akka, message-passing]
companies: [WhatsApp, Discord, Ericsson, Microsoft]
---

## What & Why

- An actor owns private state and a mailbox; it processes one message at a time — data races impossible by construction.
- Powers WhatsApp (Erlang), Discord (Elixir), Halo services (Orleans): millions of cheap, isolated, supervised units.

## How It Works

- Actor mechanics: create, send (async, fire-and-forget), become/behavior change; location transparency for distribution.
- Supervision trees: let-it-crash, restart strategies (one-for-one, all-for-one) — errors handled by hierarchy, not try/catch.
- Scheduling: millions of actors on few threads; mailbox as the per-actor queue.

## Variations & Alternatives

- Classic actors (Erlang/Akka) vs virtual actors (Orleans grains — always exist, activated on demand).
- Alternatives: CSP channels (Go — channels first-class, not identities), shared-memory locks, event sourcing per actor for persistence.

## Where It Shows Up in Interviews

- Entity-per-thing designs: one actor per chat room, game session, device, or wallet — serializing access without locks.
- "How does WhatsApp handle millions of connections per node?"

## Trade-offs & Failure Modes

- Mailbox overflow and backpressure (bounded mailboxes, drop strategies); no global ordering across actors.
- Distributed actors reintroduce delivery semantics; ask-pattern deadlocks; debugging message flows.

## Interview Follow-up Questions

- 5-8 pushes: request-response over fire-and-forget, actor state persistence, hot actor (celebrity wallet) mitigation, supervision strategy design, actors vs channels choice.

## Resources

- Hewitt's actor model overview talks, "Programming Erlang" (Armstrong) supervision chapters, Orleans virtual-actor paper (MSR), Discord Elixir scaling posts, Akka docs.
