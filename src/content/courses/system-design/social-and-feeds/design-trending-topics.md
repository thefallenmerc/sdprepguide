---
title: "Design Trending Topics"
description: "Streaming top-K over a firehose: Kafka ingestion, windowed count-min sketches, z-score spike detection, decay, multi-region merge, and spam defense."
order: 5
status: complete
chapterType: problem
difficulty: advanced
tags: [streaming, sliding-window, count-min-sketch, top-k, kafka]
companies: [Twitter, Meta, Google, ShareChat]
---

## Problem Statement

Design the "Trending" module: from a firehose of posts (100 k+/s), surface the top-K hashtags/topics per region and globally, refreshed every minute or two. Two insights separate a strong answer from a weak one. First, **trending ≠ most frequent** — "#monday" has a huge count every Monday; a trend is *acceleration against a baseline*, so the system needs history, not just counters. Second, **exact counting is deliberately abandoned** — the vocabulary is unbounded and the answer only needs a correct top-K ordering, which probabilistic sketches deliver in megabytes instead of terabytes.

This is the archetypal **streaming top-K** problem; the same skeleton answers "top search queries", "top products", and "hot keys detection". It also appears as a sub-section of [Design Twitter](/courses/system-design/social-and-feeds/design-twitter/) — this chapter is the full-depth version of the trends pipeline sketched there.

> **Interview tip:** In minute one, say: "Exact per-term counters don't fit and aren't needed — I'll use count-min sketches per time bucket plus a heap of candidates, and score by spike-vs-baseline, not raw volume." That single sentence covers the three ideas the interviewer is fishing for.

## Functional Requirements

- **Ingest** the full post stream; extract candidate topics (hashtags, n-grams, entities) per post.
- **Rank top-K** (K ≈ 10–50) topics per region and globally, refreshed every ~60 s, scored by *unusualness*, not raw count.
- **Serve** `GET /trends?region=` at product scale with topic, approximate volume, and score.
- **Filter**: blocked terms, abusive content, and coordinated manipulation must not trend.
- Optional (scope it consciously): light personalization — reordering global/regional trends by user interests, not per-user trend computation.

## Non-Functional Requirements

- **Freshness**: trends reflect roughly the last 5–15 minutes; end-to-end (post → trend list) lag < 2 min.
- **Throughput**: sustain 100 k+ posts/s with headroom for 5× event spikes (World Cup final) without unbounded lag.
- **Accuracy**: approximate counts are fine (±1 % error); the *ordering* of the top-K should be stable and manipulation-resistant.
- **Availability**: serving trends is a cache read and must survive pipeline restarts; a stale-by-5-minutes trend list beats an empty one.
- **Cost**: memory sublinear in vocabulary size — this is a hard requirement, not a nice-to-have (see capacity math).

## Capacity Estimation

**Ingest rate:**

- Firehose: 100 k posts/s sustained, 500 k/s spike.
- ~2 topic candidates per post (hashtags + extracted n-grams) → **200 k–1 M counter increments/s**.

**Why exact counting is infeasible — do this math in the interview:**

- Unique terms observed per hour at this rate: easily **50 M+** (hashtags, misspellings, n-grams, URLs). Track per term × 50 regions × 15 one-minute windows: 50 M × 50 × 15 = **37.5 B counters**; at ~40 B each (key + count + hash-map overhead) ≈ **1.5 TB of RAM, churning every minute**. And ~90 % of those terms appear once and can never trend. Exactness buys nothing; it's pure waste.

**Count-min sketch sizing (show the formula):**

