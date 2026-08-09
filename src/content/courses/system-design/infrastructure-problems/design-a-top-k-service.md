---
title: "Design a Top-K Service (Heavy Hitters)"
description: "Most-played songs, most-viewed videos: count-min sketch + heap mechanics with error math, sliding windows via sketch rings, and lambda fast/slow paths."
order: 6
status: complete
chapterType: problem
difficulty: advanced
tags: [top-k, count-min-sketch, streaming, lambda-architecture, probabilistic]
companies: [Google, YouTube, Spotify, Twitter, Amazon, Netflix]
---

## Problem Statement

Design a **top-K service**: given a firehose of events, each naming an item (video watched, song played, search issued, IP seen), continuously answer "what are the K most frequent items over window W?" — last hour, last day, last month, optionally per dimension (per country, per category). This is the *heavy hitters* problem, and it is the generalized pattern behind YouTube trending, Spotify charts, "trending searches," rate-limit abuse detection, and DDoS source identification.

The framing decision that shapes everything: **precise or approximate?** Exact counting of every distinct item at firehose scale means terabytes of counter state and a full shuffle to rank it. But top-K has a merciful structure — we only care about the *head* of the distribution, and heavy hitters are, by definition, hard to miss. That opens the door to sketches: fixed-memory data structures with provable error bounds. The strong answer is *both*: an approximate real-time path and an exact batch path, reconciled — and knowing precisely why each exists.

A close sibling of this problem — trending = top-K on *velocity* rather than raw count — is covered in [Design Trending Topics](/courses/system-design/social-and-feeds/design-trending-topics/); this chapter is the general-purpose service underneath.

## Functional Requirements

- **Ingest** an event stream of `(item_id, dimension tags, timestamp)` occurrences.
- **Query** top-K for standard windows (5 min, 1 h, 24 h, 30 d), K up to ~1,000, optionally scoped per dimension (country, category).
- **Freshness**: short-window results refresh within ~1 minute.
- **Counts attached**: return each item with its (possibly approximate) count and freshness metadata.

## Non-Functional Requirements

- **Scale**: millions of events/sec sustained; item-ID cardinality in the hundreds of millions.
- **Accuracy contract**: approximate counts acceptable with *bounded* error for the tail; the head (the actual top-K ranking) should converge to exact — this asymmetry is what motivates the two-path design.
- **Read path**: top-K queries are cheap reads of precomputed snapshots (< 50 ms), never on-demand aggregations.
- **Availability over freshness**: serving slightly stale top-K beats serving errors; the pipeline may lag, the API must not fail.

## Capacity Estimation

**Event rate.** 5M events/sec ≈ **432B events/day**. Distinct items: ~200M (e.g. video IDs with any view in a month).

**Exact counting memory** — why naive fails. A hashmap of `item_id (8 B) → count (8 B)` plus ~40 B of hash-table overhead ≈ 56 B/item × 200M items ≈ **11 GB per window per dimension** — per node if not partitioned, and ranking requires scanning all of it. Add per-country (200 values): ~**2.2 TB** of counter state. Exact-everywhere doesn't fit the fast path.

**Count-min sketch sizing** — the formula to write on the whiteboard. A CMS with width *w* and depth *d* guarantees, with probability ≥ 1 − δ, overestimate error ≤ ε·N (N = total events in the window):

- w = ⌈e/ε⌉, d = ⌈ln(1/δ)⌉
- Target ε = 0.001% = 10⁻⁵ (error ≤ 0.001% of stream weight), δ = 0.1%:
- w = ⌈2.718/10⁻⁵⌉ ≈ **271,829 columns**, d = ⌈ln(1000)⌉ = **7 rows**
- Memory: 271,829 × 7 × 4 B (uint32) ≈ **7.6 MB**

**7.6 MB versus 11 GB** — a ~1,500x reduction, independent of item cardinality (the sketch never grows). Per-minute sub-windows for an hour of sliding coverage: 60 × 7.6 MB ≈ 460 MB; still one commodity node per partition.

