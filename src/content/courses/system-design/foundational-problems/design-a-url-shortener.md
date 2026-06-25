---
title: "Design a URL Shortener"
description: "TinyURL-style design: 301 vs 302, base62 ID generation, read-heavy caching, and the deep dives interviewers actually push on."
order: 1
status: complete
chapterType: problem
difficulty: intermediate
tags: [hashing, caching, read-heavy, id-generation]
companies: [Google, Meta, Amazon, Flipkart]
---

## Problem Statement

Design a service like TinyURL or bit.ly: given a long URL, return a short alias (`https://sho.rt/aK3x9B`); when anyone opens the alias, redirect them to the original URL. The problem looks trivial — a key-value lookup with a redirect — which is exactly why interviewers love it. It's a screen for whether you can do capacity math honestly, reason about ID generation under concurrency, and scale a brutally read-heavy workload. At staff level, the differentiators are the deep dives: hot keys, cache stampedes, and the analytics pipeline you bolt on without slowing the redirect path.

## Functional Requirements

- **Shorten:** given a long URL, return a unique short alias.
- **Redirect:** given a short alias, redirect to the original URL with minimal latency.
- **Custom aliases (optional):** users may request a vanity code (`sho.rt/diwali-sale`), subject to availability and length limits.
- **Expiration (optional):** links may carry a TTL; expired links return `410 Gone`.
- **Analytics (optional):** click counts, referrer, geo — must not add latency to the redirect path.

**Explicitly out of scope (say this out loud):** user auth beyond an API key, link preview pages, malware scanning (mention it exists as an async pipeline).

### The 301 vs 302 decision

This is a functional decision, not trivia, so settle it in requirements:

| | `301 Moved Permanently` | `302 Found` |
|---|---|---|
| Browser behavior | Caches the mapping; subsequent clicks skip your server | Always re-hits your server |
| Server load | Lower — browser cache absorbs repeat clicks | Higher |
| Analytics | Broken — you never see repeat clicks | Every click is observable |
| Expiration/updates | Can't take effect for cached clients | Immediate |

Choose **302** (or `307`): analytics is a product requirement for every real shortener, and it keeps expiration and abuse takedowns enforceable. If the interviewer says analytics doesn't matter, 301 is the right cost optimization — the point is to articulate the trade.

> **Interview tip:** Bringing up 301 vs 302 unprompted is one of the cheapest strong signals in this question. Most candidates never mention it.

## Non-Functional Requirements

- **Read-heavy:** assume **100:1** read:write ratio.
- **Latency:** redirect p99 < 50 ms server-side (it's in the critical path of someone else's page load).
- **Availability over consistency:** a redirect that's a few seconds stale is fine; a down shortener breaks every link ever printed on a poster. Target 99.99% on the read path.
- **Non-guessable codes:** sequential codes (`aaa1`, `aaa2`) let anyone enumerate private links.
- **Durability:** a created link must never be lost — links outlive the session that created them by years.

## Capacity Estimation

Do the arithmetic out loud; never assert results.

**Writes.** Assume 100M new URLs/month:

```
100,000,000 / (30 days × 86,400 s) ≈ 100,000,000 / 2.6M s ≈ 40 writes/sec
Peak (×3):                                          ≈ 120 writes/sec
```

**Reads.** 100:1 ratio:

```
40 × 100 = 4,000 redirects/sec average;  peak ≈ 12,000/sec
```

**Storage.** Per record: short code (7 B) + long URL (~500 B avg) + user id, timestamps, flags (~100 B) ≈ **~600 B ≈ 0.6 KB**. Over 10 years:

```
100M/month × 12 × 10 = 12 billion records
12 × 10⁹ × 0.6 KB ≈ 7.2 TB
```

7 TB fits on a single modern disk — so you partition for **throughput and availability**, not raw capacity. Say that; it shows you interpret numbers rather than reflexively shouting "shard it."

**Keyspace.** Base62 (`[a-zA-Z0-9]`), 7 characters:

```
62⁷ ≈ 3.5 × 10¹²  (3.5 trillion) — 290× our 12B 10-year need. 6 chars (62⁶ ≈ 57B) is
enough but leaves <5× headroom; take 7.
```

**Cache sizing.** Rule of thumb: 20% of daily traffic drives 80% of reads.

