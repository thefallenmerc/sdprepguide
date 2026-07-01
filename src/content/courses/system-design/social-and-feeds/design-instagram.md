---
title: "Design Instagram"
description: "Photo sharing at a billion users: pre-signed upload pipeline, rendition fan-out, CDN-first reads, petabyte storage math, and stories TTL design."
order: 3
status: complete
chapterType: problem
difficulty: intermediate
tags: [feeds, fan-out, media-storage, cdn, object-storage]
companies: [Meta, Google, Flipkart, Snap]
---

## Problem Statement

Design Instagram: users upload photos (and short videos) with captions, follow each other, scroll a home feed, like and comment, and post 24-hour ephemeral stories. This looks like the news-feed question wearing sunglasses, but the grading rubric is different. Feed fan-out is a solved sub-problem here — run the hybrid push/pull play from [Design a News Feed](/courses/system-design/social-and-feeds/design-a-news-feed/) in two minutes and move on. What the interviewer actually wants to see is the **media plane**: how bytes get from a phone into object storage without transiting your API servers, how one original becomes many renditions, how a CDN absorbs 99 % of reads, and how you do storage arithmetic when every write is megabytes instead of bytes.

> **Interview tip:** Say early: "There are two systems here — a metadata plane (posts, follows, feeds — small rows, classic fan-out) and a media plane (large immutable blobs). They scale differently and I'll design them separately." That one sentence structures your whole answer.

## Functional Requirements

- **Upload photo/video** with caption and tags; client gets acknowledgment quickly, post becomes visible once processing completes.
- **Follow/unfollow** users (the graph itself is a service — see [Design a Social Graph Service](/courses/system-design/social-and-feeds/design-a-social-graph/)).
- **Home feed**: paginated posts from followed accounts, media served at the right resolution per device.
- **Likes and comments** on posts.
- **Stories**: ephemeral posts that expire exactly 24 h after creation.
- Out of scope (state it): DMs, reels ranking/recommendation ML, live video, shopping.

## Non-Functional Requirements

- **Durability of media is absolute**: an acknowledged upload is never lost — this outranks every latency goal.
- **Upload latency**: seconds are fine (users tolerate a progress bar); but time-to-visible after upload should be < 30 s p95.
- **Feed read latency**: p99 < 200 ms for the metadata page; media loads progressively via CDN (thumbnail first).
- **Read-heavy**: ~100 photo views per photo uploaded; design for CDN offload > 95 %.
- **Consistency**: eventual for followers' feeds; read-your-writes for the author's own profile and feed.
- Scale target: 500 M DAU.

## Capacity Estimation

**Uploads (write path):**

- 500 M DAU, 1 in 5 posts daily × 1 photo → **100 M photos/day**.
- 100 M / 86,400 ≈ **~1,200 uploads/s average, ~3,600/s peak** (×3).
- Original photo ≈ 2 MB → ingest bandwidth 1,200 × 2 MB ≈ **2.4 GB/s (~19 Gbps)** average into object storage — this alone justifies pre-signed direct-to-storage uploads; you don't want 19 Gbps of JPEG flowing through app servers.

**Storage (the number that shapes the design):**

- Renditions per photo: original (2 MB) + 1080 px (~300 KB) + 480 px (~100 KB) + 150 px thumb (~15 KB) + AVIF/WebP variants ≈ **~2.5 MB per photo total**.
- 100 M × 2.5 MB = **250 TB/day ≈ 90 PB/year** of new media.
- 3× replication → 270 PB/year; **Reed-Solomon erasure coding (e.g., 10+4, 1.4× overhead)** → ~126 PB/year. At this scale the replication-vs-erasure-coding decision is worth tens of petabytes — say the number out loud. (This is exactly the Haystack → f4 evolution at Facebook: hot photos replicated, warm photos erasure-coded.)
- Metadata is a rounding error: 100 M posts/day × ~1 KB ≈ 100 GB/day.

**Reads:**

- Each DAU views ~100 photos/day → 50 B views/day ≈ **~580 k image fetches/s average**.
- Average served rendition ~100 KB → **~58 GB/s (≈460 Gbps) edge egress**. With a 95 % CDN hit rate, origin egress is 5 % ≈ **2.9 GB/s (~23 Gbps)** — tractable; without a CDN it is not. The CDN is load-bearing infrastructure, not an optimization.

**Feed metadata QPS:** 500 M DAU × 5 feed opens ≈ 2.5 B/day ≈ 29 k/s average, ~90 k/s peak — same shape as the news-feed chapter; the Redis feed-cache sizing there transfers directly.