**Error in absolute terms.** Over a 1-hour window on one of 64 partitions: N ≈ 5M/64 × 3,600 ≈ 281M events → max overestimate ε·N ≈ **2,812 counts**. A #10 item at ~500K counts has ≤ 0.6% error; items with counts *near* 2,812 are noise. The sketch is precise exactly where top-K needs it — at the head — and garbage at the tail we don't care about.

**Merge fan-in.** 64 partitions × top-200 candidates each, published per 60 s tick → 12,800 (item, count) pairs/min to the aggregator per dimension — trivial. Fan-in cost scales with dimensions, not events; that blowup is a deep dive below.

> **Interview tip:** Saying "count-min sketch" is table stakes at this level. Deriving w and d from a stated (ε, δ) and converting ε·N into absolute counts for *your* traffic is what separates a name-drop from a design.

## API Design

```
GET /v1/topk?window=1h&k=100&country=IN&category=music
→ { "items": [ {"item_id":"vid_9f3","count":512400,"approx":true}, ... ],
    "window_start": "...", "window_end": "...",
    "as_of": "...",                  // freshness watermark
    "error_bound": 2812,             // ε·N for this snapshot
    "exact_until": "2026-08-15T00:00:00Z" }  // slow path has verified up to here
```

Freshness and error metadata are first-class: clients (and interviewers) should never have to guess whether a number is exact.

**Internal**: partitions publish snapshots — `POST /internal/snapshot {partition, sub_window, candidates[], sketch_ref}` — to the aggregator each tick; the batch path writes `PUT /internal/exact {window, dimension, topk[]}` when a window's exact result lands.

## Data Model

**Per stream partition, per sub-window (1 min):**

- one count-min sketch (7 rows × 272K uint32 columns);
- one **min-heap of size K′** (K′ ≈ 2–5× K for merge safety) holding the partition's top candidates: on each event, query the sketch for the item's estimate; if it beats the heap minimum (or the item is present), update — the heap is the answer, the sketch is the memory.

**Aggregator / serving store:**

- merged snapshot per `(window, dimension)`: sorted top-K list with counts, error bound, watermark — small rows, cached hard;
- ring of the last N sub-window sketches per partition (for sliding windows);
- **exact recount table** written by the slow path: `(window, dimension) → verified top-K` — serving prefers exact where present.

## High-Level Design

The two-path (lambda) architecture:

```mermaid
flowchart LR
  E[Events 5M/s] --> K[(Kafka\nhash-partitioned by item_id)]
  K --> F1[Fast path worker p0\nCMS + min-heap / 1-min sub-window]
  K --> F2[Fast path worker p63]
  F1 -->|top-K' candidates + sketch, each tick| AG[Aggregator\nmerge heaps + sketches\ncompose windows]
  F2 --> AG
  AG --> S[(Serving store\ntop-K per window × dimension)]
  K --> B[Batch slow path\nFlink / Spark exact counts\nhourly + daily]
  B -->|verified top-K, hours later| S
  API[Top-K API + cache] --> S
  U[Clients / dashboards] --> API
```

Design decisions in the diagram:

- **Partition by `hash(item_id)`**, not round-robin: every occurrence of an item lands on one worker, so one sketch+heap pair holds that item's whole truth and per-partition top-K lists can be merged without missing a globally heavy item (the failure mode if you partition randomly — see Deep Dives). Kafka is doing double duty as both buffer and partitioner; the mechanics are in [Design a Distributed Message Queue](/courses/system-design/infrastructure-problems/design-a-distributed-message-queue/).
- **Fast path**: seconds-to-a-minute latency, bounded memory, approximate. **Slow path**: exact MapReduce/Flink counts over the same Kafka log, landing hours later, overwriting the approximate snapshot. Serving reads exact where available, approximate otherwise — the API shape never changes.
- **Window composition**: workers only ever build 1-minute sub-windows. Hour = merge 60; day = merge 24 hourly merges. This works because of **mergeability** (below).

Sliding windows use a **ring of sketches**:

