---
title: "Design Pastebin"
description: "Text storage with expiry: DB vs object storage by payload size, TTL cleanup at scale, cache stampede protection, and dedup."
order: 4
status: complete
chapterType: problem
difficulty: beginner
tags: [key-generation, object-storage, ttl, caching, dedup]
companies: [Amazon, Microsoft, Atlassian, Flipkart]
---

## Problem Statement

Design a service like Pastebin or GitHub Gist: a user submits a blob of text, gets back a short URL, and anyone with that URL can read the text until it expires. Interviewers pick this problem because it looks like [the URL shortener](/courses/system-design/foundational-problems/design-a-url-shortener/) — and then quietly isn't. The shortener stores a ~200-byte mapping; Pastebin stores a **payload that ranges from 100 bytes to 10 MB**, a 5-orders-of-magnitude spread. That single difference drives everything interesting in this design: where content lives (row vs object storage), how you size caches, how expiry reclaims real money instead of negligible rows, and what abuse looks like when users can upload arbitrary content.

A strong candidate opens by naming exactly that delta: "Same key-generation problem as TinyURL, but the payload size distribution changes the storage tier, the cache strategy, and the cleanup story."

## Functional Requirements

- **Create paste**: submit text up to a max size (say 10 MB), receive a unique short key. Optional custom alias, optional expiry (`10m`, `1h`, `1d`, `1w`, `never`), optional visibility (`public` | `unlisted` | `private`).
- **Read paste**: `GET` by key returns content plus metadata (language hint, created_at, view count is a nice-to-have).
- **Delete paste**: owner can delete early via a delete token returned at creation (works for anonymous users too).
- **Syntax highlighting**: language detection/highlighting metadata — explicitly scope this as an async enrichment, not a synchronous write-path feature.
- Out of scope (say so out loud): accounts/auth beyond a delete token, editing pastes (immutability simplifies caching enormously), search over paste content.

## Non-Functional Requirements

- **Read-heavy**: assume 10:1 read:write; a viral paste can push a single key to 100:1+.
- **Latency**: p99 read < 100 ms for pastes under 1 MB; writes < 500 ms.
- **Durability**: a paste must never be lost *before* its expiry — 11 nines on content (object storage gives you this for free).
- **Availability over consistency**: a paste readable 200 ms after creation is fine; serving a stale deleted paste for a few seconds is tolerable (with one legal-flavored exception — see Deep Dives).
- **Security/abuse**: hard size cap, rate limits on writes, malware/spam scanning hooks.

## Capacity Estimation

Work the numbers step by step; this is where the "payload size" theme becomes concrete.

**Write volume.** Assume 10 M new pastes/day.

- Write QPS: 10,000,000 / 86,400 s ≈ **116 writes/s** average; ×3 peak factor ≈ **350 writes/s**.
- Read QPS at 10:1: ≈ **1,160 reads/s** average, **~3,500/s** peak.

**Paste size distribution.** Average paste ≈ 10 KB, but the distribution is skewed: assume 90% < 10 KB, 9% between 10 KB and 1 MB, 1% up to 10 MB. Weighted average ≈ 10 KB × 0.9 + 100 KB × 0.09 + 3 MB × 0.01 ≈ 9 + 9 + 30 = **~48 KB effective mean** — the tail dominates. This is the argument for the 100 KB inline/object-storage threshold in the Data Model.

**Storage.**

- Daily content ingest: 10 M × 48 KB ≈ **480 GB/day**.
- 5-year naive total: 480 GB × 365 × 5 ≈ **876 TB**.
- With expiry: if 60% of pastes carry a TTL ≤ 30 days, steady-state ≈ 40% × 876 TB + (60% share capped at a 30-day window: 0.6 × 480 GB × 30 ≈ 8.6 TB) ≈ **~360 TB** — expiry reclaims roughly 60% of raw growth. That's why TTL cleanup is a first-class subsystem here, not a cron afterthought.
- Metadata: ~200 bytes/row × 10 M/day × 365 × 5 ≈ **3.7 TB** — trivially fits a sharded relational store.

