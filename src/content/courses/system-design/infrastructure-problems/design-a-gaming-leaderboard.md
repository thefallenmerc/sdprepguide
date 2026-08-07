---
title: "Design a Gaming Leaderboard"
description: "Real-time rankings for 100M players: Redis sorted-set mechanics, the my-rank query, sharded ZSETs with prefix-sum ranks, and percentile bucketing for the long tail."
order: 7
status: complete
chapterType: problem
difficulty: intermediate
tags: [leaderboard, redis, sorted-sets, ranking, sharding]
companies: [Riot Games, Activision, Google, Amazon, Dream11, Zynga]
---

## Problem Statement

Design the ranking backend for a large multiplayer game. When a match ends, every participant's score changes; players immediately want three views: the global top 100, their own exact rank, and the handful of players just above and below them. During a seasonal tournament the game has 100M+ registered players and millions concurrently online.

This problem sounds like a weekend project until the interviewer asks: *"What's my rank, exactly, among 100 million players, in under 50 ms?"* A SQL `COUNT(*) WHERE score > ?` is a scan over up to 100M rows per request. The whole design is about making rank a cheap primitive — and knowing when to stop paying for exactness.

## Functional Requirements

- **Update score** on match completion (delta or absolute), idempotently per match.
- **Top-N**: the global top 100/1000, refreshed near-real-time.
- **My rank**: a player's rank plus a window of ±K neighbors (relative leaderboard).
- **Periodic boards**: daily, weekly, and seasonal leaderboards with hard resets; final standings are archived and viewable forever.
- Extensions to name but not build first: friends-only boards, per-region boards, percentile display ("top 2%").

## Non-Functional Requirements

- Rank reads p99 < 50 ms; top-N p99 < 20 ms (it's the game's home screen).
- Score update visible in rankings within ~1 second (near-real-time, not transactional).
- Scale: 100M players per board, 5M concurrent during tournaments.
- Exactness where it matters: exact ranks for the head (say top 10K) and for each player's own neighborhood; approximate ranks acceptable deep in the tail.
- Durability: the leaderboard itself can be rebuilt; match history is the source of truth and must never be lost.

## Capacity Estimation

**Write path (score updates).** Tournament peak: 5M concurrent players, average match length 10 minutes, 10 players per match:

- Matches finishing per second = 5M / (10 × 60 s) ≈ 8,300 matches/s
- Score updates = 8,300 × 10 players ≈ **83K ZINCRBY/s** at peak

A single Redis node does 100K+ simple ops/s, so writes fit on one node — but with zero headroom. Plan for 2–3 shards on writes alone.

**Read path.** 5M concurrent, each client refreshing its rank every 30 s and top-100 every 10 s:

- My-rank reads = 5M / 30 ≈ **167K reads/s** — per-user, uncacheable at the edge
- Top-100 reads = 5M / 10 = 500K/s — but one cached value serves all of them; origin sees ~1 read/s per cache TTL

That asymmetry is the design: top-N is a broadcast problem (cache fan-out), my-rank is the real per-user QPS you must serve from the sorted structure.

**Memory.** A Redis ZSET entry costs roughly: member string (8-byte player ID as a 16-char string), skiplist node (~64 B with level pointers), dict entry for O(1) score lookup (~50 B), plus allocator overhead — call it **~130 bytes/member** in practice.

- 100M players × 130 B ≈ **13 GB** for one board
- Daily + weekly + seasonal concurrently ≈ 40 GB, plus replicas

13 GB fits in one big node's RAM, but a single node is now your write ceiling, your failover blast radius, and a 13 GB RDB snapshot fork. This is why we shard *before* memory forces us to.

## API Design

```
POST /v1/boards/{boardId}/scores
  { "playerId": "p_84121", "matchId": "m_991", "delta": 250 }
  → 200 { "newScore": 15750 }        # matchId makes retries idempotent

GET /v1/boards/{boardId}/top?n=100
  → { "asOf": ..., "entries": [{ "rank": 1, "playerId": ..., "score": ... }] }

GET /v1/boards/{boardId}/players/{playerId}/rank?window=5
  → { "rank": 48213, "percentile": 99.95, "above": [...], "below": [...] }
```

