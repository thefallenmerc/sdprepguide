---
title: "Design a Notification System"
description: "Multi-channel notification platform: queue-based fan-out, per-channel workers, idempotency, rate limiting, and provider failover."
order: 2
status: complete
chapterType: problem
difficulty: intermediate
tags: [fan-out, queues, push-notifications, idempotency]
companies: [Meta, Amazon, Uber, Swiggy]
---

## Problem Statement

Design the notification platform for a large consumer app (think Swiggy order updates, Uber driver-arriving pings, Meta friend activity): a single internal service that any product team can call to reach users over **push (APNs/FCM), email, SMS, and in-app**, respecting user preferences, without spamming anyone, and with delivery guarantees strong enough that "your OTP never arrived" is an incident, not a shrug.

The trap in this problem is treating it as "call Firebase from the API." The real system is a pipeline: ingestion → preference/rendering decisions → per-channel delivery with independent failure characteristics → feedback loop of delivery receipts.

## Functional Requirements

- **Send API** for internal services: transactional (OTP, order status), promotional (offers), and system notifications.
- **Multi-channel**: push, email, SMS, in-app inbox; a logical notification may fan out to several channels with per-channel templates.
- **Templates**: content teams manage localized templates; callers pass a template ID + variables, never raw copy.
- **User preferences**: per-category and per-channel opt-in/out, quiet hours, frequency caps.
- **Scheduling & batching**: send later, and digest low-priority events ("12 people liked your post").
- **Tracking**: per-notification delivery status, opens/clicks, exposed to product analytics.

Out of scope: the chat/DM system itself, marketing-campaign audience building (we accept a recipient list or segment ID).

## Non-Functional Requirements

- **Transactional latency**: OTP/SMS end-to-end p99 < 5 s; order-status push < 30 s. Promotional traffic can lag minutes.
- **At-least-once delivery** into each channel provider, with dedupe so users don't see duplicates — exactly-once to a phone is impossible, exactly-once *visible effect* is the goal.
- **Scale**: ~500 M notifications/day baseline with 10× broadcast spikes.
- **Isolation**: a promo blast must never delay OTPs (priority lanes); one channel provider melting down must not block other channels.
- **Auditability**: every notification's lifecycle queryable for ~30 days.

## Capacity Estimation

- 500 M notifications/day ÷ 86,400 s ≈ **5,800/s average**; diurnal peak ×3 ≈ **17 K/s sustained peak**.
- **Fan-out amplification**: one logical send averages 1.8 channel deliveries (push + in-app typical, email for digests) → ~31 K channel-deliveries/s at peak.
- **Broadcast spike**: a push to a 50 M-user segment, required to drain in 10 minutes → 50 M / 600 s ≈ **83 K sends/s** just for that campaign — 5× normal peak. This single number justifies the queue-based design: absorb in the queue, drain at provider-safe rates.
- **Ingest API QPS**: callers batch (up to 1000 recipients/request), so 17 K sends/s ≈ **2–5 K API QPS**.
- **Storage**: status record ≈ 500 bytes × 500 M/day = **250 GB/day**; ×30 days retention ≈ 7.5 TB in a wide-column store (Cassandra-style, partitioned by user, clustered by time). Analytics events (sent/delivered/opened, ~3/notification × 200 B) ≈ 300 GB/day to the events pipeline.
- **Device tokens**: 200 M devices × ~200 B ≈ 40 GB — fits comfortably in a cache-backed table; token lookup is on every push send, so cache it (read QPS ≈ send QPS).

## API Design

```
POST /v1/notifications
{
  "idempotency_key": "order-svc:order-9812:delivered",
  "recipients": ["user_123", ...] | {"segment_id": "seg_abc"},
  "template_id": "order_delivered_v3",
  "variables": {"order_id": "9812", "eta": "10 min"},
  "channels": ["push", "in_app"],        // optional; template has defaults
  "priority": "transactional",            // transactional | high | bulk
  "ttl_seconds": 3600,                    // drop if undeliverable past this
  "send_at": null                         // optional schedule
}
-> 202 { "notification_id": "ntf_01H..." }

GET  /v1/notifications/{id}/status        // per-recipient, per-channel states
PUT  /v1/users/{id}/preferences           // category × channel matrix, quiet hours
POST /v1/templates                        // content-team CRUD, versioned
```