**Bandwidth.** Peak read: 3,500/s × 48 KB ≈ **168 MB/s ≈ 1.3 Gbps** egress — real money at cloud egress prices, and the argument for a CDN in front of hot public pastes.

**Cache sizing.** 80/20 rule: 20% of *daily-read* pastes serve 80% of traffic. Reads/day ≈ 100 M over maybe 30 M distinct keys; hot set ≈ 6 M keys × 48 KB ≈ **288 GB** — too big for one Redis box at full fidelity, fine for a small cluster, or cache only pastes < 100 KB (the 99% by count) and let the CDN absorb large ones: 6 M × 10 KB ≈ **60 GB**, comfortably one shard-pair.

> **Interview tip:** Say the punchline explicitly: "The metadata is a URL-shortener problem; the content is a small object-store problem. I'll size and scale them separately."

## API Design

```http
POST /api/v1/pastes
Content-Type: application/json
Idempotency-Key: <client-uuid>

{ "content": "...", "expiry": "1d", "language": "python",
  "visibility": "unlisted", "custom_alias": null }

201 Created
{ "key": "aZ3kQ9x", "url": "https://pb.io/aZ3kQ9x",
  "delete_token": "d:8f2...", "expires_at": "2026-08-17T10:00:00Z" }
```

```http
GET /api/v1/pastes/{key}        → 200 (content + metadata) | 404 | 410 Gone (expired)
DELETE /api/v1/pastes/{key}     → 204   (requires delete_token or owner auth)
```

Design notes worth voicing:

- **Idempotency-Key** on `POST` so mobile-client retries don't create duplicate pastes.
- **410 vs 404**: return `410 Gone` for expired keys (metadata retained briefly as a tombstone) so clients and caches can distinguish "never existed" from "expired" — and so you can set long negative-cache TTLs on 410s.
- For pastes > ~5 MB, return a **pre-signed S3 upload URL** instead of proxying the body through your API tier: `POST /pastes` reserves the key and returns `upload_url`; a follow-up callback (S3 event) flips the paste to `active`. Keeps large payloads off your app servers entirely.
- Rate limit writes per IP/user (e.g., 30/min) at the gateway — cross-reference [the rate limiter chapter](/courses/system-design/foundational-problems/design-a-rate-limiter/).

## Data Model

Two stores, split by role:

**Metadata (relational or wide-column, sharded by key):**

```sql
CREATE TABLE pastes (
  key            VARCHAR(10) PRIMARY KEY,   -- base62
  content_inline TEXT NULL,                 -- pastes < 100 KB live here
  content_url    VARCHAR(255) NULL,         -- s3://pastes/<key> for large ones
  content_hash   CHAR(64),                  -- SHA-256, for dedup + integrity
  size_bytes     INT,
  language       VARCHAR(32),
  visibility     ENUM('public','unlisted','private'),
  delete_token_hash CHAR(64),
  created_at     TIMESTAMP,
  expires_at     TIMESTAMP NULL,            -- secondary index for the sweeper
  status         ENUM('active','expired','deleted','quarantined')
);
CREATE INDEX idx_expires ON pastes (expires_at) WHERE expires_at IS NOT NULL;
```

**Content:** object storage (S3/GCS) for anything over the inline threshold.

Why a **100 KB threshold**? Below it, one DB read serves the whole paste — one round trip, cache-friendly, and 99% of pastes by count. Above it, big TEXT rows bloat the buffer pool, wreck replication lag, and make backups painful, while S3 gives 11-nines durability at ~$0.023/GB-month and offloads egress. The threshold is a tunable, not a law — name the trade-off, pick a number.

Key generation is the same menu as the URL shortener: base62-encoded counter ranges or a **pre-generated key pool (KGS)** — a service that mints random 7-char keys offline into a "fresh keys" table and hands out batches to app servers. 62⁷ ≈ 3.5 × 10¹² keyspace vs ~18 B pastes in 5 years: collision-free by construction, no hot counter.