```
Redirects/day = 4,000 × 86,400 ≈ 350M clicks/day over maybe 35M distinct links
20% of 35M distinct links × 0.6 KB ≈ 7M × 0.6 KB ≈ 4.2 GB
```

A few Redis nodes (say 3 × 8 GB with replicas) cover it comfortably.

**Bandwidth.** Ingress: 120/s × 0.6 KB ≈ 72 KB/s. Egress: redirects are header-only responses, ~500 B → 12,000/s × 500 B ≈ 6 MB/s. Trivial — state it and move on.

## API Design

REST, keyed by API key for write endpoints. Redirect is unauthenticated.

**Create**

```http
POST /api/v1/urls
Authorization: Bearer <api_key>
Content-Type: application/json

{
  "longUrl": "https://example.com/very/long/path?utm_source=x",
  "customAlias": "diwali-sale",        // optional
  "expiresAt": "2027-01-01T00:00:00Z"  // optional
}
```

```http
201 Created
{ "shortUrl": "https://sho.rt/aK3x9B", "code": "aK3x9B",
  "longUrl": "https://example.com/very/long/path?utm_source=x",
  "expiresAt": "2027-01-01T00:00:00Z" }
```

Errors: `400` invalid URL, `409` custom alias taken, `429` rate limited.

**Redirect**

```http
GET /aK3x9B
→ 302 Found
  Location: https://example.com/very/long/path?utm_source=x
  Cache-Control: private, max-age=0
```

`404` unknown code, `410 Gone` expired.

