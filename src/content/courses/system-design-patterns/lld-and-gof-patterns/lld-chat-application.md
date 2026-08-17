---
title: "LLD: Chat Application"
description: "1:1 and group messaging objects: a Mediator-based chat room, Observer notifications, and a delivery/read receipt state machine."
order: 20
status: complete
chapterType: problem
difficulty: intermediate
tags: [lld, mediator-pattern, observer-pattern, messaging, state-pattern]
companies: [WhatsApp, Slack, Meta, Hike, Discord]
---

## Problem Statement

Design the **in-process object model** for a chat application: users, one-to-one and group conversations, message send/receive, delivery and read receipts (sent → delivered → read), presence, and offline delivery. This is deliberately the **LLD** scope — the class collaboration inside a single process, transport-agnostic. The distributed machinery (WebSocket gateways, message queues across data centers, multi-region replication) is the HLD problem covered in [Design WhatsApp](/courses/system-design/messaging-and-realtime/design-whatsapp/); we stop at clean interfaces and let a network adapter drive them.

The pivotal design decision the interviewer is watching for: **users must not hold references to each other.** In a naive model, `User.send(otherUser, msg)` couples every user to every other and makes a group message an `O(n²)` tangle. The **Mediator pattern** puts a `ChatRoom`/`Conversation` in the middle — users talk to the room, the room routes to members. Nobody outside the room knows the membership graph.

> **Interview tip:** Lead with the coupling argument: "If users reference users, adding group chat explodes the relationships. I'll use a Mediator — a `Conversation` that members post to and that routes on their behalf." That names the required pattern and its justification in one breath.

## Functional Requirements

- Register users; track presence (online / offline / last-seen).
- One-to-one (`DirectChat`) and group (`GroupChat`) conversations over a shared abstraction.
- Send text/media messages to a conversation; every member receives it.
- Delivery receipts: `SENT → DELIVERED → READ` per recipient, per message.
- Group admin ops: add/remove members, roles (admin/member).
- Offline members receive queued messages on reconnect; message history is paginable.
- Typing indicators and notifications to recipients.

## Non-Functional Requirements

- **No user-to-user coupling** — routing goes through the Mediator; a user knows conversations, never other users directly.
- **Per-conversation ordering** — messages within a conversation have a total order (a per-conversation sequence number), independent of wall-clock skew.
- **Offline durability** — a per-user inbox queue holds messages for disconnected members; delivery is idempotent on reconnect.
- **Transport-agnostic core** — the object model exposes interfaces (`Transport`, `MessageStore`); WebSocket/HTTP are adapters plugged in at the edge, never referenced by the domain.
- **Extensible** — reactions, threads, edits addable without reshaping core classes (OCP).

## Capacity Estimation

Object-scale sanity, with one number that motivates the whole receipt design:

- **Group of 200 members, one message:** `1` send fans out to `200` deliveries, and each delivery can produce a `DELIVERED` and a `READ` receipt — up to `200 × 2 = 400` receipt events for a *single* message. Multiply by a chatty group and per-recipient receipt storms become the dominant cost. This is why groups **aggregate** receipts ("read by 47") rather than showing 200 individual ticks — the design must not render `O(members)` on every view.
- **Receipt state:** stored per `(messageId, recipientId)` — for a 200-person group with 1000 messages that's `200 × 1000 = 200k` receipt records per group. In-memory maps are fine at LLD scale; note where a store/DB enters.
- **Fan-out:** a message to a large group is `O(members)` deliveries — the Mediator does this once, centrally, instead of the sender looping over peers.
- **Concurrency:** many users send into the same conversation concurrently. The conversation is the synchronization unit — sequence-number assignment and the member list must be guarded so ordering is well-defined and a member added mid-broadcast is handled deterministically.

## API Design

