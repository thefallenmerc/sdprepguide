---
title: "Design Typeahead Autocomplete"
description: "Google-style search suggestions: precomputed top-k tries, prefix sharding, offline aggregation pipelines, and sub-100ms p99 budgets."
order: 1
status: complete
chapterType: problem
difficulty: intermediate
tags: [trie, caching, top-k, low-latency]
companies: [Google, Amazon, LinkedIn]
---

## Problem Statement

Design the suggestion service behind a search box: as the user types each character, return the top 5–10 most relevant query completions for the current prefix. This is the "design Google search suggestions" question, and it is deceptively hard because the latency budget is brutal — suggestions must land *between keystrokes* — while the candidate corpus is billions of historical queries that changes daily (and, for trending topics, hourly).

The interview is really testing whether you recognize this as a **precompute-heavy, read-optimized** problem. Candidates who try to run a ranked database query per keystroke fail the latency budget; the winning shape is an offline pipeline that bakes answers into a serving structure, plus a thin, extremely fast read path.

## Functional Requirements

- Given a prefix, return the top `k` (5–10) suggestions, ranked by popularity/relevance.
- Suggestions reflect historical query frequency, refreshed at least daily.
- Prefix matching only (no fuzzy/mid-string match in v1 — call this out explicitly as a scoping decision).
- Filter offensive, illegal, and policy-violating suggestions.
- Stretch (discuss in deep dives): personalization, multi-language support, trending queries surfacing within minutes.

## Non-Functional Requirements

- **Latency: p99 < 100 ms end-to-end**, ideally < 50 ms server-side. Users type a character every ~200 ms; a suggestion that arrives after the next keystroke is wasted work.
- **Availability over consistency.** Slightly stale suggestions are fine; an empty dropdown is a degraded-but-acceptable fallback. Target 99.99% — but note the graceful failure mode: search still works without suggestions.
- **Freshness:** daily rebuild for the main corpus; minutes-level for trending (hybrid path).
- **Scale:** read-dominated to an extreme degree — writes (log ingestion) are fully asynchronous and never block reads.

> **Interview tip:** State the eventual-consistency concession early: "Suggestions can lag reality by a day; that single relaxation is what makes the whole precompute architecture legal." Interviewers reward candidates who name the NFR that unlocks the design.

## Capacity Estimation

Work the numbers out loud; never assert results.

**Query QPS.** Assume 5B searches/day (Google-scale):

- 5B / 86,400 s ≈ **~58K searches/sec average**; peak ×2 ≈ **~116K/sec**.
- Each search generates multiple typeahead calls. An average query is ~20 characters; with client-side debouncing and prefix caching, assume ~4 backend calls per search (not 20).
- Typeahead QPS = 58K × 4 ≈ **~230K/sec average, ~460K/sec peak**. This alone rules out per-request database scans.

**Corpus size.** Of 5B daily searches, assume 20% are new/unique strings = 1B/day, but after deduplication against history only ~2% are genuinely never-seen ≈ 100M new strings/day. Keeping a rolling corpus of the top queries, cap the servable set at ~1B distinct queries.

**Trie storage.** Naive estimate: 1B queries × 20 chars × 2 bytes ≈ 40 TB — but a trie *shares prefixes*, which typically compresses natural-language query sets 5–10×. Add precomputed top-k: storing 10 suggestion IDs (8 bytes each) + scores at answer-bearing nodes roughly doubles node cost. Realistic estimate: **~4–8 TB** for the full structure. That does not fit one machine's RAM (typical box: 128–256 GB usable), so with 8 TB / 200 GB ≈ **~40 shards minimum**, plus replicas for read throughput.

**Per-shard load.** 460K peak QPS over 40 shards ≈ 11.5K QPS/shard *if traffic were uniform — it is not* (see hot prefixes below); provision 3–5 read replicas per shard.

**Log volume for the pipeline.** 5B queries × ~100 bytes/log line ≈ **500 GB/day** of raw logs — trivially handled by a batch aggregation job, which is exactly why the offline pipeline is cheap relative to the read path.

## API Design

One endpoint, called on (debounced) keystrokes:

```
GET /v1/suggest?q=<prefix>&limit=10&lang=en&region=IN
→ 200 OK
{
  "prefix": "how to",
  "suggestions": [
    {"text": "how to tie a tie", "score": 98432},
    {"text": "how to train your dragon", "score": 91201}
  ],
  "version": "2026-08-15T00:00"
}
```

