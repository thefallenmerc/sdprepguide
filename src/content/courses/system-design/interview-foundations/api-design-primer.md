---
title: "API Design Primer"
description: "REST vs gRPC vs GraphQL selection, resource modeling, cursor pagination, idempotency keys, versioning, error design, and push vs poll — the API section of every design answer."
order: 4
status: complete
chapterType: concept
difficulty: beginner
tags: [api-design, rest, grpc, graphql, idempotency, pagination]
companies: [Stripe, Google, Atlassian, Amazon, Adobe]
---

## What & Why

The API section of a system design answer is where your requirements become concrete for the first time. Until now everything was prose; the API is the contract — it fixes the nouns of your system, the operations on them, and the failure semantics clients must handle. Interviewers read it as a proxy for engineering hygiene: a candidate who writes `POST /createNewBooking?userid=5` has told the interviewer plenty before the architecture discussion even starts.

What interviewers actually check in the ~5 minutes this section gets:

- **Resource naming** — do your endpoints model nouns, or is your API a bag of remote function calls?
- **The right verbs and status codes** — `PUT` vs `POST` vs `PATCH`, 200 vs 201 vs 202, 400 vs 409 vs 422.
- **Failure semantics** — what happens on retry, on conflict, on partial failure. Payment and booking prompts hide an idempotency test here almost every time.
- **Restraint** — 3–5 endpoints covering the core flows beat an exhaustive surface. Enumerating fifteen CRUD endpoints spends your interview time signaling nothing.

The API also silently commits you to consistency decisions. `GET /bookings/{id}` returning a `status` field implies someone keeps that status authoritative; a `202 Accepted` on creation implies asynchronous processing and a way to observe progress. Good candidates make those implications explicitly, tying each endpoint back to the NFRs from [/courses/system-design/interview-foundations/gathering-requirements-like-a-staff-engineer/](/courses/system-design/interview-foundations/gathering-requirements-like-a-staff-engineer/).

> **Interview tip:** Introduce the section with the protocol decision, in one sentence: "Public client-facing API, so REST/JSON over HTTPS; internal service-to-service calls will be gRPC." That sentence answers the question most candidates never address, and it costs ten seconds.

## How It Works

### Choosing the protocol: REST vs gRPC vs GraphQL

The selection framework is about who the client is and who owns the query shape:

| Dimension | REST/JSON | gRPC | GraphQL |
|---|---|---|---|
| Best for | Public APIs, browser/mobile edges | Internal service-to-service | Client-driven aggregation over many resources |
| Contract | OpenAPI (convention, optional) | Protobuf (enforced, codegen) | Schema (enforced, introspectable) |
| Transport | HTTP/1.1 or 2, text JSON | HTTP/2, binary protobuf | HTTP, JSON (single endpoint) |
| Performance | Baseline | ~5–10× smaller payloads, multiplexed streams, lower p99 | Resolver fan-out can hide N+1 costs |
| Streaming | No (needs SSE/WebSocket) | First-class bidirectional streaming | Subscriptions (via WebSocket) |
| Caching | Excellent — HTTP semantics, CDNs work | Poor — no HTTP cache semantics | Poor — single POST endpoint defeats HTTP caching |
| Browser support | Native | Requires grpc-web proxy | Native |
| Failure mode to name | Over/under-fetching | Contract coupling, harder debugging (binary) | Unbounded query cost; needs depth/complexity limits |

The staff-level default that fits almost every interview: **REST at the public edge, gRPC inside the service mesh, GraphQL only when a product team owns many client shapes over the same graph** (GitHub, Shopify, Meta). Choosing GraphQL "because it's modern" invites the follow-up about query cost control; only claim it if you can also say "with persisted queries and complexity limits."

### Resource modeling

REST endpoints are nouns (plural collections) with verbs supplied by HTTP:

```
GET    /hotels/{hotelId}/rooms          # collection under a parent
POST   /bookings                         # create → 201 + Location header
GET    /bookings/{bookingId}             # read
PATCH  /bookings/{bookingId}             # partial update
DELETE /bookings/{bookingId}             # cancel (or POST /bookings/{id}/cancel if cancellation has behavior)
```

Rules of thumb worth saying aloud:

