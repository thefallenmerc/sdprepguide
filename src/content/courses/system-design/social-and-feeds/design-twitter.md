---
title: "Design Twitter"
description: "Full Twitter/X scope: timelines with celebrity pull-merge, sharding the tweet store and social graph, Earlybird-style search, and streaming trends."
order: 2
status: complete
chapterType: problem
difficulty: advanced
tags: [fan-out, timelines, search, trending, sharding]
companies: [Twitter, Meta, Microsoft]
---

## Problem Statement

Design Twitter/X end-to-end: posting tweets, the follow graph, the home timeline (tweets from people you follow), user timelines (one account's tweets), full-text search over recent tweets, and trending topics. Unlike the generic news-feed question, this one is graded on breadth-with-depth: the interviewer expects you to run the timeline fan-out play quickly, then spend real time on **sharding strategy**, **search indexing**, and **trending** — the parts that separate staff-level answers. Scope it out loud, then allocate time deliberately.

> **Interview tip:** Twitter's real architecture is public (Raffi Krikorian's "Timelines at Scale", the Earlybird paper). Citing real numbers — "Twitter saw ~300 k timeline reads/s vs ~6 k tweet writes/s" — instantly grounds your design in reality instead of guesswork.

## Functional Requirements

- **Tweet**: ≤ 280 chars plus media references; replies, retweets, quotes exist but model them as tweets with a `ref_tweet_id` + type.
- **Follow graph**: follow/unfollow; highly skewed degree distribution (median follower count in the hundreds, tail beyond 100 M).
- **Home timeline**: paginated merged view of followees' tweets; **user timeline**: one user's tweets.
- **Search**: keyword search over recent tweets, near-real-time (visible in search within seconds).
- **Trending**: top-K hashtags/phrases per region over sliding windows of minutes-to-hours.
- Explicitly out of scope: DMs, notifications, ads serving, Spaces.

## Non-Functional Requirements

- **Extreme read skew**: timeline reads : tweet writes ≈ 50–100 : 1. Optimize reads; keep the write path simple and async-heavy.
- **Latency**: home timeline p99 < 200 ms from cache; search p95 < 300 ms; tweet indexed for search < 10 s after post.
- **Eventual consistency acceptable** for cross-user visibility (seconds); read-your-writes for the author.
- **Availability first** (AP lean); no tweet loss once acknowledged (durable write before 2xx).
- **Scale target**: 150 M DAU, worked below.

## Capacity Estimation

150 M DAU; derive everything.

**Tweet writes:**

- 1 in 5 DAU tweets daily, ~2 tweets each → 60 M tweets/day.
- 60 M / 86,400 ≈ **~700 tweets/s average**, peak ×5 (events) ≈ **~3,500/s**. (Real Twitter: 5–7 k/s average, 10× spikes — same order.)

**Timeline reads:**

- Each DAU opens the home timeline ~10 times/day → 1.5 B reads/day ≈ **17,400/s average, ~90 k/s peak** (with ×5 event peaks). Read:write ≈ 1.5 B : 60 M = **25:1** on requests, ~500:1 on tweets delivered (20/page).

**Fan-out load:**

- Average 200 followers → 700 × 200 = **140 k timeline-cache inserts/s average**, ~700 k/s at peak — before the celebrity exclusion. One 100 M-follower account tweeting would alone demand 100 M inserts; this is why celebrities are pull-path, full stop.

**Storage:**

- Tweet row ≈ 300 B (text + metadata) → 60 M × 300 B ≈ 18 GB/day ≈ **6.6 TB/year raw, ~20 TB/year with 3× replication**. Ten years of tweets is a couple hundred TB — modest; media dominates but lives in blob storage.

**Timeline cache:**

- 800 entries/user × ~40 B (id + score + overhead) ≈ 32 KB/user. Cache the ~150 M monthly-active users: 150 M × 32 KB ≈ **4.8 TB of RAM** → ~50 Redis nodes with headroom.

**Search indexing:**

- 700 tweets/s × ~15 tokens each ≈ **10,500 postings/s** appended; a day of tweets ≈ 60 M docs — small enough that *recent* tweets (the ~week that gets 90 %+ of query traffic) fit in RAM across a modest cluster, which is exactly Earlybird's bet.

## API Design