```mermaid
flowchart TB
  subgraph Ring of 60 one-minute sketches
    S0[min t-59] --- S1[...] --- S58[min t-1] --- S59[min t : active]
  end
  EV[events] --> S59
  Q[query: top-K last 60 min] --> M[sum all 60 sketches\ncell-wise + re-rank candidates]
  T[tick: minute rolls over] -->|evict oldest, zero it, make active| S0
```

Each minute, the oldest sketch is evicted and its slot reused — old counts *forget themselves* with no per-item decay bookkeeping. A sliding "last 60 minutes" answer sums the ring cell-wise (or keeps a running sum, adding the new sketch and subtracting the evicted one — sketches of counts support subtraction since counters are linear). Memory: window ÷ granularity sketches; staleness: at most one sub-window (1 min). Tumbling windows are the degenerate case: one sketch, reset on the boundary — cheaper, but answers jump at boundaries and "last hour" at 2:59 covers only 59 minutes of the current hour.

> **Deep dive:** Why merging works — the property to name. A CMS is a grid of counters updated by pure addition, so for identically-shaped sketches (same w, d, *same hash seeds*), `sketch(A ∪ B) = sketch(A) + sketch(B)` cell-wise, with error bounds degrading predictably (ε applies to the merged N). Merging is associative and commutative — across time (sub-windows → hours → days) and across space (partition sketches → global sketch). This one property makes distributed, windowed top-K composable instead of a re-aggregation nightmare. Heaps are *not* mergeable losslessly — which is why workers over-report K′ = 2–5× K candidates and the aggregator re-scores merged candidates against the merged sketch before taking the final K.

## Deep Dives & Bottlenecks

### Partition-key skew: the hot-item hot-partition

Hash-by-item gives correctness but concentrates load: during a viral event, one item can be 5–10% of the entire stream, and its partition melts. Mitigations, in preference order:

1. **Local pre-aggregation**: producers (or a shuffle stage) accumulate per-item counts for 100–500 ms and emit `(item, count=n)` deltas instead of raw events — sketches accept weighted increments natively (`add(item, n)`). A 10x-hot item becomes 10x-*weighted* increments, not 10x message volume; this typically buys 1–2 orders of magnitude.
2. **Two-level split for extreme keys**: shard a known-hot item as `(item, salt 0..s)` across s partitions and sum its s partial counts at the aggregator — exact for that item, applied only to a detected-hot allowlist.

> **Pitfall:** Falling back to random partitioning "for load balance" silently breaks correctness: an item spread evenly across 64 partitions may rank below each partition's local top-K′ cutoff everywhere while being #1 globally. If you must partition randomly, every partition's *sketch* must be merged globally and candidate generation done from the merged sketch — costlier, and the reason hash-by-item plus pre-aggregation is the standard answer.

### Top-K per dimension: the cardinality blowup

