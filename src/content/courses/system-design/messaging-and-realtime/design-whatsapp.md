---
title: "Design WhatsApp"
description: "Billion-user messaging: WebSocket gateways, per-user inbox queues, group fan-out, Signal-protocol E2E encryption, and presence at scale."
order: 1
status: complete
chapterType: problem
difficulty: advanced
tags: [websockets, messaging, presence, e2e-encryption]
companies: [Meta, Microsoft, Slack]
---

## Problem Statement

Design a mobile-first messaging system at WhatsApp scale: billions of users, tens of billions of messages per day, delivered in near real time to devices that are frequently offline, on flaky networks, and end-to-end encrypted so the server can never read message content.

The hard parts are not the CRUD. They are: holding hundreds of millions of concurrent long-lived connections, routing a message from any device to any other device in under ~100 ms, making delivery *exactly-once from the user's point of view* on unreliable mobile networks, and doing all of it while the payload is opaque ciphertext.

> **Interview tip:** Say early that messages are *transient* for the server — WhatsApp deletes a message from its stores once delivered. That single product decision reshapes the storage layer and distinguishes this design from Slack or Messenger, where servers retain full history.

## Functional Requirements

- **1:1 messaging** — text and media between two users, delivered in real time when both are online.
- **Group messaging** — groups up to a bounded size (WhatsApp caps at 1,024 members); the cap is a *design input*, not trivia.
- **Delivery states** — sent (server accepted), delivered (recipient device received), read (recipient viewed), surfaced as one/two/blue ticks.
- **Offline delivery** — messages sent to an offline user are queued and pushed when the device reconnects.
- **Presence & typing indicators** — online/last-seen and "typing…" signals.
- **Media** — images, video, voice notes, documents up to ~2 GB.
- **Multi-device** — one account active on a phone plus up to ~4 companion devices, all in sync.

Out of scope (say so explicitly): calls, stories/status, payments.

## Non-Functional Requirements

- **Latency**: p50 end-to-end delivery under ~100 ms when both parties are online.
- **Scale**: ~2 B registered users, ~1 B daily actives, 50 B messages/day.
- **Delivery guarantee**: at-least-once on the wire, exactly-once to the UI (client-side dedup by message ID).
- **Ordering**: per-conversation ordering; no global ordering needed.
- **Availability** over consistency: a message may show "sent" briefly before the recipient's tick arrives; nobody accepts "message lost."
- **Privacy**: end-to-end encryption is mandatory; the server routes ciphertext it cannot decrypt.
- **Efficiency**: mobile radios and batteries are a constraint — chatty protocols and aggressive polling are disqualifying.

## Capacity Estimation

Work the numbers out loud; never assert results.

**Message throughput.**

```
50 B messages/day ÷ 86,400 s/day ≈ 580 K messages/s average
Peak ≈ 3× average                ≈ 1.7 M messages/s
Each message ≈ 2 receipts (delivered, read) + 1 server ack
→ total events ≈ 4 × 1.7 M       ≈ 7 M events/s at peak
```

**Concurrent connections.**

```
1 B DAU, ~40% connected at global peak → ~400 M concurrent TCP connections
A tuned gateway (WhatsApp ran FreeBSD + Erlang) holds ~1–2 M connections/box
→ 400 M ÷ 1 M per box ≈ 400 gateway servers (plan ~600 with headroom)
```

The per-box math is why WhatsApp famously served ~450 M users with ~32 engineers: the connection tier is memory-bound (each idle connection ≈ 10–20 KB of kernel + process state → 1 M conns ≈ 10–20 GB RAM), not CPU-bound.

**Transient message storage.** Messages persist server-side only until delivered:

```
Assume 20% of messages wait for an offline recipient, average 1 day
50 B × 20% × ~200 B (ciphertext + envelope) ≈ 2 TB/day of hot queue data
```

Tiny — it fits in a replicated in-memory/SSD tier. Contrast with Slack-style retention: 50 B × 200 B ≈ 10 TB/day, ~3.6 PB/year, forever-growing.

**Media.**

```
~5% of messages carry media, average ~300 KB
50 B × 5% × 300 KB ≈ 750 TB/day into blob storage
```

Media dominates storage by ~350×; text dominates message *count*. Design the two paths separately.

## API Design

Client ↔ server runs over one multiplexed WebSocket (or a custom binary protocol — WhatsApp uses a tuned XMPP variant) rather than per-action HTTP:

```
// Client → Server frames
send_message   { client_msg_id, conv_id, ciphertext, media_ref?, sent_at }
ack_delivered  { conv_id, msg_ids[] }
ack_read       { conv_id, msg_ids[] }
subscribe_presence { user_ids[] }
typing         { conv_id, state }

// Server → Client frames
server_ack     { client_msg_id, server_msg_id, server_ts }   // 1 tick
message        { server_msg_id, conv_id, sender, ciphertext }
receipt        { conv_id, msg_ids[], type: delivered|read }  // 2 / blue ticks
presence       { user_id, state, last_seen }
```

Media uses a separate HTTPS path: `POST /media/upload-url` returns a pre-signed blob-store URL; the message then carries only `{ blob_id, decryption_key, sha256 }` — the key travels *inside* the E2E-encrypted payload.

`client_msg_id` is a client-generated UUID: it makes `send_message` idempotent across retries and is the backbone of exactly-once UI semantics.

## Data Model

The server never stores plaintext, so the model is envelopes and queues, not content.

```
messages_inflight (per-recipient inbox queue — the core table)
  recipient_device_id | queue_seq | server_msg_id | conv_id | ciphertext | expires_at
  → partition by recipient_device_id; delete on delivery ack

conversations
  conv_id | type (1:1 | group) | created_at

group_members
  group_id | user_id | role | joined_at        // capped at 1,024 rows/group

devices
  user_id | device_id | identity_key | signed_prekey | one_time_prekeys[]  // Signal key bundle

connection_registry (ephemeral, in Redis or gateway-local gossip)
  device_id → { gateway_id, connected_at, last_heartbeat }
```

Message history lives **on the device** (SQLite), not the server — backups go to user cloud storage encrypted with a user key. The inbox queue is write-heavy, short-lived, and keyed by recipient: Cassandra/Scylla-style LSM stores or an in-memory replicated log (WhatsApp used Mnesia) both fit.

## High-Level Design

Three planes: a **connection plane** (gateways holding sockets), a **routing plane** (chat servers + connection registry), and **storage/media** (inbox queues, blob store, CDN).

```mermaid
flowchart LR
  A[Sender device] -->|WebSocket| GW1[Gateway A]
  B[Recipient device] -->|WebSocket| GW2[Gateway B]
  GW1 --> CS[Chat service]
  CS --> REG[(Connection registry)]
  CS --> INBOX[(Per-user inbox queues)]
  CS -->|recipient online| GW2
  CS -->|recipient offline| PUSH[APNs / FCM push]
  A -.->|HTTPS upload, pre-signed URL| BLOB[(Blob store)]
  BLOB --> CDN[CDN]
  CDN -.->|HTTPS download| B
```

**Connection layer.** Each device holds one long-lived WebSocket to a gateway (sticky via least-connections L4 load balancing). Gateways are dumb: authenticate, terminate TLS, forward frames, run heartbeats (~30–60 s ping/pong with jitter) to detect dead sockets behind NATs. On connect, the gateway writes `device → gateway` into the **connection registry**; that mapping is the system's service discovery — to deliver to device D, look up D's gateway and forward.

**Online vs offline flow.** The full happy path plus receipts:

```mermaid
sequenceDiagram
  participant S as Sender
  participant CS as Chat service
  participant Q as Inbox queue
  participant R as Recipient
  S->>CS: send_message (client_msg_id, ciphertext)
  CS->>Q: append to recipient inbox (durable)
  CS-->>S: server_ack ✓ (1 tick)
  alt recipient online
    CS->>R: message frame via recipient's gateway
  else recipient offline
    CS->>R: push notification (APNs/FCM) → device reconnects, drains queue
  end
  R-->>CS: ack_delivered
  CS->>Q: delete message from inbox
  CS-->>S: receipt ✓✓ (2 ticks)
  R-->>CS: ack_read (on view)
  CS-->>S: receipt (blue ticks)
```

Key ordering decision: the server acks the sender **only after** the message is durably in the inbox queue. Delivery to an online recipient is then just an optimization — the queue is the source of truth, and drain-on-connect handles every offline/crash case with one code path.

**Group fan-out.** Sender uploads one message; a group service reads the member list and fans out to up to 1,024 per-device inbox queues. This is **fan-out-on-write**, and the group-size cap is precisely what keeps it sane: 1,024 × a few devices ≈ a bounded few-thousand queue appends per group message, so no celebrity/hot-key problem exists by construction. (Broadcast "channels" with millions of followers need the opposite — fan-out-on-read — which is why WhatsApp Channels is a separate architecture.)

**Media path.** Upload once to blob storage via pre-signed URL, send the reference + content key inside the E2E payload, recipients download via CDN. Forwarding popular media re-sends only the reference — WhatsApp dedupes identical blobs by hash so a viral video is stored once and served from edge caches.

