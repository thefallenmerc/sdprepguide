---
title: "Design a News Feed"
description: "Facebook/LinkedIn-style feed: fan-out on write vs read, the celebrity problem, Redis feed caches, ranking pipelines, and delete propagation."
order: 1
status: complete
chapterType: problem
difficulty: intermediate
tags: [fan-out, caching, ranking, feeds]
companies: [Meta, LinkedIn, Twitter]
---

## Problem Statement

Design the news feed for a social network: users publish posts, follow other users, and open a personalized, reverse-chronological (later: ranked) feed of posts from the people they follow. This is the canonical read-path-dominated problem, and the interviewer is almost always steering you toward one decision: **do you compute the feed when a post is written, or when the feed is read?** Everything else — cache design, the celebrity problem, ranking, consistency — falls out of that choice.

> **Interview tip:** Name the fan-out decision in your first two minutes ("the crux here is fan-out on write vs fan-out on read; I'll size both before choosing"). It signals you know where the problem's center of gravity is.

## Functional Requirements

- **Publish post**: text up to ~10 KB, optionally with images/video (media handled by a separate pipeline; the feed stores references).
- **Follow / unfollow** users.
- **Get feed**: paginated list of posts from followed users, newest-first initially; ranking is a v2 concern we design for but don't block on.
- **Delete / edit post**: must eventually disappear from or update in all followers' feeds.
- Out of scope (say so explicitly): comments/likes systems, notifications, ads insertion, groups/pages.

## Non-Functional Requirements

- **Read-heavy**: feed reads outnumber post writes by ~100:1. Optimize the read path.
- **Latency**: feed load p99 < 500 ms end-to-end; the feed-service portion budget ~200 ms.
- **Eventual consistency is fine**: a follower seeing a post 5–30 s after publish is acceptable. A user seeing **their own** post immediately is *not* negotiable (read-your-writes).
- **Availability over consistency** (AP lean): serving a slightly stale feed beats serving an error.
- **Scale**: 300 M DAU class.

## Capacity Estimation

Assume 300 M DAU. Show the arithmetic, don't assert results.

**Write path (posts):**

- 1 in 10 DAU posts per day, ~1 post each → 30 M posts/day.
- 30 M / 86,400 s ≈ **350 posts/s average**, peak ×3 ≈ **~1,000 posts/s**.

**Read path (feed loads):**

- Each DAU opens the feed ~5 times/day → 1.5 B feed loads/day.
- 1.5 B / 86,400 ≈ **~17,400 feed reads/s average**, peak ×3 ≈ **~50,000 reads/s**.
- Read:write ratio ≈ 1.5 B : 30 M = **50:1** on requests — and far higher on items touched, since each feed load returns ~20 posts.

**Fan-out amplification (the number that decides the architecture):**

- Average followers per user: 200. Fan-out on write turns 350 posts/s into 350 × 200 = **70,000 feed-cache inserts/s** average, ~**210,000/s peak**. That's a big but tractable Redis write load.
- The tail is the killer: a 10 M-follower account posting once triggers **10,000,000 inserts** — at 100 k inserts/s that's a 100-second storm for one post. This single line of math justifies the hybrid design below.

**Feed cache sizing:**

- Cache 500 post IDs per user. Entry = 8-byte post ID + 8-byte timestamp/score ≈ 16 B; with Redis sorted-set overhead budget ~64 B/entry.
- Per user: 500 × 64 B ≈ 32 KB. For 300 M cached users: 300 M × 32 KB ≈ **9.6 TB** — spread over ~100 Redis nodes with 128 GB RAM each (leaving headroom). Caching only users active in the last month cuts this substantially.

**Post storage:**

- 30 M posts/day × ~1 KB metadata+text ≈ 30 GB/day → ~11 TB/year before replication; ×3 replication ≈ 33 TB/year. Media is orders of magnitude larger but lives in object storage, not the feed store.

## API Design

