---
title: "Design a Recommendation System"
description: "Candidate generation, ranking, and serving: two-tower retrieval, feature stores, ANN indexes, and the offline/online split."
order: 4
status: complete
chapterType: problem
difficulty: advanced
tags: [recommendations, ml-serving, ann, feature-store, embeddings]
companies: [Netflix, YouTube, Amazon, Meta, Flipkart]
---

## Problem Statement

Design the system behind "Recommended for you" — YouTube's home feed, Netflix's rows, Amazon's "customers also bought". Given a user and a surface (home feed, item page, email), return the top-N items they're most likely to engage with, at feed-render latency, personalized against a catalog of hundreds of millions of items.

This is the ML-flavored system design question, but interviewers at tech-lead/staff loops are not grading your model math. They're grading whether you know the **industry-standard funnel**: you cannot score 100 M items with a good model per request, so every serious recommender is a multi-stage pipeline — cheap **candidate generation** narrows millions to hundreds, then progressively more expensive **filtering, ranking, and re-ranking** stages spend the latency budget on the survivors. The second thing being graded is the **offline/online split**: training and embedding computation happen offline on logs; serving is a low-latency read path over precomputed artifacts, glued together by a feature store and an ANN index.

Ranked retrieval by *query text* is the sibling problem — [Design Distributed Search](/courses/system-design/search-and-discovery/design-distributed-search/) — and the same funnel shape (cheap retrieval, expensive re-rank of top-K) appears there too. Unpersonalized "what's hot" is [Design Trending Topics](/courses/system-design/social-and-feeds/design-trending-topics/).

## Functional Requirements

- **Serve top-N recommendations** per (user, surface), N ≈ 20–100, with reason metadata ("Because you watched X") where available.
- **Capture feedback**: log impressions, clicks, watches/purchases, hides — these events *are* the training corpus.
- **Freshness**: new items become recommendable within minutes–hours; a user's session actions (just watched three cooking videos) influence the very next request.
- **Business controls**: exclude out-of-stock/blocked items, enforce diversity and demotion rules, support editorial pins.
- **Fallbacks**: a logged-out or brand-new user still gets a sane feed (popularity/curation).

Out of scope: the content itself (video serving, product pages) and ads ranking (same skeleton, different objective and auction layer — worth *saying*).

## Non-Functional Requirements

- **Latency**: p99 < 150 ms end-to-end for the recommendation call; it sits on the critical path of the app's most-viewed screen.
- **Availability > freshness**: if the ranker or feature store is down, degrade to cached/popularity results — never an empty feed (see [Graceful degradation](/courses/system-design-patterns/resilience-and-reliability/graceful-degradation-and-feature-flags/)).
- **Training/serving isolation**: a broken training run must not touch serving; models roll out gated by offline metrics and canary A/B.
- **Quality is measured**, not asserted: offline (AUC/recall@K against held-out interactions) and online (CTR, long-term engagement, retention) with A/B tests as the arbiter.

## Capacity Estimation

**Serving QPS.** 200 M DAU × 10 recommendation-bearing screens/day ≈ 2 B requests/day ≈ **23,000 QPS average, ~70,000 peak** (3× factor).

**Funnel compute budget — the number that justifies the architecture.** Suppose the heavy ranker costs ~1 ms of CPU per item scored.

- Score full catalog: 70,000 QPS × 100 M items × 1 ms ≈ 7 × 10⁹ CPU-seconds *per second* — impossible by ~7 orders of magnitude.
- Funnel: ANN retrieval pulls ~500 candidates in ~10 ms; light ranker (0.01 ms/item) trims 500 → 100 costing 5 ms; heavy ranker scores 100 × 1 ms = 100 ms of CPU ≈ 25 ms wall-clock batched on 4 cores. Total heavy-ranker fleet: 70,000 × 0.1 CPU-s = **7,000 cores** — a real but purchasable fleet.

**ANN index memory.** 100 M items × 128-dim float32 embeddings = 100 M × 512 B ≈ **51 GB** of raw vectors; HNSW graph overhead ~1.5–2× → ~100 GB. Fits on a handful of replicated in-memory nodes; replicas scale with QPS exactly like search shards.

**Feature store reads.** Each request hydrates features for ~500 candidates + 1 user. Batched, that's ~70,000 × (a few multi-gets) — order **10⁵–10⁶ key reads/sec**, which is why the online store is Redis/Cassandra-class, not an OLTP database.

**Event log.** 2 B impressions/day × ~50 engagement events per 1,000 impressions, ~1 KB/event ≈ 2.1 B events/day ≈ **~2 TB/day** into Kafka feeding training and streaming features.

