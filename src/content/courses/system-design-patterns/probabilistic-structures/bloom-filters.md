---
title: "Bloom Filters (Counting, Cuckoo)"
description: "Set membership in bits: false-positive math, optimal sizing, counting and cuckoo variants, and real LSM/CDN/crawler deployments."
order: 1
status: complete
chapterType: pattern
difficulty: intermediate
tags: [bloom-filter, cuckoo-filter, probabilistic, membership, lsm-tree]
companies: [Google, Meta, Cassandra, Akamai, Cloudflare]
---

## What & Why

A Bloom filter is a compact, probabilistic data structure that answers one
question — *"is this element in the set?"* — with a deliberately lopsided
guarantee: it can say **"definitely not present"** or **"probably present,"**
and it is *never* wrong about the first. There are **no false negatives**; there
are tunable **false positives**. That asymmetry is the whole point. It lets you
spend a handful of bits per key — often under 10 — instead of storing the keys
themselves, and use the filter as a cheap guard in front of an expensive lookup.

The economics are what make it ubiquitous. A `HashSet<String>` of one billion
64-byte URLs needs ~64 GB plus pointer and bucket overhead. A Bloom filter that
answers the same membership question at a 1% false-positive rate needs about
**1.2 GB** — roughly 9.6 bits per element regardless of how long each element
is. You trade exactness for a ~50x memory win, and in most read paths that trade
is free money because the rare false positive only costs you one wasted lookup.

The canonical uses all share a shape: *a negative answer lets you skip real
work.* An LSM-tree engine (RocksDB, Cassandra, LevelDB) keeps a Bloom filter per
SSTable so a point read can skip files that definitely lack the key instead of
paying a disk seek. A CDN uses a filter to implement **one-hit-wonder** cache
admission — only cache an object the *second* time it is requested, so
single-request junk never pollutes SSD. A web crawler keeps a "URL seen" filter
so it does not re-enqueue billions of already-visited links. Chrome's Safe
Browsing historically shipped a local filter of malicious URLs so the browser
could clear the 99.9% of safe navigations locally and only phone home on a hit.

> **Interview tip:** Lead with the guarantee, not the mechanism. Saying "no
> false negatives, tunable false positives, ~10 bits per key" in the first
> sentence signals you know *when* to reach for it, which is what the
> interviewer is actually probing.

## How It Works

A Bloom filter is two things: a bit array of `m` bits (all zero initially) and
`k` independent hash functions, each mapping an element to a position in
`[0, m)`.

- **Insert(x):** compute `h1(x) … hk(x)`, set all `k` bits to 1.
- **Query(x):** compute the same `k` positions; if *any* is 0, return
  "definitely not present"; if *all* are 1, return "probably present."

A query returns a false positive only when every one of its `k` bits was
coincidentally set by *other* elements. It can never return a false negative,
because inserting `x` unconditionally sets `x`'s bits and they are never cleared.

```mermaid
flowchart TB
  subgraph Insert["Insert(&quot;cat&quot;)"]
    C[cat] --> H1[h1 = 1] --> B
    C --> H2[h2 = 5] --> B
    C --> H3[h3 = 8] --> B
  end
  B["Bit array: 0 1 0 0 0 1 0 0 1 0 ..."]
  subgraph Query["Query(&quot;dog&quot;)"]
    D[dog] --> Q1[h1 = 5 → 1]
    D --> Q2[h2 = 8 → 1]
    D --> Q3[h3 = 3 → 0]
  end
  Q3 --> R["Any bit 0 ⇒ DEFINITELY NOT PRESENT"]
```

### The false-positive formula, made intuitive

After inserting `n` elements with `k` hashes into `m` bits, the probability that
one specific bit is *still zero* is the probability that all `kn` bit-sets
missed it:

$$P(\text{bit} = 0) = \left(1 - \frac{1}{m}\right)^{kn} \approx e^{-kn/m}$$

A false positive needs all `k` of a query's bits to be 1, so the false-positive
probability is:

$$\varepsilon \approx \left(1 - e^{-kn/m}\right)^{k}$$

The intuition worth internalizing: the term `kn/m` is the **fill ratio** — total
bit-sets over array size. If you let the array get too full (fill ratio high),
almost every bit is 1 and false positives explode. Adding hash functions cuts
error by requiring more coincidences per false positive, but each hash sets more
bits and fills the array faster — so there is an optimum, not "more is better."

### Optimal k and m — the sizing math

Minimizing `ε` over `k` gives the classic results. For a target false-positive
rate `ε` and `n` expected elements:

$$m = -\frac{n \ln \varepsilon}{(\ln 2)^2} \qquad k = \frac{m}{n}\ln 2 \approx 0.693 \cdot \frac{m}{n}$$

At the optimum, exactly **half the bits are set** — a fill ratio of 0.5 is the
sweet spot, and it is a great sanity check to quote.

