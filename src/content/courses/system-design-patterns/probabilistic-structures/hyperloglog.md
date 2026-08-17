---
title: "HyperLogLog"
description: "Cardinality estimation at scale: leading-zeros intuition, harmonic-mean averaging, 1.04/√m error math, free unions, HLL++, and Redis/Presto/BigQuery deployments."
order: 2
status: complete
chapterType: pattern
difficulty: intermediate
tags: [hyperloglog, cardinality, unique-counts, streaming, redis]
companies: [Redis, Google, Reddit, Cloudflare, Meta]
---

## What & Why

HyperLogLog (HLL) answers *"how many **distinct** elements have I seen?"* — the
cardinality question — in a tiny, fixed amount of memory. Counting uniques
exactly requires remembering every element you've seen: a `Set` whose size grows
linearly with the number of distinct items. Count unique visitors to a site with
100M distinct users and an exact set costs gigabytes. HyperLogLog estimates the
same count within about **0.8% error using ~16 KB**, and — crucially — that 16 KB
is *constant* whether you've seen a thousand elements or a hundred billion.

It sits alongside the other two probabilistic workhorses:
[Bloom filters](/courses/system-design-patterns/probabilistic-structures/bloom-filters/)
answer *membership* (is X present?),
[Count-Min Sketch](/courses/system-design-patterns/probabilistic-structures/count-min-sketch/)
answers *frequency* (how many X?), and HyperLogLog answers *cardinality* (how
many distinct?). Reach for HLL whenever you need unique counts at a scale where
storing the elements is the problem: unique visitors / active users, distinct
search terms, distinct source IPs, distinct products viewed, ad-impression
dedup counts.

Its signature property — the one that makes it beloved in distributed systems —
is that HLLs **merge for free**. The union of two data sets' cardinalities is
computed directly from their two sketches with no re-scan of the underlying data.
That is what makes it perfect for sharded counting ("uniques across 500 servers")
and time-windowed rollups ("monthly actives from 30 daily sketches").

> **Interview tip:** When you hear "count unique X across a huge stream/many
> shards," HyperLogLog is the expected answer, and the *reason* to say it out loud
> is the free union — an exact set can't merge cheaply, an HLL can. Lead with
> "~16 KB, ~0.8% error, mergeable."

## How It Works

### The leading-zeros intuition

HLL is built on one beautiful observation about randomness. Hash each element to
a uniformly random bit string. In a random bit string, the probability that it
starts with exactly `k` zeros then a one is `2^-(k+1)` — a run of `k` leading
zeros happens about once every `2^k` values. So if, across all the hashes you've
seen, the **longest run of leading zeros** is `ρ`, you've probably seen on the
order of `2^ρ` distinct values. Seeing a hash beginning `0000001…` (six leading
zeros) is your evidence that you've likely processed ~2^6 = 64 distinct items.

The magic: this estimate depends only on the *maximum* leading-zero count ever
observed, which is a single small number — you don't store the elements at all.
Duplicates don't matter, because re-hashing the same element yields the same bit
pattern and can't push the maximum higher. Distinctness is baked in.

A single max-leading-zeros counter is wildly noisy, though — one lucky hash with
many zeros throws the estimate off by 2x. The fix is **stochastic averaging**:
split the stream into many independent buckets and average their estimates.

### Registers and harmonic-mean averaging

Take the first `p` bits of each hash to pick one of `m = 2^p` **registers**; use
the remaining bits to compute the leading-zero count `ρ`, and store the maximum
`ρ` seen per register.

```mermaid
flowchart LR
  E[element] --> H["hash → 64-bit value"]
  H --> P["first p bits<br/>= register index"]
  H --> R["remaining bits<br/>ρ = leading zeros + 1"]
  P --> REG["registers[idx] = max(current, ρ)"]
  R --> REG
  REG --> EST["estimate = α_m · m² / Σ 2^(-registers[j])"]
```