```
POST /v1/posts
  body: { text, media_ids[] }        → 201 { post_id, created_at }

DELETE /v1/posts/{post_id}           → 204

POST /v1/follows/{followee_id}       → 204
DELETE /v1/follows/{followee_id}     → 204

GET /v1/feed?cursor={cursor}&limit=20
  → 200 { items: [ { post_id, author, text, media[], created_at } ],
          next_cursor }
```

Pagination is **cursor-based**, never offset-based. The cursor encodes `(last_score, last_post_id)` — opaque and base64-encoded. Offset pagination breaks when new posts land between pages (items shift, users see duplicates) and `OFFSET N` scans are O(N) in most stores. The `post_id` tiebreak in the cursor keeps pagination stable when two posts share a timestamp.

## Data Model

Three stores, chosen per access pattern:

**Posts** — Cassandra/DynamoDB-style wide-column, or sharded MySQL (Meta uses MySQL + TAO):

```
posts:    post_id (Snowflake ID, PK) | author_id | text | media_refs | created_at | state
          secondary access: (author_id, created_at DESC) for profile pages & pull-path
```

Snowflake IDs are time-sortable, so `post_id` doubles as the recency score.

**Follow graph** — needs both directions:

```
following: (follower_id, followee_id)   → "who do I follow" (feed pull path)
followers: (followee_id, follower_id)   → "who follows me"  (fan-out path)
```

Store both as separately partitioned tables (partition key = first column) — one table can't serve both lookups efficiently at scale.

**Feed cache** — Redis sorted set per user (details in High-Level Design):

```
feed:{user_id} → ZSET { member: post_id, score: created_at }
```

## High-Level Design

```mermaid
flowchart LR
  C[Client] --> GW[API Gateway / LB]
  GW --> PS[Post Service]
  GW --> FS[Feed Service]
  PS --> PDB[(Posts DB)]
  PS --> MQ[[Kafka: post-events]]
  MQ --> FO[Fan-out Workers]
  FO --> FG[(Follow Graph)]
  FO --> FC[(Redis Feed Cache<br/>ZSET per user)]
  FS --> FC
  FS --> PDB
  FS --> RK[Ranking Service]
  PS --> OS[(Object Storage + CDN<br/>media)]
```

**Write path**: Post Service persists the post, emits an event to Kafka, and returns immediately — publish latency never waits on fan-out. Fan-out workers consume the event, read the author's follower list, and `ZADD` the post ID into each follower's feed ZSET, trimming with `ZREMRANGEBYRANK` to keep 500 entries.

**Read path**: Feed Service does `ZREVRANGEBYSCORE feed:{uid}` for a page of post IDs, hydrates them via a post cache (Memcached/Redis in front of Posts DB) with an MGET, optionally re-ranks, and returns.

### Fan-out on write vs fan-out on read vs hybrid

| Dimension | Fan-out on write (push) | Fan-out on read (pull) | Hybrid |
|---|---|---|---|
| Feed read latency | Fast — one ZSET read | Slow — query N followees, merge | Fast + small merge |
| Write amplification | followers× per post (10 M for celebrities) | none | followers× only for normal users |
| Wasted work | High for inactive followers | none | Bounded |
| Celebrity post | Storm: minutes of lag, hot workers | Fine | Fine — pulled at read |
| Read cost for user following 1,000 accounts | Cheap | 1,000 partition reads + merge | Cheap + merge of ~few celebrity lists |

**Worked comparison:** pure push costs 70 k inserts/s steady-state but 10 M inserts per celebrity post. Pure pull makes every feed read fan out to ~200 followee timelines: 17,400 reads/s × 200 = **3.5 M timeline lookups/s** — worse than the push write load and paid on the latency-critical path.

**Hybrid (what Twitter/Meta actually do)**: classify authors by follower count. Below a threshold (e.g., 100 k followers, or "not a hot publisher") → push. Above it → don't fan out; at read time, the Feed Service pulls recent posts from the few (usually < 5) celebrity accounts the user follows and merges them with the precomputed ZSET. Merge cost is a k-way merge over tiny sorted lists — microseconds. Also skip pushing to followers inactive for 30+ days; rebuild their feed lazily via pull on their next visit.