**Worked example — 1M items at 1% FPR:**

$$m = -\frac{10^6 \cdot \ln(0.01)}{(\ln 2)^2} = -\frac{10^6 \cdot (-4.605)}{0.4805} \approx 9.585 \times 10^6 \text{ bits}$$

That is **~9.585 bits per element** (≈ 1.2 MB total). The number of hashes:

$$k = 0.693 \times 9.585 \approx 6.6 \rightarrow 7 \text{ hash functions}$$

A useful rule of thumb falls out: **~9.6 bits per element per 1% target**, and
each additional order of magnitude of precision (0.1%, 0.01%) costs about another
4.8 bits per element (`ln(10)/(ln 2)² ≈ 4.8`). So 0.1% ≈ 14.4 bits/key, 0.01% ≈
19.2 bits/key. This linear-in-log relationship is the single most quotable fact
about Bloom filters.

> **Deep dive:** You do not need `k` genuinely independent hash functions.
> Kirsch–Mitzenmacher double hashing derives all `k` from two base hashes:
> `g_i(x) = h1(x) + i·h2(x) mod m`. This is what real implementations (RocksDB,
> Guava) do — one or two calls to a fast hash like MurmurHash or xxHash, then
> arithmetic.

### Why deletion is impossible

Clearing `x`'s bits would clear bits shared with other elements, creating false
negatives — the one thing the structure promises never to do. A vanilla Bloom
filter is therefore **insert-only**. Removing that limitation is what the
variants below exist for.

## Variations & Alternatives

**Counting Bloom filters** replace each bit with a small counter (typically 4
bits). Insert increments the `k` counters; delete decrements them; query checks
all are non-zero. Deletion works, at roughly **4x the space**. The 4-bit width
is a calculated gamble — counter overflow (a counter exceeding 15) is vanishingly
rare at fill ratio 0.5, and on overflow you simply saturate the counter and
accept a tiny leak in the delete guarantee.

**Scalable / partitioned Bloom filters** solve the "I don't know `n` in advance"
problem. A scalable filter is a chain of filters with geometrically tightening
error rates; when the active filter saturates, you add a new, larger one and
query all of them. This preserves an overall target `ε` without needing to know
final capacity — useful for an unbounded crawler frontier.

**Cuckoo filters** are the modern challenger. Instead of a bit array, they store
short **fingerprints** (e.g. 8–12 bits) of each element in a cuckoo hash table
with two candidate buckets per item. They support deletion natively, offer
better cache locality (a lookup touches at most two buckets, not `k` scattered
bits), and beat Bloom filters on space when the target false-positive rate is
below ~3%.

| Property | Bloom | Counting Bloom | Cuckoo |
|---|---|---|---|
| Delete | ✗ | ✓ | ✓ |
| Space at low ε (<1%) | good | ~4x Bloom | **best** |
| Lookup memory access | `k` random bits | `k` random counters | ≤ 2 buckets |
| False negatives | never | never* | never* |
| Insert can fail | never | on overflow | when table full |
| Counts occurrences | no | yes | no |

\* Counting/cuckoo can produce false negatives only if you delete an item that
was never inserted (decrementing a shared counter, or evicting the wrong
fingerprint) — so only delete keys you know you added.