Design notes worth saying out loud:

- **GET, not POST** — makes responses cacheable by CDN/edge caches keyed on the full URL.
- `Cache-Control: max-age=3600` on popular prefixes; short prefixes ("a", "th") are so hot they should be served almost entirely from edge cache.
- The client sends requests only after a **debounce window (~50–150 ms)** and cancels in-flight requests when a new keystroke arrives — include a client-generated sequence number so stale responses never overwrite fresher ones.
- No auth needed for generic suggestions; personalized suggestions (deep dive) require a session token and kill CDN cacheability for that user.

## Data Model

Two worlds with different models:

**Serving side — trie with precomputed top-k.** Each node stores its children plus the *materialized* top-k completions for the prefix it represents:

```
TrieNode {
  children: map<char, NodeRef>
  topK: [(suggestionId, score); 10]   // precomputed at build time
  isTerminal: bool
}
SuggestionStore: suggestionId → { text, score, language, flags }
```

Storing full strings at every node would explode memory; store IDs into a shared suggestion table. In practice teams serialize the trie into a compact read-only snapshot (think RocksDB SST files or a custom mmap-able format) so a shard can load it in seconds.

**Pipeline side — aggregation tables:**

```
query_counts_daily(query_hash, query_text, date, count)
query_scores(query_text, decayed_score, last_seen)   -- exponential time decay
blocklist(pattern, reason, added_at)
```

Score is not raw count: apply **time decay** (e.g., score = Σ count × 0.9^days_ago) so last decade's memes don't dominate forever.

## High-Level Design

The architecture splits cleanly into a **read path** (latency-critical, serves from memory) and a **build path** (throughput-oriented, fully offline).

```mermaid
flowchart LR
  subgraph Read path
    C[Client\ndebounce + cache] --> CDN[Edge cache]
    CDN --> LB[Load balancer] --> AG[Suggest API]
    AG --> R[(Redis: hot-prefix cache)]
    AG --> TS1[Trie shard a-f]
    AG --> TS2[Trie shard g-p]
    AG --> TS3[Trie shard q-z]
  end
  subgraph Build path
    L[Search logs] --> K[Kafka] --> AGG[Batch aggregator\ndaily MapReduce/Spark]
    AGG --> F[Filter + decay + blocklist]
    F --> TB[Trie builder] --> SNAP[(Snapshot store S3)]
    SNAP -->|atomic swap| TS1 & TS2 & TS3
  end
```

**Read path.** The API layer hashes/routes the prefix to the owning trie shard; the shard walks at most `len(prefix)` pointers and returns the node's precomputed top-k — an **O(prefix length) lookup with zero ranking work at read time**. A Redis layer in front absorbs the very hottest prefixes (1–3 characters cover a huge fraction of traffic).

**Build path,** end to end:

```mermaid
flowchart TD
  A[Raw query logs\n~500 GB/day] --> B[Hourly partial counts]
  B --> C[Daily aggregation:\nsum counts, apply time decay]
  C --> D[Apply blocklist &\nquality filters]
  D --> E[Per-shard trie build:\ncompute top-k per node bottom-up]
  E --> F[Write immutable snapshot\n+ version manifest]
  F --> G[Servers load new snapshot\ninto standby memory]
  G --> H[Atomic pointer swap\nold snapshot GC'd]
```

The top-k-per-node computation is a single bottom-up pass: a node's top-k is the merge of its children's top-k lists plus its own terminal entry — O(nodes × k log k) total, embarrassingly parallel across shards.

**Sharding: range vs hash on prefix.** This is the mandatory discussion:

| | Range sharding (a–f, g–p, …) | Hash sharding (hash of first 2–3 chars) |
|---|---|---|
| Trie locality | Whole subtree on one shard — a single lookup hits one shard | Prefixes of the same query may map to different shards |
| Load balance | Terrible if naive: "s" and "t" dwarf "x", "z" | Statistically even |
| Fix for imbalance | Weighted ranges built from observed traffic histograms | Not needed |
| Operational | Ranges must be recomputed as language drifts | Stable |