```mermaid
sequenceDiagram
  participant U as Author
  participant PS as Post Service
  participant K as Kafka
  participant W as Fan-out Worker
  participant R as Redis Feed Cache
  participant F as Follower (reads)
  U->>PS: POST /posts
  PS->>PS: persist post, check follower count
  PS-->>U: 201 (immediately)
  PS->>K: publish post-event
  alt normal user (<100k followers)
    K->>W: consume event
    W->>W: fetch follower ids (batched)
    W->>R: ZADD feed:{fid} for each follower + trim
  else celebrity
    Note over W,R: no fan-out — post stays in author timeline only
  end
  F->>R: ZREVRANGE feed:{fid}
  F->>PS: pull celebrity timelines + merge + hydrate
```

### Ranking pipeline (overview)

Chronological is the v1 contract; ranked feeds change *ordering*, not architecture. Fetch a candidate window (e.g., top 500 IDs from the ZSET + celebrity pulls), hydrate lightweight features (author affinity, content type, age, engagement counts), score with a model (logistic regression → GBDT → two-tower NN as you scale), then apply business rules (author diversity, no two ads adjacent). Keep scoring out of the write path — rank at read time over the candidate set so model updates don't require cache rebuilds.

## Deep Dives & Bottlenecks

**Hot users / the celebrity problem.** Covered by the hybrid split, but note the second-order issue: the *celebrity's post itself* becomes a hot key when 10 M people hydrate it. Cache popular posts in a dedicated hot-post cache with short TTL, replicate the key across several cache nodes (key salting: `post:{id}:{1..8}`), and let CDN/edge caches absorb media. Also protect the follower-list read: fetching 10 M follower IDs must be paginated and rate-limited or the fan-out worker OOMs.

**Feed consistency & read-your-writes.** Fan-out is async, so a user could post and not see it — which reads as data loss. Fix cheaply: the client or Feed Service always merges the user's *own* recent posts (from the posts DB or a small `own:{uid}` list written synchronously) into their feed. Cross-user staleness of seconds is acceptable; monitor fan-out lag (Kafka consumer lag) as a first-class SLO and shed load by delaying fan-out for inactive users first.

**Deletes and edits propagation.** A deleted post may sit in 200 k feed caches. Walking every follower's ZSET to `ZREM` is the same amplification problem in reverse. Standard answer: **filter at read time** — hydration consults post state (tombstone in the post cache/DB); deleted or tombstoned posts are dropped from the response and lazily `ZREM`'d. Edits are easier: feeds store only IDs, and hydration always fetches current content, so edits are automatically visible — just invalidate the post cache entry on edit. This is the payoff for normalizing (IDs in feed, content hydrated) instead of denormalizing full post bodies into each feed.

**Media handling.** Uploads go direct-to-object-storage via pre-signed URLs; an async pipeline transcodes video and generates image renditions; the post references media IDs and the client fetches renditions via CDN. Publish the post only after media processing succeeds (or publish with a "processing" placeholder). Never proxy media bytes through the feed service.