```java
// Directory / lifecycle
UserId  register(String name);
void    setPresence(UserId user, Presence status);

// Conversations (Mediator instances)
ConversationId createDirect(UserId a, UserId b);
ConversationId createGroup(String name, UserId creator, List~UserId~ members);
void           addMember(ConversationId conv, UserId admin, UserId newMember);
void           removeMember(ConversationId conv, UserId admin, UserId member);

// Messaging
MessageId       sendMessage(ConversationId conv, UserId sender, Content content);
List~Message~   fetchMessages(ConversationId conv, Cursor cursor, int limit);
void            markRead(ConversationId conv, UserId reader, MessageId upTo);

// Notifications (Observer)
Subscription    subscribe(UserId user, ChatObserver observer);
```

`sendMessage` returns immediately with a `MessageId`; the conversation handles fan-out and receipt tracking. `markRead(...upTo)` marks everything up to a message read in one call — the efficient way to clear a backlog rather than one receipt per message.

## Data Model

```mermaid
classDiagram
    class User {
        -UserId id
        -String name
        -Presence presence
        -Inbox inbox
    }
    class Conversation {
        <<abstract>>
        #ConversationId id
        #List~User~ members
        #List~Message~ history
        #int sequenceCounter
        +send(User sender, Content) MessageId
        +addMember(User)
        +removeMember(User)
        #route(Message)*
    }
    class DirectChat
    class GroupChat {
        -Map~UserId,Role~ roles
    }
    class Message {
        -MessageId id
        -UserId sender
        -Content content
        -long sequenceNo
        -long timestamp
    }
    class Receipt {
        -MessageId message
        -UserId recipient
        -DeliveryStatus status
    }
    class DeliveryStatus {
        <<enumeration>>
        SENT
        DELIVERED
        READ
    }
    class Inbox {
        -Queue~Message~ pending
        +enqueue(Message)
        +drainOnReconnect() List~Message~
    }
    class ChatObserver {
        <<interface>>
        +onMessage(Message)
        +onReceipt(Receipt)
        +onTyping(TypingEvent)
    }
    class Transport {
        <<interface>>
        +deliver(UserId, Message)
    }
    class MessageStore {
        <<interface>>
        +append(Message)
        +page(ConversationId, Cursor, int)
    }
    Conversation <|-- DirectChat
    Conversation <|-- GroupChat
    Conversation "1" o-- "*" User : members (Mediator)
    Conversation "1" o-- "*" Message
    Conversation ..> Receipt : tracks per recipient
    User "1" o-- "1" Inbox
    Message --> DeliveryStatus
    Receipt --> DeliveryStatus
    Conversation ..> Transport
    Conversation ..> MessageStore
    User ..|> ChatObserver
```

The `Conversation` is the Mediator: members are held *by the conversation*, and `route()` (abstract; `DirectChat` sends to the one other member, `GroupChat` to all-but-sender) is the only thing that knows the membership graph.

## High-Level Design