```
POST   /v1/tweets                { text, media_ids[], ref_tweet_id?, ref_type? } → { tweet_id }
DELETE /v1/tweets/{id}
POST   /v1/users/{id}/follow     |  DELETE /v1/users/{id}/follow
GET    /v1/timelines/home?cursor=&limit=20     → { items[], next_cursor }
GET    /v1/timelines/user/{id}?cursor=&limit=20
GET    /v1/search?q=&cursor=&limit=20          → recency-ranked matches
GET    /v1/trends?region=IN                    → [ { topic, tweet_count } ]
```

Cursors encode `(snowflake_id_of_last_item)` — Snowflake IDs are time-ordered, so one opaque token gives stable pagination across home, user, and search timelines.

## Data Model

**Tweets** (source of truth; Manhattan/Cassandra-class store or sharded MySQL):

```
tweets:  tweet_id (Snowflake, PK) | author_id | text | media_refs | ref_tweet_id | ref_type | created_at | state
```

**Social graph** (both directions, separately partitioned — Twitter's FlockDB did exactly this):

```
following: PK follower_id  → sorted set of followee_ids
followers: PK followee_id  → sorted set of follower_ids   (paginated reads; celebrity lists are huge)
```

**Counters** (likes, retweets, follower counts) live in a dedicated sharded counter service — never as columns on the tweet row (see Deep Dives).

### Sharding strategy — the load-bearing decision

| Strategy | How | Pros | Cons |
|---|---|---|---|
| **Shard by user (author_id)** | All of a user's tweets on one shard | User timeline = one-shard query | Celebrity shards are hot for writes *and* reads; big accounts unbalance storage |
| **Shard by tweet_id (Snowflake)** | Hash/range on ID | Perfect write distribution; no hot author shard | User timeline scatter-gathers **every** shard; recent-time ranges hot if range-sharded |
| **Hybrid (recommended)** | Tweets sharded by tweet_id hash; a per-user index `(author_id → recent tweet_ids)` sharded by user; timeline caches absorb hot reads | Balanced writes + cheap user-timeline reads | Two structures to keep in sync (async index update) |

Recommend the hybrid and say why: shard-by-user fails on hot authors (every Elon tweet read hammers one shard), shard-by-tweet fails on user timelines (fan-out to N shards per profile view). The hybrid pays a small write-time double-write for balance on both axes. The **follow graph** shards by user on each direction's key; celebrity follower lists additionally need pagination and per-key read caching since a single key holds 10⁸ entries.

> **Pitfall:** Range-sharding by raw Snowflake ID sends *all current writes* to the newest shard — a rolling hot spot. Hash the ID (or pre-split time buckets across nodes) for the tweet store; keep raw ID ordering only inside per-user indexes and caches.

## High-Level Design

```mermaid
flowchart LR
  C[Client] --> GW[API Gateway]
  GW --> TS[Tweet Service] --> TDB[(Tweet Store<br/>sharded by id-hash)]
  TS --> K[[Kafka: tweet-events]]
  K --> FO[Fan-out Workers] --> RG[(Follow Graph)]
  FO --> TC[(Redis Timeline Cache<br/>list per user)]
  K --> IX[Search Indexer] --> EB[(Earlybird-style<br/>in-memory inverted index)]
  K --> TR[Trend Pipeline<br/>count-min sketch + windows] --> TRS[(Trends Store)]
  GW --> TL[Timeline Service] --> TC
  TL --> UTC[(User-timeline cache<br/>celebrity pull)]
  TL --> TDB
  GW --> SS[Search Service] --> EB
  GW --> TAPI[Trends API] --> TRS
```

One durable write (tweet store) plus one event on Kafka fans into **three independent consumers** — timeline fan-out, search indexing, trend counting — so each pipeline scales, lags, and fails independently.

### Timeline architecture

Per-user Redis structure holding ~800 tweet IDs (Twitter's real timeline cache stored id + user id + bits, ~3 lists per user). Fan-out workers push to followers of sub-threshold authors only; authors above the threshold (Twitter's was in the low tens of thousands of followers for "don't fan out") are merged at read.

```mermaid
sequenceDiagram
  participant U as User
  participant TL as Timeline Service
  participant R as Redis Timeline Cache
  participant UT as User-timeline Cache (celebrities)
  participant PC as Tweet Cache / Store
  U->>TL: GET /timelines/home?cursor=c
  TL->>R: fetch top ~N ids for user
  R-->>TL: [ids, scores]
  TL->>TL: which followees are celebrities? (cached set)
  TL->>UT: fetch recent tweet ids for those 3-5 accounts
  UT-->>TL: small sorted lists
  TL->>TL: k-way merge by snowflake id, dedupe, cut page
  TL->>PC: MGET tweet bodies (hydrate)
  PC-->>TL: tweets (drop tombstoned)
  TL-->>U: 20 tweets + next_cursor
```

The merge is cheap (a few small sorted lists); hydration is the hop to watch — keep the tweet cache hit rate > 95 % so a 20-item page rarely touches the sharded store.

### Search: Earlybird-style indexing

Real-time search wants an inverted index optimized for **recency**: postings lists ordered by time-descending tweet ID, so "query → most recent matches" terminates early without scoring the whole corpus. Earlybird's model, and the one to sketch:

- Indexer consumes tweet events, tokenizes, appends postings into an **in-memory, append-only segment**; the freshest segment is single-writer/many-reader so tweets are searchable in seconds without index locks.
- Segments seal as they fill, get optimized (compressed), and age out to historical tiers; the index is **time-partitioned**, so queries fan out to recent partitions first and stop when they have enough results.
- Ranking = recency + engagement signals + quality filters, applied over the early-terminated candidate set.
- Shard the index by tweet-id hash within each time tier; a scatter-gather blender merges per-shard top-K.

### Trending topics

Exact counting of every (term, region, window) is memory-prohibitive and unnecessary — trends only need approximate top-K:

- Stream tweet events through a processor (Kafka → Flink/Storm-style) that extracts hashtags/n-grams.
- Per region, maintain a **count-min sketch** for frequencies plus a small min-heap of candidate top-K terms — O(width × depth) memory (a few MB for 1 % error) regardless of vocabulary size.
- Use **sliding windows** (e.g., 5-min tumbling buckets, trend score over the last 1–24 h of buckets), and score by *acceleration* — count(now)/expected(baseline) — not raw volume, or "the" and perennial fandoms trend forever.
- Emit top-K per region every ~60 s to a small trends store; the API is a cache read.

## Deep Dives & Bottlenecks

**Thundering herd on a viral tweet.** A tweet going viral concentrates load three ways: hydration of one tweet ID (hot cache key), its counter (millions of increments), and the author's user-timeline (pull path). Mitigations: replicate the hot key across cache nodes via key salting and client-side choice; serve the tweet body from a short-TTL in-process cache on timeline servers (even 1 s of TTL collapses thousands of lookups); coalesce concurrent misses with singleflight so exactly one request per server refills; and let counters be visibly approximate ("1.2 M") so reads hit a lagging aggregate, not the write path.

**Counters at scale.** A `likes` column with row increments serializes on one row lock and dies at ~10³/s. Instead: increment sharded sub-counters (`count:{tweet_id}:{shard 0..63}`, random shard per increment) and sum on read (cached), or buffer increments in memory/Kafka and flush aggregated deltas every second. Idempotency (like = upsert of `(user, tweet)` edge, counter derived asynchronously) prevents double counting on retries. Exact-on-read is unnecessary; exact-in-storage (the edge set) preserves auditability.

**Delete/edit propagation.** Timeline caches hold only IDs, so hydration-time filtering handles deletes (tombstone in tweet cache; lazily trim lists) — same pattern as the news feed. Search is the harder one: the indexer consumes delete events and marks the doc deleted in its segment's deletion bitmap; already-sealed segments filter at query time. Edits (X's edit feature) are modeled as a new tweet version linked to the original, so caches keyed by immutable version IDs never serve stale text.