Key decisions to narrate: the API is **async (202)** — acceptance means "durably enqueued," not "delivered"; the **idempotency key is caller-supplied**, so a retried RPC from the order service can't double-notify; `priority` selects the queue lane; `ttl_seconds` prevents stale pushes ("driver arriving!" delivered an hour late is worse than nothing).

## Data Model

| Table | Key fields | Notes |
|---|---|---|
| `templates` | template_id, version, channel → {title, body, locale variants} | Immutable versions; sends pin a version |
| `user_preferences` | user_id → {category × channel matrix, quiet_hours, timezone, frequency_cap} | Read on every send → cache aggressively |
| `device_tokens` | user_id → [{token, platform, app_version, last_seen}] | Multiple devices per user; pruned on provider feedback |
| `notification_status` | (user_id, notification_id, channel) → state, timestamps | States: enqueued → rendered → sent → delivered → opened / failed / suppressed |
| `idempotency_keys` | key → notification_id, TTL 24–48 h | Redis SETNX or DB unique index |
| `digest_buffer` | (user_id, category) → pending event list | Flushed on schedule or threshold |

`notification_status` is the write-heavy table (every state transition); partition by `user_id` so "show me this user's recent notifications" (in-app inbox + support debugging) is a single-partition query.

## High-Level Design

```mermaid
flowchart LR
  P1[Order service] --> API[Notification API]
  P2[Marketing service] --> API
  API --> IK[(Idempotency store)]
  API --> Q1[[Priority queue: transactional]]
  API --> Q2[[Queue: bulk / campaigns]]
  Q1 --> FO[Fan-out & preference engine]
  Q2 --> FO
  FO --> PR[(Preferences + tokens cache)]
  FO --> QP[[push queue]]
  FO --> QE[[email queue]]
  FO --> QS[[sms queue]]
  FO --> QI[[in-app queue]]
  QP --> WP[Push workers] --> APNS[APNs / FCM]
  QE --> WE[Email workers] --> SES[SES / SendGrid]
  QS --> WS[SMS workers] --> TW[Twilio / regional SMS]
  QI --> WI[In-app workers] --> INB[(Inbox store + WebSocket push)]
  WP --> ST[(Status store)]
  WE --> ST
  WS --> ST
  WI --> ST
  APNS -.receipts / token feedback.-> FB[Feedback consumer] --> PR
  ST --> AN[Analytics pipeline]
```

Flow: the API validates, claims the idempotency key, persists the request, and enqueues — nothing synchronous beyond that. The **fan-out/preference engine** is the brain: it expands segments to users, evaluates the preference matrix (opted out? → terminal state `suppressed`, still recorded for audit), applies quiet hours and frequency caps, picks channels, renders templates, and emits one message per (user, channel) onto the channel queue. **Per-channel workers** are dumb, rate-limited senders — all product logic stays upstream so channel workers can be scaled and throttled purely by provider constraints.

Why queues between every stage: (1) the broadcast math above — 83 K/s spikes drain at provider-safe rates; (2) failure isolation — SMS provider down means the SMS queue backs up while push flows; (3) priority — transactional and bulk are separate queues with separate worker pools, so a campaign can never starve OTPs (Kafka topics per priority×channel, or SQS with separate queues).

Delivery reliability at the worker level:

```mermaid
sequenceDiagram
  participant Q as push queue
  participant W as Push worker
  participant D as Dedupe (Redis)
  participant F as FCM/APNs
  participant S as Status store
  Q->>W: message (user, ntf_id, payload)
  W->>D: SETNX send:ntf_id:user:push
  alt already sent
    D-->>W: exists
    W->>Q: ack (duplicate, drop)
  else first attempt
    W->>F: send(token, payload)
    alt success
      F-->>W: message_id
      W->>S: state=sent
      W->>Q: ack
    else 429 / 5xx
      W->>Q: nack -> retry queue (exp backoff + jitter)
      Note over W,Q: attempt > max -> DLQ + alert
    else invalid token
      W->>S: state=failed(token_invalid)
      W->>W: mark token stale, ack (no retry)
    end
  end
```

The queue gives **at-least-once**; the Redis `SETNX` before send gives **effective dedupe**, closing the double-send window to a crash between provider-send and ack (rare, and providers like FCM additionally honor a `collapse_key`). Retries use exponential backoff with jitter and a **retry-count budget bounded by TTL**; exhausted messages land in a **dead-letter queue** that pages on depth, preserving the payload for replay after the incident.

