---
title: "LLD: Chat Application"
description: "1:1 and group messaging objects: mediator-based rooms, delivery/read receipts, and message ordering."
order: 20
status: stub
chapterType: problem
difficulty: intermediate
tags: [lld, mediator-pattern, observer-pattern, messaging]
companies: [WhatsApp, Slack, Meta, Hike]
---

## Problem Statement

- Design the object model for a chat app: users, 1:1 and group conversations, message send/receive, delivery and read receipts, online status.

## Functional Requirements

- Send text/media messages to users and groups; receipts (sent/delivered/read); typing indicators and presence.
- Group admin operations: add/remove members, roles; message history pagination.

## Non-Functional Requirements

- Per-conversation message ordering; offline members receive messages on reconnect (queue per user).
- Transport-agnostic core (the LLD stops at interfaces; WebSocket is an adapter).

## Capacity Estimation

- Object-scale sanity: group of 200 → one message = 200 deliveries + 400 receipt events — receipt aggregation math motivates the design.

## API Design

- `sendMessage(conversationId, senderId, content) -> messageId`, `fetchMessages(conversationId, cursor)`, `markRead(conversationId, upToMessageId)`, `createGroup(members)`, presence subscription API.

## Data Model

- Class diagram outline: User, Conversation hierarchy (DirectChat/GroupChat), Message (id, status), Receipt, Attachment, UserSession.
- Per-user inbox queue for offline delivery; receipt state per (message, recipient).

## High-Level Design

- Key classes/interfaces: ChatMediator/ConversationService routing messages to members, MessageObserver for receipts and notifications, PresenceService, MessageStore interface.
- Mermaid classDiagram: conversation hierarchy, mediator relationships, receipt flow.

## Deep Dives & Bottlenecks

- Read-receipt aggregation in groups ("read by 47") without O(members) per render; receipt storms.
- Ordering: per-conversation sequence numbers vs timestamps; idempotent resend on reconnect.

## Trade-offs

- Mediator per conversation (clean, stateful) vs stateless service + store; push receipts eagerly vs lazy aggregate on view.

## Interview Follow-up Questions

- 5-8 pushes: message editing/deletion semantics, E2E encryption seam in the object model, huge groups (100k channels), reactions/threads extension, exactly-once display on flaky reconnects.

## Resources

- Mediator refresher, WhatsApp/Slack architecture talks (for the boundary beyond LLD), awesome-low-level-design chat solutions, sequence-numbering discussions in messaging posts.