**Fan-out lag as an SLO.** Kafka consumer lag on the fan-out topic *is* your cross-user freshness. During spikes, shed intelligently: fan out to recently-active followers first, defer dormant ones, and let their next visit rebuild via pull. Publish latency stays flat because the author's 2xx never waited on any of this.

**Celebrity-set caching.** The read path needs "which of my followees are celebrities" on every request — precompute it as a small cached set per user, updated on follow/unfollow and on accounts crossing the threshold, so the merge step never scans 1,000 followees inline.

> **Deep dive:** Why ~800 entries per timeline cache and not 5,000? Memory is linear in list length (4.8 TB → 30 TB), and pagination past the cached window can fall back to pull-and-merge from user-timeline indexes. Cache depth is a cost/latency dial: size it to cover ~99 % of actual scroll depth, and say you'd measure that distribution.

> **Interview tip:** When asked "what breaks at 10× scale?", answer per-pipeline: fan-out inserts (1.4 M/s → lower celebrity threshold, drop dormant users), timeline RAM (48 TB → shorter lists, tiered SSD cache), search ingest (fine — append-only scales linearly with shards), trends (sketches are already sublinear — the win of approximate structures).

## Trade-offs

- **Hybrid fan-out**: two code paths and a read-time merge in exchange for bounded write amplification and fast reads — the celebrity threshold is an SLO-derived tunable.
- **Hybrid sharding**: an extra async per-user index write buys balanced tweet-store writes *and* one-shard user timelines; the sync lag between them is accepted (seconds).
- **Approximate everywhere it's invisible**: count-min sketch trends and lagging counters trade exactness for orders-of-magnitude less memory/contention; the follow-edge set stays exact where correctness is auditable.
- **In-memory recency-ordered search index**: RAM cost for the hot tier in exchange for seconds-level indexing latency and early-terminating queries; historical search degrades to slower tiers by design.
- **AP lean with async pipelines**: independent Kafka consumers mean search, timelines, and trends fail and lag independently — better availability, at the cost of no cross-pipeline consistency guarantee (a tweet can be searchable before it's in every timeline, and that's fine).