## High-Level Design

```mermaid
flowchart LR
  C[Client] --> CDN[CDN<br/>public hot pastes]
  CDN --> LB[Load Balancer]
  C -->|large upload<br/>pre-signed URL| S3[(Object Storage)]
  LB --> API[API tier<br/>stateless]
  API --> RL[Rate limiter]
  API --> Cache[(Redis cluster<br/>hot pastes + tombstones)]
  API --> DB[(Metadata DB<br/>sharded by key)]
  API --> S3
  API --> KGS[Key pool service]
  API -.->|paste-created event| Q[[Kafka]]
  Q --> HL[Highlighter workers]
  Q --> SCAN[Abuse / malware scanner]
  HL --> DB
  SCAN --> DB
```

**Write path:** API takes a key from its local KGS batch → small paste: single row insert with inline content; large paste: write object to S3, then insert metadata row (that order, so a row never points at a missing blob) → emit `paste-created` to Kafka → return 201. Enrichment (highlighting, scanning) is fully async.

**Read path:** check Redis by key → miss: read metadata row → inline content returns immediately; S3-backed content is fetched (or better, the client is 302-redirected to a CDN-fronted, time-limited S3 URL) → populate cache with TTL = min(1 h, time-to-expiry).

**Syntax highlighting as async enrichment** deserves its 30 seconds in the interview: highlighting a 1 MB source file can take hundreds of ms of CPU. Doing it on the write path couples paste durability to a rendering library; doing it on every read burns CPU on the hottest path. Instead, workers consume `paste-created`, run detection + highlight, and store rendered HTML alongside the raw text (`content_url_html`). Reads serve raw text until the rendered version exists — graceful degradation, and a template for any "derived artifact" in system design.

```mermaid
sequenceDiagram
  participant C as Client
  participant A as API
  participant R as Redis
  participant D as Metadata DB
  participant S as S3/CDN
  C->>A: GET /pastes/aZ3kQ9x
  A->>R: GET aZ3kQ9x
  alt cache hit
    R-->>A: content + metadata
  else miss
    A->>D: SELECT ... WHERE key = 'aZ3kQ9x'
    alt expired (expires_at < now)
      A->>D: UPDATE status='expired' (lazy delete)
      A-->>C: 410 Gone
    else inline
      D-->>A: row with content
      A->>R: SETEX (TTL ≤ expiry)
    else large
      A-->>C: 302 → signed CDN URL
    end
  end
  A-->>C: 200 content
```

## Deep Dives & Bottlenecks

**1. Expiry at scale — the three-layer cleanup.** Deleting expired data sounds trivial until you notice it's 60% of your storage bill and touches three tiers (cache, DB, S3). Use layered defense:

- *Lazy deletion on read*: every read checks `expires_at`; expired → serve 410, mark row. Guarantees correctness for anything anyone actually requests, costs nothing extra.
- *Background sweeper*: a partitioned worker scans the `idx_expires` index in time-bucketed ranges (`expires_at BETWEEN t1 AND t2`), tombstones rows, and enqueues S3 deletes. Rate-limit it so a midnight bulge of expiring pastes doesn't saturate the DB; process S3 deletes in batches of 1,000 (the S3 `DeleteObjects` limit).
- *S3 lifecycle rules as backstop*: tag objects with an expiry class at write time; lifecycle policy hard-deletes stragglers. This catches **orphaned blobs** — objects whose metadata insert failed, or whose sweeper delete crashed between DB update and S3 call. A weekly reconciliation job (S3 inventory list ⟕ metadata table) closes the loop.

> **Pitfall:** Deleting the DB row *before* the S3 object and then crashing leaks the blob forever — nothing references it, nothing will ever delete it. Always tombstone first (row survives as `expired`), delete the blob, then purge the row. Order of operations is the whole game in cleanup design.