The pragmatic answer: **weighted range sharding**, where shard boundaries are chosen from the traffic histogram (so one shard might own just `s`–`sp`), recomputed during each rebuild. You keep the one-shard-per-lookup property and fix the imbalance with data rather than architecture.

**Snapshot swap, not in-place mutation.** Servers load the new trie beside the old one and flip a pointer. This gives atomic, versioned, instantly-rollbackable deploys of *data*, and it means the serving structure needs no locks at all — it is immutable.

> **Pitfall:** Updating a live trie in place to chase freshness. Concurrent mutation of a pointer-heavy structure under 400K QPS means locking, torn reads, and memory fragmentation. Immutable snapshot + swap is strictly simpler; get freshness from the hybrid trending path instead.

## Deep Dives & Bottlenecks

**Client-side optimizations (cheapest wins first).** Debounce keystrokes (~100 ms). Cache responses locally keyed by prefix. Critically, **reuse longer-prefix results**: if the server returned 10 suggestions for `"des"` and the user types `"desi"`, the client can filter the cached 10 locally and often skip the network call entirely — server responses can include a flag ("complete result set below this prefix") to make this safe. Also prefetch: when serving `"de"`, the server can piggyback results for likely next characters.

**Hot prefixes and the caching layer.** Prefix popularity is Zipfian: one- and two-character prefixes receive a massively disproportionate share of requests, and a trending event ("worldcup fi…") can make one prefix hotter than an entire shard's normal load. Defenses: edge/CDN caching on GETs, the Redis hot-prefix tier, replicating hot shards more aggressively, and per-prefix request coalescing so a thundering herd on a cold cache entry produces one backend lookup, not thousands.

**Trending / real-time hybrid.** The daily pipeline can't surface "earthquake in X" within minutes. Run a parallel lightweight path: stream recent queries through Kafka into a sliding-window counter (e.g., count-min sketch over the last 15–60 minutes), maintain a *small* in-memory trending trie (thousands of entries, rebuilt every few minutes), and have the API **merge two lists at read time**: `merge(topK_main, topK_trending, boost_recent)`. Merging 10+10 entries costs microseconds; you get minutes-level freshness without ever mutating the main structure.