> **Interview tip:** Say "at-least-once plus idempotent consumers" rather than promising exactly-once. Then show the two dedupe layers: caller idempotency key at the API (dedupes caller retries) and per-(notification, user, channel) key at the worker (dedupes queue redelivery). Interviewers probe exactly this distinction.

**Not spamming users** is a feature, not a nicety:

- **Frequency caps / rate limiting per user**: sliding-window counter in Redis (e.g. max 5 promos/day); transactional traffic bypasses it. Suppressions are recorded, not silently dropped.
- **Digest batching**: low-priority events accumulate in the digest buffer and flush on a schedule (hourly/daily in the user's timezone) or count threshold, rendering one "12 new likes" instead of twelve pushes.
- **Quiet hours**: evaluated in the *user's* timezone at fan-out; bulk messages are rescheduled to the window end, transactional ones pass through.

**Tracking**: workers write `sent`; provider webhooks/receipts (APNs delivery, SES bounces, Twilio DLRs) write `delivered`/`bounced`; SDK beacons write `opened`/`clicked`. These flow through the analytics pipeline for per-template funnel metrics — and close the loop operationally: bounce and invalid-token feedback prunes bad addresses/tokens automatically.

## Deep Dives & Bottlenecks

> **Deep dive:** **Thundering herd on a breaking-news broadcast.** A 50 M-user push has three distinct herds. (1) *Fan-out*: expanding one campaign into 50 M messages — do it in the fan-out tier by streaming the segment in user-ID ranges across parallel workers, never materializing 50 M rows in one process. (2) *Provider send*: token-bucket rate limiters per provider connection (FCM/APNs accept high throughput over HTTP/2 multiplexed connections, but you still smooth to avoid 429 storms). (3) The nastiest: the *echo herd* — millions of devices receive the push and simultaneously open the app, hammering your feed/API tier. Mitigate by jittering delivery over a few minutes for non-urgent broadcasts, putting a random client-side delay in the SDK's payload-fetch, and pre-warming caches/CDN for the content the push links to. Naming the echo herd is a strong senior signal — most candidates stop at the send path.

> **Deep dive:** **Provider outage and failover.** Treat each provider as a failure domain with a **circuit breaker** keyed on error/latency rates. On open: for SMS/email, fail over to a secondary provider (Twilio → regional aggregator; SES → SendGrid) with per-provider template quirks handled in the worker. For push there is no substitute for APNs/FCM — so degrade by channel: transactional pushes past TTL escalate to SMS if the category allows; others wait in the (durable, cheap) queue. Watch the **backlog-drain herd**: when the provider recovers, draining a 30-minute backlog at full speed both re-triggers 429s and delivers stale notifications — drain with ramped rate limits and drop past-TTL messages.

> **Pitfall:** **Token invalidation.** Device tokens die constantly — app uninstalls, OS refresh, user switches phones. APNs returns 410 `Unregistered`; FCM returns `UNREGISTERED`. If you don't consume this feedback and prune, your token table grows dead weight, broadcast cost inflates, send-failure metrics drift so real incidents hide in noise, and Apple can throttle senders that keep hitting dead tokens. Prune on feedback, refresh tokens on app launch, and expire tokens with `last_seen` older than ~60–90 days.

> **Pitfall:** **Retrying non-idempotent effects.** A retry after a *rendering* failure must not re-run side effects upstream (e.g. incrementing "notifications sent" counters, charging per-SMS budgets). Make every stage idempotent on the notification ID, not just the final send.

Other bottlenecks: **preference-cache stampede** during fan-out (50 M preference lookups — bulk-fetch with request coalescing), **status-store write amplification** (every state transition ×500 M/day; batch writes, or accept eventual consistency and write through the analytics stream), and **segment expansion** for campaigns (precompute segment membership offline; fan-out should stream user IDs, not run live queries).

## Trade-offs

| Decision | Chosen | Alternative | Why |
|---|---|---|---|
| API semantics | Async 202 + status endpoint | Sync send | Sync couples caller latency to provider latency; async absorbs spikes |
| Delivery guarantee | At-least-once + dedupe | Best-effort / exactly-once | Best-effort loses OTPs; exactly-once is unachievable across third-party providers |
| Fan-out placement | Central preference engine before channel queues | Logic in channel workers | One place for preference/cap logic; workers stay provider-shaped and independently throttleable |
| Priority isolation | Separate queues + worker pools | Single priority-field queue | Head-of-line blocking is structural with one queue; separate pools give hard isolation |
| Broadcast fan-out | Fan-out on write (materialize per-user messages) | Fan-out on read (in-app pulls) | Push channels require per-device sends anyway; in-app inbox can hybridize for mega-broadcasts |
| Status storage | Wide-column, user-partitioned, 30-day TTL | Relational | Write throughput (~20 K rows/s with transitions) and natural TTL expiry favor LSM stores |

The honest cost of this design is operational surface: N queues × M channels, per-provider rate limits and circuit breakers, and a preference cache that must stay fresh. For a small product, a single queue + one worker + Firebase covers 90% — say when you'd *not* build this.

## Interview Follow-up Questions

1. **How do you guarantee an OTP is never delayed by a marketing blast?** Hard isolation: separate queues and separate worker pools per priority class, plus per-provider rate-limit budgets reserved for transactional traffic. Priority fields within one queue don't work — a deep backlog still blocks the consumer.
2. **A user gets the same push twice — walk through every place that could happen.** Caller retried without idempotency key (API-level key catches it), queue redelivered after worker crash (worker SETNX catches it), crash between provider-send and ack (window closed by FCM collapse keys / client-side dedupe on notification ID), or two devices — which is correct behavior, not a duplicate.
3. **How does in-app differ from push?** In-app is first-party: write to an inbox store, notify live sessions over WebSocket/SSE, and unread state syncs on next open — no third-party provider, no token management, and it's the reliable fallback when push permission is denied (~40% of users on iOS).
4. **Where do you enforce quiet hours for a global user base?** At fan-out time, in the user's stored timezone, with the message *rescheduled* (not dropped) to the window's end — and re-checked at send time if it sat in a backlog across the boundary.
5. **The SMS provider is up but silently dropping 30% of messages — how do you detect it?** Delivery-receipt (DLR) rate per provider, not send-success rate: alert when delivered/sent ratio drops against baseline. This is why the feedback loop is part of the core design, not analytics garnish.
6. **How would you send "your driver is arriving" reliably within seconds?** Transactional lane end-to-end, TTL ~120 s, skip digesting/caps, pre-established HTTP/2 connections to APNs/FCM, and fall back to SMS on push failure — plus in-app real-time channel when the app is foregrounded, which is both faster and more reliable than push.
7. **Estimate the queue backlog if FCM is down for 10 minutes at peak.** Peak push ≈ 20 K/s × 600 s = 12 M messages ≈ 12 M × 2 KB = 24 GB — trivial for Kafka. The real problem is drain policy on recovery: ramped rates and TTL-based dropping, or you re-create the outage.
8. **How do templates avoid breaking mid-campaign?** Versioned immutable templates; a send pins the version at enqueue time, so a content edit mid-campaign doesn't produce mixed copy. Rendering failures (missing variable) go to the DLQ with the template version recorded for debugging.

## Resources

- [FCM Architecture and Send API docs](https://firebase.google.com/docs/cloud-messaging/concept-options) — collapse keys, priorities, TTL, and token lifecycle straight from the provider you'll be quizzed on.
- [Apple: Sending notifications with APNs](https://developer.apple.com/documentation/usernotifications/sending-notification-requests-to-apns) — HTTP/2 connection model and the 410 Unregistered feedback that drives token pruning.
- [Uber Engineering: architecture of Uber's real-time push platform](https://www.uber.com/blog/real-time-push-platform/) — how Uber layers a first-party streaming channel alongside push; directly answers follow-up #6.
- [LinkedIn: the Air Traffic Controller — concourse for notifications](https://www.linkedin.com/blog/engineering/messaging-notifications/now-you-see-me-now-you-dont-linkedin-s-real-time-presence-platf) — LinkedIn's take on relevance filtering, capping, and channel selection at scale.
- [AWS Builders' Library: Timeouts, retries, and backoff with jitter](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/) — the canonical treatment of the retry policy the workers use; the jitter argument matters in the herd deep dive.
- [Stripe: Designing robust and predictable APIs with idempotency](https://stripe.com/blog/idempotency) — the clearest published explanation of caller-supplied idempotency keys, the pattern our API borrows.
- [Slack Engineering: tracing notifications through a distributed system](https://slack.engineering/tracing-notifications/) — Slack's notification pipeline and how they debug "why didn't I get notified," i.e. the status/audit store in practice.
- [ByteByteGo: Notification system design walkthrough](https://bytebytego.com/courses/system-design-interview/design-a-notification-system) — a compact interview-shaped baseline to compare your one-hour version against.