- CMS guarantees: estimate ≤ true count + ε·N with probability 1−δ, using width w = ⌈e/ε⌉ and depth d = ⌈ln(1/δ)⌉.
- Choose ε = 10⁻⁴ (error ≤ 0.01 % of window volume), δ = 10⁻³ → w = 2.718/10⁻⁴ ≈ **27,183 columns**, d = ln(1000) ≈ **7 rows**.
- Memory: 27,183 × 7 × 4 B counters ≈ **0.76 MB per sketch**.
- Per region: 15 one-minute buckets × 0.76 MB ≈ 11.4 MB. All 50 regions: **~570 MB total** — versus 1.5 TB exact. Sanity check on ε: a 1-minute global bucket holds ~6 M increments (100 k/s × 60 × ~2 topics ÷ spread), so ε·N ≈ 600 — noise for anything trend-worthy (real trends run 10⁴–10⁶ per window).

**Serving:** trends reads ≈ product page views ≈ 50 k/s peak — a Redis snapshot read, negligible next to ingestion.

**Baseline store:** per-topic historical rates for the ~10 M topics ever seen trending-adjacent × (hour-of-day, day-of-week) profile ≈ 10 M × 200 B ≈ **2 GB** — small; keep it in a KV store.

## API Design

```
GET /v1/trends?region=IN&limit=10
→ { as_of: "...", trends: [
      { topic: "#ExampleTag", rank: 1,
        approx_volume_15m: 182000,
        score: 41.7,                     -- spike score, not raw count
        velocity: "rising|steady|falling" } ] }

GET /v1/trends/personalized?limit=10     -- re-rank of regional list (see deep dive)
```

Internal pipeline surfaces (worth naming — it shows operational maturity):

```
POST /internal/v1/snapshots              -- aggregator publishes versioned top-K snapshot
GET  /internal/v1/checkpoints/{worker}   -- processor offset/sketch checkpoint status
POST /internal/v1/blocklist              -- ops: suppress a topic immediately (takes effect next snapshot)
```

The public API is a **pure snapshot read** — no query-time computation, so serving latency and pipeline health are fully decoupled.

## Data Model

The pipeline's state, per region:

```
buckets:   ring of 15 one-minute tumbling buckets, each holding:
             cms[7][27183]      -- count-min sketch (increments this minute)
             heap: top-N candidate topics (N ≈ 500) with exact-ish counts
window:    sliding 15-min view = sum of bucket CMS estimates for a queried topic
baseline:  topic → { rate[hour_of_day][day_of_week] EWMA, variance }   (KV store)
snapshot:  trends:{region} → Redis: versioned JSON top-K list, TTL 10 min
```

The **CMS answers "how many?" for any topic; the heap answers "which topics?"** — a sketch alone can't enumerate its members, so on each increment the processor consults the CMS estimate and maintains a bounded min-heap of the current bucket's top candidates. Sliding-window counts come from summing the tumbling sub-buckets (tumbling buckets are cheap to expire — drop the whole bucket — which is why you build sliding from tumbling rather than maintaining a true sliding structure).

| Windowing choice | Pros | Cons |
|---|---|---|
| Single tumbling 15-min window | Simplest, cheap expiry | Trends jump at boundaries; up to 15 min blind spot for new spikes |
| True sliding window per topic | Smooth | Per-topic timestamp queues — memory explodes |
| **Tumbling 1-min buckets, sliding sum of last 15** | Smooth enough, O(1) expiry, mergeable | 15× sketch memory (still ~MB) — chosen |

## High-Level Design

```mermaid
flowchart LR
  FH[Post Firehose] --> K[[Kafka: posts<br/>partitioned by hash of topic]]
  K --> E[Extractors<br/>tokenize, hashtags, n-grams,<br/>language + spam signals]
  E --> KT[[Kafka: topic-increments]]
  KT --> P1[Stage-1 Processors xN<br/>CMS + candidate heap per bucket]
  P1 -->|per-partition top-500<br/>every 30-60 s| AG[Stage-2 Aggregator<br/>merge, window sum, z-score,<br/>blocklist + quality filter]
  AG --> BS[(Baseline Store<br/>EWMA per topic)]
  AG --> SS[(Redis: trends snapshots<br/>per region + global)]
  SS --> API[Trends API] --> C[Clients]
  P1 -.->|checkpoint: offsets + sketch| CP[(Checkpoint Store)]
```