The score endpoint is internal (game servers only, mTLS) — never trust client-reported scores. `matchId` is the idempotency key: the score service records processed `(boardId, matchId, playerId)` tuples (Redis SET with the season's TTL) and drops duplicates, so game-server retries can't double-count.

## Data Model

**Hot path — Redis sorted set per board:**

```
ZINCRBY board:s14:global 250 p_84121     # O(log N) update
ZREVRANK board:s14:global p_84121        # O(log N) exact rank
ZREVRANGE board:s14:global 0 99 WITHSCORES  # O(log N + 100) top-100
```

A ZSET is a skiplist plus a hash: the hash gives O(1) score lookup, the skiplist keeps members score-ordered and — critically — stores *span* counts on its forward pointers, which is what makes `ZREVRANK` O(log N) rather than a scan. This one data structure is the entire hot path, which is why this problem is "the Redis problem" in interviews.

**Durable source of truth** (Postgres/DynamoDB): `match_results(match_id, board_id, player_id, delta, ts)` — append-only. The ZSET is a derived view: lose it, and a replay job rebuilds it from match history. Never make Redis the only copy of scores.

**Tie-breaking with composite scores.** ZSET scores are 64-bit doubles with 53 bits of integer precision. Pack: `composite = game_score × 2^20 + (2^20 − seconds_into_season_at_last_update)`. Two players on 15,750 points are now ordered earliest-to-reach-first, deterministically, on every read — no application-side tie logic, no rank flapping. Budget: 33 bits for score (8B max) and 20 bits (~12 days of seconds granularity — use minutes for a 90-day season) for time.

> **Pitfall:** Skipping tie-breaking looks harmless until two players share rank 1 and your UI shows each of them as #1 or #2 depending on which replica served the read. Deterministic total order is a correctness feature, not polish.

## High-Level Design

```mermaid
flowchart LR
  GS[Game servers] -->|match result| SS[Score service]
  SS -->|idempotency check + ZINCRBY| R[(Redis ZSET shards)]
  SS -->|append| K[Kafka: match_results]
  K --> DB[(Match history DB)]
  K --> AC[Anti-cheat pipeline]
  P[Player clients] --> API[Leaderboard API]
  API -->|my-rank| R
  API -->|top-N| TC[Top-N cache / CDN]
  TC -->|refresh 1-2s| R
```

Flow: game servers report authoritative results to the score service, which dedupes by `matchId`, updates the ZSET, and appends to Kafka. Kafka fans out to the durable store (rebuild source) and the anti-cheat pipeline. Reads split: my-rank goes to Redis; top-N is served from a materialized cache refreshed every 1–2 s and pushed to the CDN — 500K clients read one JSON blob, Redis answers one query.

**Periodic boards** are just separate keys: `board:daily:2026-08-16`, `board:week:2026-w33`, `board:s14:global`. A score update writes all active boards (3 ZINCRBYs). At period close, a job runs `ZREVRANGE 0 -1` to snapshot final standings into the archive store, then the key expires via TTL — reset is key rotation, not deletion, so there's no moment where a live board is half-cleared.

> **Interview tip:** Say "the ZSET is a rebuildable projection of the match log" early. It reframes every durability question — failover, corruption, resharding — as "replay Kafka," which is a much stronger position than defending Redis persistence settings.

## Deep Dives & Bottlenecks

### Sharding one board: rank = local rank + prefix sum

When one board exceeds one node (memory or write QPS), shard the ZSET **by score range**: shard 0 holds scores [90K, ∞), shard 1 holds [80K, 90K), … Global rank of player *p* in shard *i*:

```
global_rank(p) = Σ (cardinality of shards 0..i−1)  +  ZREVRANK(shard_i, p)
                 └────── prefix sum ──────┘
```

Worked example, 100M players over 10 range shards:

| Shard | Score range | Cardinality | Prefix sum (players above) |
|---|---|---|---|
| 0 | ≥ 90K | 2M | 0 |
| 1 | 80–90K | 8M | 2M |
| 2 | 70–80K | 15M | 10M |
| … | … | … | … |

Player with score 84K → shard 1, local `ZREVRANK` = 3,120,455 → global rank = 2,000,000 + 3,120,455 = **5,120,455**. One O(log N) query plus an addition.

```mermaid
sequenceDiagram
  participant C as Client
  participant API as Leaderboard API
  participant PS as Prefix-sum cache
  participant S1 as ZSET shard 1 (80-90K)
  C->>API: GET /players/p_84121/rank
  API->>PS: players above shard 1?
  PS-->>API: 2,000,000 (refreshed 1/s from ZCARDs)
  API->>S1: ZREVRANK p_84121
  S1-->>API: 3,120,455
  API-->>C: rank = 5,120,455
```

The prefix sums come from per-shard `ZCARD` (O(1)), cached and refreshed every second — so tail ranks are accurate to within one second of drift, which is invisible at rank 5M. Costs to name: range shards are **unbalanced** (score distributions are bell-curved, so middle shards are hot — split ranges adaptively), and players **migrate shards** as scores cross boundaries (delete from old, insert into new, ordered so the player is never missing: insert-then-delete).

The alternative — hash-sharding by player ID — balances load perfectly but destroys rank: computing a global rank needs `ZCOUNT score..+inf` on *every* shard per query (scatter-gather on the hot path). Hash-shard only if you've already given up exact ranks.

### Percentile buckets: nobody needs rank 48,238,113

Below the top ~100K, exact rank is noise — the product-honest display is "Top 4%" or "Diamond III." Maintain a histogram of ~1,000 score buckets (counts updated from the same Kafka stream, or sampled). Rank estimate = sum of counts in buckets above yours + interpolation within your bucket. That's O(1) per query from a 1,000-int array that fits in L2 cache, refreshed every few seconds.

This is the honest scaling answer: **exact skiplist ranks for the head and your own neighborhood window, bucketed percentiles for the tail.** The window query (`ZREVRANGE rank−5 rank+5`) stays exact and cheap because it's local to one shard.

### Hot leaderboard: the global-event problem

A worldwide tournament makes one board absorb all writes and all reads. Writes: score-range sharding above. Reads: my-rank traffic spreads across shards naturally (each player's rank lives on one shard), and each shard gets 2 read replicas — 167K my-rank reads/s over 10 shards × 3 nodes ≈ 5.5K reads/s per node, comfortable. Top-N reads never touch Redis at all (CDN blob). Replication lag of ~100 ms means a player may briefly see their pre-update rank after a match — acceptable; read-your-writes for the *score itself* comes from the API echoing `newScore` in the update response.

### Anti-cheat: validate before you rank

Scores enter the ZSET fast but enter it *provisionally*. The Kafka-fed anti-cheat pipeline checks each result against bounds (max possible score per match type, rate of improvement, server-side match telemetry) plus ML scoring; flagged players are removed (`ZREM`) and quarantined. For the money rounds — final seasonal standings, anything paying out prizes — publication waits for the async validation to clear the top entries. Design principle: **cheap synchronous sanity checks in the score service (bounds, idempotency), expensive detection async** — never put a model inference on the 83K writes/s path.

> **Deep dive:** Why not validate fully before ranking? Because a 30-second validation delay on every update makes the leaderboard feel dead during the tournament. Rank optimistically, revoke rarely, and gate only irreversible actions (payouts) on full validation — the same optimistic pattern as fraud review in payments.

### Historical boards

Final standings are immutable once a season closes: snapshot the full ordered list to S3 (Parquet: rank, player, score — 100M rows ≈ a few GB), keep the top 10K in a small DB table for instant "past seasons" screens, and drop the ZSET. Serving history from Redis RAM would be paying DRAM prices for cold data forever.

## Trade-offs

| Decision | Chosen | Alternative | Why |
|---|---|---|---|
| Rank store | Redis ZSET (skiplist) | RDBMS with score index | `COUNT(*)` rank queries are O(N) scans; ZREVRANK is O(log N). DB stays as rebuild source, not query path |
| Sharding key | Score range + prefix sums | Hash by player ID | Range keeps rank a 1-shard query; hash needs all-shard scatter-gather per rank read |
| Tail ranks | Bucketed percentiles | Exact everywhere | Exactness below rank ~100K costs shards and buys nothing users can perceive |
| Tie order | Composite score (score‖inv-timestamp) | App-side tie logic | Determinism in the data structure; identical order on every replica, every read |
| Top-N serving | Materialized blob → CDN | Query Redis per read | Turns 500K QPS into 1 QPS; staleness of 1–2 s is invisible |
| Durability | Kafka log + replay | Redis AOF as truth | Replay also powers anti-cheat, rebuilds, and resharding; AOF only powers restarts |

## Interview Follow-up Questions

**"A ZSET shard dies mid-tournament. What's the recovery story and how stale do ranks get?"**
Failover to a replica in seconds (lag ~100 ms of updates, which replay from Kafka using consumer offsets — updates are idempotent by matchId, so overlap is safe). If both copies die, rebuild that score range from the match-history log: 10M members insert at ~200K/s ≈ under a minute, during which that shard's players see cached/percentile ranks flagged `asOf`.

**"How do you show rank 4,382,119 cheaply — and would you?"**
I can (range shard + prefix sums, one O(log N) query), but I'd argue product-wise for "Top 4%" from the bucket histogram below the top ~100K: O(1), no shard fan-out, and more meaningful to the player. Exact rank stays available for the neighborhood window where players actually compare.

**"Two players hit the same score in the same second — who's ahead, and is it stable?"**
The composite score (score in high bits, inverted update-time in low bits) ranks whoever reached the score first higher, and because the order lives in the ZSET score itself, every replica and every read agrees. Same-timestamp collisions at your time granularity fall back to member lexicographic order — still deterministic.

**"Score updates come as deltas; a game server retries after a timeout. Do you double-count?"**
No — `(boardId, matchId, playerId)` is checked in a dedupe set before ZINCRBY, both stored in the same Redis instance (hash-tagged to one slot) so check-and-apply runs atomically in a Lua script. The Kafka consumer applies the same key for replay idempotency.

**"Friends leaderboard for a player with 300 friends?"**
Don't materialize a ZSET per player (100M boards). Fetch 300 scores with one `ZMSCORE` (O(300)) and sort in the API layer — 300 elements is nothing. Only materialize for whales (streamers with 100K followers) as an optimization.

**"Season reset at midnight: how do you avoid a stampede or a half-reset board?"**
Reset is key rotation, not mutation: the new season's key already exists and receives writes at 00:00 while the old key is snapshotted then TTL-expired. The top-N cache flips atomically to the new key. There is no in-place clear, so no reader ever sees a partially-emptied board.

**"Why not keep everything in one big Redis node — 13 GB fits?"**
It fits in RAM but not in failure math: 83K writes/s leaves no headroom, BGSAVE forking a 13 GB heap causes latency spikes, failover loses the whole board at once, and one hot key row means one CPU core serializes every update. Sharding is for blast radius and write ceiling before it's for memory.

## Resources

- [Redis Sorted Sets — official docs](https://redis.io/docs/latest/develop/data-types/sorted-sets/) — the exact command semantics and complexity guarantees (ZINCRBY, ZREVRANK) the whole design leans on.
- [Skip Lists: A Probabilistic Alternative to Balanced Trees (Pugh, 1990)](https://15721.courses.cs.cmu.edu/spring2018/papers/08-oltpindexes1/pugh-skiplists-cacm1990.pdf) — the original paper; read it to explain *why* rank queries are O(log N) with span-counted pointers.
- [Building a real-time gaming leaderboard with Amazon ElastiCache for Redis](https://aws.amazon.com/blogs/database/building-a-real-time-gaming-leaderboard-with-amazon-elasticache-for-redis/) — a concrete managed-Redis reference implementation, useful for the "how would you actually deploy this" follow-up.
- [Leaderboard System Design — systemdesign.one](https://systemdesign.one/leaderboard-system-design/) — a thorough independent walkthrough of the same problem; good for comparing your shard-and-bucket answers against another full treatment.
- [Redis solutions: Leaderboards](https://redis.io/solutions/leaderboards/) — Redis's own pattern write-up, including the periodic-board key-naming idiom used here.

Related chapters: rate limiting the score-submission API is its own problem — see [Design a Rate Limiter](/courses/system-design/foundational-problems/design-a-rate-limiter/); the top-K problem generalizes the head-of-board question to heavy-hitter streams — see the Top-K service chapter in this module.
