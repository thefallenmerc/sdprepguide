---
title: "Design an Online Presence System"
description: "Online/offline indicators for 100M concurrent users: heartbeat protocol math, Redis TTL state, subscription-scoped fan-out, flap debouncing, and reconnect storms."
order: 3
status: complete
chapterType: problem
difficulty: intermediate
tags: [presence, heartbeat, redis, pubsub, fan-out]
companies: [Meta, Slack, Microsoft, Atlassian, LinkedIn]
---

## Problem Statement

Design the green dot: online/offline indicators and "last seen" timestamps for every user's contacts in a chat application at WhatsApp/Slack scale.

This looks like a one-sprint feature and is routinely handed to senior candidates precisely because the naive design collapses immediately. Presence is the highest-write-volume subsystem in a chat product: every connected user generates state forever (heartbeats), most of that state changes constantly (mobile networks flap), and every change potentially interests hundreds of watchers. Message traffic is bounded by human typing speed; presence traffic is bounded only by connection count.

The saving grace — and the design's central lever — is that presence is **lossy-tolerant**. Nobody files a bug because a green dot appeared eight seconds late. A strong candidate exploits that tolerance ruthlessly: approximate everything, debounce everything, and never do work for a status nobody is looking at.

> **Interview tip:** Open with "presence is a lossy, write-heavy, eventually-consistent problem — I will trade accuracy for cost at every layer." That one sentence tells the interviewer you understand why this question exists.

## Functional Requirements

- **Online/offline status** — a user is online while at least one of their devices holds a live connection; offline otherwise.
- **Last seen** — when offline, show the timestamp of the last activity (minute granularity is fine).
- **Subscriptions** — a client receives push updates only for contacts it is currently displaying (open chat list / open conversation), not its whole address book.
- **Batch read** — on opening the chat list, fetch presence for ~50–100 visible contacts in one call.
- **Privacy controls** — hide last-seen from everyone / non-contacts / specific users, with WhatsApp's reciprocity rule: hide yours and you can't see others'.
- **Multi-device merge** — phone, laptop, and tablet states merge into one user-level status.

