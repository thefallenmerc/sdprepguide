---
title: "Count-Min Sketch"
description: "Frequency estimation in sublinear space: the overestimate-only guarantee, ε/δ sizing, conservative update, heavy-hitters, and mergeable stream counting."
order: 3
status: complete
chapterType: pattern
difficulty: advanced
tags: [count-min-sketch, heavy-hitters, streaming, frequency, top-k]
companies: [Twitter, Cloudflare, Pinterest, Akamai, Databricks]
---

## What & Why

A Count-Min Sketch (CMS) answers *"how many times has element X appeared in this
stream?"* using a fixed, small 2D array of counters — space that does **not** grow
with the number of distinct keys. Where a Bloom filter is a probabilistic *set*,
a CMS is a probabilistic *multiset* (a frequency table). Its guarantee is the
mirror image of a Bloom filter's: every estimate is **≥ the true count, never
below it** — overestimate-only, no underestimates. Collisions can only add
phantom counts, never remove real ones.

The reason you reach for it: exact frequency counting means a hashmap with one
entry per distinct key. Track per-source-IP request rates across a Cloudflare
edge and you might see hundreds of millions of distinct IPs in a day — a hashmap
of `{IP → count}` blows past memory and GC budgets. A CMS caps memory at, say, a
few megabytes *regardless* of how many distinct keys stream through, at the cost
of a bounded, tunable overestimate on each query. That is the entire trade: fixed
memory and O(1) update/query, in exchange for a small one-sided error.

The killer application is **heavy hitters** — finding the few keys that dominate
a stream: trending hashtags, the top search queries this minute, the abusive IPs
sending the most requests, the hot keys melting one shard of a partitioned store.
For those questions you don't need every key's exact count; you need to reliably
identify and rank the big ones, and a CMS paired with a small heap does exactly
that in sublinear space.

> **Interview tip:** Frame it against its neighbors immediately. A Bloom filter
> answers *membership* (is X in the set?); a CMS answers *frequency* (how many
> X?); a [HyperLogLog](/courses/system-design-patterns/probabilistic-structures/hyperloglog/)
> answers *cardinality* (how many *distinct* keys?). Interviewers love when you
> place the structure in that triad instead of describing it in isolation.

## How It Works

A CMS is a matrix of `d` rows × `w` columns of counters (all zero initially),
paired with `d` independent hash functions — one per row, each mapping a key to
a column in `[0, w)`.

- **Update(x, c):** for each row `i`, increment `CMS[i][ h_i(x) ]` by `c`.
- **Query(x):** return `min over i of CMS[i][ h_i(x) ]`.

Why the **minimum**? Every counter `x` touches is `x`'s true count *plus* noise
from other keys that happened to hash to the same cell in that row. Noise is
always non-negative, so every row's reading is an overestimate. The row with the
*fewest* colliding neighbors gives the tightest overestimate — taking the min
picks the least-polluted witness, driving the error down.

```mermaid
flowchart TB
  X["Update(&quot;#superbowl&quot;)"] --> R1["Row 1: h1 → col 3  → ++"]
  X --> R2["Row 2: h2 → col 7  → ++"]
  X --> R3["Row 3: h3 → col 1  → ++"]
  Q["Query(&quot;#superbowl&quot;)"] --> Q1["Row 1 col 3 = 812"]
  Q --> Q2["Row 2 col 7 = 815 (collision noise)"]
  Q --> Q3["Row 3 col 1 = 812"]
  Q1 --> M["estimate = min(812, 815, 812) = 812"]
  Q2 --> M
  Q3 --> M
```

### The error guarantee and ε/δ sizing

The CMS gives a two-parameter probabilistic bound. With `N` = total count of all
updates (the L1 norm of the stream), the estimate `Ĉ(x)` satisfies:

$$C(x) \le \hat{C}(x) \le C(x) + \varepsilon N \quad\text{with probability } 1 - \delta$$

- `ε` (epsilon) — the **error factor**: overestimate is at most `ε·N`.
- `δ` (delta) — the **failure probability**: chance the bound is exceeded.

The dimensions follow directly:

$$w = \left\lceil \frac{e}{\varepsilon} \right\rceil \qquad d = \left\lceil \ln \frac{1}{\delta} \right\rceil$$

Intuition: **width controls how tight** the estimate is (more columns → fewer
collisions per row → smaller `ε`), and **depth controls how confident** you are
(more rows → more independent witnesses → smaller chance all of them are
polluted). Width fights bias; depth fights bad luck.

**Worked example:** Track query frequencies over a stream of `N = 10^9` total
events, and you want the overestimate bounded by `ε = 0.001` (0.1% of `N`, i.e.
≤ 1,000,000) with `δ = 0.001` (99.9% confidence):