> **Deep dive:** Offensive-content filtering is a build-time *and* serve-time problem. The pipeline drops blocklisted/classifier-flagged queries before trie build, but the trending path is the dangerous one — coordinated typing campaigns can push abusive suggestions into the fast lane within minutes. Trending candidates therefore need stricter gates: a synchronous blocklist check, rate-limited per-source counting (so one botnet IP block can't inflate a phrase), and a human-review queue for anything crossing a velocity threshold. Google has had public incidents in exactly this gap.

**Personalization.** Full per-user tries are absurd (RAM × users). The standard pattern is **layered re-ranking**: generic top-k from the shared trie (fetch top 20 instead of 10), plus a small per-user store of recent/frequent queries (hundreds of entries in a KV store or even on-device), merged and re-ranked at the edge. Personalized responses must skip the CDN cache — say this trade-off out loud.

**Multi-language.** Separate tries per language (routing on the `lang` param) — CJK languages change the math entirely: "prefix" means codepoints, the alphabet is huge (favoring hash-map children over arrays), and input methods (pinyin) mean you may need a romanization trie mapping to native-script suggestions.

**Failure modes.** A shard dying should degrade to empty suggestions for its range, never block the search box (aggressive timeouts ~30 ms, fail open). A corrupted snapshot is caught by build-time validation (count sanity checks vs. previous snapshot) before the swap; if it slips through, rollback = swap the pointer back.

## Trade-offs

| Decision | Chosen | Alternative | Why |
|---|---|---|---|
| Ranking work | Precompute top-k at build | Compute on read (scan subtree, rank) | Read becomes O(prefix) pointer walk; on-read ranking of a subtree with millions of descendants can never hit 50 ms at 400K QPS. Cost: build time + ~2× memory + staleness |
| Freshness | Daily snapshot + trending overlay | Real-time trie mutation | Immutability buys lock-free reads and instant rollback; hybrid covers the freshness gap for the tiny set of queries where it matters |
| Sharding | Weighted range on prefix | Hash | Preserves single-shard lookups; imbalance fixed with traffic-derived boundaries |
| Serving store | In-memory trie snapshot | Elasticsearch prefix queries / DB `LIKE 'x%'` | ES works to mid-scale but adds 10–30 ms and cluster complexity; `LIKE` on a B-tree can't do ranked top-k without scanning |
| Suggestion payload | IDs into shared table | Full strings per node | 10× memory saving on strings repeated across every prefix node |

The precompute-vs-compute-on-read row is the headline: **you are trading write-path complexity and freshness for a read path that cannot be beaten on latency.** That is the correct trade whenever reads outnumber meaningful writes by four-plus orders of magnitude — a sentence worth saying verbatim in the interview.

## Interview Follow-up Questions

1. **"Why not just query Elasticsearch with a prefix query?"** — Fine at startup scale; at 400K QPS with p99 < 50 ms, ES adds JVM GC pauses, network hops, and per-query ranking cost. The trie snapshot is a purpose-built index doing strictly less work per request. Mention ES `completion suggester` (an in-memory FST) as the honest middle ground.

2. **"The trie doesn't fit in one machine. Walk me through a lookup for 'design pat'."** — Router maps `d` → shard 2 via the weighted range table, forwards the request; shard 2 walks 10 nodes, reads the precomputed top-k IDs, resolves texts from its local suggestion table, returns. One network hop, O(10) memory reads.

3. **"How do new trending queries appear within minutes?"** — They don't touch the main trie. A streaming counter over the last hour feeds a tiny trending trie rebuilt every 1–5 minutes; the API merges its results with the main top-k at read time with a recency boost.

4. **"What happens during the snapshot swap?"** — Nothing visible: the new trie loads into memory alongside the old (needs ~2× headroom or a rolling per-replica swap), then an atomic pointer flip. In-flight requests finish on the old snapshot; rollback is the same flip reversed.

5. **"How do you stop offensive suggestions?"** — Build-time: blocklist + ML classifier filters before trie construction. Trending path: synchronous blocklist, per-source rate-limited counting to blunt manipulation, human review above velocity thresholds. Serve-time: a final regex/blocklist check as a cheap last line.

6. **"How would you A/B test a new ranking function?"** — Build two snapshot variants (or two score columns), route by user bucket at the API layer, and compare suggestion CTR / keystrokes-saved-per-search. Immutable snapshots make running two versions side by side trivial.

7. **"User typed 'desi' but your 'des' cache at the client has 10 results — can you skip the request?"** — Only if the server flagged the result set as *exhaustive* for that subtree; otherwise a locally-filtered list can miss completions that were ranked below top-10 at `des` but are top-10 at `desi`. Good candidates catch this correctness subtlety.

8. **"Estimate memory if you dropped precomputed top-k."** — You'd roughly halve node size (save ~4 TB), but every read must walk the descendant subtree and rank — for prefix `a` that's tens of millions of terminals. You've traded a hardware cost for an unbounded latency cost; wrong direction.

## Resources

- [Prefixy: How we built a prefix search engine](https://prefixy.github.io/) — the best end-to-end typeahead write-up on the internet; covers Redis sorted-set alternatives to tries with real benchmarks.
- [ByteByteGo / Alex Xu — Design a Search Autocomplete System](https://bytebytego.com/courses/system-design-interview/design-a-search-autocomplete-system) — the canonical interview framing; good on the daily-aggregation pipeline.
- [System Design of Typeahead Suggestion (Grokking-style chapter, DesignGurus)](https://www.designgurus.io/course-play/grokking-the-system-design-interview/doc/design-typeahead-suggestion) — solid on capacity math and trie sharding variants.
- [Elasticsearch Completion Suggester docs](https://www.elastic.co/guide/en/elasticsearch/reference/current/search-suggesters.html) — read this to argue the "why not ES" question honestly; it's an in-memory FST, i.e., they reinvented the trie snapshot.
- [Redis Sorted Sets documentation](https://redis.io/docs/latest/develop/data-types/sorted-sets/) — the ZRANGEBYLEX-based alternative design for mid-scale typeahead; know when it beats a custom trie service.
- [Count-Min Sketch explained (paper site)](https://florian.github.io/count-min-sketch/) — the streaming counter behind the trending path; be able to sketch its error bounds.
- [How we built Algolia (Algolia engineering blog)](https://www.algolia.com/blog/engineering/inside-the-algolia-engine-part-1-indexing-vs-search/) — a production search-as-you-type engine's take on index-time vs query-time work; directly supports the precompute argument.