Out of scope (say so): typing indicators (same pipes, shorter TTL), rich statuses ("in a meeting" — that's calendar data, not connectivity).

## Non-Functional Requirements

- **Freshness**: status changes visible to watchers within ~5–10 s; last-seen may lag by up to a minute.
- **Scale**: 500 M daily actives, **100 M concurrent connections** at global peak.
- **Cost linearity**: heartbeat and fan-out cost must scale with *connections* and *visible watchers*, never with contacts² or total registered users.
- **Availability over consistency**: a stale green dot for 30 s is acceptable; presence must never destabilize the message path that shares its connections.
- **Battery/bandwidth respect**: heartbeat traffic on mobile radios must be minimal and piggybacked wherever possible.

## Capacity Estimation

Work the arithmetic out loud — the numbers *are* the design.

**Heartbeat ingest.** Clients heartbeat every 30 s with ±5 s random jitter (jitter prevents synchronized spikes after mass reconnects):

```
100 M concurrent ÷ 30 s  ≈ 3.3 M heartbeats/s, steady state
```

Naively translating each heartbeat into a Redis `SET … EX 60` means **3.3 M writes/s just to say "nothing changed."** The fix: heartbeats terminate at the connection gateway, which already holds the TCP connection state. The gateway refreshes central state on a slower cadence and only publishes on actual *transitions*.

**Transition rate (the real write load).**

```
Average session length ≈ 30 min
Connects:    100 M ÷ 1,800 s ≈ 55 K/s
Disconnects: symmetric       ≈ 55 K/s
→ ~110 K genuine transitions/s (vs 3.3 M heartbeats/s — a 30× reduction)
```

**Fan-out.** Only sessions actively watching a user should hear about them:

```
Average watchers-with-that-contact-on-screen ≈ 5 (not the 200-contact address book)
110 K transitions/s × 5 subscribed watchers ≈ 550 K notifications/s cluster-wide
```

Had we pushed to all ~200 contacts regardless of visibility: 110 K × 200 = 22 M pushes/s — a 40× cost for dots nobody sees. Subscription scoping is the single biggest lever in the design.

**Storage.**

```
Per-user record: user_id (8 B) + status (1 B) + last_seen (8 B) + device bitmap (2 B)
≈ 20 B payload → ~100 B with Redis key/overhead
500 M users × 100 B ≈ 50 GB → one modest Redis Cluster (e.g., 10 shards × 8 GB)
```

Presence state is small; the problem was never storage — it's write and fan-out *rates*.

## API Design

Presence rides the existing chat WebSocket — see [Design WhatsApp](/courses/system-design/messaging-and-realtime/design-whatsapp/) for the gateway tier itself; a second long-lived connection per app would double the most expensive resource in the fleet for no benefit.

**WebSocket frames (client → server):**

```json
{ "type": "heartbeat" }                                  // every 30s ± jitter
{ "type": "presence_subscribe",   "user_ids": ["u42", "u77"] }
{ "type": "presence_unsubscribe", "user_ids": ["u42"] }
```

**Server → client push:**

```json
{ "type": "presence_update", "user_id": "u42",
  "status": "offline", "last_seen": 1765912345 }
```

**HTTP (lazy pull on screen open):**

```
GET /v1/presence?user_ids=u42,u77,u91      → batch statuses (privacy-filtered)
PUT /v1/settings/presence                  → { "last_seen_visibility": "contacts" }
```

Subscriptions are **session-scoped and server-expired**: they die with the connection and carry their own TTL (~10 min, refreshed while the UI stays visible), so a crashed app can never leak a subscription that generates fan-out forever.

> **Pitfall:** Letting clients subscribe to arbitrary user IDs turns presence into a stalking API. Authorize every subscribe against the contact relationship *and* the target's privacy settings at subscribe time — and re-check on privacy changes, not just at read time.

## Data Model

**Redis (source of truth for live status):**

```
presence:{user_id} → { status, last_seen, devices } , TTL 60 s
```

The TTL is the elegance: online is defined as "key exists." Gateways refresh the TTL while heartbeats flow; if a gateway box dies or a phone falls off the network, missed refreshes let the key expire and the user *becomes* offline with zero cleanup code. Two missed 30 s heartbeats = 60 s TTL.

**Durable last-seen (Postgres/Cassandra, async):**

```
user_id | last_seen_at | visibility_setting
```

Written lazily (batched, once per disconnect or every few minutes) — last-seen tolerates minutes of staleness and must survive Redis restarts; live status doesn't need to.

**Watcher registry** — two-level, mirroring the fan-out path:

```
watchers:{user_id} → Redis SET of gateway_ids (which boxes care)
gateway-local map  → target_user_id → [local session_ids]
```

Publishing a transition touches the small gateway-ID set once per box; each gateway fans out to its own sessions from memory. Per-session detail never hits central storage.

## High-Level Design

```mermaid
flowchart LR
  C1[Mobile client] -->|WS + heartbeats| GW1[Gateway A]
  C2[Watcher client] -->|WS, subscribed to u42| GW2[Gateway B]
  GW1 -->|transitions only| PS[Presence service]
  PS --> R[(Redis Cluster<br/>presence keys, TTL 60s)]
  PS -->|publish u42 events| PUB[Pub/Sub]
  PUB -->|only gateways in watchers set| GW2
  GW2 -->|presence_update frame| C2
  PS -.->|async batched last_seen| DB[(Durable store)]
```

The flow, narrated:

1. **Connect** — client authenticates on a gateway; gateway writes `presence:{uid}` with TTL and notifies the presence service, which publishes `online` to subscribed gateways.
2. **Steady state** — heartbeats terminate at the gateway (cheap in-memory timer resets). The gateway refreshes the Redis TTL roughly every 30 s per user — refreshes, not transitions, so nothing is published.
3. **Disconnect** — clean close ⇒ transition handled immediately (after a debounce, below). Dirty drop ⇒ heartbeat timeout at the gateway, or ultimately Redis TTL expiry as the backstop.
4. **Read** — opening a chat list issues one batch `GET`; live updates then arrive only via subscriptions. This lazy-pull-then-subscribe hybrid means users nobody is looking at cost nothing beyond one small Redis key.

```mermaid
sequenceDiagram
  participant P as Phone (u42)
  participant G as Gateway
  participant R as Redis
  participant W as Watcher's gateway
  P->>G: heartbeat (t=0s)
  G->>R: EXPIRE presence:u42 60
  Note over P: phone battery dies (t=10s)
  Note over G: t=45s no heartbeat → local timeout
  G->>G: start 30s offline debounce
  Note over G: t=75s still gone → confirm
  G->>R: DEL presence:u42, set last_seen
  G->>W: publish offline(u42)
  W-->>W: push to subscribed sessions (~75-90s after death)
```

> **Deep dive:** Why not skip Redis and keep presence purely in gateway memory (Discord's Elixir sessions and WhatsApp's Erlang processes work this way)? In-memory is cheaper and faster, but batch reads must then be scatter-gathered from whichever box owns each user, and a gateway crash silently loses state for a million users. Redis-with-TTL gives one place to batch-read and automatic crash cleanup. Hybrid is the pragmatic answer: gateway memory is the hot path, Redis is the queryable snapshot — exactly the split LinkedIn describes in its presence platform.

## Deep Dives & Bottlenecks

**Flapping connections.** A phone crossing between Wi-Fi and LTE can disconnect/reconnect every few seconds. Unfiltered, one commuter emits dozens of transitions per minute, each fanned to every watcher — and the green dot strobes. Apply **hysteresis, asymmetrically**: publish *online* immediately (users expect instant appearance), but hold *offline* in a pending state for a 30 s debounce window. If the user returns within the window, cancel the transition — watchers never saw it. This alone typically cuts published transitions several-fold, and it's why real presence products feel "slow to go offline" but instant to come online.

**Thundering herd on mass reconnect.** A gateway box holding 1 M connections dies. 1 M clients reconnect at once, producing 1 M near-simultaneous online transitions plus 1 M subscription re-registrations, then a matching offline wave from the dead box's timeouts. Defenses, layered: (1) client reconnect with **exponential backoff + full jitter** spreads the wave over tens of seconds; (2) the debounce window means most of these users never published offline — so suppress the redundant online publish for anyone still marked online in Redis; (3) rate-limit publishes per user (max ~1 transition per 30 s to watchers); (4) under regional-scale reconnects, shed load by degrading to pull-only — clients still see fresh presence on screen-open, push resumes when the storm passes. Presence is the *first* thing to brown-out, by design, because it's the least important.

**Fan-out hot spots.** Subscription scoping caps normal fan-out, but a celebrity with 100 K concurrent profile-viewers still turns one transition into 100 K pushes. Cap the watcher set: beyond ~N thousand subscribers, stop pushing for that user and mark them pull-only (their status refreshes when watchers' screens refresh). Nobody can tell.

**Privacy enforcement.** Filter in *both* paths: batch reads consult the target's visibility setting, and the fan-out layer drops updates to unauthorized watchers. Enforce reciprocity server-side. The classic bug: a user hides last-seen, but watchers subscribed *before* the change keep receiving live transitions — privacy changes must eagerly revoke existing subscriptions, not just gate new ones.

**Cross-device merge.** Track a device bitmap inside the presence record; user status = OR over devices, `last_seen` = max. Guard the ordering race: laptop disconnects *after* the phone connects — the laptop's offline must not clobber the phone's online. Per-device state with a merge on read/publish, rather than one shared boolean, eliminates the race.

**Cross-region.** Route presence writes to the user's home region and let watchers' queries follow (as WhatsApp routes chats). Replicating 110 K transitions/s to every region for the rare cross-region watcher is cost without benefit; accept +100 ms for intercontinental presence reads.

> **Pitfall:** Deriving presence from Redis keyspace expiry notifications feels clever — `EXPIRED` events fire the offline fan-out for free. But keyspace notifications are fire-and-forget pub/sub: any subscriber hiccup silently loses events and users stick online forever. Treat TTL expiry as a *correctness backstop*; drive publishes from gateway-observed timeouts, and reconcile with a periodic scan.

## Trade-offs

| Decision | Option A | Option B | Call |
|---|---|---|---|
| Update delivery | Push to all contacts: instant, 22 M pushes/s | Pull on view: near-free, stale between polls | **Hybrid** — lazy pull on screen-open + push only to subscribed (visible) watchers |
| Liveness signal | Short TTL (30 s): fast offline detection, 2× heartbeat battery/QPS cost | Long TTL (5 min): cheap but "ghost online" for minutes | **60 s TTL + 30 s heartbeat**, gateway timeout as primary, TTL as backstop |
| State home | Gateway memory only: cheapest, scatter-gather reads, crash amnesia | Redis TTL keys: batch reads, auto-expiry, +3.3 M ops/s if naive | **Both** — gateway hot path, Redis snapshot refreshed per-user ~30 s |
| Offline latency | Publish instantly: accurate, amplifies flaps | 30 s debounce: suppresses flaps, "slow" offline | **Debounce offline, instant online** — asymmetric hysteresis |
| Last-seen precision | Exact seconds | Bucketed "last seen recently" | **Bucket it** — cheaper writes and a deliberate privacy feature |

## Interview Follow-up Questions

**"A user's phone battery dies mid-chat — walk me through exactly when each contact sees them go offline."** No clean disconnect, so: last heartbeat at t=0, gateway timeout fires ~t+45 s, 30 s debounce holds until ~t+75 s, then the offline transition publishes to subscribed watchers — visible ~75–90 s after death. Contacts *not* currently viewing them see it whenever they next open the chat list. Redis TTL expiry (~t+60 s) backstops the case where the gateway died too.

**"How do you avoid 3.3 M heartbeats/s becoming 3.3 M Redis writes/s?"** Terminate heartbeats at the gateway that already owns the connection; it resets an in-memory timer and refreshes the Redis TTL at most once per ~30 s per user. Central publishes happen only on transitions (~110 K/s) — a 30× reduction, and the transition rate is further shaved by flap debouncing.

**"Why subscriptions instead of pushing to a user's full contact list?"** Do the math: 110 K transitions/s × 200 contacts = 22 M pushes/s, ~97% for dots not on any screen. Subscribing only visible watchers (~5 average) yields 550 K/s. Cost must track *attention*, not the social graph.

**"What changes if presence must be accurate — say, routing support tickets only to online agents?"** The lossy assumptions all flip: dedicated heartbeats at 5–10 s with explicit acks, no offline debounce (route away fast; a false-offline is safe, a false-online strands a customer), durable replicated state instead of TTL-expiry, and an explicit reconciliation loop. Same shape, different SLO — say out loud that the *product tolerance*, not the architecture, was doing the heavy lifting.

**"Two devices: laptop disconnects right after the phone connects — can the user flicker offline?"** Only if status is a single boolean, where the laptop's late offline overwrites the phone's online. Keep per-device entries and compute user status as the OR at publish time; the laptop's event just clears one bit and the merged status stays online, so nothing publishes.

**"Your pub/sub tier drops messages during a network blip — how do watchers recover?"** By design, lazily: presence pushes are fire-and-forget with no redelivery. Clients refresh via batch pull whenever a conversation or the chat list regains focus, and subscriptions re-register on reconnect, so staleness is bounded by user attention. Building acks and replay into presence would be paying exactly-once prices for a lossy product.

**"How would you add typing indicators on top of this?"** Same subscription pipes, more aggressive decay: publish only to participants of the open conversation, TTL ~5 s, client-side expiry with no server offline event, and drop them entirely under load shedding. Typing is presence with an even looser SLO.

## Resources

- [LinkedIn Engineering — Now You See Me, Now You Don't: LinkedIn's Real-Time Presence Platform](https://engineering.linkedin.com/blog/2018/01/now-you-see-me--now-you-dont--linkedins-real-time-presence-platf) — the closest public writeup to this exact chapter: heartbeats, jitter, and periodic-refresh vs transition-publish, with real numbers.
- [Slack Engineering — Real-time Messaging](https://slack.engineering/real-time-messaging/) — how Slack's gateway/channel-server tier carries presence and events, and what changed as shared channels broke the "one team, one server" assumption.
- [Discord — How Discord Scaled Elixir to 5,000,000 Concurrent Users](https://discord.com/blog/how-discord-scaled-elixir-to-5-000-000-concurrent-users) — sessions-as-processes and the lazy guild-member approach: the in-memory alternative to Redis-backed presence, including its fan-out hot spots.
- [WhatsApp Blog — 1 Million Is So 2011](https://blog.whatsapp.com/1-million-is-so-2011) — the 2M-connections-per-box milestone underlying every per-gateway number in this chapter.
- [Rick Reed — That's "Billion" with a B: Scaling to the Next Level at WhatsApp (YouTube)](https://www.youtube.com/watch?v=c12cYAUTXXs) — Erlang-level detail on connection servers and why presence/heartbeat traffic dominates the wire.
- [Redis Docs — Keyspace Notifications](https://redis.io/docs/latest/develop/pubsub/keyspace-notifications/) — read the delivery-semantics section before proposing expiry-driven offline events; it states the fire-and-forget caveat this chapter warns about.