$$w = \lceil e / 0.001 \rceil = \lceil 2718.3 \rceil = 2719 \qquad d = \lceil \ln(1000) \rceil = \lceil 6.9 \rceil = 7$$

That's `2719 × 7 ≈ 19{,}033` counters. At 4 bytes each, **~76 KB** — to
approximately count frequencies over a *billion* events across an unbounded
number of distinct keys. Tighten `ε` to 0.0001 and width grows 10x (~760 KB);
depth barely moves because it is logarithmic in confidence.

> **Deep dive:** The error is `ε·N`, proportional to the *whole stream's* mass,
> not to the queried key's count. That is why CMS is superb for heavy hitters
> (whose true counts dwarf `ε·N`) and unreliable for the long tail (whose true
> counts are *smaller* than the noise floor). A key seen 5 times in a
> billion-event stream can easily read as thousands. Always ask "is my key big
> relative to `ε·N`?" before trusting an estimate.

### Point queries, range queries, and conservative update

The basic operation is a **point query** (one key's frequency). **Range queries**
(sum of frequencies over `[a, b]`) are built by keeping a small hierarchy of
sketches at different granularities (dyadic ranges) and summing — useful for
"how many events in this time window / IP block."

**Conservative update** is a cheap, strictly-better variant for point queries.
On update, first compute the current estimate `m = min` across the `k` cells,
then only raise cells that are below `m + c` (bring each up to `m + c` rather than
blindly incrementing all). Because you never inflate a cell beyond what the
estimate justifies, total noise drops — often cutting overestimation error by
1.5–3x at zero extra space. The catch: conservative-update sketches are **no
longer mergeable** (see below), because the update depends on current state.

### Heavy hitters via CMS + heap

A CMS alone gives you frequency *if you already know which key to ask about* — it
can't enumerate the top keys (like a Bloom filter, it doesn't store the keys).
The standard **top-k** construction pairs it with a min-heap of size `k`:

1. For each incoming element, `Update` the sketch, then `Query` its new estimate.
2. If the heap has room, or the estimate beats the heap's minimum, insert/update
   the element in the heap.
3. Evict the smallest when the heap exceeds `k`.

The sketch supplies O(1) frequency; the heap holds the candidate top-k with their
identities. This exact CMS-plus-heap pattern is the streaming backbone of a
top-k service — see the dedicated
[Design a Top-K Service](/courses/system-design/infrastructure-problems/design-a-top-k-service/)
chapter for the full multi-tier architecture, and
[Top-K Patterns](/courses/dsa-daa/heaps-and-greedy/top-k-patterns/) for the heap
mechanics.

## Variations & Alternatives

| Structure | Bias | Can it underestimate? | Best for |
|---|---|---|---|
| Count-Min Sketch | overestimate | no | heavy hitters, hot keys, rate tracking |
| CMS + conservative update | overestimate (lower) | no | point queries, not mergeable |
| Count Sketch | unbiased | **yes** | frequency moments, when signed error is OK |
| Misra–Gries / Space-Saving | — | tracks only top-k | *guaranteed* top-k with bounded counters |
| Exact hashmap | none | no | small distinct-key counts |

- **Count Sketch** uses `±1` hash signs and takes the *median* of rows; its error
  is unbiased (can go either way) and is better when you need frequency moments
  (`F2`) rather than one-sided point estimates.
- **Space-Saving / Misra–Gries** are deterministic counter-based algorithms that
  give firmer top-k guarantees (they can certify a key is *not* in the top-k) with
  `O(k)` counters. In practice many systems run Space-Saving for exact-ish top-k
  and a CMS when they also need arbitrary point queries.
- **Sliding-window / decaying sketches** address the "error grows with `N`"
  problem by aging out old mass — either a ring of per-window sketches you sum, or
  exponentially decayed counters.

## Where It Shows Up in Interviews

- **"Show the top 10 trending searches / hashtags right now"** — CMS + heap is
  the expected sublinear answer; see
  [Design a Top-K Service](/courses/system-design/infrastructure-problems/design-a-top-k-service/).
- **Rate limiting across millions of keys** — approximate per-key request counts
  without a hashmap entry per client; contrast with the exact algorithms in
  [Rate-Limiting Algorithms](/courses/system-design-patterns/load-balancing-and-traffic/rate-limiting-algorithms/)
  and [Design a Rate Limiter](/courses/system-design/foundational-problems/design-a-rate-limiter/).
- **Hot-partition / hot-key detection** in a sharded store — spot the keys
  overloading one shard of a
  [distributed key-value store](/courses/system-design/foundational-problems/design-a-distributed-key-value-store/).
- **Network / DDoS monitoring** — top talker IPs and flow counts at line rate on
  a fixed memory budget.

## Trade-offs & Failure Modes