**Delete:** `DELETE /api/v1/urls/{code}` → `204` (soft delete — code is never reissued, because reissuing would silently point old bookmarks at a stranger's URL).

> **Pitfall:** Don't design `GET /aK3x9B` to return JSON "for the API." The redirect *is* the product; a separate `GET /api/v1/urls/{code}` can exist for metadata.

## Data Model

One table; this is a key-value problem wearing a relational costume.

```sql
CREATE TABLE urls (
  code        VARCHAR(10) PRIMARY KEY,   -- base62 short code
  long_url    TEXT        NOT NULL,
  user_id     BIGINT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at  TIMESTAMPTZ,
  is_custom   BOOLEAN     NOT NULL DEFAULT false,
  deleted     BOOLEAN     NOT NULL DEFAULT false
);
CREATE INDEX idx_urls_user ON urls (user_id, created_at);
```

Click events go to an append-only analytics store (Kafka → ClickHouse/BigQuery), **never** this table — one row per click would 100× your write volume into your hottest table.

**Store choice:** the access pattern is `get by code` at 12K QPS with no joins and no transactions across rows — a natural fit for DynamoDB/Cassandra partitioned by `code`. Postgres with hash-based sharding also works at this scale; pick one and justify it. Codes are random, so partition-by-code distributes load evenly by construction.

## High-Level Design

```mermaid
flowchart LR
  U[Browser] --> CDN[CDN / Edge]
  CDN --> LB[Load Balancer]
  LB --> RS[Redirect Service]
  LB --> WS[Write Service]
  RS --> C[(Redis cache)]
  C -->|miss| DB[(URL store\npartitioned by code)]
  RS -. async click event .-> K[[Kafka]]
  K --> AN[(Analytics store\nClickHouse)]
  WS --> KGS[Key Generation\nService]
  WS --> DB
```

Read and write paths are separate services scaled independently — 12K read QPS vs 120 write QPS is two orders of magnitude apart. The redirect path touches only cache (hit) or cache+DB (miss), then fires a click event to Kafka *after* responding.

```mermaid
sequenceDiagram
  participant B as Browser
  participant R as Redirect Service
  participant C as Redis
  participant D as URL Store
  participant K as Kafka
  B->>R: GET /aK3x9B
  R->>C: GET aK3x9B
  alt cache hit (~99%)
    C-->>R: long_url
  else miss
    R->>D: get(code=aK3x9B)
    D-->>R: long_url
    R->>C: SET aK3x9B (TTL 24h)
  end
  R-->>B: 302 Location: long_url
  R--)K: click event (async, fire-and-forget)
```

### ID generation — the core design decision

| Approach | How | Pros | Cons |
|---|---|---|---|
| **Hash the URL** (MD5/SHA-256, take 7 base62 chars) | `hash(longUrl)[:7]` | Same URL → same code (dedupe for free); stateless | Truncation collisions need detect-and-retry (read-before-write); two users shortening the same URL share analytics/expiry — usually wrong |
| **Global counter + base62** | Atomic counter; encode as base62 | Zero collisions; dense keyspace; trivial | Counter is a SPOF/bottleneck; **sequential codes are enumerable** — must obfuscate (e.g., bijective scramble) |
| **Key Generation Service (KGS)** | Pre-generate random codes offline into an `unused_keys` pool; app servers lease batches of ~10K | No collision check on the write path; codes random (non-guessable); write path is one insert | Extra service to operate; leased-but-unused keys leak on server crash (acceptable: keyspace is 290× oversized) |
| **Snowflake-style IDs** | 64-bit time+worker+sequence, base62-encoded | Decentralized, no coordination, battle-tested | Codes are 11 chars not 7; timestamp prefix leaks creation time and partial ordering |

**Recommendation:** KGS for the primary flow — it buys collision-freedom *and* non-guessability, and its failure modes are benign. Mention hash-based as the right answer if the interviewer reframes the problem as "same URL must always yield the same code."

> **Deep dive:** Make KGS crash-safe by marking keys *leased* (not deleted) with a lease expiry. A crashed app server's batch returns to the pool after the lease lapses. Losing a few thousand codes forever is also fine — 3.5T keyspace — but say why it's fine.

## Deep Dives & Bottlenecks

### Hot links

A celebrity tweet drives 500K QPS to **one code** — a single Redis shard's limit. Layered defense: (1) the CDN absorbs it first — serve the 302 from the edge with a short TTL (30–60 s), turning 500K QPS into a few hundred origin requests; (2) in-process LRU cache (Caffeine-style, ~10K entries, 1–5 s TTL) in each redirect server catches whatever leaks past the CDN; (3) if a single key still saturates a Redis shard, replicate hot keys under salted names (`aK3x9B#1..#8`) and read a random replica. Detect hotness with a streaming top-K (count-min sketch) over the click stream.

### Cache stampede (thundering herd)

A popular key expires; 10,000 concurrent requests miss simultaneously and all hit the DB — a self-inflicted DDoS. Fixes, in order of practicality: **request coalescing** (per-key mutex/singleflight so one request refills, the rest wait ~5 ms), **jittered TTLs** (`24h ± rand(1h)` so hot keys never expire in sync), and **probabilistic early refresh** (XFetch: refresh with probability rising as expiry approaches). Coalescing alone usually suffices; name all three.

### Analytics without slowing redirects

Never write analytics synchronously. Respond with the 302, then emit `{code, ts, referrer, ip_prefix, ua}` to Kafka fire-and-forget (buffered producer, `acks=1`, drop-on-full). Consumers aggregate into ClickHouse for dashboards and feed the top-K hot-link detector. Losing 0.1% of click events during a Kafka hiccup is an explicit, acceptable trade — the redirect SLO wins. This decouples a 350M-events/day write load from the serving path entirely.

### Custom aliases

Vanity codes collide with real user intent (`/sale` is contested), so they're a separate namespace concern: reserve a blocklist (routes like `api`, `admin`, plus profanity), enforce length ≥ 5 to protect the auto-generated 7-char space, and claim atomically with a conditional insert (`INSERT … ON CONFLICT DO NOTHING` / DynamoDB `attribute_not_exists`) — never check-then-insert, which races. Custom aliases are <1% of writes, so the uniqueness check's cost is irrelevant.

### Expiration

Don't delete eagerly with a cron scanning 12B rows. Use **lazy expiry** on read (if `expires_at < now()` → `410`, delete from cache) plus a background sweeper that walks a time-partitioned index (or relies on DynamoDB TTL) to reclaim storage. Expired codes are tombstoned, not reissued — reissue means someone's old printed QR code now points at an arbitrary new destination, which is a real abuse vector.

> **Pitfall:** Saying "we'll shard the database" for 7 TB / 120 writes/sec. The DB is not the bottleneck here; the read path and its cache are. Misplaced sharding enthusiasm is the most common way candidates lose signal on this question.

## Trade-offs

| Decision | Chose | Over | Because | Cost accepted |
|---|---|---|---|---|
| Redirect status | 302 | 301 | Analytics + revocability | ~100× more read traffic (cache absorbs it) |
| ID generation | KGS | Hash / counter | No collisions, non-enumerable | One more service to run |
| Store | KV (Dynamo-style) | RDBMS | Pure key lookup at 12K QPS, easy partitioning | No ad-hoc relational queries |
| Consistency | Eventual (AP) | Strong | Availability of the read path wins | New link may 404 for ~1 s on a lagging replica |
| Analytics | Async via Kafka | Sync counters | Redirect p99 protected | Click counts lag ~seconds; small loss tolerated |
| Code length | 7 chars | 6 | 290× headroom vs <5× | One extra character |

## Interview Follow-up Questions

1. **Why not just use an auto-increment DB ID encoded in base62?** It works and is collision-free, but codes become sequential and enumerable — anyone can crawl `/1`, `/2`, … and harvest private links. You'd add a bijective scrambling function (e.g., multiply by a large odd number mod 62⁷), at which point KGS is simpler to reason about.

2. **How do you handle two concurrent requests claiming the same custom alias?** Atomic conditional insert on the unique primary key — the storage engine serializes it; exactly one gets `201`, the other `409`. Never check-availability-then-insert, which has a race window.

3. **A newly created link 404s for some users. Why, and is it acceptable?** Replica lag: the write landed on the leader; a read hit a stale replica. Acceptable for ~1 s given our AP stance; mitigate with read-your-writes for the creator (route the creator's first read to the leader, or return the mapping in the create response so their client doesn't need to read at all).

4. **How would you support 10× the write volume (1B/month)?** Writes go from 120/s to 1,200/s — still modest. KGS pre-generation scales linearly (it's offline); partition the URL store by code (already done); the real pressure appears in analytics ingestion (3.5B events/day), so scale Kafka partitions and ClickHouse shards first.

5. **How do you take down a malicious link instantly if browsers cached a 301?** You can't — that's the core argument for 302. With 302: soft-delete the row, delete the cache key, and CDN-purge the code; propagation is seconds. Also run an async scanning pipeline (Safe Browsing API) on new URLs at create time.

6. **Where does consistent hashing show up in this design?** Twice: the Redis cache tier (so adding/removing a cache node remaps only ~1/N of keys, avoiding a mass-miss stampede) and the partitioned URL store's placement ring in Dynamo-style databases.

7. **Would you dedupe identical long URLs to the same short code?** Only with hash-based generation, and usually you shouldn't: two users shortening the same URL then share expiration, deletion rights, and analytics. Per-request codes keep ownership semantics clean; the storage cost of duplicates is negligible.

8. **How would you serve redirects from the edge entirely?** Push the code→URL mapping into an edge KV (Cloudflare Workers KV / Lambda@Edge + DynamoDB Global Tables). Redirect latency drops to ~10 ms globally; you accept eventual consistency of takedowns (seconds) and move the click event emission into the edge worker.

## Resources

- [System Design Primer — TinyURL solution](https://github.com/donnemartin/system-design-primer/blob/master/solutions/system_design/pastebin/README.md) — the canonical free walkthrough with capacity math you can compare against your own.
- [ByteByteGo / Alex Xu — Design a URL Shortener](https://bytebytego.com/courses/system-design-interview/design-a-url-shortener) — the structure most interviewers themselves studied; know it so you can go beyond it.
- [Instagram Engineering — Sharding & IDs at Instagram](https://instagram-engineering.com/sharding-ids-at-instagram-1cf5a71e5a5c) — the classic real-world treatment of Snowflake-style vs DB-ticket ID generation trade-offs.
- [Twitter Engineering — Announcing Snowflake](https://blog.twitter.com/engineering/en_us/a/2010/announcing-snowflake) — primary source for the 64-bit time+worker+sequence scheme referenced above.
- [Cloudflare Blog — How we scaled Workers KV](https://blog.cloudflare.com/faster-workers-kv-architecture/) — concrete architecture for the "redirects at the edge" follow-up.
- [RFC 9110 — HTTP Semantics, Redirection 3xx](https://www.rfc-editor.org/rfc/rfc9110.html#name-redirection-3xx) — the actual semantics of 301/302/307/308; worth 10 minutes so you never misstate them.
- [Redis Docs — Client-side caching](https://redis.io/docs/latest/develop/reference/client-side-caching/) — background for the in-process hot-key cache layer.