**E2E encryption (Signal protocol), and what it changes architecturally.** Each device registers an identity key, a signed prekey, and a batch of one-time prekeys. A sender fetches the recipient's key bundle, runs X3DH to establish a session, then the Double Ratchet derives a fresh key per message (forward secrecy + post-compromise security). Groups use "sender keys": each member distributes a symmetric sender key pairwise once, then encrypts each group message a single time with it. Architectural consequences:

- The server becomes a **ciphertext router** — no server-side search, spam ML on content, or server-rendered previews. Abuse detection must use metadata and user reports.
- The server runs a **key-distribution service** (prekey bundles) and must handle one-time-prekey exhaustion.
- Multi-device means **per-device sessions**: "send to Alice" = encrypt separately for each of Alice's registered devices — fan-out multiplies by device count.
- No server-side history: history restore is device-to-device or user-encrypted backup.

## Deep Dives & Bottlenecks

**Multi-device sync.** WhatsApp moved from phone-as-hub (companions proxied through the phone) to true multi-device: every device has its own identity key and its own inbox queue, and the sender's client encrypts per recipient device. Self-sync (your own messages appearing on your other devices) is just fan-out to your *own* other device queues. The tricky part is device add/remove: adding a companion requires re-establishing sessions with every contact, and the security UX ("Alice's security code changed") exists because a malicious server could otherwise inject a fake device — the design leans on clients verifying key changes.

**Ordering guarantees.** Only per-conversation ordering is promised. The inbox queue gives each recipient device a monotonically increasing `queue_seq`; clients render by sequence and detect gaps (a gap triggers a re-fetch before rendering — never show message 8 before 7 arrives). Cross-conversation and cross-recipient ordering are explicitly *not* guaranteed: two members of a group may see interleaved messages from concurrent senders in different orders resolved by server arrival time at the group service, which acts as the per-group sequencer.

> **Deep dive:** Why not client timestamps for ordering? Mobile clocks skew by minutes. Server-assigned sequence at the group/conversation sequencer is the only sane order; client `sent_at` is display metadata only.

**Presence at scale.** Presence is the highest-QPS, lowest-value data in the system — treat it that way. If 400 M online users each have ~200 contacts, naive "notify all contacts on every connect/disconnect" is an 80-billion-edge broadcast storm on every network blip. Tame it with: (1) **subscriptions** — only push presence for conversations currently on screen (typically < 10 subscriptions per user); (2) **debounce** — don't publish offline until a device has been gone ~30 s, absorbing flaps; (3) **eventual, lossy delivery** — presence can be seconds stale and can be dropped under load; it is never queued. Presence lives in a sharded in-memory store with TTLs, fully separate from the message path so a presence overload cannot delay messages.

> **Pitfall:** Putting presence updates on the same brokers/queues as messages. A regional network flap then floods the message path with presence churn exactly when it's most fragile. Isolate them — different topics, different backpressure, different SLOs.

**Connection storms on network flaps.** A mobile carrier hiccup or a gateway crash disconnects millions of devices that all reconnect at once — each reconnect costing a TLS handshake, auth, registry write, and inbox drain. Defenses: client **exponential backoff with jitter** (mandatory, spec it in the protocol); TLS **session resumption / 0-RTT** to cut handshake cost; gateways **shedding load** by accepting connections but deferring inbox drains; registry writes batched; and deliberate **connection draining** (slow, staggered disconnects) before gateway deploys so you never self-inflict the storm. This is a thundering-herd problem where the herd is 10 M TCP handshakes — call it by name.

**Hot inbox partitions.** A user added to many active groups concentrates writes on one inbox partition. Mitigate with per-recipient write batching at the group service and rate-limiting group message velocity — and note the cap (1,024) again bounds the worst case.

## Trade-offs

| Decision | Chosen | Alternative | Why |
|---|---|---|---|
| Server history | Transient, delete-on-delivery | Permanent store (Slack) | Privacy + ~350× less storage; costs server-side search & easy multi-login |
| Group fan-out | Fan-out-on-write to inboxes | Fan-out-on-read | Bounded by 1,024 cap; instant delivery; read path stays one queue |
| Delivery | At-least-once + client dedup | Exactly-once transport | Exactly-once over flaky mobile links is a myth; idempotent `client_msg_id` is cheap |
| Transport | Single persistent WebSocket/XMPP | HTTP long-polling | Battery + latency; polling at 1 B DAU melts radios and servers |
| Encryption | E2E (Signal) | TLS-only server-readable | Product/privacy stance; you give up server-side features and own key distribution |
| Ordering | Per-conversation sequencer | Global/causal order | Global order is unneeded and unscalable; per-group sequencer is enough |
| Presence | Lossy, subscription-based | Reliable broadcast to all contacts | 80 B-edge storms otherwise; staleness is acceptable for presence |