- **Overestimation punishes the long tail.** Error is `ε·N` — a fixed noise floor
  set by the *whole* stream. Heavy hitters shrug it off; rare keys can read as
  orders of magnitude too high. Never present a CMS estimate for a small key as if
  it were accurate.
- **No underestimates, ever** — which is exactly why it's safe for "is this key
  *at least* this hot?" style thresholding (abuse detection, hot-key alerts): a
  key over the threshold in reality is guaranteed to be over it in the sketch.
- **Error grows with stream length.** `N` climbs forever unless you window or
  decay, so a long-running unbounded sketch slowly loses precision. Roll sketches
  per time window (and merge for longer horizons) to bound `N`.
- **Cannot enumerate keys.** Like a Bloom filter, it stores only counters, not
  keys — hence the companion heap for top-k. A raw CMS can't tell you *which*
  keys are hot.
- **Hash-collision worst cases.** An adversary who knows your hash seeds can force
  a target key to collide with heavy hitters, inflating its count. Use seeded,
  keyed hashes and rotate seeds if the input is adversarial.

## Interview Follow-up Questions

**Q: Size a sketch for a target error, live.**
A: `w = ⌈e/ε⌉`, `d = ⌈ln(1/δ)⌉`. Overestimate ≤ `ε·N` with probability `1-δ`.
Width sets tightness, depth sets confidence. E.g. `ε=0.1%`, `δ=0.1%` → `w≈2719`,
`d≈7`, ~19k counters (~76 KB).

**Q: How do you merge sketches across shards or nodes?**
A: Two CMS with *identical* `w`, `d`, and hash functions are merged by
**element-wise addition** of their counter matrices; querying the merged sketch
gives the same guarantee over the combined stream. This makes CMS embarrassingly
parallel — each shard counts locally, a coordinator sums. *Caveat:* conservative
update breaks linearity, so those sketches are not addition-mergeable.

**Q: How do you decay or age out old counts?**
A: Either keep a ring of per-window sketches and sum the recent ones (drop the
oldest window), or apply exponential decay by periodically multiplying all
counters by a factor `<1`. Windowing bounds `N` and thus the error; decay favors
recency for "trending now."

**Q: CMS vs an exact hashmap — when does the memory win actually matter?**
A: When distinct keys are huge relative to `k` (the number you care about). One
billion distinct IPs at ~40 bytes/entry is tens of GB in a hashmap; a CMS is
fixed KB–MB. If distinct keys number in the thousands, use the exact map — the
CMS error buys you nothing.

**Q: CMS vs HyperLogLog — aren't they both "counting"?**
A: Different questions. CMS estimates *frequency of a given key* (a multiset); HLL
estimates *how many distinct keys exist* (cardinality). "How many times did IP X
hit us?" is CMS; "how many unique IPs hit us?" is HLL. They compose: HLL for the
distinct-visitor count, CMS for the top offenders.

**Q: Design a hybrid exact/approximate top-k.**
A: Run CMS + heap for real-time approximate top-k on the hot path, and
periodically reconcile against exact counts from a batch job (or Space-Saving) to
correct drift. The approximate tier answers instantly; the batch tier bounds
long-run error and validates the leaderboard.

**Q: Your CMS says key X was seen 5,000 times but you know it was ~50. Bug?**
A: No — that's the `ε·N` noise floor. X is a long-tail key colliding with heavy
hitters; its true count is below the error budget, so the sketch can't resolve it.
Only trust estimates for keys whose true count comfortably exceeds `ε·N`.

## Resources

- **Cormode & Muthukrishnan, "An Improved Data Stream Summary: The Count-Min
  Sketch and its Applications" (2005)** — the original paper; the error-bound
  proof is short and worth reading once for the `w=e/ε`, `d=ln(1/δ)` derivation.
- **Graham Cormode's "Sketch Techniques for Approximate Query Processing" survey
  and "Sketch of the Day" notes** — the clearest tour of CMS, Count Sketch, and
  where each fits.
- **Redis "Count-Min Sketch" (RedisBloom / Redis Stack) documentation** — a
  production `CMS.INITBYPROB` / `CMS.INCRBY` API you can reason about and demo,
  including the merge command.
- **Cormode & Hadjieleftheriou, "Finding Frequent Items in Data Streams" (2008)**
  — head-to-head of CMS, Space-Saving, and Misra–Gries; settles when to prefer
  counter-based top-k over sketches.
- **Stanford CS168, "The Modern Algorithmic Toolbox" — streaming/sketching
  lecture notes** — approachable intuition for hashing-based estimators and the
  overestimate argument.
- **Twitter/Cloudflare engineering talks on heavy-hitters and DDoS detection** —
  real deployments of sketches at line rate, and the operational reality of
  windowing and merging.