**Two-stage top-K** is the core pattern: stage-1 processors each own a partition of the topic space (Kafka partitioning by `hash(topic)` guarantees all increments for one topic land on one processor — no cross-worker merge needed for correctness) and emit only their local top-500 candidates. The stage-2 aggregator merges ~N × 500 candidates — thousands of items, trivially small — computes windowed counts and spike scores, applies filters, and publishes a versioned snapshot. The firehose never touches the aggregator; the aggregator never touches raw posts.

**Scoring — trend ≠ count.** For each candidate topic:

```
expected = baseline_rate(topic, hour_of_day, day_of_week) × window_length
score    = (observed − expected) / sqrt(expected + smoothing)     -- Poisson z-score
```

New topics (no baseline) get a global prior as `expected`, so a from-zero spike scores enormously — exactly right. Perennial topics ("#monday") have high baselines, so high volume yields a low score. After ranking, update each topic's baseline as an **EWMA** (`baseline ← α·observed + (1−α)·baseline`) — this is the decay strategy: a topic that stays hot gets absorbed into its own baseline and gracefully falls out of trends after a few hours, solving "always trending" without hard cooldown hacks.

```mermaid
sequenceDiagram
  participant P as Stage-1 Processor
  participant A as Aggregator
  participant B as Baseline Store
  participant R as Redis Snapshots
  loop every 60 s
    P->>A: partition candidates [(topic, bucket counts)...]
    A->>A: k-way merge, sum 15-min window per topic
    A->>B: fetch baselines (batched)
    A->>A: z-score, blocklist, quality + spam filters
    A->>R: SET trends:{region} v{n} (versioned, TTL 10 min)
    A->>B: EWMA-update baselines for scored topics
  end
  Note over R: API reads latest version — serving is decoupled from computation
```

**Personalization vs global trends.** Compute trends globally/regionally (one pipeline, shared cost); personalize only at the last step — re-rank the regional top-50 by user interest vectors in the API layer. Never compute per-user trends: it multiplies pipeline cost by DAU for marginal product value, and it destroys the shared-cache property that makes serving free.

## Deep Dives & Bottlenecks

**Sudden-spike detection: z-score vs naive ratio.** A raw ratio (`observed/expected`) over-triggers on tiny baselines (3 mentions vs 0.1 expected = 30×) and under-triggers on large ones. The Poisson-style z-score `(obs − exp)/√(exp + s)` normalizes by expected variance: small-count noise is damped by the smoothing term, and genuinely rare-to-huge jumps dominate. Refinements to name: require a minimum absolute volume floor (score alone lets 50-mention topics trend at 3 a.m. — sometimes desirable for early detection, so make the floor region- and time-aware); track *acceleration* (bucket-over-bucket deltas) to label rising/falling; and keep hour-of-day/day-of-week baselines so diurnal cycles don't read as spikes.

**Hot partition when one topic dominates.** During a mega-event, `hash("#WorldCup")` sends a huge fraction of the stream to one Kafka partition and one stage-1 processor. Fixes, in order of preference: (1) **local pre-aggregation in the extractor** — batch increments per topic per second before producing, collapsing 100 k messages into ~1 (counts are summable; this is the streaming version of combiners); (2) **split hot keys** — shard the topic key (`#WorldCup#0..15`) across partitions and let the aggregator re-sum, trading a little merge work for balance; (3) detect skew via per-partition lag metrics and rebalance. Note the pleasant asymmetry: the hotter a topic, the *more compressible* its increments — pre-aggregation gets more effective exactly when you need it.

**Multi-region aggregation.** Each region runs its own full pipeline on its local firehose slice — regional trends are purely local (low latency, jurisdiction-friendly filtering). Global trends exploit the two mergeable structures: **CMS sketches merge by cell-wise addition** and candidate heaps merge by union — so each regional aggregator ships its per-minute sketch + top-500 to a global aggregator (a few MB/min/region), which merges and scores against global baselines. No raw-event cross-region traffic. If a region's link is down, merge stale-marked data or proceed without it — global trends degrade gracefully rather than stall.