"Also per country, per category, per device" multiplies state: sketch memory × (1 global + 200 countries + 50 categories + …). At 460 MB per dimension-hour of ring, 250 dimension values ≈ 115 GB per partition — no longer free. Levers: smaller sketches for small dimensions (ε is relative to *that dimension's* N — a low-traffic country needs far fewer columns for the same absolute error); tiered dimensions (precompute top-20 countries; serve long-tail countries from the slow path only, at daily freshness); never precompute *combinations* (country × category) — compute top-K within the rarer dimension on demand from its sketch, or push combination queries to the batch layer. This mirrors the metrics-cardinality lesson in [the monitoring chapter](/courses/system-design/infrastructure-problems/design-a-metrics-monitoring-system/): unbounded dimension products are the death of fixed-memory designs.

### Decay and forgetting

Three ways to forget old counts: **ring eviction** (above — crisp, memory-linear in window/granularity; the default); **exponential decay** (multiply all counters by α on a tick, or timestamp-weight increments — smooth "recency-weighted popularity," but you lose the ability to answer "exactly the last hour," and cell-wise scaling breaks clean mergeability across differently-aged sketches); **windowed variants of space-saving** (tighter theory, trickier engineering). Pick ring eviction unless the product explicitly wants recency weighting — and note that trending products usually *do*, which is where this chapter hands off to the trending-topics design.

### Fast/slow reconciliation

The two paths will disagree (sketch overestimation, late events, replays). Rules that keep this sane: both paths consume the *same* Kafka log with the same event-time windowing, so discrepancies are bounded and explainable; the exact result *overwrites* the approximate snapshot per (window, dimension) with an `exact` flag — never merge the two numbers; track the disagreement itself (Jaccard overlap of top-100, rank displacement) as a pipeline health metric — a widening gap means sketch undersizing or partition loss; and keep the sketch's error one-sided (CMS only *over*estimates), so the fast path errs toward *including* borderline items, which the exact path then prunes. False inclusion is recoverable; false exclusion is invisible.

### Serving-layer caching

Everyone queries the same handful of (window, dimension) keys, refreshed once a tick — a near-perfect cache workload. Serve from an in-process/Redis cache with TTL = tick interval, use stale-while-revalidate so a slow aggregator tick degrades freshness rather than availability, and version snapshots (`as_of`) so a page assembling multiple widgets can render a consistent moment instead of mixing ticks.

## Trade-offs

| Decision | Option A | Option B | Take |
|---|---|---|---|
| Architecture | Pure streaming: one codebase, fresh, approximate forever | Lambda: exact eventually, two codebases to keep semantically aligned | Lambda when counts face users/money (charts, billing, abuse); pure streaming for internal ops dashboards |
| Counting core | CMS + heap: fixed memory, mergeable, overestimates only | Space-saving/heap of exact top-M: tighter per-item bounds, mergeability is messier | CMS for a distributed multi-window service; space-saving shines single-node |
| Partitioning | Hash by item: mergeable local top-Ks, hot-partition risk | Random: even load, can silently lose a globally-heavy item | Hash by item + producer pre-aggregation for the heat |
| Windowing | Tumbling: 1 sketch, cheap, boundary jumps | Sliding via sketch ring: smooth, window/granularity× memory | Ring for user-facing windows; tumbling for internal rollups |
| Sketch sizing | Small (MBs): cheap, tail noise creeps toward the head | Large: cleaner separation, ×dimensions ×partitions cost | Size from required *absolute* error at rank K (~10% of the #K count), not a generic ε |
| Serving | Precomputed snapshots: fast, fixed menu of windows | On-demand sketch merges: arbitrary ranges, slower, load-spiky | Precompute the standard windows; on-demand only for internal tooling |

## Interview Follow-up Questions

**"Prove an item in the true top-10 can't be missed by your design — or show when it can."**
With hash-by-item partitioning, all of an item's occurrences hit one partition; a true global top-10 item is at least top-10 *on that partition*, so a K′ ≥ K candidate list must contain it, and CMS-only-overestimating can't rank it below its true count. It *can* be missed if partitioning is random (spread thin below every local cutoff) or if K′ is too small on a partition whose local distribution is flatter than the global one — which is exactly why K′ is 2–5× K.

**"How does 'top-K this month' work without storing 30 days of raw events twice?"**
Mergeability: daily sketches and daily exact top-N tables already exist; a month is the cell-wise sum of 30 daily sketches (seeds shared), with candidates drawn from the union of daily top-N lists and re-scored against the merged sketch. Raw events live once, in the Kafka/batch log; every window is composed from sub-window summaries.

**"Count-min sketch overestimates — why is that the right direction of error for top-K?"**
Overestimation causes false *inclusion* of borderline items, never false *exclusion* of true heavy hitters — so the real top-K survives the fast path, and the exact slow path (or a re-score against merged sketches) prunes the impostors. The reverse error would silently drop a legitimate #8, and no downstream stage could ever recover what was never surfaced.

**"Two items have nearly identical counts near rank K and the ranking flickers each tick. Does it matter?"**
For correctness no — both are within the error bound and both orderings are 'right.' For product yes: flicker looks broken. Stabilize with hysteresis (an item must beat the incumbent by ε·N-scaled margin to displace it) or ties broken by first-seen time; document that ranks near K are approximate — the API's `error_bound` field exists for exactly this.

**"An aggregator tick fails, or one partition's snapshot is late. What do you serve?"**
Serve the previous complete snapshot (stale-while-revalidate) and mark `as_of` honestly. Never merge a partial tick — a missing partition under hash-by-item means specific items' counts are entirely absent, so a partial merge is *biased*, not just stale, silently dropping every item that lives on the missing partition. Stale-and-consistent beats fresh-and-wrong.

**"How would you turn this into 'trending' rather than 'most popular'?"**
Trending is top-K on *acceleration*: score = current-window count against a baseline (previous window or same-hour-last-week) via ratio or z-score, computed from the same sketch ring — two window sums instead of one. Then add trending-specific machinery — spam/bot filtering, blocklists, per-item baselines so perennially-huge items don't drown risers — covered in [Design Trending Topics](/courses/system-design/social-and-feeds/design-trending-topics/).

**"Exactly-once or at-least-once into the counting layer?"**
At-least-once with idempotent replay design: duplicates inflate CMS counts, so bound them — Kafka transactional/idempotent producers upstream, and on worker restart rebuild the *current sub-window* from its Kafka offset range rather than resuming mid-sketch (a sub-window is small, so replay is seconds). The exact batch path dedupes by event ID and corrects whatever residue remains — another quiet argument for keeping the slow path.

**"When is this whole architecture overkill?"**
When N is small enough for a hashmap: below ~10M distinct items per window, exact per-item counters in Redis (sorted sets, `ZINCRBY` + `ZREVRANGE`) on one or a few shards are simpler, exact, and plenty fast. Staff-level judgment includes naming the threshold: sketches earn their complexity only when exact state stops fitting — say so before the interviewer asks.

## Resources

- [Cormode & Muthukrishnan: "An Improved Data Stream Summary: The Count-Min Sketch and its Applications"](https://dimacs.rutgers.edu/~graham/pubs/papers/cm-full.pdf) — the original paper; Sections 1–3 give exactly the (ε, δ) → (w, d) machinery interviews reward.
- [Metwally, Agrawal, El Abbadi: "Efficient Computation of Frequent and Top-k Elements in Data Streams" (Space-Saving)](https://www.cse.ust.hk/~raywong/comp5331/References/EfficientComputationOfFrequentAndTop-kElementsInDataStreams.pdf) — the main deterministic alternative; know both and when each wins.
- [Redis / RedisBloom: Count-Min Sketch and Top-K commands](https://redis.io/docs/latest/develop/data-types/probabilistic/count-min-sketch/) — production-shaped API over these structures; useful for grounding the discussion in real commands.
- [Twitter: Summingbird — streaming MapReduce at Twitter](https://blog.twitter.com/engineering/en_us/a/2013/streaming-mapreduce-with-summingbird) — the canonical lambda write-up: one logical computation, batch + streaming execution, and why mergeable monoid-shaped state is the key abstraction.
- [Nathan Marz: "How to beat the CAP theorem"](http://nathanmarz.com/blog/how-to-beat-the-cap-theorem.html) — origin of the lambda architecture argument; read critically alongside kappa-architecture rebuttals.
- [Ilya Katsov: "Probabilistic Data Structures for Web Analytics and Data Mining"](https://highlyscalable.wordpress.com/2012/05/01/probabilistic-structures-web-analytics-data-mining/) — the best practical survey with worked sizing examples across sketches.
- [Ben-Basat et al.: "Nitro/Randomized admission & sliding-window heavy hitters" (Sliding Window CMS literature)](https://arxiv.org/abs/1607.00847) — for going one level deeper than the ring-of-sketches on sliding-window guarantees.
- [Grafana/Prometheus cardinality tooling posts](https://grafana.com/blog/2022/10/20/how-to-manage-high-cardinality-metrics-in-prometheus-and-kubernetes/) — heavy hitters applied to a real ops problem (which label exploded?), tying this chapter back to the metrics design.