## API Design

Upload is deliberately a **three-step flow** so media bytes never touch application servers:

```
1. POST /v1/uploads            { media_type, size, checksum }
   → 201 { upload_id, presigned_url, expires_in }

2. PUT {presigned_url}         (client → object storage directly, resumable/multipart)

3. POST /v1/posts              { upload_id, caption, tags[] }
   → 202 { post_id, state: "processing" }

GET  /v1/feed?cursor=&limit=20 → { items: [ { post_id, author, caption,
                                     media: { thumb_url, urls_by_width{} },
                                     like_count, created_at } ], next_cursor }
POST /v1/posts/{id}/likes      |  DELETE /v1/posts/{id}/likes
POST /v1/stories               { upload_id }   → { story_id, expires_at }
GET  /v1/stories/tray          → ring of followed users with unseen stories
```

Why two steps before the post exists: the pre-signed URL scopes the client to exactly one key with a TTL; storage handles resumable multipart upload natively; and the post row is only created once the bytes are durably landed — no dangling posts pointing at half-uploaded blobs. The `202 processing` response gives the client an honest state to render while renditions generate.

Media URLs in responses are **CDN URLs with immutable cache keys** (`/media/{media_id}/1080.avif`) — content-addressed, cacheable forever (`Cache-Control: immutable`), because media never mutates; edits create new media IDs.

## Data Model

Instagram famously ran on **sharded PostgreSQL** with IDs that embed shard information (41-bit timestamp | 13-bit shard | 10-bit sequence) — time-sortable like Snowflake, plus the ID tells you which shard owns the row.

```
media:    media_id (PK) | owner_id | storage_key | state (uploading|processing|ready)
          | renditions_json | checksum_sha256 | phash | created_at
posts:    post_id (sharded PG, PK) | author_id | media_ids[] | caption | created_at | state
          index: (author_id, created_at DESC)
stories:  story_id (PK) | author_id | media_id | created_at | expires_at
          index: (author_id, expires_at)   -- only rows with expires_at > now() are live
likes:    (post_id, user_id) edge table; display counts from a sharded counter service
follows:  delegated to the social-graph service (both directions materialized)
feed:     feed:{user_id} → Redis ZSET of post_ids (see news-feed chapter)
```

Key separation: **media metadata is not post metadata**. A media row exists before its post (during upload), can outlive a deleted post (retention/audit), and is the anchor for deduplication and renditions. Blobs themselves live in object storage keyed by content hash + media ID; the database stores only pointers.

## High-Level Design

```mermaid
flowchart LR
  C[Client] -->|1. create upload| API[API / Upload Service]
  API --> MDB[(Media Metadata DB)]
  C -->|2. PUT presigned| OS[(Object Storage<br/>originals)]
  OS -->|event: object created| Q[[Kafka: media-events]]
  Q --> P[Processing Workers<br/>resize / transcode / filters]
  P --> RS[(Object Storage<br/>renditions)]
  P -->|state=ready| MDB
  P --> PQ[[Kafka: post-ready]]
  PQ --> FO[Feed Fan-out Workers]
  FO --> FC[(Redis Feed Caches)]
  RS --> CDN[CDN Edge]
  CDN --> C2[Readers]
  C2 --> FS[Feed Service] --> FC
  FS --> MDB
```

**Upload path:** client asks for an upload session, PUTs bytes straight to object storage, then creates the post. The storage-event → Kafka → worker pipeline generates renditions (downscale ladder, format variants, EXIF strip, safety scan) and flips media `state` to `ready`, which triggers feed fan-out. Publish-to-followers is gated on processing success so no follower ever receives a broken image.

**Read path:** Feed Service returns metadata + rendition URL sets; the client picks a width; the CDN serves ~95 %+ of media requests from edge. Origin misses hit the renditions bucket, never the processing pipeline.

**Feed generation:** hybrid fan-out exactly as in the [news-feed chapter](/courses/system-design/social-and-feeds/design-a-news-feed/) — push post IDs to follower ZSETs for normal accounts, pull-and-merge for celebrities. The Instagram-specific delta is only the trigger (fan-out fires on `media ready`, not on the POST) and the payload (IDs only; media URLs are hydrated at read).

```mermaid
sequenceDiagram
  participant C as Client
  participant U as Upload Service
  participant S as Object Storage
  participant K as Kafka
  participant W as Processing Worker
  C->>U: POST /uploads {size, checksum}
  U-->>C: {upload_id, presigned_url}
  C->>S: PUT bytes (multipart, resumable)
  S-->>C: 200 (etag)
  C->>U: POST /posts {upload_id, caption}
  U-->>C: 202 {post_id, processing}
  S->>K: object-created event
  K->>W: consume
  W->>S: read original, write 4-6 renditions
  W->>U: media state = ready
  W->>K: post-ready → feed fan-out
```

