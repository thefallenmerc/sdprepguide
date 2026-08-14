---
title: "ML Systems Primer"
description: "The infra half of ML design interviews: the training-to-serving loop, feature stores and skew, inference serving patterns, deployment safety, drift monitoring, and LLM serving."
order: 5
status: complete
chapterType: concept
difficulty: advanced
tags: [ml-systems, feature-store, model-serving, embeddings, inference, llm-serving]
companies: [Google, Meta, Netflix, Uber, OpenAI, LinkedIn]
---

## What & Why

This is not a modeling course, and your interview is not a modeling exam. When a staff loop asks you to "design fraud detection" or "design feed ranking," the model itself is a box labeled *f(features) → score*; what's graded is everything around the box: data pipelines, latency budgets, consistency between training and serving, safe deployment, and knowing when the model is silently wrong. ML system design is distributed-systems design with two extra invariants — **the offline and online worlds must agree on data**, and **the system must keep working when the model doesn't**.

The mental model: an **offline world** (batch pipelines, training jobs, hours-to-days latency, throughput-optimized) and an **online world** (request path, milliseconds, availability-optimized), joined by three artifacts that cross the boundary: **models**, **features**, and **embeddings**. Almost every hard problem in ML infrastructure is a consistency or freshness problem at that boundary.

Interviewers love it because it composes every staff-level skill — streaming vs batch, caching, capacity math, gradual rollout, observability — in one prompt, and cleanly separates candidates who have operated ML from those who've read about it.

> **Interview tip:** Open with the disclaimer yourself: "I'll treat the model as a black box with a latency and a size, and design the system around it — happy to discuss features, but model architecture isn't the interesting part here." Interviewers almost always agree, and you've framed the round on your strongest ground.

## How It Works

### The canonical serving architecture

```mermaid
flowchart LR
  subgraph OFFLINE[Offline world — hours]
    LOGS[(Event logs /<br/>data lake)] --> FP[Feature pipelines<br/>batch + streaming]
    FP --> OFS[(Offline feature store<br/>point-in-time tables)]
    OFS --> TRAIN[Training job]
    LOGS --> TRAIN
    TRAIN --> EVAL[Offline eval /<br/>validation gates]
    EVAL --> REG[(Model registry<br/>versioned artifacts)]
  end
  subgraph ONLINE[Online world — milliseconds]
    REG -->|deploy: shadow → canary| INF[Inference service<br/>GPU/CPU fleet]
    FP --> ONS[(Online feature store<br/>Redis/Cassandra, key → vector)]
    APP[Application service] -->|user_id, context| INF
    INF -->|hydrate features| ONS
    INF -->|score| APP
    APP --> OUTLOG[(Prediction + outcome logs)]
  end
  OUTLOG -->|feedback loop| LOGS
```

Walk the loop: events land in the lake; feature pipelines compute signals ("user's 7-day click rate"); training joins features with labels into a model artifact; the **model registry** versions it with its metrics and the exact feature/dataset versions it was trained on (lineage — you cannot roll back what you cannot reproduce); deployment promotes it into the inference tier; at request time the service hydrates features from the online store, scores, and — critically — **logs the prediction, the features as-served, and eventually the outcome**, which becomes the next training set. The loop is the system.

### Feature stores and training-serving skew

A feature store is dual-natured: an **offline** side (warehouse tables, months of history, built for training-set generation) and an **online** side (a low-latency KV store, latest value per key, built for sub-10 ms hydration of 100+ features).

**Training-serving skew**, precisely: the model was trained on feature values computed one way, but is served feature values computed another way — different code path (Spark SQL offline vs hand-written Java online), different timing (training accidentally used a value from *after* the prediction moment — label leakage), or different freshness (training saw exact aggregates, serving sees a stale cache). The model's learned weights assume the training distribution; skewed inputs silently degrade accuracy with no error thrown. It is the classic silent killer of ML systems.

The cures, in order of strength:

1. **Single feature definition**: one declarative spec (Feast/Tecton-style) materialized to *both* stores — never two implementations.
2. **Point-in-time-correct training joins**: for a training example at time *t*, join feature values *as of t*, never the latest value ("time travel"). This is the offline store's core job and the reason it's more than a plain warehouse table.
3. **Log-and-wait**: log the features actually served with each prediction and train on those logs — skew becomes structurally impossible for logged features, at the cost of waiting for logs to accumulate before a new feature is trainable.

> **Pitfall:** "We'll recompute features at training time from raw events" sounds clean and is exactly how skew happens — the recomputation *will* diverge from the online path (timezone handling, late events, a filter someone added to one side). If you say feature store in an interview, say "same definition materialized to both sides" in the next breath.

### Inference serving patterns