`Conversation` mediates all communication. A send flows: sender → conversation → (assign sequence, persist, route to each member's transport/inbox, create receipts) → observers notified.

```mermaid
sequenceDiagram
    participant A as Alice (User)
    participant C as GroupChat (Mediator)
    participant S as MessageStore
    participant B as Bob (online)
    participant D as Dana (offline)
    A->>C: send(content)
    C->>C: seqNo = ++counter; build Message
    C->>S: append(message)
    C->>B: deliver via Transport
    B-->>C: onDelivered -> Receipt(DELIVERED)
    C->>D: Dana offline -> Inbox.enqueue(message)
    Note over D: on reconnect: drainOnReconnect() -> DELIVERED
    B->>C: markRead(upTo) -> Receipt(READ)
```

**Delivery status is a small state machine** — a message-per-recipient advances `SENT → DELIVERED → READ`, monotonically (never regresses):

```mermaid
stateDiagram-v2
    [*] --> SENT: sender posts to conversation
    SENT --> DELIVERED: reached recipient device / inbox drained
    DELIVERED --> READ: recipient opened conversation
    READ --> [*]
```

**GoF patterns applied:**

| Pattern | Where | Why |
| --- | --- | --- |
| **Mediator** (required) | `Conversation` routes between members | Users never reference each other; routing/membership centralized, group chat stays `O(members)` not `O(members²)` in coupling. |
| **Observer** (required) | `User`/clients subscribe for `onMessage`/`onReceipt`/`onTyping` | Recipients react to new messages and receipt changes without the conversation knowing concrete client types. |
| **State** | `DeliveryStatus` transitions | Enforces monotonic `SENT→DELIVERED→READ`; illegal regressions rejected. |
| **Strategy / Bridge** | `Transport` interface (WebSocket, push, test stub) | Keeps the domain transport-agnostic; the whole point of the LLD boundary. |
| **Template Method** | `Conversation.send` fixed skeleton, abstract `route()` | Direct vs group differ only in routing; the send/persist/receipt skeleton is shared. |

Cross-references: [Behavioral Patterns III (Iterator, Mediator, Memento, Visitor)](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-iii/) for Mediator; [Behavioral Patterns I (Strategy, Observer, Command)](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-i/) for Observer; [Behavioral Patterns II (State, Template Method, Chain of Responsibility)](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-ii/) for State and Template Method.

> **Deep dive:** Mediator vs Observer often confuses candidates. Mediator centralizes *who talks to whom* (routing/membership) — the conversation decides recipients. Observer centralizes *notification* — recipients register to be told about changes. They're complementary here: the Mediator routes the message, and Observers get notified. Say this distinction out loud; it's a frequent probe.

## Deep Dives & Bottlenecks

**Read-receipt aggregation in groups.** A 200-person group cannot render 200 individual ticks per message, and pushing a receipt event to all 200 members every time one person reads is a storm. Design:

- Store receipts as a per-message `Map<UserId, DeliveryStatus>` (or a compact counter set).
- The *sender's* view shows an aggregate — "read by 47 / 200" — computed as a count, `O(1)` to display with a maintained counter, not `O(members)` per render.
- Only the *sender* (or admins) needs the full read-by list; fetch it lazily on tap, not eagerly on every read event.
- Coalesce receipt notifications: batch "N people read up to message M" rather than emitting one event per reader.

> **Pitfall:** Emitting a `READ` receipt event to the entire group whenever any member reads. Receipts flow to the *sender* (and are aggregated), not broadcast to all members. Getting this wrong turns a quiet group into a receipt tempest.

**Ordering.** Per-conversation ordering uses a **sequence number assigned by the conversation** (the Mediator is the single serialization point), not client timestamps — clocks skew, and two messages in the same millisecond need a deterministic order. `sequenceNo` is monotonic within a conversation; clients render by it. Across conversations, no global order is needed.

**Offline delivery + idempotent resend.** An offline member's messages land in their `Inbox` queue. On reconnect, `drainOnReconnect()` delivers them and advances each to `DELIVERED`. Delivery must be **idempotent**: a client that reconnects and re-requests may get a message it already has, so dedupe on `messageId` — deliver-at-least-once on the wire, display exactly-once via the id. This is the LLD seam where the HLD's ack/retry machinery plugs in.

**Concurrency at the Mediator.** Concurrent sends into one conversation race on the sequence counter and the member list. Make the conversation the lock unit: assign `sequenceNo` under the conversation's lock so ordering is total; snapshot the member list at fan-out time so a member added mid-broadcast has well-defined behavior (they see messages from their join point forward via the store, not a half-delivered broadcast).

**Extension seams (OCP).**

- *Reactions/threads:* a reaction is a lightweight event referencing `messageId`; a thread is a child `Conversation` keyed to a parent message. Neither reshapes `Message`.
- *Edit/delete:* model as new events (`MessageEdited`, `MessageDeleted`) over the message log rather than mutating history in place — preserves ordering and auditability.
- *E2E encryption:* the `Content` becomes an opaque ciphertext blob; the object model routes bytes it can't read. The encryption seam sits between `Content` and `Transport` — the Mediator never needs plaintext.

## Trade-offs

| Decision | Option A | Option B | Verdict |
| --- | --- | --- | --- |
| Routing | `User.send(User)` direct refs | `Conversation` Mediator | **B** — required; avoids `O(n²)` coupling, centralizes membership |
| Conversation types | Separate unrelated classes | Shared `Conversation` abstract + Template Method `route()` | **B** — direct/group share the send skeleton |
| Ordering | Client timestamps | Conversation-assigned sequence no | **B** — deterministic, skew-proof |
| Group receipts | Push per-reader to all members | Aggregate to sender, lazy full list | **B** — kills the receipt storm |
| Receipt storage | Per (message, recipient) | Aggregate counter only | **A** for correctness, **+B counter** for cheap display — keep both |
| Offline delivery | Sender retries to peer | Per-user `Inbox` queue + idempotent drain | **B** — decoupled, survives disconnects |
| Transport | Hard-coded WebSocket | `Transport` interface (Bridge) | **B** — keeps the LLD transport-agnostic |

## Interview Follow-up Questions

1. **"Why a Mediator instead of users messaging each other?"** — Direct references make every user coupled to every other; a group send becomes an `O(n²)` relationship web and membership is smeared across users. The Mediator centralizes routing and membership, so adding group chat changes one class.

2. **"How do you show 'read by 47' without O(members) work per render?"** — Maintain an incrementing read counter per message updated on each `READ`; display the count in `O(1)`. Fetch the full read-by list lazily only when the sender taps it.

3. **"Guarantee message order in a busy group."** — The conversation (single Mediator) assigns a monotonic `sequenceNo` under its lock; clients render by sequence, not timestamp. One serialization point means a total order.

4. **"A member is offline for an hour, then reconnects."** — Their `Inbox` queue buffered the messages; `drainOnReconnect()` delivers them and flips each to `DELIVERED`. Delivery is idempotent on `messageId`, so a re-request never double-shows.

5. **"Add message editing and deletion."** — Model as append-only events (`MessageEdited`/`MessageDeleted`) over the message log, not in-place mutation. History and ordering stay intact; clients apply the latest event per message id.

6. **"Where does end-to-end encryption fit the object model?"** — `Content` becomes an opaque ciphertext blob; the Mediator routes bytes it can't decrypt. The crypto seam sits at the client edge between `Content` and `Transport`, so the routing core is unchanged.

7. **"Scale to 100k-member channels."** — Per-member fan-out and per-recipient receipts break down; switch large channels to a fan-out-on-read model (members pull from a shared feed) and drop per-recipient receipts entirely. This is where the LLD hands off to the HLD — the object seams (`Transport`, `MessageStore`) stay, the implementation behind them changes.

8. **"Where's the line between this LLD and WhatsApp's backend?"** — Everything behind `Transport` and `MessageStore`: WebSocket gateways, cross-region queues, at-least-once delivery with acks, and storage sharding are HLD. This model is the in-process domain core those systems drive — see [Design WhatsApp](/courses/system-design/messaging-and-realtime/design-whatsapp/) for that layer.

## Resources

- [refactoring.guru — Mediator Pattern](https://refactoring.guru/design-patterns/mediator) — uses a chat room as its canonical example; the exact decoupling this design requires.
- [refactoring.guru — Observer Pattern](https://refactoring.guru/design-patterns/observer) — the notification half of the design; pair it with Mediator to see how they compose.
- [High Scalability — WhatsApp architecture](http://highscalability.com/blog/2014/2/26/the-whatsapp-architecture-facebook-bought-for-19-billion.html) — the HLD context beyond this object model; grounds where the LLD boundary sits.
- [Slack Engineering — Real-time messaging](https://slack.engineering/real-time-messaging/) — how presence, delivery, and fan-out look in production; the systems that wrap a model like this.
- [awesome-low-level-design — Chat / messaging](https://github.com/ashishps1/awesome-low-level-design) — reference chat LLD solutions to compare class decomposition against your own draft.
- [Designing Data-Intensive Applications — Ch. 11 (message ordering & delivery)](https://dataintensive.net/) — Kleppmann on ordering guarantees and at-least-once delivery, the theory behind the sequence-number and idempotency choices here.