> **Pitfall:** Cuckoo filters have a hard capacity wall. As the table approaches
> ~95% load, inserts start failing (the cuckoo eviction cycle can't find a home).
> Bloom filters never *fail* an insert — they just degrade `ε` gracefully. If
> your workload has unpredictable bursts of insertions, that graceful
> degradation can be worth more than deletion support.

**When not to use any filter:** if `n` is small (thousands), an exact `HashSet`
is simpler, faster, and the memory difference is noise. Probabilistic structures
earn their keep at scale.

## Where It Shows Up in Interviews

- **"Design a web crawler"** — the URL-seen / dedup set is the textbook Bloom
  filter application; see [Design a Web Crawler](/courses/system-design/foundational-problems/design-a-web-crawler/).
- **"Design a distributed key-value store"** — per-SSTable filters on the LSM
  read path are a near-guaranteed follow-up; see
  [Design a Distributed Key-Value Store](/courses/system-design/foundational-problems/design-a-distributed-key-value-store/)
  and [B-Trees vs LSM-Trees](/courses/system-design-patterns/storage-engines/b-trees-vs-lsm-trees/).
- **"Is this username / email already taken across 1B users?"** — a filter
  fronts the database so most "available" checks never hit disk.
- **"Has this user already seen this post / ad?"** — dedup feeds and impression
  counting, often paired with [HyperLogLog](/courses/system-design-patterns/probabilistic-structures/hyperloglog/)
  for the count side.
- **One-hit-wonder CDN admission** — cache on second request to protect SSD from
  single-access objects.

## Trade-offs & Failure Modes

- **False positives cost a wasted lookup.** In a read path this is benign — you
  fall through to the real store and pay one extra hit. In a *security* decision
  it can be dangerous: a filter of "banned tokens" that false-positives will
  reject a legitimate token. Never let a Bloom filter be the *authority* on an
  allow/deny call; use it only to short-circuit the common negative case.
- **Saturation as `n` grows past design capacity.** The math assumes you sized
  for `n`. Overshoot it and `ε` climbs quickly — a filter built for 1M items and
  fed 4M might sit at 30%+ false positives, silently defeating its purpose.
  Monitor the actual fill ratio in production.
- **No resize without rebuild.** You cannot grow `m` in place; the hash
  positions are relative to the current array size. Growing means allocating a
  new filter and re-inserting every key, which requires re-reading the source of
  truth. Scalable filters exist precisely to dodge this.
- **Cannot enumerate members.** A Bloom filter can tell you `x` is probably in
  the set, but it cannot list what is in the set — the elements are not stored,
  only their bit signatures. If you ever need "what's in here?", it is the wrong
  structure.
- **False-positive rate drifts with load.** Because `ε` is a function of the live
  fill ratio, it is not a static SLA — it is a curve you ride up as you insert.

## Interview Follow-up Questions

**Q: Size a filter for 1M items at 1% false-positive rate, live.**
A: `m ≈ n·9.6 ≈ 9.6M bits ≈ 1.2 MB`, `k ≈ 0.693·(m/n) ≈ 7` hashes. Rule of
thumb: ~9.6 bits/key per 1% target, +4.8 bits/key per extra 10x precision.

**Q: How do you support deletion?**
A: Counting Bloom filter (4-bit counters, ~4x space) or a cuckoo filter
(fingerprints, better space below 1% ε and good locality). Both only safely
delete keys you actually inserted.

**Q: How do you distribute a filter across a cluster?**
A: Two options. Partition by the same shard key as your data so each node owns
its slice's filter (query is local after routing). Or, for a *global* filter,
Bloom filters of equal `m` and `k` are **bitwise-OR mergeable** — union is just
`OR` across arrays — so nodes can build local filters and merge them, exactly
like the mergeability you get with HyperLogLog.

**Q: How does false-positive rate affect p99 latency?**
A: Each false positive triggers a fallback lookup. If the fallback is a disk
seek, a 1% FPR adds ~1% of full-lookup latency to the *negative* path — usually
invisible in the mean but it can nudge p99 if the fallback is slow and the
negative path was supposed to be free. Tightening `ε` costs memory; it is a
direct latency-vs-RAM knob.

**Q: Cuckoo vs counting Bloom — how do you choose?**
A: Cuckoo when you need deletion *and* a low false-positive rate (<3%) or care
about cache locality (bounded 2-bucket lookups). Counting Bloom when insert must
never fail and you can spare the 4x space, or when you also want approximate
per-key counts. If you never delete, plain Bloom beats both on simplicity.

**Q: The filter says "present" but the DB says "absent." What happened?**
A: A false positive — expected and harmless. It means the `k` bits were set by
other keys. You paid one wasted lookup. This is *not* a bug; it is the contract.
The dangerous inverse — "absent" from the filter but present in the DB — cannot
happen, and if you ever observe it, you have a real bug (bit corruption, wrong
`m`/`k`, or a race where a concurrent insert wasn't visible).

**Q: How do you handle a filter for an unknown or unbounded `n`?**
A: Scalable Bloom filter — a chain of filters with geometrically shrinking `ε_i`
so the aggregate stays under target; add a new filter when the current saturates
and query all. Alternatively, size generously and rebuild periodically from the
source of truth.

## Resources

- **Burton Bloom's original 1970 paper, "Space/Time Trade-offs in Hash Coding
  with Allowable Errors"** — short and readable; skim it to see the idea was
  born fully formed.
- **"Cuckoo Filter: Practically Better Than Bloom" (Fan, Andersen, Kaminsky,
  Mitzenmacher, 2014)** — the definitive comparison; the evaluation section is
  the best space/locality argument you'll find.
- **RocksDB wiki, "Bloom Filter" page** — how a production LSM engine actually
  configures per-SSTable filters (full vs block-based, bits-per-key tuning).
- **Cassandra documentation on Bloom filters** — practical
  `bloom_filter_fp_chance` tuning and the memory-vs-read-amplification trade-off
  in a shipping database.
- **Akamai / "one-hit wonders" cache-admission writeups** — why filtering
  single-access objects protects SSD endurance and hit rate at CDN scale.
- **Kirsch & Mitzenmacher, "Less Hashing, Same Performance" (2006)** — the
  double-hashing result that lets real filters use two base hashes instead of
  `k`; explains what your library is doing under the hood.
- **Any interactive Bloom filter calculator (e.g. Thomas Hurst's
  hur.st/bloomfilter)** — plug in `n` and `ε`, watch `m` and `k` move; the
  fastest way to build intuition for the sizing curve.