| Pattern | How | Latency at request | Freshness | Cost profile | Fits |
|---|---|---|---|---|---|
| Batch pre-compute | Nightly job scores all entities, writes to KV store; serving is a lookup | ~1 ms | Hours–days stale | Cheap: throughput-optimized offline compute, no serving fleet | Churn scores, email targeting, small candidate sets |
| Real-time inference | Model server (Triton/TF-Serving/TorchServe or in-process) scores per request | 10–200 ms | Fresh: sees current context | Expensive: fleet sized for peak QPS, often GPU | Fraud, search/feed ranking, anything context-dependent |
| Hybrid (precompute + rerank) | Precompute heavy parts (embeddings, candidate lists), real-time model for the final rerank on top | 20–100 ms | Mixed | Middle | Recommendations, ads — the industry default |

The hybrid pattern is worth internalizing because it *is* the modern retrieval stack: **candidate generation** via embeddings — users and items encoded into the same vector space offline, item vectors indexed in an **ANN index** (HNSW / IVF, via FAISS, ScaNN, or a vector DB) — retrieves ~500 candidates in a few ms; a **ranking model** with full fresh features scores those 500 in real time. Two-tower retrieval + heavy ranker: cheap where you can be, accurate where it matters. The applied version is worked through in [Design a Recommendation System](/courses/system-design/search-and-discovery/design-a-recommendation-system/) and shows up in [distributed search](/courses/system-design/search-and-discovery/design-distributed-search/) relevance too.

### Model deployment and rollback

Models are riskier deploys than code: they can be *wrong* while perfectly healthy — 200s, good latency, garbage scores. So deployment is evidence-gathering:

```mermaid
flowchart LR
  REG[(Model registry)] --> SH[Shadow<br/>mirrored traffic, 0% served]
  SH -->|latency + score-distribution<br/>sanity vs incumbent| CAN[Canary<br/>1% → 5% → 50%]
  CAN -->|business-metric gates| AB[A/B experiment]
  AB -->|statistically significant win| FULL[100% traffic]
  CAN -.regression.-> RB[Rollback:<br/>previous N versions kept warm]
  FULL -.metric alarm.-> RB
```

Shadow validates latency and score-distribution sanity at zero user risk; canary and A/B gates are **business metrics** (CTR, fraud catch rate, revenue), not just system metrics, because health checks can't detect a wrong model. Rollback means keeping the previous N versions *warm* — model files are GBs, and a rollback that starts with "download 5 GB and warm the GPU" is a 10-minute outage. Registry lineage (model → dataset → feature versions) is what makes rollback coherent and results reproducible.

### Feedback loops and retraining

Log `(features_as_served, prediction, model_version)` at serve time; join with outcomes when they arrive (a click in seconds, a chargeback in 90 days — **label delay** varies wildly); the joined log is the next training set, and the same pipeline powers the offline metrics an [ad click aggregator](/courses/system-design/commerce-and-transactions/design-an-ad-click-aggregator/) computes. Retraining cadence is a freshness-vs-safety dial: daily/weekly scheduled retrains behind validation gates are the norm; continual/online learning needs hard rails (automatic rollback on metric regression) because it can ingest poisoned or degenerate data straight into production.

### Capacity math flavor

Interviewers want the arithmetic, same as any [capacity estimation](/courses/system-design/interview-foundations/capacity-estimation-cheat-sheet/). For a ranking service: 10k requests/s × 500 candidates, batched 500 per forward pass → 10k batches/s. If one GPU sustains 200 batches/s at 25 ms p99, that's 50 GPUs +40% headroom ≈ **70 GPUs**; at ~$2/hr, ~$1.2M/year — which is why the candidate-generation stage exists at all (see [Cost-Aware Architecture](/courses/system-design/staff-level-dimensions/cost-aware-architecture/)). CPU serving flips the math for small GBDT-class models. Say the formula out loud: **fleet ≈ peak QPS × per-request compute time / per-instance concurrency, plus headroom**.

### Monitoring: drift and freshness

You usually *cannot* measure accuracy live (labels arrive late), so you monitor proxies:

- **Feature freshness**: age of online-store values; a stalled streaming job silently serves day-old aggregates.
- **Input/prediction drift**: compare live feature and score distributions to the training distribution (population stability index, KL divergence); alert on shift.
- **Segment metrics once labels land**: overall precision can look fine while one country or device segment collapses.
- **Score-distribution sanity**: a fraud model whose mean score halves overnight found a bug somewhere, even if you won't know which side for 90 days.

## Variations & Alternatives