- **Nest one level max.** `/hotels/{id}/rooms` is fine; `/hotels/{id}/rooms/{id}/bookings/{id}/payments` is not — promote `bookings` to a top-level resource with a `roomId` field.
- **Model actions that aren't CRUD as sub-resources or verbs-as-nouns.** `POST /bookings/{id}/cancellation` (or the pragmatic `.../cancel`) beats overloading `DELETE` when cancellation has business logic (fees, notifications, state machine).
- **Never put auth in the URL.** `Authorization: Bearer <token>` header; the user is derived from the token, not from `?userId=` — a `userId` query param on "my bookings" is an IDOR vulnerability, and interviewers notice.

### Pagination: cursor vs offset — why cursor wins

| | Offset (`?page=3&limit=20`) | Cursor (`?limit=20&cursor=opaque`) |
|---|---|---|
| DB cost | `OFFSET 100000` scans and discards 100k rows — O(offset) | Seek on an indexed key (`WHERE (created_at, id) < (…)`) — O(limit) |
| Stability under writes | Items shift → duplicates or skips while paging | Stable — cursor pins a position, not a count |
| Jump to page N | Yes | No |
| Use when | Small admin tables, page-numbered UIs | Feeds, infinite scroll, any large or hot collection |

Offset pagination has two independent failure modes at scale: the database does O(offset) work per page (page 5,000 of a big table is a small outage), and concurrent inserts shift rows between requests so scrolling users see duplicates or miss items. Cursor pagination fixes both by encoding the position — typically a base64 of `(sort_key, tiebreaker_id)` — and seeking past it with an index. The cursor must be **opaque** (clients must not parse or construct it) and the sort key must be **stable and unique** (append `id` as a tiebreaker; never cursor on a mutable field like `updated_at` alone).

```json
GET /bookings?limit=20&cursor=eyJjcmVhdGVkIjoi...
{
  "data": [ ... ],
  "next_cursor": "eyJjcmVhdGVkIjoi...",
  "has_more": true
}
```

### Idempotency keys

Any non-idempotent operation over an unreliable network has a retry ambiguity: the client times out, retries, and the server may execute twice. For `POST /payments` or `POST /bookings` that is a double charge or double booking. The fix, standardized by Stripe, is a client-generated key:

```
POST /bookings
Idempotency-Key: 7f2c1a9e-4b3d-4f6a-9c8e-2d5b7a1f3e6c
```

Server behavior: atomically record the key with the request fingerprint before executing (unique constraint or `SETNX`); on a duplicate key, replay the **stored response** of the first attempt — same status code, same body — rather than re-executing. If the first attempt is still in flight, return `409` and let the client back off. Keys are scoped per operation, TTL'd (Stripe uses 24 h), and a reused key with a *different* request body is a `422`.

```mermaid
sequenceDiagram
  participant C as Client
  participant A as API
  participant D as DB
  C->>A: POST /bookings (Idempotency-Key: K1)
  A->>D: INSERT key K1 (unique) + create booking
  D-->>A: ok
  A--xC: 201 Created (response lost in transit)
  C->>A: retry POST /bookings (Idempotency-Key: K1)
  A->>D: INSERT key K1 → unique violation
  A->>D: fetch stored response for K1
  A-->>C: 201 Created (replayed, no second booking)
```

> **Pitfall:** "I'll just make POST idempotent by checking if an identical booking exists" is not equivalent — two legitimate identical requests (book two rooms, same type, same dates) would be wrongly deduplicated. The key expresses *client intent* ("this is the same attempt"), which the payload alone cannot.

### Versioning strategies