## Interview Follow-up Questions

1. **Why not fan out celebrities to online followers only?** Twitter tried variants; the online-set churns constantly and the write storm merely shrinks. Pull-merge is simpler, bounded, and the celebrity list per user is tiny — the merge costs microseconds.
2. **Retweets: copy the tweet or reference it?** Reference (`ref_tweet_id`), hydrate the original at read. Copies would fork counters and break delete semantics (deleting the original must kill all retweets' content).
3. **How does search stay within seconds of real-time?** Append-only in-memory segments with a single writer and lock-free readers — no commit/refresh cycle like batch Lucene; a tweet is visible as soon as its postings append completes.
4. **Why count-min sketch over exact per-term counters?** Vocabulary × regions × windows is unbounded; a CMS gives ε-error frequency estimates in a few MB, and trends only need top-K ordering, where small overestimates rarely reorder winners. Keep exact counters only for the current top-K candidates.
5. **A user with 0 cached timeline (new or long-dormant) logs in — what happens?** Pull path: read their followee list, fetch each followee's recent tweets from user-timeline indexes, merge, serve, and backfill the cache — slower first load (~hundreds of ms), then normal.
6. **How do you keep home timelines correct across unfollow?** Lazily: stop future fan-out immediately; filter existing cached IDs at hydration only if product demands instant removal, else let list trimming age them out.
7. **Where would you add strong consistency, if anywhere?** The follow edge write (so a block/unfollow is durable and ordered) and the tweet's durable write before 2xx. Everything downstream is deliberately eventual.
8. **How is pagination stable when new tweets keep arriving?** Cursors pin to the last-seen Snowflake ID; page N+1 asks for "older than cursor", so new arrivals prepend without shifting or duplicating pages.

## Resources

- [Timelines at Scale — Raffi Krikorian, Twitter (InfoQ)](https://www.infoq.com/presentations/Twitter-Timeline-Scalability/) — the definitive first-hand account of Twitter's fan-out architecture, cache sizing, and real QPS numbers.
- [Earlybird: Real-Time Search at Twitter (paper, PDF)](http://notes.stephenholiday.com/Earlybird.pdf) — the in-memory, recency-ordered inverted index this chapter's search section is modeled on.
- [The Infrastructure Behind Twitter: Scale (Twitter Engineering Blog)](https://blog.x.com/engineering/en_us/topics/infrastructure/2017/the-infrastructure-behind-twitter-scale) — datacenter-level view of Manhattan, caching, and messaging that grounds the storage choices.
- [ByteByteGo — Design Twitter / news feed chapters](https://bytebytego.com/courses/system-design-interview/design-a-news-feed-system) — interview-format rehearsal of the timeline narrative with diagrams.
- [system-design-primer — Design the Twitter timeline and search](https://github.com/donnemartin/system-design-primer/tree/master/solutions/system_design/twitter) — free worked solution with back-of-envelope math to cross-check yours.
- [Announcing Snowflake (Twitter Engineering Blog)](https://blog.x.com/engineering/en_us/a/2010/announcing-snowflake) — why time-sortable 64-bit IDs make cursors, sharding, and merges clean.
- [Meta Engineering — Cache made consistent](https://engineering.fb.com/2022/06/08/core-infra/cache-made-consistent/) — how Meta drives cache invalidation correctness, directly relevant to hydration-time delete filtering.