> **Interview tip:** Do the "score everything" arithmetic out loud and let it fail. The funnel isn't a style choice — it's forced by a 10⁷× gap between naive compute and budget, and showing that derivation is the single highest-signal moment in this interview.

## API Design

```http
GET  /v1/recommendations?user_id=U123&surface=home&count=40&session_id=S9
     → { items: [{item_id, score, reason, ab_bucket}], model_version, ttl }

POST /v1/events        # batched client beacon
     { user_id, session_id, events: [
       { type: impression|click|watch|purchase|hide,
         item_id, surface, position, dwell_ms, ts } ] }
```

Internal interfaces worth naming:

- **Candidate source interface**: every generator (ANN, co-visitation, trending, subscriptions) implements `getCandidates(user_ctx, k) → [(item_id, source, retrieval_score)]` so sources are pluggable and fanned out in parallel.
- **Ranker RPC** is batch-shaped: `score(user_features, [candidate_features]) → [scores]` — one call per request with all candidates, because per-item RPCs would drown the budget in network overhead.
- The response carries `model_version` and `ab_bucket` so every logged impression is attributable to the exact model that produced it — without this, training data and A/B analysis are garbage.

## Data Model

| Store | Contents | Access pattern |
|---|---|---|
| Event log (Kafka → data lake) | immutable impressions/engagements | append; batch training reads |
| Feature store — offline | historical feature values with timestamps (point-in-time correct) | training-set generation |
| Feature store — online | latest feature values per user/item (user_ctr_7d, item_age, session topics) | key-value multi-get, p99 < 10 ms |
| Embedding/ANN index | item vectors + HNSW graph, versioned | nearest-neighbor query |
| Model registry | versioned model artifacts + training metadata + offline metrics | deploy-time pulls |
| Item metadata | catalog: status, category, region flags | filtering stage |

**Point-in-time correctness** is the load-bearing concept: a training example for a Tuesday click must join features *as they were on Tuesday*, not today's values — otherwise the model trains on information from the future and its offline metrics are a lie. The dual (offline/online) feature store with shared transformation definitions exists to solve exactly this; it's the core idea of Uber's Michelangelo and Feast.

## High-Level Design

The serving path is the funnel; the offline loop manufactures the artifacts the funnel reads.

```mermaid
flowchart LR
  R[Request: user, surface] --> CG

  subgraph CG[1. Candidate generation - millions to ~500]
    A1[ANN retrieval: user embedding to nearest items]
    A2[Co-visitation / item-to-item]
    A3[Trending and fresh pool]
    A4[Follows and subscriptions]
  end

  CG --> F[2. Filter: seen, blocked, OOS, region ~500 to 300]
  F --> FH[3. Feature hydration - online feature store]
  FH --> LR2[4. Light ranker 300 to 100]
  LR2 --> HR[5. Heavy ranker - pCTR, pWatch 100 scored]
  HR --> RR[6. Re-rank: diversity, business rules, exploration slots]
  RR --> Resp[Top-40 response + logging]
```

The **offline loop** closes the cycle:

```mermaid
flowchart LR
  Logs[(Event log)] --> TSG[Training-set generation - point-in-time feature joins]
  TSG --> TT[Two-tower retrieval training]
  TSG --> RT[Ranker training]
  TT -->|item embeddings| ANN[Build + validate ANN index]
  TT -->|user tower| US[User-embedding service]
  RT --> REG[Model registry]
  REG -->|canary + A/B gate| Serve[Serving fleet]
  ANN --> Serve
  Streams[Kafka streams] -->|near-real-time features| OFS[(Online feature store)]
  OFS --> Serve
```

**Two-tower retrieval**, the workhorse candidate generator: one neural tower encodes the user (history, context) into a vector; a second tower encodes each item; training pushes dot-products of positive (user, item) pairs high. Because the towers are separable, all item vectors are precomputed offline into an ANN index, and at request time only the user tower runs (or a cached user embedding is fetched) followed by a nearest-neighbor lookup — that's how 100 M items become 500 candidates in ~10 ms.

**ANN at a high level**: exact k-NN over 100 M vectors is a linear scan; approximate indexes trade a little recall for 100–1000× speed. **HNSW** builds a multi-layer navigable graph — greedy search descends layers like a skip list, ~95–99% recall at low ms. **ScaNN/IVF-PQ** cluster and compress vectors for better memory economics at similar recall. In the interview, name them, state the recall-vs-latency trade, and move on.

**Ranking** is where the money model runs: the heavy ranker predicts engagement probabilities (pCTR, pWatch, pBuy) from hundreds of hydrated features and combines them into a value score. **Re-ranking** then applies what the model can't learn: diversity (don't show 40 cooking videos), category caps, freshness boosts, editorial pins, and reserved exploration slots.