Each register is an independent estimator watching its own slice of the key space.
Combining them uses the **harmonic mean** of `2^register`, not the arithmetic
mean — the harmonic mean suppresses the influence of outlier registers (one
register with a freak large value can't dominate), which is what tames the
variance. With a normalizing constant `α_m ≈ 0.7213`, the raw estimate is:

$$E = \alpha_m \cdot m^2 \cdot \left( \sum_{j=1}^{m} 2^{-\text{registers}[j]} \right)^{-1}$$

Each register only needs to hold a small leading-zero count (0–~50 for 64-bit
hashes), so **6 bits per register** suffices. That's where the memory number
comes from.

### The standard-error math

Stochastic averaging over `m` registers gives a relative standard error of:

$$\text{error} \approx \frac{1.04}{\sqrt{m}}$$

More registers → less error, but memory grows with `m`. The trade is entirely
captured by `p`:

| `p` | `m = 2^p` | Memory (6 bits/reg) | Std. error `1.04/√m` |
|---|---|---|---|
| 10 | 1,024 | 768 B | ~3.25% |
| 12 | 4,096 | ~3 KB | ~1.62% |
| 14 | 16,384 | **~12 KB** | **~0.81%** |
| 16 | 65,536 | ~48 KB | ~0.41% |

The industry-default `p = 14` gives `m = 16384` registers, ~12 KB of registers
(≈16 KB with headers/sparse overhead), and **~0.81% standard error** — the number
Redis and most libraries ship. Note the diminishing returns: halving the error
quadruples the memory (`error ∝ 1/√m`), so you rarely go past `p = 16`.

**Worked example — unique visitors:** A site logs 500M page-view events per day
from an unknown number of distinct users. An exact `Set<userId>` might hold ~80M
distinct 16-byte IDs ≈ 1.3 GB (plus overhead). A `p=14` HLL holds the same answer
in ~16 KB — roughly **80,000x smaller** — reporting, say, 79.6M ± 0.65M uniques.
For a daily-actives dashboard that error band is invisible; for the memory budget
it's the difference between a struct and a database.

> **Deep dive:** Why harmonic and not arithmetic mean? Register values are
> exponents; a single anomalously high register represents a huge `2^ρ` that would
> swamp an arithmetic average. The harmonic mean weights small values more, so
> outliers are absorbed. This one substitution (LogLog → **Hyper**LogLog) is the
> core Flajolet-et-al. contribution and cut the constant to `1.04/√m`.

### Mergeability — the killer property

Two HLLs built with the **same `p` and same hash** are unioned by taking the
**element-wise maximum** of their registers. That's it:

$$\text{registers}_{A \cup B}[j] = \max(\text{registers}_A[j], \text{registers}_B[j])$$

The result is *exactly* the sketch you'd get from processing both streams
together — merging is lossless, not approximate, and O(m). Every shard counts its
own uniques into a local HLL; a coordinator maxes them to get global uniques.
Every day gets its own HLL; max 30 of them for a monthly-active-users number
without re-reading a single event. No exact structure gives you that.

## Variations & Alternatives

**HyperLogLog++ (Google, 2013)** is what you almost certainly use in practice. It
adds two things:

- **Bias correction at low cardinalities.** Raw HLL is biased when the count is
  small relative to `m` (many empty registers). HLL++ uses empirically-measured
  bias tables plus **linear counting** below a threshold (count from the fraction
  of empty registers), fixing the notorious small-`n` inaccuracy.
- **Sparse representation.** When few registers are populated, HLL++ stores a
  compact list of `(index, value)` pairs instead of the full dense array — so a
  sketch with only a handful of distinct elements costs *bytes*, not 16 KB, and
  is also *more* accurate there. It transparently converts to dense as it fills.
  HLL++ also uses a 64-bit hash, removing the 32-bit "hash collisions near 2^32"
  ceiling of the original.

**Alternatives by regime:**

| Structure | Best when | Memory | Notes |
|---|---|---|---|
| Exact `Set` / roaring bitmap | small–moderate `n`, need exactness or the actual elements | O(n) | roaring bitmaps are very compact for dense integer IDs |
| Linear counting | small `n` only | O(n)-ish | HLL++ uses it internally at low range |
| **HyperLogLog(++)** | large `n`, distinct count, mergeable | **O(1) fixed** | the default at scale |
| MinHash | you *also* need set similarity (Jaccard) | O(k) | estimates overlap, not just size |
| Theta Sketch (Apache DataSketches) | you need reliable **set intersection**/difference | O(k) | keeps sampled hashes, supports A∩B directly |

## Where It Shows Up in Interviews

- **"Count unique daily / monthly active users across 500M events"** — the
  archetypal HLL question; the free-merge rollup from daily to monthly is the
  detail that scores points.
- **Ad-impression / view dedup counting** — "how many unique users saw this ad?"
  across a fleet of servers, unioned per campaign; often paired with a
  [Count-Min Sketch](/courses/system-design-patterns/probabilistic-structures/count-min-sketch/)
  for the top campaigns and a
  [Bloom filter](/courses/system-design-patterns/probabilistic-structures/bloom-filters/)
  for per-user dedup on the hot path.
- **Trending / analytics designs** — distinct-search-terms, distinct-viewers, and
  the counting tier behind a
  [top-k service](/courses/system-design/infrastructure-problems/design-a-top-k-service/).
- **Distinct source IPs for traffic analysis** — Cloudflare-style edge analytics
  where per-node HLLs merge into a global unique-visitor figure.

## Trade-offs & Failure Modes

- **Approximate only — never for billing or exactness-critical counts.** A ~0.8%
  error is fine for a dashboard, unacceptable for "invoice the advertiser for
  exact impressions." Reserve HLL for analytics; keep an exact path for money.
- **No deletion.** Registers hold a running maximum; you can't "unsee" an element
  because you can't know whether some *other* element also pushed that register to
  its current value. Decrement is impossible. For time-decay, keep windowed
  sketches and expire whole windows instead.
- **Union is exact; intersection is not.** Because HLLs merge by max, `|A ∪ B|` is
  clean. Intersections must be derived via **inclusion–exclusion**:
  `|A ∩ B| = |A| + |B| − |A ∪ B|`. Each of those three terms carries ~0.8% error,
  and when A and B are large but their overlap is small, subtracting two big noisy
  numbers yields an intersection estimate whose *relative* error can be enormous.
  If you truly need intersections, use a **Theta / KMV sketch**, which supports
  them directly.
- **Small-cardinality bias in plain HLL.** The original algorithm is inaccurate
  for small counts; this is precisely what HLL++'s bias tables and linear counting
  fix — so use an HLL++ implementation.
- **Sketches must match to merge.** Different `p`, different hash function, or
  different register semantics → you cannot union them. Standardize `p` and the
  hash across every producer up front; it's a migration nightmare to change later.

> **Pitfall:** The most common production mistake is trusting an HLL-derived
> *intersection* (e.g. "users in both segment A and B"). The inclusion–exclusion
> subtraction amplifies error catastrophically for small overlaps. Reach for a
> Theta sketch, or compute the intersection exactly on a sampled subset.

## Interview Follow-up Questions

**Q: Trade error against memory — how do you size it?**
A: `error ≈ 1.04/√m`, `m = 2^p`, ~6 bits/register. `p=14` → 16384 registers,
~16 KB, ~0.81% error (the standard). Halving error quadruples memory, so `p=16`
(~0.4%, ~48 KB) is about as far as anyone goes.

**Q: How do you count uniques across shards and days?**
A: Each shard/day maintains its own HLL with identical `p` and hash. Union by
element-wise max of registers — lossless and O(m). Monthly actives = max of the
30 daily sketches; global = max across shard sketches. No re-scan of raw events.

**Q: Why are intersections unreliable?**
A: HLL supports only union (via max). Intersections come from inclusion–exclusion:
`|A∩B| = |A|+|B|−|A∪B|`. Subtracting two ~0.8%-noisy large cardinalities to get a
small overlap can produce huge relative error. Use a Theta sketch for real
intersections.

**Q: How does HLL stay accurate at very low cardinality?**
A: Plain HLL is biased there; HLL++ switches to **linear counting** below a
threshold (estimating from the count of empty registers) and applies empirical
bias correction, plus a **sparse representation** that is both smaller and more
accurate when few registers are set.

**Q: Design an exact-count fallback.**
A: Run HLL for the real-time approximate figure and, for values that must be
exact (billing, compliance), keep an exact set / bitmap or a batch dedup job. Or
switch representations by scale: exact/roaring-bitmap while `n` is small,
promote to HLL once the set outgrows a memory threshold — which is essentially
what HLL++'s sparse→dense transition automates.

**Q: HLL vs Count-Min Sketch — which for what?**
A: HLL for *how many distinct* (cardinality); CMS for *how many times a given
key* (frequency). "Unique visitors" is HLL; "top visitors by request count" is
CMS + heap. They're complementary, often deployed together.

**Q: Can duplicates or event replays corrupt the count?**
A: No — that's the point. A duplicate hashes to the same register and leading-zero
value, so `max` is unchanged. HLL is naturally idempotent under replays, which
also makes it safe with at-least-once stream processing.

## Resources

- **Flajolet, Fusy, Gandouet, Meunier, "HyperLogLog: the analysis of a
  near-optimal cardinality estimation algorithm" (2007)** — the original; read the
  intuition and the `1.04/√m` analysis, skim the heavy math.
- **Heule, Nunkesser, Hall (Google), "HyperLogLog in Practice" (2013)** — the
  HLL++ paper: bias correction, sparse representation, 64-bit hashing; this is
  what production systems actually implement.
- **Redis `PFADD` / `PFCOUNT` / `PFMERGE` documentation** — the canonical
  12 KB-per-key API; the merge command is the free-union property made concrete.
- **antirez's blog post on the Redis HLL implementation** — a beautifully clear
  engineering walkthrough, including the dense/sparse encoding choices.
- **Google BigQuery `APPROX_COUNT_DISTINCT` / Presto–Trino `approx_distinct` and
  `merge` docs** — how HLL shows up as a first-class SQL function at warehouse
  scale, including cross-query mergeable sketches.
- **Apache DataSketches (Theta sketch) documentation** — read this specifically
  for *why* and *how* to do set intersections properly when inclusion–exclusion on
  HLLs isn't good enough.
- **Reddit / Cloudflare engineering posts on view-counting and unique-visitor
  analytics** — real deployments showing sharded HLLs merged for dashboards.