**Redis failure modes.** A lost feed-cache shard means cold feeds for those users, not lost data — rebuild via the pull path (read followees' recent posts) on demand. Use Redis Cluster with replicas; treat the cache as rebuildable state, which keeps the system honest about its source of truth (Posts DB + follow graph).

> **Pitfall:** Storing full post JSON in each follower's feed list. It looks like it saves a hydration hop, but it multiplies memory ~50×, makes edits/deletes require touching every copy, and turns a 9.6 TB cache into an impossible one. Store IDs; hydrate through a shared post cache.

> **Deep dive:** Thundering herd on cache rebuild — if a feed ZSET is missing, thousands of concurrent requests may all trigger the expensive pull-path rebuild. Use a per-user singleflight lock (SET NX with short TTL): one request rebuilds, others wait or get a slightly degraded pull-only page.

## Trade-offs

- **Hybrid fan-out vs pure push/pull**: hybrid buys bounded write amplification and fast reads at the cost of two code paths and a merge step; the threshold is a tunable you should say you'd derive from p99 fan-out lag.
- **IDs-only feed cache vs denormalized content**: one extra hydration round-trip (amortized by MGET and a 95 %+ hit-rate post cache) in exchange for cheap edits/deletes and 50× less memory.
- **Eventual consistency**: seconds of cross-user staleness accepted to keep publish latency low and the system available; patched where humans notice (read-your-writes for own posts).
- **Read-time ranking vs write-time ranking**: ranking at read costs CPU per request but keeps feeds fresh w.r.t. new engagement signals and decouples model iteration from cache format.
- **Cache-as-rebuildable-state**: losing Redis degrades latency, not correctness — a deliberate choice that simplifies operations versus treating the feed cache as durable.

## Interview Follow-up Questions

1. **Why not compute feeds with a fan-out-on-read query like `SELECT … WHERE author_id IN (followees) ORDER BY created_at`?** At small scale, do exactly that. At 17 k reads/s with 200 followees each, it's millions of partition reads per second with a scatter-gather latency tail on the critical path; precomputation moves that cost off the read path.
2. **How do you pick the celebrity threshold?** Empirically: threshold where fan-out time for one post exceeds your staleness SLO (e.g., at 100 k inserts/s per author budget and 30 s SLO → ~3 M followers), then tune down for worker-cost headroom. State it as an SLO-derived tunable, not a magic number.
3. **A user follows 5,000 accounts — does the hybrid read path blow up?** No — only the *celebrity* subset (typically < 10 of them) is pulled at read time; the rest were pushed. Cap merge sources and degrade to the precomputed list if a pathological user follows hundreds of celebrities.
4. **How does unfollow behave?** Lazily: stop future fan-out immediately; existing entries either expire via list trimming or get filtered at hydration by rechecking the follow edge only if the product requires immediate removal (usually it doesn't — say so).
5. **What breaks first as DAU grows 10×?** Fan-out write throughput (700 k inserts/s average) and feed-cache memory (~100 TB). Mitigations: lower the celebrity threshold, skip inactive followers more aggressively, shorten cached feed length, shard Redis wider.
6. **How would you dedupe a post appearing twice (push race + pull merge)?** Merge by `post_id` — ZSET membership is idempotent (`ZADD` overwrites), and the read-time k-way merge dedupes on ID; idempotent fan-out also makes Kafka retries safe.
7. **Where do ads and suggested posts fit?** As additional candidate sources feeding the same ranking/blending stage — the feed service becomes a candidate mixer, which is exactly why ranking-at-read is the right seam.

## Resources

- [Twitter — Timelines at Scale (InfoQ talk, Raffi Krikorian)](https://www.infoq.com/presentations/Twitter-Timeline-Scalability/) — the canonical fan-out-on-write + celebrity-hybrid talk; the real numbers behind this chapter.
- [Meta Engineering — TAO: The power of the graph](https://engineering.fb.com/2013/06/25/core-infra/tao-the-power-of-the-graph/) — how Facebook serves the social graph reads that feed fan-out and hydration depend on.
- [ByteByteGo — Design a News Feed System](https://bytebytego.com/courses/system-design-interview/design-a-news-feed-system) — clean interview-shaped walkthrough to rehearse the narrative arc.
- [system-design-primer — design_twitter_timeline solution](https://github.com/donnemartin/system-design-primer/tree/master/solutions/system_design/twitter) — free worked solution with capacity math to cross-check your own arithmetic.
- [Instagram Engineering — Sharding & IDs at Instagram](https://instagram-engineering.com/sharding-ids-at-instagram-1cf5a71e5a5c) — why time-sortable IDs matter for feed ordering and storage.
- [Redis docs — Sorted sets](https://redis.io/docs/latest/develop/data-types/sorted-sets/) — the exact primitive (ZADD/ZREVRANGE/ZREMRANGEBYRANK) the feed cache is built on.