### Stories: designing for expiry

Stories are posts with a hard 24 h lifetime. Do **not** design around a delete job as the correctness mechanism:

- **Correctness = read-time filtering.** Every read checks `expires_at > now()`. An expired story is invisible the instant it expires, regardless of cleanup lag.
- **Cleanup = background reclamation.** Redis story trays use native TTLs (`EXPIRE`); DB rows are swept by a partition-drop (partition stories by day, drop yesterday's partition — O(1) instead of 100 M row deletes); blobs go through an object-storage lifecycle rule after a grace period.
- Fan-out for stories is lighter than feed fan-out: push a `(author_id, story_id)` marker into followers' tray sets with a TTL equal to the story's remaining life — the TTL does the un-fan-out for free.

## Deep Dives & Bottlenecks

**Celebrity fan-out.** Same hybrid threshold as the news feed; the media twist is the *thundering herd on renditions*. When a 200 M-follower account posts, tens of millions of clients fetch the same handful of CDN objects within minutes. CDN tiered caching (edge → regional shield → origin) plus request coalescing at the shield keeps origin fetches to ~one per rendition per shield. Pre-warm is possible (push renditions to shields on celebrity `post-ready`) but usually unnecessary — say you'd measure origin hit spikes first.

**Explore page.** A second feed with inverted mechanics: candidates come from embeddings/co-engagement ("accounts like ones you engage with"), not the follow graph. Architecturally: an offline/streaming pipeline builds per-user candidate pools (two-tower retrieval → ranking), materialized into a `explore:{user_id}` cache refreshed on a schedule. The key interview point: explore is **pull/precompute-per-user**, never fan-out-on-write — there is no author→audience edge to fan out along.

**Image deduplication.** Two different problems, two different hashes:

| Goal | Hash | Action |
|---|---|---|
| Storage dedup (same bytes uploaded twice — reshares, backups) | SHA-256 of content | Content-addressed storage: second upload becomes a metadata pointer + refcount; blob written once |
| Near-duplicate / abuse detection (re-encoded, cropped, meme'd) | Perceptual hash (pHash / Meta's PDQ) | Similarity lookup in an ANN index; used for copyright/CSAM matching, not storage |

Refcounting matters on delete: a blob is reclaimable only when its last referencing media row dies — which is why media rows, not posts, own storage keys.

**Processing-pipeline backpressure.** A viral moment (New Year's Eve: 3–5× upload spike) must not corrupt the pipeline. Because ingestion (object storage) is decoupled from processing (Kafka consumers), a backlog delays *time-to-visible*, never loses bytes. Mitigations: autoscale workers on consumer lag; prioritize the 1080 px rendition (publish when it's ready, backfill AVIF/thumbnail variants later); and keep a lag SLO — "p95 time-to-visible" is the honest metric, not worker CPU.

**Hot shards from time-ordered IDs.** Time-prefixed storage keys concentrate writes on one object-storage partition. Prefix keys with a hash fragment (`{hash2}/media_id/...`) to spread writes — the same lesson as hash-vs-range sharding in [Design Twitter](/courses/system-design/social-and-feeds/design-twitter/).

> **Pitfall:** Proxying uploads through your API tier "for validation". At 19 Gbps ingest you've turned stateless app servers into an accidental storage network. Validate with the checksum declared in step 1, verify against the storage ETag in step 3, and scan asynchronously in the pipeline.

> **Deep dive:** Why pre-computed renditions instead of on-the-fly edge resizing? Edge resize (Cloudflare-style) wins on storage (originals only) and flexibility (any width), but costs CPU per cache miss, adds tail latency, and at 100 M uploads/day the rendition ladder is generated once and read 100× — precompute amortizes perfectly. The hybrid many teams land on: precompute the 3–4 workhorse sizes, allow edge resize for long-tail exotic dimensions.

> **Interview tip:** When storage math hits petabytes, mention tiering unprompted: hot (< 1 month, replicated, SSD-backed cache) → warm (erasure-coded f4-style) → cold. Access frequency for a photo decays ~10× within days of posting; storage cost should follow the same curve.

## Trade-offs

- **Direct-to-storage upload vs proxied**: pre-signed URLs remove app servers from the byte path and give resumability for free, at the cost of a two-phase API and trusting storage events for pipeline triggering.
- **Publish-after-processing vs instant publish with placeholder**: gating on `ready` guarantees followers never see broken media, but adds seconds to visibility; a "processing" placeholder for the author preserves read-your-writes.
- **Precomputed renditions vs edge resize**: ~25 % more storage buys predictable read latency and zero resize CPU on the hot path.
- **Erasure coding vs replication**: 1.4× vs 3× overhead (tens of PB/year saved) traded against higher rebuild cost and read amplification — hence tiering by age.
- **Read-time expiry filtering vs delete-job correctness for stories**: filtering makes correctness independent of cleanup lag; the cost is an `expires_at` predicate on every story read.
- **Feed stores IDs, not media URLs**: one hydration hop in exchange for edits, dedup pointers, and rendition changes being invisible to 200 M cached feed entries.

## Interview Follow-up Questions

1. **"A user with 200 M followers posts — trace what happens and when followers see it."** Bytes land in object storage; renditions generate (~seconds); post is *not* fanned out (celebrity path) — it's pulled and merged at read time by each follower's feed request, so visibility is bounded by processing time plus feed-cache TTLs, not by a 200 M-insert storm. The CDN, not the feed system, absorbs the media load.
2. **"Upload succeeds but the app crashes before step 3 — what's the orphan story?"** A media row in `uploading/processing` state with no post. A janitor expires upload sessions after N hours, refcount hits zero, lifecycle policy reclaims the blob. No user-visible artifact because posts are created only in step 3.
3. **"How do you serve the right image size to a 4-inch Android on 3G vs a retina iPad?"** Return the rendition URL map and let the client pick via `srcset`-style logic; thumbnail-first progressive loading; Accept-header-negotiated AVIF/WebP at the CDN. Never one-size-fits-all — bandwidth math changes ~10× between renditions.
4. **"Can a story 'un-expire' if clocks skew?"** Expiry compares against server time at read; `expires_at` is written once at creation. Clock skew between cleanup jobs and read path can delay reclamation but never resurrect content, because filtering is the correctness layer.
5. **"Likes on a viral post are incrementing 100 k/s — does the count block rendering?"** No — counts come from a sharded counter service, approximate and cache-served ("1.2 M"); the exact `(post, user)` edge set stays consistent for idempotency. Same pattern as [Design Twitter](/courses/system-design/social-and-feeds/design-twitter/)'s counter deep dive.
6. **"What breaks at 10× scale first?"** Storage economics (900 PB/year forces aggressive tiering + dedup), then origin egress on CDN misses (raise hit rate via longer immutable TTLs and shield tiers), then processing throughput (linear worker scale-out — the easy one). Feed fan-out scales as in the news-feed chapter.
7. **"Why not store photos in the database?"** 250 TB/day of blob traffic through a B-tree destroys cache locality, backup windows, and replication; object storage gives 11-nines durability, lifecycle tiering, and pre-signed access control natively. The DB stores pointers and truth about state.

## Resources

- [Sharding & IDs at Instagram (Instagram Engineering)](https://instagram-engineering.com/sharding-ids-at-instagram-1cf5a71e5a5c) — the real shard-embedded ID scheme this chapter's data model uses.
- [Finding a needle in Haystack: Facebook's photo storage (OSDI '10 paper)](https://www.usenix.org/legacy/event/osdi10/tech/full_papers/Beaver.pdf) — why filesystem-per-photo dies at scale and how a log-structured blob store fixes metadata overhead.
- [f4: Facebook's Warm BLOB Storage System (OSDI '14 paper)](https://www.usenix.org/system/files/conference/osdi14/osdi14-paper-muralidhar.pdf) — the erasure-coding/tiering math behind the storage-cost trade-off above.
- [Scaling Instagram Infrastructure (InfoQ talk, Lisa Guo)](https://www.infoq.com/presentations/instagram-scale-performance/) — first-hand account of Instagram's Django/Postgres/Cassandra stack evolution at Meta scale.
- [What Powers Instagram (Instagram Engineering)](https://instagram-engineering.com/what-powers-instagram-hundreds-of-instances-dozens-of-technologies-adf2e22da2ad) — the classic early-architecture writeup; great for grounding "start simple" narratives.
- [The PDQ perceptual hash (Meta open source)](https://github.com/facebook/ThreatExchange/tree/main/pdq) — the real algorithm behind near-duplicate image matching for integrity use cases.
- [AWS S3 multipart upload + presigned URLs (docs)](https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpuoverview.html) — the exact primitives the three-step upload flow is built on.