**2. Hot paste / cache stampede.** A paste hits Hacker News: 1 M reads/min on one key. The key itself is fine (Redis serves a single ~10 KB value at that rate easily); the danger is the *miss* moment — cache eviction or first-read causes thousands of concurrent requests to fall through to the DB simultaneously. Mitigations, in the order you'd deploy them: **request coalescing** (per-key singleflight in the API tier — one loader, everyone else waits on it), **stale-while-revalidate** (serve the expired cache entry while one background refresh runs), and **CDN** for public pastes (immutability means `Cache-Control: public, max-age=...` is safe; the CDN absorbs the planet). For expiring pastes at the CDN, cap `max-age` at time-to-expiry and issue a CDN purge on delete.

> **Deep dive:** Immutability is the quiet superpower of this design. Because pastes can't be edited, every cache layer — Redis, CDN, browser — can hold content without an invalidation protocol. The only invalidation events are delete and expiry, both rare and both tolerable with seconds of staleness. If the interviewer adds "editable pastes," say out loud that they just bought a cache-invalidation problem and version the key (`aZ3kQ9x@v2`).

**3. Abuse and malware scanning.** Arbitrary user uploads means Pastebin is a favorite host for credential dumps, malware droppers, and phishing kits. Controls: hard 10 MB cap enforced at the LB (`413`), per-IP/token write rate limits, and an async scanning pipeline off the same Kafka topic — hash-matching against threat feeds, heuristics/ML for credential dumps and PII. Scanning is async, so a bad paste may be live for seconds; a `quarantined` status lets reads fail fast (`451`/`404`) the moment the verdict lands, and the cache tombstone is overwritten on quarantine. Keep an audit trail: takedowns and law-enforcement requests are an operational reality for this product.

**4. Deduplication.** `content_hash` (SHA-256) enables content-addressed storage: on write, look up the hash; on match, create a new *key* (new metadata row, own expiry/visibility/delete-token) pointing at the *existing* blob with a refcount. Worth it? Empirically pastebin content has meaningful duplication (logs, configs, repeated shares) — 10–30% storage savings is plausible. Costs: a hash index on the write path, and refcounted blob deletion (blob dies when the last referencing paste expires — a classic distributed refcount headache; a mark-and-sweep reconciliation job is more robust than inline decrements). Recommendation for the interview: dedup blobs, never dedup keys — two users pasting the same text must get different URLs with independent lifecycles.

## Trade-offs

| Decision | Option A | Option B | Call |
|---|---|---|---|
| Content placement | Inline in DB: 1 round trip, simple TX | Object storage: durability, cheap, unbounded size | **Both**, split at ~100 KB |
| Key strategy | Pre-generated pool (KGS): no collisions, no dedup | Hash-of-content: free dedup, needs collision/length handling | KGS for keys, content-hash *separately* for blob dedup |
| Expiry mechanism | TTL-native store (Redis/DynamoDB TTL): zero code | DB + sweeper: works with S3, auditable, ordered cleanup | Sweeper + lifecycle backstop; TTL-native alone can't clean S3 |
| Large-paste reads | Proxy through API: uniform auth/logging | 302 to signed CDN URL: offloads egress | Redirect above ~1 MB |
| Delete propagation | Synchronous purge everywhere: strong, slow, fragile | Async purge, tolerate seconds of staleness | Async, with CDN purge API for takedowns |
| Highlighting | Sync on write: always ready, couples write to CPU | Async enrichment: degrade to raw text briefly | Async — write path stays I/O-only |

## Interview Follow-up Questions

**"How do you guarantee a deleted/expired paste is unreadable when it's cached at the CDN?"**
You can't get instant global revocation from a pull CDN — so bound the exposure: set CDN `max-age` = min(cache TTL, time-to-expiry) so entries age out on schedule, and call the CDN's purge API on explicit deletes/takedowns (seconds to propagate). For `private` pastes, never CDN-cache at all — serve them only via authenticated origin reads.