## Deep Dives & Bottlenecks

### Candidate generation approaches

| | Collaborative filtering (matrix factorization) | Content-based | Two-tower embeddings |
|---|---|---|---|
| Signal | co-interaction patterns ("users like you") | item attributes vs user profile | both — arbitrary features in each tower |
| Cold-start items | fails (no interactions yet) | works from metadata | works if item features are in the tower |
| Cold-start users | fails | needs stated interests | context features (device, geo, locale) give a warm-ish start |
| Serendipity | high — finds non-obvious links | low — recommends more of the same | high |
| Serving shape | user·item dot product | attribute matching / search query | precomputed ANN lookup |
| Verdict | classic; still a fine co-visitation source | fine as one source, weak alone | industry default; run **all three as parallel sources** |

The mature answer is not "pick one": production funnels run several generators in parallel (YouTube: dozens) and let the ranker arbitrate, because each source's blind spot is another's strength.

### Offline training vs online serving — and the skew between them

Training runs daily/hourly on the data lake; serving reads only precomputed artifacts (models, embeddings, features). The classic production bug is **training/serving skew**: the feature `user_ctr_7d` computed one way in the batch pipeline (Spark) and a subtly different way in the serving path (Java) — the model sees distributions at serve time it never saw in training, and quality silently degrades while every dashboard stays green. Defenses: define each feature *once* in the feature store and derive both paths from that definition; log the features actually used at serve time and train on those logs ("log-and-wait"); monitor serve-time feature distributions against training distributions.

> **Pitfall:** Offline metric improved, online A/B is flat or negative — the most common recommender failure. Usual causes: training/serving skew, a leaky feature (something only known after the engagement), or optimizing a proxy (pCTR) that diverges from the true objective (long-term retention). This is why the A/B test, not offline AUC, is the arbiter.

### Cold start — both sides

**New item**: it has no interactions, so CF-style sources can't retrieve it. Trace the path: content features let the item tower produce an embedding at upload → item enters the ANN index at the next incremental index update (minutes) → a *fresh-item candidate pool* guarantees exposure with a small impression budget → early engagement flows back via streams and its features sharpen within the hour. **New user**: serve popularity-by-context (geo, locale, device, hour), optionally an onboarding interest picker, then hand off to personalization as the first session's events arrive as real-time features — the first ten minutes of behavior beat any static profile.

### Exploration vs exploitation, feedback loops, and filter bubbles

The system trains on data *it generated*: items never shown never get engagement, so they're never learned as good — popularity begets popularity and the catalog's long tail starves. Pure exploitation also narrows users into filter bubbles. Countermeasures: reserve an exploration budget (a few % of slots) filled ε-greedy or by ranker uncertainty (bandit-style); apply position-bias correction in training (a click at rank 1 is weaker evidence than at rank 30); inject diversity at re-rank; and correct exposure bias in the loss (inverse-propensity weighting). Say the phrase "the training data is not i.i.d. — the system creates its own data distribution"; it signals staff-level understanding.

### A/B measurement

Randomize by user (not request — one user seeing two policies contaminates both), run to pre-registered power, and watch guardrail metrics (hides, unsubscribes, session length) alongside the target metric. Two recommender-specific traps: **long-term effects** — clickbait-ish rankers win 2-week CTR and lose 6-month retention, so keep long-running holdback cohorts on the old policy; and **cross-experiment interference** through shared training data — the winning model's logs dominate the next training run, gradually erasing the counterfactual.

> **Deep dive:** Freshness has three distinct timescales, and naming them impresses: (1) session signals — the last 10 clicks — reach serving in seconds via streaming features into the online store; (2) item embeddings refresh in minutes–hours via incremental ANN index updates; (3) model weights refresh daily via retraining. Each has its own pipeline, failure mode, and cost — conflating them is a common mid-level mistake.

## Trade-offs

| Decision | Option A | Option B | Verdict |
|---|---|---|---|
| When to compute | precompute feeds per user offline (cheap serve, stale, wasted on inactive users) | rank at request time | hybrid: precompute/cache candidates, rank online with session features |
| Model spend | heavy model early in funnel | heavy model on final ~100 only | funnel — spend compute where each scored item might actually surface |
| Retrieval recall | exact k-NN | ANN (~97% recall) | ANN; the ranker never sees perfect candidates anyway, 3% recall loss is noise |
| Objective | pCTR (dense signal, fast feedback) | long-term satisfaction (sparse, slow) | optimize weighted engagement, guard with retention holdbacks |
| Exploration | none (max short-term metrics) | a few % of slots | pay the small CTR tax; without it the catalog's tail starves and future models degrade |
| Feature freshness | batch-only features (simple, consistent) | + streaming features (session-aware, dual-path complexity) | streaming for the ~dozen features where recency provably lifts metrics |