## Interview Follow-up Questions

**"How do you deliver to a user connected to a different gateway than the sender?"**
The connection registry maps `device → gateway`. The chat service looks up the recipient's gateway and forwards over the internal mesh; if the lookup is stale (device just moved), the forward fails, the message stays safely in the inbox queue, and the drain-on-reconnect path delivers it.

**"A message shows one tick but never two — walk through where it can be stuck."**
One tick means it's durable in the recipient's inbox queue. Either the recipient is offline (waiting on push + reconnect), the push was throttled by APNs/FCM, or the recipient's device drained it but its `ack_delivered` was lost — the ack is retried on next connect, and the sender's dedup on receipt IDs makes the retry harmless.

**"Why cap groups at 1,024 instead of supporting million-member groups?"**
The cap bounds fan-out-on-write cost (~few thousand queue appends worst case) and bounds sender-key redistribution when membership changes. Million-member broadcast is a different product (Channels) built on fan-out-on-read with server-held (or differently encrypted) content.

**"How does E2E encryption survive a user getting a new phone?"**
It deliberately doesn't — new device means new identity keys, sessions re-established via fresh X3DH, and contacts see a "security code changed" notice. History returns only from user-encrypted backup or device-to-device transfer, because the server never had plaintext.

**"What happens when your Redis-based connection registry loses a shard?"**
Deliveries to devices on that shard fall back to the offline path — messages sit in inbox queues and push notifications fire, so nothing is lost, only slowed. Gateways re-register their connections on registry recovery (heartbeat-driven repair), making the registry a soft-state cache rebuildable from live sockets.

**"How would you implement 'typing…' without hurting the message path?"**
Same treatment as presence: fire-and-forget frames, only routed if the peer has that conversation open, never persisted, first thing shed under load. It rides the existing socket so it costs no extra connections.

**"Your p99 delivery latency spikes every day at 8 PM local time in India. What do you look at?"**
Peak concurrent connections and fan-out load: gateway memory/accept-queue saturation, inbox-queue hot partitions from active groups, and push-provider throttling. Fixes: regional gateway capacity, batching group appends, and verifying presence traffic is isolated so churn isn't stealing message-path capacity.

**"Interviewer pushes: 'Just use Kafka as the message bus for delivery.'"**
Kafka gives partition-ordered durable logs, but per-user consumption at 1 B users doesn't map to Kafka consumer groups (you'd need billions of low-throughput consumers/offsets). A per-recipient inbox queue in an LSM store or replicated in-memory log matches the access pattern: append by anyone, drain by one device, delete on ack. Kafka fits better *behind* the chat service for analytics and cross-DC replication.

## Resources

- [The WhatsApp Architecture Facebook Bought for $19 Billion — High Scalability](http://highscalability.com/blog/2014/2/26/the-whatsapp-architecture-facebook-bought-for-19-billion.html) — the canonical breakdown of the Erlang/FreeBSD stack and the ~1M-connections-per-box tuning behind the capacity math above.
- [Rick Reed — "That's 'Billion' with a B: Scaling to the Next Level at WhatsApp" (Erlang Factory 2014)](https://www.youtube.com/watch?v=c12cYAUTXXs) — first-hand talk on gateway tuning, Mnesia, and what actually broke at scale.
- [1 Million Is So 2011 — WhatsApp Engineering Blog](https://blog.whatsapp.com/1-million-is-so-2011) — the original post on hitting 1M+ concurrent connections on a single server, with real kernel tuning detail.
- [WhatsApp Encryption Overview Whitepaper](https://www.whatsapp.com/security/WhatsApp-Security-Whitepaper.pdf) — the primary source for X3DH, Double Ratchet, and sender keys as actually deployed, including multi-device.
- [Signal Protocol Documentation](https://signal.org/docs/) — the underlying protocol specs (X3DH, Double Ratchet, Sesame for multi-device) worth skimming before claiming "we use Signal protocol" in an interview.
- [Design a Chat System — ByteByteGo / Alex Xu](https://bytebytego.com/courses/system-design-interview/design-a-chat-system) — a clean interview-shaped walkthrough of the same problem; good for rehearsing the 45-minute narrative arc.
- [Building Facebook Messenger — Meta Engineering](https://engineering.fb.com/2011/08/12/android/building-facebook-messenger/) — the MQTT-based contrast design; useful for the "why persistent connections, why not HTTP" discussion.