| Strategy | Example | Trade-off |
|---|---|---|
| URL path | `/v1/bookings` | Visible, cache-friendly, easy routing; "v2" tends to become a rewrite that never ships |
| Header | `Stripe-Version: 2024-06-20` | Clean URLs, per-account pinning (Stripe pins each account to its signup version); invisible in logs/curl without care |
| Additive-only (no versions) | add optional fields, never remove/rename | Cheapest; requires clients to ignore unknown fields (protobuf's whole model) |

The pragmatic interview answer: **additive-only evolution as the default discipline, a coarse `/v1` in the path as an escape hatch**, and date-pinned headers only if you are literally Stripe. Breaking changes — removing a field, changing a type, tightening validation — get a deprecation window with `Sunset`/`Deprecation` headers and usage monitoring before removal.

### Error design

Use the status-code taxonomy consistently and put machine-readable detail in the body (RFC 9457 Problem Details is the citable standard):

- `400` malformed request · `401` unauthenticated · `403` unauthorized · `404` not found (also used to hide existence) · `409` state conflict (seat already booked) · `422` semantically invalid · `429` rate limited · `5xx` server fault — and clients should only retry `5xx`/`429`/network errors, ideally only when the request was idempotent.

```json
{
  "type": "https://api.example.com/errors/room-unavailable",
  "title": "Room no longer available",
  "status": 409,
  "detail": "Room 402 was booked at 2026-08-16T10:31:02Z.",
  "request_id": "req_8fk2m1"
}
```

Include a `request_id` in every error — it is a one-word signal that you have debugged production systems across service boundaries.

### Rate-limit headers

Rate limiting is enforced server-side (see [/courses/system-design/foundational-problems/design-a-rate-limiter/](/courses/system-design/foundational-problems/design-a-rate-limiter/)), but the API contract is the headers:

```
HTTP/1.1 429 Too Many Requests
RateLimit-Limit: 100
RateLimit-Remaining: 0
RateLimit-Reset: 27
Retry-After: 27
```

Returning `Retry-After` turns a thundering herd of blind retries into scheduled backoff — mention that, since it connects API design to the systems problem.

### Worked example: booking-system API

Core surface for a hotel-booking design (full problem: [/courses/system-design/commerce-and-transactions/design-a-hotel-booking-system/](/courses/system-design/commerce-and-transactions/design-a-hotel-booking-system/)) — five endpoints, each existing for a stated reason:

```
GET  /hotels/{hotelId}/availability?start=2026-09-01&end=2026-09-04&roomType=deluxe
     → 200 { rooms: [...], next_cursor }        # read-heavy, cacheable ~seconds

POST /reservations                               # two-phase: hold first
     Idempotency-Key: <uuid>
     { "roomTypeId": "...", "start": "...", "end": "...", "guestCount": 2 }
     → 201 { "reservationId": "res_9x1", "status": "HELD", "expiresAt": "+10m" }

POST /reservations/{id}/confirmation             # attach payment, finalize
     Idempotency-Key: <uuid>
     { "paymentMethodId": "pm_..." }
     → 200 { "status": "CONFIRMED" }  |  409 if hold expired

GET  /reservations/{id}                          # status polling + receipt
POST /reservations/{id}/cancellation             # business-logic cancel (fees) → 200 { "refund": ... }
```

Design notes to narrate: the **hold + confirm** split makes inventory contention explicit (the hold takes the lock; payment happens outside it); both mutating calls carry idempotency keys because both sit on the money path; availability is eventually consistent and cacheable while the hold is strongly consistent — the API boundary is exactly where the consistency regime changes, and saying so earns the point.

## Variations & Alternatives

**Async job APIs (202 + polling).** Long-running work (video transcode, bulk export, report generation) should not hold an HTTP connection. Return `202 Accepted` with a job resource:

```
POST /exports → 202 { "jobId": "job_1", "status": "PENDING" }
GET  /exports/job_1 → 200 { "status": "RUNNING", "progress": 0.6 }
```

Optionally add a webhook on completion so clients are not forced to poll.

**Server push: the decision table.** When the server must notify clients, pick by direction, fan-out, and infrastructure tolerance:

| Mechanism | Direction | Best for | Cost / constraint |
|---|---|---|---|
| Short polling | client pulls | Rare, low-stakes updates | Wasteful at scale; latency = poll interval |
| Long polling | client pulls, server holds | Legacy-compatible near-real-time | Connection churn; herd on reconnect |
| SSE | server → client, one-way | Feeds, notifications, dashboards, LLM token streams | Plain HTTP, auto-reconnect built in; no client→server channel |
| WebSocket | bidirectional | Chat, collaborative editing, games | Stateful connections — LB affinity, heartbeats, a connection-registry service |
| Webhooks | server → *another server* | B2B integration events (Stripe events) | Receiver must be reachable; you now own retries, signing (HMAC), and consumer-side idempotency |

The one-line selector: **webhooks for server-to-server, SSE for one-way server-to-browser, WebSocket only when the client also streams upward, polling only as a fallback.** Deep dives on the realtime side live in [/courses/system-design/messaging-and-realtime/design-a-notification-system/](/courses/system-design/messaging-and-realtime/design-a-notification-system/) and [/courses/system-design/messaging-and-realtime/design-live-comments/](/courses/system-design/messaging-and-realtime/design-live-comments/).

**Batch endpoints.** Mobile clients on poor networks favor one `POST /batch` (or a coarse resource) over 30 chatty calls; the trade is partial-failure semantics — the response must report per-item status (`207`-style), and per-item idempotency gets fiddly. Say the trade, then pick.

**BFF (backend-for-frontend).** When mobile and web need different shapes but GraphQL is overkill, a thin per-client aggregation layer over internal gRPC services is the common middle path — it keeps the public REST surface stable while internal contracts evolve.

## Where It Shows Up in Interviews

The API section appears in every problem chapter on this site, always in the same slot: after requirements, before the high-level diagram (the overall choreography is in [/courses/system-design/interview-foundations/how-to-approach-a-system-design-interview/](/courses/system-design/interview-foundations/how-to-approach-a-system-design-interview/)). Budget five minutes; write 3–5 endpoints; narrate the decisions instead of enumerating CRUD.

Where the hidden tests live, by prompt family:

- **Payments, wallets, bookings, Ticketmaster** — the idempotency test. If your `POST /payments` has no idempotency story, the interviewer will manufacture the retry scenario for you. ([/courses/system-design/commerce-and-transactions/design-a-payment-system/](/courses/system-design/commerce-and-transactions/design-a-payment-system/))
- **Feeds, search results, listings** — the pagination test. "What happens when the user scrolls page 50 while new items arrive?" is a cursor-pagination question wearing a product costume. ([/courses/system-design/social-and-feeds/design-a-news-feed/](/courses/system-design/social-and-feeds/design-a-news-feed/))
- **Chat, presence, live comments** — the push-mechanism test: they want the SSE/WebSocket/polling trade-off said out loud, plus who holds the connection state.
- **Platform companies (Stripe, Atlassian, Adobe, Google)** — the versioning and compatibility test: expect "you need to rename this field and 10,000 integrations depend on it — walk me through the migration."
- **Internal-infra prompts (job scheduler, metrics)** — protocol choice flips: gRPC/protobuf is the natural default and REST needs justifying.

> **Interview tip:** For each endpoint you write, attach one sentence of "because": "cursor pagination because this collection is hot and unbounded"; "202 because transcodes take minutes"; "idempotency key because this creates a charge." The because-sentences are what get graded — the endpoint list alone is table stakes.

## Trade-offs & Failure Modes

**Chatty vs chunky.** Fine-grained resources are clean but force mobile clients into request waterfalls (profile → posts → likes → comments = 4 round trips on a 300 ms RTT network). Coarse endpoints or a BFF fix latency but couple the API to today's UI. There is no free option — name the client you are optimizing for.

**Missing idempotency on the retry path.** The classic production incident: client timeout + automatic retry + non-idempotent create = double charge. Note the subtlety that a timeout is *ambiguous* — the client cannot know whether the first request executed — so "just don't retry" is not a fix; only idempotency keys (or naturally idempotent `PUT` semantics) resolve the ambiguity.

**Breaking changes shipped silently.** Removing or renaming a field is an outage delivered to someone else's system. Discipline: additive-only changes, tolerant readers (ignore unknown fields), `Deprecation`/`Sunset` headers, and traffic monitoring on deprecated fields before removal. Protobuf encodes this discipline structurally — field numbers are forever, `required` was removed from proto3 for exactly this reason.

**Leaky cursors.** Encoding raw SQL offsets or internal timestamps in a "cursor" lets clients construct their own, re-creating the offset problem and coupling clients to your schema. Cursors are opaque tokens, optionally signed.

**Unbounded query cost.** GraphQL without depth/complexity limits, list endpoints without a maximum `limit`, or filters that bypass indexes let a single client craft a query that is effectively a DoS. Every list endpoint gets a server-side max page size; every expensive path gets rate limiting.

**Webhook delivery is not exactly-once.** Receivers see duplicates (sender retries after an ack is lost) and out-of-order events. The contract must state: events carry unique IDs, receivers deduplicate, payloads are signed (HMAC) and either self-contained or a pointer the receiver re-fetches ("thin payload") to avoid acting on stale data.

**409 vs 422 vs 400 confusion.** Sloppy status codes force clients into string-matching error messages, which then break when you reword a message. Machine-readable `type` codes in the body (RFC 9457) are the fix; consistency matters more than the specific taxonomy.

## Interview Follow-up Questions

**"A client retries a timed-out POST /bookings — what happens in your design?"**
The retry carries the same `Idempotency-Key`; the server hits the unique constraint on the key, skips execution, and replays the stored first response, so exactly one booking exists. If the first attempt is still in flight, the retry gets a 409 and backs off.

**"How do you paginate a feed that's being written to while the user scrolls?"**
Cursor pagination keyed on `(created_at, id)`: the cursor pins a position in the ordering, so new items inserted ahead of it never cause duplicates or skips in subsequent pages. New items surface on refresh (a new first-page fetch), not mid-scroll.

**"When would you choose gRPC over REST here, and what do you give up?"**
For internal service-to-service calls where I control both ends: enforced protobuf contracts, smaller payloads, HTTP/2 multiplexing, and native streaming. I give up HTTP/CDN cacheability, effortless browser access, and human-debuggable payloads — which is exactly why it stays off the public edge.

**"You need to rename a field in a public API with thousands of integrations. Walk me through it."**
Never rename in place: add the new field alongside the old, dual-write both, mark the old one with `Deprecation` and `Sunset` headers plus changelog notice, monitor usage of the old field, and only remove after traffic decays — or keep serving it indefinitely behind a version pin, which is Stripe's approach.

**"Why is offset pagination a problem at scale? Be specific."**
Two reasons: `OFFSET n` makes the database scan and discard n rows, so cost grows linearly with page depth and deep pages become slow queries on a hot table; and concurrent inserts/deletes shift row positions between requests, so users see duplicated or missing items. Cursor/seek pagination is O(limit) per page and position-stable.

**"How does the receiver of your webhooks handle duplicates and forgeries?"**
Every event has a unique `event_id` the receiver deduplicates on (idempotent consumption), and the payload is HMAC-signed with a shared secret and a timestamp to prevent tampering and replay. Retries use exponential backoff with a dead-letter path after N failures.

**"Why hold-then-confirm instead of a single POST /bookings that books and charges?"**
A single call couples inventory locking to payment latency — a slow payment provider would hold row locks for seconds and crater throughput on hot inventory. The TTL'd hold makes contention short and explicit, lets payment fail without corrupting inventory state, and gives an honest UX ("held for 10 minutes").

**"Where would you put rate limiting in this API, and what does the client see?"**
At the gateway, keyed per token (and per IP for unauthenticated routes), with stricter budgets on expensive endpoints like availability search. Clients see `429` plus `RateLimit-*` and `Retry-After` headers so well-behaved SDKs back off on a schedule instead of hammering.

## Resources

- [Stripe API Reference](https://stripe.com/docs/api) — the most-imitated REST API in the industry; study the idempotency, pagination, versioning, and error patterns directly at the source everyone cites.
- [Google API Design Guide (AIPs)](https://google.aip.dev/) — Google's resource-oriented design rules for both REST and gRPC; AIP-158 (pagination) and AIP-193 (errors) map one-to-one onto interview questions.
- [Stripe Engineering — Designing robust and predictable APIs with idempotency](https://stripe.com/blog/idempotency) — the canonical write-up of idempotency keys, including the subtle server-side atomicity requirements this chapter summarizes.
- [Slack Engineering — Evolving API Pagination at Slack](https://slack.engineering/evolving-api-pagination-at-slack/) — a real migration from offset to cursor pagination with the production failure data that motivates it.
- [RFC 9457 — Problem Details for HTTP APIs](https://www.rfc-editor.org/rfc/rfc9457) — the standard for machine-readable error bodies; citing it by number in an interview is a cheap, legitimate credibility win.
- [gRPC vs REST — Google Cloud Blog](https://cloud.google.com/blog/products/api-management/understanding-grpc-openapi-and-rest-and-when-to-use-them) — a short, vendor-neutral-enough framework for the protocol-selection question, written by the API team at Google.
- [Shopify Engineering — How Shopify manages API versioning](https://shopify.engineering/shopify-api-versioning-at-scale) — quarterly date-based versioning with enforced deprecation windows; the strongest public counterpoint to "just use /v1".
- [Zalando RESTful API Guidelines](https://opensource.zalando.com/restful-api-guidelines/) — the most complete public in-house API style guide; skimming it teaches you what a mature organization standardizes and why.