## Interview Follow-up Questions

1. **"Why a multi-stage funnel instead of scoring every item with the best model?"** — Arithmetic: 70 K QPS × 100 M items × ~1 ms/item is ~10⁷× over any real compute budget. The funnel spends microseconds per item when there are millions and milliseconds per item when there are a hundred, keeping total cost roughly constant per stage.

2. **"A new video is uploaded — trace how it can be recommended within the hour."** — Content features → item-tower embedding at upload → incremental ANN index insert (minutes) → guaranteed exposure via the fresh-item candidate pool with a small impression budget → early engagement events stream into the online feature store → its ranker features sharpen and it competes normally.

3. **"What breaks if serving-time features differ from training-time features?"** — Training/serving skew: the model receives inputs from a distribution it never trained on, so predictions are systematically off while infrastructure looks healthy. Prevent it with single-definition features in the feature store, logging served features and training on those logs, and distribution-drift monitors.

4. **"The feature store is down. What does the user see?"** — Never an error: degrade stepwise — rank with candidate-retrieval scores only (embeddings still work), fall back to cached last-known-good recommendations, then popularity-by-context. Each fallback is a pre-built, tested path behind a feature flag, not an improvisation.

5. **"Why do you need both an offline and an online feature store?"** — Different contracts: training needs *point-in-time historical* values over months of data (columnar, batch); serving needs the *latest* value at p99 < 10 ms (key-value). One physical store can't serve both patterns; the pair shares feature definitions so the two views agree.

6. **"How do you evaluate a new model before it ever meets users?"** — Offline first: recall@K for retrieval, AUC/NDCG for ranking on held-out, time-split (never random-split — that leaks the future) interactions, plus replay/off-policy estimates. Then canary to ~1% for system health, then a powered A/B on user-level randomization for the real decision.

7. **"User embeddings: precompute or compute per request?"** — Both, by tier: batch-compute for all users daily (cheap, covers the inactive majority), refresh on-event via streams for recently active users, and fold session context in at request time either through fast user-tower inference or ranker-side session features. Purely precomputed embeddings can't see the current session — often the strongest signal available.

8. **"How is this different if it's ads instead of organic recommendations?"** — Same funnel skeleton, but the objective becomes expected value (bid × pCTR) cleared through an auction, calibration of predicted probabilities starts to matter directly (money is billed on it), and advertiser-side constraints (budgets, pacing, targeting) add a whole allocation layer at re-rank.

## Resources

- [Deep Neural Networks for YouTube Recommendations (RecSys '16)](https://research.google/pubs/deep-neural-networks-for-youtube-recommendations/) — the canonical two-stage (candidate generation → ranking) paper; the funnel in this chapter is its direct descendant.
- [Netflix Recommender System: Algorithms, Business Value, and Innovation (ACM TMIS)](https://dl.acm.org/doi/10.1145/2843948) — Gomez-Uribe & Hunt on running many algorithms per surface and why A/B tests, not offline metrics, decide.
- [Powered by AI: Instagram Explore — Meta AI blog](https://ai.meta.com/blog/powered-by-ai-instagrams-explore-recommender-system/) — a concrete production walk through candidate sources, lightweight ranking, and the final-stage model.
- [Meet Michelangelo: Uber's Machine Learning Platform](https://www.uber.com/blog/michelangelo-machine-learning-platform/) — the post that popularized the feature store and named the training/serving-skew problem.
- [Feast documentation: feature store concepts](https://docs.feast.dev/) — clean definitions of offline vs online stores and point-in-time joins, in open-source form.
- [Efficient and Robust Approximate Nearest Neighbor Search Using HNSW (Malkov & Yashunin)](https://arxiv.org/abs/1603.09320) — the HNSW paper; skim the layered-graph figures to explain ANN credibly.
- [Announcing ScaNN: Efficient Vector Similarity Search — Google Research blog](https://research.google/blog/announcing-scann-efficient-vector-similarity-search/) — accessible intro to quantization-based ANN and the recall/speed trade-off.
- [Rules of Machine Learning — Martin Zinkevich (Google)](https://developers.google.com/machine-learning/guides/rules-of-ml) — battle-tested rules on pipelines, skew, and metrics; rules #29–#37 are essentially this chapter's deep dives.

Related chapters: the retrieval mechanics of [Design Distributed Search](/courses/system-design/search-and-discovery/design-distributed-search/), the fan-out/precompute debate in [Design a News Feed](/courses/system-design/social-and-feeds/design-a-news-feed/), and the event backbone in [Kafka architecture internals](/courses/tech-deep-dives/kafka/kafka-architecture-internals/).