- **Model-in-service vs dedicated inference tier**: embedding the model in the application binary is simple and saves a hop, but couples model and code deploys, fights the service for CPU/memory, and rules out GPU pooling. A dedicated tier (Triton/KServe) scales and canaries models independently — the default beyond one small model.
- **Real-time features from streams vs request-time compute**: "transactions in the last 10 minutes" can't come from a nightly batch. Streaming jobs (Flink reading Kafka — see [queues vs streams](/courses/system-design-patterns/messaging-and-eda/queues-vs-streams/)) maintain windowed aggregates and push them into the online store within seconds; computing aggregates from the DB at request time blows the latency budget past a handful of features, so only cheap request-context features are computed on the fly.
- **Classical ranking stacks vs LLM serving**: LLM inference inverts the regime. Generation is autoregressive — one forward pass *per output token* — so cost scales with tokens, not requests. The **KV cache** keeps per-token attention state on the GPU, making memory (not FLOPs) the binding constraint; **continuous batching** (vLLM-style, admitting/evicting sequences every iteration) is what makes GPU utilization survivable; **token streaming** exists because sub-second time-to-first-token is acceptable while multi-second full completion is not. Prefix/prompt caching replaces output caching as the cache layer.
- **Retraining cadence**: scheduled batch (safe, stale) vs continual learning (fresh, needs automatic guardrails) vs no retraining (fine for stable domains like OCR, fatal for adversarial ones like fraud and spam).

## Where It Shows Up in Interviews

- **Dedicated prompts**: "Design the ML platform for fraud detection / feed ranking / search relevance." The expected skeleton is the canonical loop diagram above; depth comes from skew, latency budgets, and deployment safety.
- **As a component**: any [news-feed](/courses/system-design/social-and-feeds/design-a-news-feed/), marketplace, or content product design eventually gets "how would you rank this?" — the retrieve-then-rank pattern is the answer, applied fully in [Design a Recommendation System](/courses/system-design/search-and-discovery/design-a-recommendation-system/).
- **Ranking is the common surface**: feed, ads, search, recommendations, and notifications are all "score N candidates under a latency budget" — master the two-stage stack once and you've covered five prompts.
- **Operational follow-ups**: "How do you know the model went stale?" (drift + freshness), "What if the model server is down?" (fallbacks, below), "Ship a new model safely" (shadow → canary → A/B, warm rollback).

> **Interview tip:** Latency budgeting is the fastest way to sound like you've operated one of these: "p99 budget 100 ms: 10 ms feature hydration from the online store, 40 ms ranker forward pass, 20 ms candidate retrieval, 30 ms everything else — which is why the 200-feature hydration must be one batched KV multi-get, not 200 point reads."

## Trade-offs & Failure Modes

- **Training-serving skew** — the silent killer; no error, just decaying accuracy. Cure: shared feature definitions, point-in-time joins, log-and-wait. If you mention nothing else operational, mention this.
- **Feedback loops**: the model trained on its own outputs — ranking shows item A, users click A because it was shown, retraining concludes A is great. Mitigations: log *position/propensity* and correct for it, keep a small exploration slice of traffic, and watch for shrinking catalog coverage.
- **Cold start and model-down fallbacks**: new users/items have no features or embeddings; and the model tier *will* have an outage. Staff answer: a **degradation ladder** — full model → cached last-known scores → popularity/recency heuristic → editorial default. The product stays up, slightly dumber, and you page on "fallback rate", not just 5xx. Fraud flips the ladder: fail *closed* (queue for review) rather than open.
- **Label delay vs drift**: you detect distribution shift in minutes but confirm accuracy loss only when labels arrive (90 days for chargebacks). Systems that alert only on labeled metrics are weeks blind.
- **Rollback illusions**: rolling back the model without rolling back feature definitions (or vice versa) produces a version mismatch that's worse than either version alone — registry lineage must pin model + features + preprocessing together.
- **Cost cliffs**: GPU fleets are peak-sized and expensive; a 2× traffic spike is a 2× fleet or a queue. Precompute/caching tiers and per-stage budgets are the levers; LLM serving adds token-count variance — one pasted book costs 100× the median request, so per-request token limits are a capacity control, not just a product choice.

> **Deep dive:** Point-in-time correctness is worth 30 seconds of whiteboard. Training example: "was transaction at 14:02 fraud?" Feature: "user's transactions in the prior 7 days." If the training join reads today's value of that aggregate, it includes transactions *after* 14:02 — including, often, consequences of the fraud itself. The model looks brilliant offline (it's peeking at the future) and mediocre online. Every mature feature store's training API takes `(entity, timestamp)` pairs for exactly this reason; interviewers who've operated ML will probe for it.

> **Pitfall:** Designing the training pipeline and serving path but forgetting the *logging* path. If predictions and served features aren't logged, you can't retrain honestly, can't debug skew, can't audit incidents, and can't A/B offline. In the canonical diagram, the arrow from serving back to the lake is load-bearing — call it out explicitly.

## Interview Follow-up Questions