**Spam and manipulation filtering.** Trending is an adversarial target (bot campaigns buy visibility). Defend in layers: (1) *per-source caps* — count each (user, topic) once per window, weight by account reputation/age, so 10 k tweets from 200 fresh bots contribute ~200 weighted increments, not 10 k; (2) *content dedup* — near-identical texts (copypasta) collapse via MinHash/SimHash clustering in the extractor; (3) *coordination signals* — a topic whose mention graph has abnormally low author-diversity entropy or synchronized timing gets a quality-score penalty at the aggregator; (4) *human/ops controls* — the blocklist endpoint and a review queue for borderline topics before they hit the front page. Say explicitly: filtering happens at *two* stages — cheap per-event weighting in extractors, holistic per-topic judgment in the aggregator.

**Failure and recovery.** Stage-1 state = current buckets' sketches + heaps; checkpoint them with Kafka offsets every ~30 s (Flink-style consistent snapshots, or manual checkpointing to a KV store). On crash, restore the checkpoint and replay the delta from Kafka — recovery gap ≤ checkpoint interval. Because increments are summable and windows are short, even a from-zero restart heals fully in one window length (15 min) — quantify that blast radius. Serving keeps working throughout: Redis holds the last published snapshot with a TTL comfortably above the refresh interval.

> **Pitfall:** Letting duplicate/late events push you into exactly-once machinery. Trends are approximate by construction — a replayed batch inflating a count 0.5 % cannot reorder a real top-K. At-least-once delivery + idempotent snapshot publication is the right cost point; spending complexity on transactional exactly-once here optimizes a non-goal.

> **Deep dive:** CMS error is one-sided (only over-estimates, via hash collisions) and adversaries can exploit it in theory by crafting colliding terms. In practice: candidate topics that reach the aggregator get **exact re-counting in the heap path** (heaps store true per-bucket tallies for tracked candidates), so the sketch only gates *entry* into candidacy — an elegant split: sketch for the unbounded tail, exact counts for the tiny head.

> **Interview tip:** If asked "what would you build first?", answer: single region, tumbling 5-min window, exact hash-map counts with a size cap, ratio scoring — shipped in a week — then name which piece breaks first at scale (memory from vocabulary growth) and how the CMS design slots in behind the same interfaces.

## Trade-offs

- **CMS + heap vs exact counts in a big KV**: ~600 MB vs ~1.5 TB of hot state and no per-key store on the hot path, traded for ε over-estimation — acceptable because scoring needs ordering, not audit-grade counts.
- **Tumbling sub-buckets summed vs true sliding windows**: boundary granularity of 1 min and 15× sketch copies, in exchange for O(1) expiry and mergeability.
- **EWMA baseline decay vs fixed cooldowns**: self-tuning suppression of persistent topics without magic "ban for 6 h" rules; the cost is tuning α (too fast → real multi-hour events fade prematurely).
- **Two-stage top-K vs global streaming top-K**: per-partition candidate truncation risks missing a topic that is #501 everywhere yet top-10 globally (mitigate: generous N, since partitioning by topic hash concentrates each topic in one partition, this is rare by construction) in exchange for an aggregator that handles KBs, not the firehose.
- **Regional pipelines + sketch merge vs one global pipeline**: duplicate infra per region buys locality, isolation, and legal-filtering flexibility; global view pays a merge step and inter-region lag.
- **At-least-once + approximate vs exactly-once**: simpler ops and faster recovery, paid for in bounded count inflation that the product cannot perceive.

## Interview Follow-up Questions