**"A single paste gets 1M reads/minute — walk the request path."**
CDN serves ~99% for a public paste (immutable → long max-age). CDN misses hit Redis; a Redis miss triggers exactly one DB load via per-key request coalescing while concurrent requests wait on that promise. The DB sees ~1 query per cache-TTL window regardless of fan-in. If it's a *private* hot paste (no CDN), the Redis cluster shard owning that key does ~16 K reads/s of a 10 KB value — within a single shard's capacity; replicate the key to read replicas if not.

**"Is dedup worth it, and how does blob deletion work with dedup on?"**
Worth it at 10–30% duplication given content is the dominant cost. Deletion becomes refcounting: a blob dies when its last referencing paste is gone. Inline decrement is race-prone (concurrent create referencing a blob mid-delete), so use tombstoned decrements plus a periodic mark-and-sweep that deletes blobs with zero live references older than a grace window.

**"Why not store everything in S3, including 1 KB pastes?"**
Latency and request cost. S3 GET p99 is tens of ms vs sub-ms from Redis/DB buffer pool, and at 100 M reads/day, S3 request pricing (~$0.0004/1K GETs) adds up while returning worse tail latency. Small-object storage is what databases and caches are *for*; S3 earns its keep on the fat tail.

**"How do private pastes work without user accounts?"**
Capability URLs: `unlisted` means the key itself is the secret (unguessable 7-char base62, no public index, no enumeration — keys must be random, another reason for KGS over sequential counters). True `private` needs a second factor: a password hashed into metadata, or an owner session. Also rate-limit and 404-uniformly on key probing so attackers can't distinguish "exists but private" from "doesn't exist."

**"Your sweeper falls behind by 3 days. What breaks?"**
Correctness: nothing — lazy deletion on read still returns 410 for anything requested. Cost: expired blobs linger (3 days × ~290 GB of expiring content ≈ ~0.9 TB of zombie storage — annoying, not fatal). Fix by partitioning the sweeper by `expires_at` time bucket and scaling workers horizontally; the S3 lifecycle backstop caps worst-case retention. This "correctness via lazy check, cost via async sweep" split is the answer pattern for any TTL system.

**"What changes at 100× scale (1 B pastes/day)?"**
Writes go to ~35 K/s peak: KGS batching already handles key issuance; metadata needs range/hash sharding with the `key` prefix as shard key; ingest hits ~48 TB/day so dedup and aggressive TTL defaults become economics, not options; the sweeper becomes a fleet keyed by time-bucket partitions; and you'd move small-paste content off the relational store to a wide-column store (Cassandra) built for high write throughput.

## Resources

- [System Design Primer — Pastebin walkthrough](https://github.com/donnemartin/system-design-primer/blob/master/solutions/system_design/pastebin/README.md) — the canonical open-source treatment, good for checking your capacity math against another set of assumptions.
- [AWS — Best practices for Amazon S3 performance](https://docs.aws.amazon.com/AmazonS3/latest/userguide/optimizing-performance.html) — what S3 actually guarantees for request rates and how prefix design affects it; grounds the "content in object storage" half of the design.
- [Cloudflare — Cache-Control best practices](https://developers.cloudflare.com/cache/concepts/cache-control/) — how max-age, s-maxage, and stale-while-revalidate interact at a real CDN; directly applicable to the hot-paste path.
- [The Thundering Herd problem — Instagram Engineering](https://instagram-engineering.com/thundering-herds-promises-82191c8af57d) — Instagram's promise-based request coalescing, the exact stampede fix described above, from a team that hit it at scale.
- [Redis TTL and expiry internals](https://redis.io/docs/latest/commands/expire/) — how Redis actually expires keys (lazy + active sampling), a production mirror of the lazy+sweeper design in this chapter.
- [DynamoDB TTL documentation](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/TTL.html) — the "TTL-native store" alternative: free background deletion with up-to-48h lag, a great concrete trade-off to cite.
- [SHA-256 content-addressable storage in Git](https://git-scm.com/book/en/v2/Git-Internals-Git-Objects) — the cleanest real-world example of hash-addressed blob storage with dedup, the same mechanism proposed here.