**Q: "Your fraud model's precision quietly dropped for two weeks — how would your system have caught it?"**
A: Layers with different detection delays: feature-freshness alerts (a stalled stream job is the most common cause — minutes), input and score-distribution drift monitors against training baselines (hours), and segment-level labeled metrics as chargebacks land (days–weeks). The design point: because labels lag, you must alert on input-side proxies, not wait for accuracy.

**Q: "A feature is a 7-day window aggregate — show how training avoids peeking into the future."**
A: Point-in-time joins: each training row carries an event timestamp, and the feature store returns the aggregate *as of* that timestamp, built from snapshotted or event-time-windowed history. Alternatively, log-and-wait: train on the feature value actually served at prediction time. Never join training labels against current online-store values.

**Q: "p99 budget is 50 ms and the model needs 200 features — walk through serving-time hydration."**
A: One batched multi-get to the online KV store for all precomputed features (~5–10 ms), request-context features computed in-process (~1 ms), streaming-maintained aggregates read from the same store rather than computed on demand; missing features get training-consistent defaults with a metric on imputation rate. 200 sequential point reads at 1 ms each is 4× the entire budget — batching is the whole answer.

**Q: "How do you ship a new model without risking revenue?"**
A: Shadow on live traffic to validate latency and score sanity; canary at 1% gated on business metrics; A/B for the statistical verdict; incumbent kept warm for one-flip rollback, with registry lineage pinning model + feature versions so the rollback is coherent.

**Q: "The inference service is hard down. What does the user see?"**
A: The degradation ladder: cached recent predictions if the entity was scored lately; else a cheap always-warm heuristic (popularity, recency, rules); else a static default. Ranking degrades quality invisibly; fraud fails closed into review queues. Key signal: the fallback is a *designed, monitored* component, not an exception handler.

**Q: "Where do embeddings fit, and why ANN instead of exact search?"**
A: Embeddings map items and queries/users into one vector space offline; retrieval is nearest-neighbor in that space. Exact NN over 100M vectors per request is O(n·d) — far too slow — so ANN indexes (HNSW, IVF) trade ~1–5% recall for 100–1000× speedup. Index refresh cadence then becomes your item cold-start bound, patched with a small fresh index or heuristic slot for new items.

**Q: "What actually changes when the model is an LLM?"**
A: Cost/latency move from per-request to per-token; autoregressive generation makes KV-cache GPU memory the bottleneck; continuous batching replaces fixed batching; streaming tokens masks multi-second completions behind sub-second time-to-first-token; caching shifts from output caching to prefix/prompt caching; and capacity planning needs token-length distributions, with per-request caps as a protection mechanism.

**Q: "Would you build a feature store on day one?"**
A: No — with one model and five features, a shared library and a Redis namespace suffice; a feature platform earns its complexity when multiple teams share features and skew bugs recur. But adopt the *disciplines* immediately — single feature definitions, point-in-time joins, logging served features — cheap on day one, brutal to retrofit.

## Resources

- [Meet Michelangelo: Uber's Machine Learning Platform](https://www.uber.com/blog/michelangelo-machine-learning-platform/) — the reference architecture nearly every ML-platform diagram (including this chapter's) descends from; note how much of it is feature pipelines, not models.
- [Hidden Technical Debt in Machine Learning Systems (NeurIPS 2015)](https://papers.nips.cc/paper_files/paper/2015/hash/86df7dcfd896fcaf2674f757a2463eba-Abstract.html) — the "ML is 5% model, 95% plumbing" paper; the vocabulary (pipeline jungles, feedback loops, CACE) shows up in interviewer follow-ups.
- [Google's Rules of Machine Learning](https://developers.google.com/machine-learning/guides/rules-of-ml) — operational discipline distilled; Rule #1 ("don't be afraid to launch without ML") is a legitimate staff-level interview answer.
- [Chip Huyen — Real-time machine learning: challenges and solutions](https://huyenchip.com/2022/01/02/real-time-machine-learning-challenges-and-solutions.html) — the clearest treatment of streaming features, online prediction, and why "real-time" is two separate problems (fresh features vs fresh models).
- [Eugene Yan — System Design for Recommendations and Search](https://eugeneyan.com/writing/system-design-for-discovery/) — the two-stage retrieve-then-rank pattern across real company architectures; directly reusable in interviews.
- [Feast documentation — feature store concepts](https://docs.feast.dev/) — concrete online/offline store mechanics and point-in-time joins from the leading open-source implementation.
- [Tecton — What is a feature store?](https://www.tecton.ai/blog/what-is-a-feature-store/) — vendor post, but the canonical articulation of the training-serving consistency contract a feature store exists to enforce.
- [vLLM: Easy, fast, and cheap LLM serving with PagedAttention](https://blog.vllm.ai/2023/06/20/vllm.html) — why KV-cache memory management and continuous batching define LLM serving economics; the source for this chapter's LLM notes.