1. **"Why isn't trending just 'highest count in the last hour'?"** Because frequency ≠ novelty: stop-words, big fandoms, and diurnal topics dominate raw counts permanently. Score `(observed − expected)/√expected` against an hour-of-day-aware EWMA baseline so acceleration wins and perennials self-suppress.
2. **"Your aggregator restarts — how stale do trends get and how do you recover?"** Serving reads the last Redis snapshot (TTL > refresh interval), so users see trends ≤ a few minutes stale. The aggregator is nearly stateless (baselines live in the KV store); it re-pulls candidates from stage-1 next cycle and publishes within ~60 s of restart.
3. **"How do you keep a coordinated bot campaign out of trends?"** Layered: dedupe (user, topic) per window and weight by account reputation at ingestion; collapse copypasta via MinHash; penalize low author-diversity/synchronized-timing topics at scoring; blocklist + human review as backstop. No single filter suffices — the design is defense in depth.
4. **"A topic is #400 in every partition but top-10 globally — does two-stage top-K miss it?"** With partitioning by `hash(topic)`, all of a topic's increments hit *one* partition, so its local rank ≈ its global rank among that partition's topics — the pathological case belongs to *random* partitioning. This is exactly why you partition the increment stream by topic, and why hot-key splitting must re-merge in the aggregator.
5. **"Sketch says 120 k mentions; the true number is 119.4 k. Does it matter?"** No — CMS error is bounded by ε·N ≈ hundreds here, one-sided, and irrelevant to ordering at trend volumes; and tracked candidates carry exact heap counts anyway. Say what the error bound *is* rather than hand-waving "approximately".
6. **"How would you trend multi-word phrases, not just hashtags?"** Extract n-grams (2–3 words) with stop-word and language filtering, canonicalize (case-fold, lemmatize), and union near-duplicate surface forms via clustering before counting — the pipeline is unchanged; extraction is where the linguistic cost lives.
7. **"Where do sliding-window semantics interact with late events?"** Increments carry event time; a late event lands in its (possibly already-summed) bucket if within a small allowed lateness, else it's dropped — approximate counting forgives this. Contrast with billing-grade streams where you'd need watermarks + retractions; naming that contrast shows you know why this problem is *easier* than it looks.
8. **"How does this design extend to 'trending near you' at city granularity?"** Cities are just more regions — but sparse ones: shrink K, raise the absolute-volume floor to fight noise, and fall back to enclosing-region trends when a city's volume can't support statistically meaningful spikes (expected counts too small for a stable z-score).

## Resources

- [An Improved Data Stream Summary: The Count-Min Sketch and its Applications (Cormode & Muthukrishnan, PDF)](http://dimacs.rutgers.edu/~graham/pubs/papers/cm-full.pdf) — the original paper; sections 3–4 give the exact ε/δ sizing formulas used in the capacity math.
- [Redis docs — Count-min sketch](https://redis.io/docs/latest/develop/data-types/probabilistic/count-min-sketch/) — a production CMS implementation with practical guidance on choosing width/depth; good for grounding the sizing discussion.
- [Streaming 101: The world beyond batch (Tyler Akidau, O'Reilly)](https://www.oreilly.com/radar/the-world-beyond-batch-streaming-101/) — the canonical treatment of event time vs processing time, windowing, and lateness — the vocabulary interviewers expect.
- [Storm @Twitter (SIGMOD '14 paper)](https://dl.acm.org/doi/10.1145/2588555.2595641) — how Twitter actually ran trend-style streaming computation; the topology model maps directly onto the two-stage design.
- [Flying faster with Twitter Heron (Twitter Engineering)](https://blog.x.com/engineering/en_us/a/2015/flying-faster-with-twitter-heron) — Storm's successor and why: backpressure and isolation lessons directly relevant to the hot-partition discussion.
- [Apache Flink docs — Windows](https://nightlies.apache.org/flink/flink-docs-stable/docs/dev/datastream/operators/windows/) — concrete tumbling/sliding window semantics, plus the checkpointing model referenced in the recovery deep dive.
- [Elasticsearch — Significant terms aggregation](https://www.elastic.co/guide/en/elasticsearch/reference/current/search-aggregations-bucket-significantterms-aggregation.html) — a shipped implementation of "unusually frequent vs background" scoring; useful intuition for the baseline-vs-observed formulation.
