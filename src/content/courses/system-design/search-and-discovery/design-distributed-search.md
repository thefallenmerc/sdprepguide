---
title: "Design Distributed Search"
description: "Full-text search over billions of documents: inverted indexes, document vs term partitioning, scatter-gather ranking, and index refresh."
order: 3
status: complete
chapterType: problem
difficulty: advanced
tags: [inverted-index, sharding, ranking, elasticsearch, tail-latency]
companies: [Google, Amazon, Atlassian, Uber, Airbnb]
---

## Problem Statement

Design a full-text search service over a corpus of billions of documents — product listings, support docs, tickets, or log lines — that returns relevance-ranked results in under 200 ms. This is the "design Elasticsearch/Google search backend" question, and it separates candidates who have memorized "use an inverted index" from those who can reason about what happens when that index no longer fits on one machine.

The single-machine answer is well understood (Lucene). The interview is really about three distributed decisions: **how you cut the index up** (document vs term partitioning), **how a query touches every piece and comes back fast** (scatter-gather with top-k merge), and **how writes become searchable** without rewriting a massive immutable structure (segments, refresh, merge). Ranking quality is the fourth axis: retrieval with BM25 is cheap; the modern answer layers an expensive re-ranker on a small top-K only.

If the interviewer instead asks about *prefix* search on the query box, that is a different, precompute-heavy problem — see [Design Typeahead Autocomplete](/courses/system-design/search-and-discovery/design-typeahead-autocomplete/). Twitter-style real-time search over a firehose of tiny documents is covered in the search section of [Design Twitter](/courses/system-design/social-and-feeds/design-twitter/).

## Functional Requirements

- **Index documents**: create, update, and delete JSON documents with typed fields (text, keyword, numeric, date). A bulk API for high-throughput ingestion.
- **Query**: keyword queries with boolean operators, field filters (`status:open`, price ranges), and phrase queries (`"exact phrase"`).
- **Ranked results with pagination**: top-N by relevance score, cursor-based paging.
- **Named extensions** (mention, don't build first): faceting/aggregations, highlighting, "did you mean" spell correction, multi-language analysis.

Out of scope: crawling and content extraction (assume documents arrive via API), and personalization of ranking (that belongs in [Design a Recommendation System](/courses/system-design/search-and-discovery/design-a-recommendation-system/)).

## Non-Functional Requirements

- **Latency**: p50 < 50 ms, p99 < 200 ms for queries at ~5,000 QPS.
- **Freshness**: a newly indexed document is searchable within ~1–5 seconds (near-real-time, not transactional).
- **Availability**: survive node loss with no query downtime; brief indexing pauses are acceptable.
- **Durability**: an acknowledged write is never lost (WAL + replication).
- **Relevance quality** is an explicit requirement, measured offline (NDCG on judged queries) and online (click-through, abandonment) — say this out loud; most candidates forget that "works" for search means "ranks well", not "returns 200".

## Capacity Estimation

Work the arithmetic forward from the corpus:

**Index size.** 2 B documents × 5 KB average text ≈ **10 TB raw corpus**. A Lucene-style inverted index (postings + positions + stored fields + doc values) typically lands at 30–50% of raw text after compression: call it **4 TB of index**.

**Shard count.** Operational experience (Elasticsearch guidance) caps healthy shards at ~30–50 GB so recovery and merges stay manageable. 4 TB ÷ 40 GB ≈ **100 primary shards**. Round to 128 for headroom and even routing.

**Query fan-out and node throughput.** With document partitioning, *every* query hits all 128 shards. 5,000 QPS × 128 = **640,000 shard-searches/sec**. If one shard copy on modern hardware serves ~500 searches/sec, we need 640,000 ÷ 500 = **1,280 shard-copies** ≈ 10 copies of each shard (1 primary + 9 replicas). This is the key insight: **replicas are for query throughput first, durability second.**

**Nodes.** At ~2 shard-copies per node (each 40 GB, index hot in page cache, so ~128 GB RAM/node), 1,280 copies ÷ 2 ≈ **640 data nodes** — large but believable for a Google-scale corpus; a product-catalog problem (50 M docs) collapses to ~10 nodes with the same math.

**Ingest.** 2 B docs refreshed every 30 days ≈ 770 writes/sec average, with 10× bursts during backfills — the indexing pipeline, not the query path, absorbs this.

> **Interview tip:** Derive replica count from QPS × fan-out ÷ per-shard throughput on the whiteboard. It shows you understand that in a document-partitioned system, adding data nodes without adding replicas does nothing for query throughput.

## API Design

```http
POST   /collections/{name}/docs            # single doc, returns _id + version
PUT    /collections/{name}/docs/{id}       # upsert
DELETE /collections/{name}/docs/{id}
POST   /collections/{name}/bulk            # NDJSON batch: index/update/delete ops

GET    /collections/{name}/search
       ?q=wireless+headphones
       &filter=category:audio,price:[50,200]
       &sort=_score
       &size=20&cursor=opaque-token
```

Design notes worth saying:

- **Bulk is the real indexing API.** Per-doc calls can't sustain backfills; the bulk endpoint amortizes analysis and WAL syncs.
- **Cursor over offset.** Deep paging with `from=10000` forces every shard to compute and ship top-(10000+20), and the coordinator to merge 128 × 10,020 entries. Cap offset paging at ~100 and expose `search_after`-style cursors (last sort key as the token), which keep per-shard work at `size`.
- Writes return a `version` (per-doc sequence number) so concurrent updates can be resolved with optimistic concurrency.

## Data Model

The core structure is the **inverted index**: for each term, a **posting list** of documents containing it.

```text
term "kafka" → [ (doc 17, tf=3, positions[4,19,88]),
                 (doc 942, tf=1, positions[7]), ... ]
```

Per collection, per shard:

| Structure | Contents | Used for |
|---|---|---|
| Term dictionary | sorted terms → posting-list offsets (FST-compressed) | term lookup |
| Posting lists | doc IDs (delta + variable-byte encoded), term freqs | boolean retrieval, scoring |
| Position lists | token offsets per (term, doc) | phrase/proximity queries |
| Stored fields / doc store | original document source | rendering results |
| Doc values | columnar per-field values | filters, sorting, facets |

Indexes are built per **field** ("title", "body"), so field boosts and filters are cheap.

**Segments — the Lucene model.** A shard is not one index but a set of **immutable segment files**, LSM-style. Writes go to an in-memory buffer + write-ahead log; a *refresh* flushes the buffer into a new small searchable segment; background *merges* rewrite many small segments into fewer large ones. Deletes never touch segments — they set a bit in a live-docs bitmap, and the document physically disappears only when a merge rewrites its segment. This is the same immutable-file + compaction idea as [B-Trees vs LSM-Trees](/courses/system-design-patterns/storage-engines/b-trees-vs-lsm-trees/), applied to search.

## High-Level Design

Two planes: an **indexing pipeline** (write path) and a **scatter-gather query path** (read path). Documents are routed to a shard by `hash(doc_id) % num_shards`; each shard is replicated.

```mermaid
flowchart LR
  subgraph Write path
    W[Writers / Bulk API] --> IQ[Ingest queue - Kafka]
    IQ --> IX[Indexing workers: analyze, tokenize]
    IX -->|"hash(doc_id)"| S1
    IX --> S2
    IX --> S3
  end
  subgraph Cluster
    S1[Shard 1 primary + replicas]
    S2[Shard 2 primary + replicas]
    S3[Shard N primary + replicas]
  end
  C[Client] --> QC[Query coordinator]
  QC --> S1 & S2 & S3
  QC --> RC[(Query result cache)]
```

The write path runs through a durable queue (Kafka) so bursts and reindexing backfills never destabilize serving — the same decoupling argument as any ingestion pipeline (see [Kafka architecture internals](/courses/tech-deep-dives/kafka/kafka-architecture-internals/)).

**Query path — scatter, gather, then fetch.** The coordinator runs two phases so that full documents cross the network only for the final page:

```mermaid
sequenceDiagram
  participant C as Client
  participant QC as Coordinator
  participant Sh as Each of N shards
  C->>QC: search q="kafka streams", size=10
  QC->>Sh: Phase 1 (scatter): query, k=10
  Note over Sh: BM25 over posting lists,<br/>local top-10 (id, score) only
  Sh-->>QC: 10 (docID, score) pairs each
  Note over QC: merge N×10 in a heap → global top-10
  QC->>Sh: Phase 2 (fetch): get docs by ID (winning shards only)
  Sh-->>QC: stored fields
  QC-->>C: ranked, rendered results
```

**Ranking** is layered, cheapest first:

1. **Retrieval scoring — BM25** (TF-IDF's modern successor: term-frequency saturation + document-length normalization) scores every matching doc per shard. Fast because it reads only posting lists.
2. **Learned re-ranking** on the merged **top-K (~100–1000) only**: a gradient-boosted tree or small neural model over features (BM25 score, field matches, freshness, popularity, click history). The expensive model runs on 1,000 docs, never 2 billion — the same funnel logic as recommendation systems.

**Near-real-time refresh.** Each shard refreshes its in-memory buffer into a searchable segment every ~1 s. Freshness SLA met without ever mutating existing files; durability comes from the WAL, not from refresh.

## Deep Dives & Bottlenecks

### Document vs term partitioning — why doc-partitioning won

| | Document partitioning | Term partitioning |
|---|---|---|
| What a shard holds | full index for a subset of docs | full posting lists for a subset of terms |
| Query fan-out | every shard, always | only shards owning the query's terms (1–3) |
| Per-shard query work | small (local corpus only) | huge — entire global posting list for a term |
| Multi-term AND/phrase | local to each shard | posting lists live on *different* nodes → ship lists across network |
| Hot spots | rare (hash-routed docs) | severe — "iphone" shard melts |
| Indexing a doc | touches 1 shard | touches one shard per unique term (hundreds) |
| Used by | Google, Elasticsearch, Solr, Vespa — everyone | early web search experiments; niche |

Term partitioning looks attractive (tiny fan-out!) but fails on three grounds: intersecting posting lists for `kafka AND streams` requires shipping a multi-GB list between nodes; one popular term becomes an unfixable hot shard; and every document write becomes a scatter to hundreds of term shards. Document partitioning makes both writes (1 shard) and query semantics (fully local scoring and intersection) clean, and pays with uniform fan-out — a cost you can engineer around, unlike hot terms. Related pattern chapter: [Sharding strategies](/courses/system-design-patterns/partitioning-and-replication/sharding-strategies/).

### Tail latency: the slowest shard defines your p99

With 128-way fan-out, the coordinator waits for the *maximum* of 128 latencies. If each shard is slow (>200 ms) only 0.1% of the time, P(all fast) = 0.999¹²⁸ ≈ 0.88 — **12% of queries blow the budget** from per-shard noise alone. Mitigations, in the order to present them:

1. **Hedged requests**: send the query to one replica; if no reply by the p95 latency, send to a second replica and take the first answer. Dean & Barroso's "The Tail at Scale" reports taming p99 with ~2–5% extra load.
2. **Shard-count discipline**: fan-out cost is why you don't over-shard. 128 shards of 30 GB beats 1,000 shards of 4 GB.
3. **Deadline propagation + partial results**: pass the remaining budget downstream; at deadline, return results from the shards that answered, flagged `partial: true`. See [Timeouts and deadline propagation](/courses/system-design-patterns/resilience-and-reliability/timeouts-and-deadline-propagation/).

> **Deep dive:** Hedging is safe here precisely because queries are idempotent reads. The same trick on the write path would double-index documents — sequence numbers on the primary make replica-side deduplication possible, which is how real engines keep retried writes idempotent.

### Hot shards and skew

Hash routing keeps document counts even, but *load* can still skew: a multi-tenant cluster where one tenant owns 10× the corpus, or time-series indexes where today's index takes all writes and most queries. Fixes: per-tenant dedicated indexes with separate shard counts (isolation, not fairness algorithms), extra replicas for hot shards only (adaptive replication), and time-based indexes with rollover so heat is by design confined to the newest index. Background: [Rebalancing and hot partitions](/courses/system-design-patterns/partitioning-and-replication/rebalancing-and-hot-partitions/).

### Phrase and positional queries

`"new york"` must match the terms *adjacently*, so retrieval intersects posting lists **and** checks `position(york) = position(new) + 1` from position lists. Costs: positions roughly double index size, and phrase queries over common terms are CPU-heavy. Standard trick when phrase latency matters: index common word-pairs as single terms (**shingles/bigrams**) — "new_york" gets its own posting list, converting a positional intersection into a cheap term lookup at ~20–30% extra index size.

### Query result cache

Search queries are Zipfian — a small head of queries repeats constantly. Cache normalized `(query, filters, page)` → result IDs at the coordinator, TTL 30–60 s or invalidated per refresh cycle. Even a 30% hit rate removes 30% of *all* shard-search load (each hit saves 128 shard calls). Per-shard filter caches (bitsets for hot filters like `status:open`) stack underneath. Beware personalization: cache pre-personalization retrieval results, not final re-ranked pages. See [Caching strategies](/courses/system-design-patterns/caching-and-cdn/caching-strategies/).

> **Pitfall:** Deletes in immutable segments. A deleted doc stops *appearing* at the next refresh (live-docs bitmap) but still *occupies* index space and, subtly, still inflates term statistics used by BM25 until a merge purges it — so relevance can drift on heavily-updated indexes until merges catch up.

## Trade-offs

| Decision | Choose | Cost you accept |
|---|---|---|
| Partitioning | document over term | every query fans out to all shards |
| Shard count | fewer, larger (~40 GB) | slower per-shard recovery, less indexing parallelism |
| Replicas | scale with QPS (10× here) | 10× storage; write amplification on index |
| Refresh interval | ~1 s NRT | constant small-segment churn → merge I/O tax; not read-your-writes |
| Ranking | two-phase (BM25 → ML re-rank top-K) | a great doc ranked #5,000 by BM25 never reaches the re-ranker |
| Deep paging | cursors, cap offsets | no random "jump to page 400" |
| Consistency | eventual (seconds-stale reads) | users may not see their own just-indexed doc — offer explicit `refresh=true` writes for the rare flows that need it |

## Interview Follow-up Questions

1. **"Why does adding shards eventually make queries slower, not faster?"** — Every query pays fixed per-shard overhead (network, queueing, merge entry) times the shard count, and p99 is the max over more samples, so tail-latency probability compounds. Past the point where shards are small enough to score quickly, fan-out overhead and tail math dominate; that's why per-shard size floors (~10 GB) matter as much as ceilings.

2. **"A delete happens — when does it stop appearing in results?"** — At the next refresh (~1 s): the doc is marked in a live-docs bitmap that filters results. It's physically removed — and stops skewing term statistics — only when a background merge rewrites its segment, possibly hours later.

3. **"How do you keep one tenant's 10× corpus from degrading everyone's latency?"** — Don't co-shard tenants: give large tenants dedicated indexes with their own shard/replica counts, enforce per-tenant query quotas and deadline budgets at the coordinator, and optionally pin big tenants to dedicated node pools (bulkhead isolation) so their merges and GC pauses can't touch neighbors.

4. **"Your p99 is 400 ms but p50 is 30 ms. Debug it."** — Classic fan-out tail: check per-shard latency histograms for one slow shard (hot shard, merging, GC), verify hedged requests are enabled, look for deep-paging or heavy-aggregation queries hogging shard threads, and check merge throttling — a big merge stealing disk I/O on one node is the most common single culprit.

5. **"How would you rebuild the index with a new analyzer with zero downtime?"** — Blue/green reindex: build `products_v2` by replaying the corpus from the source of truth (or the ingest log) while dual-writing live updates to both indexes, validate relevance offline against judged queries, then atomically flip an alias from v1 to v2. Aliases exist precisely so clients never bind to physical index names.

6. **"Why BM25 over raw TF-IDF, and why not run the neural ranker on everything?"** — BM25 adds term-frequency saturation (the 50th "kafka" adds nothing) and document-length normalization, which raw TF-IDF lacks. The neural ranker costs ~1 ms/doc-scale compute; over 2 B docs that's compute-impossible per query — so retrieval prunes to top-K first, accepting recall risk at the retrieval stage.

7. **"How do phrase queries work if posting lists only have doc IDs?"** — They don't — you also need position lists (token offsets per term per doc). Intersect the terms' postings, then verify adjacent positions. If phrase queries dominate, index shingles (bigrams as terms) to skip the positional check.

8. **"Where does a write get acknowledged, and what can be lost?"** — The primary shard appends to its WAL and replicates to in-sync replicas before acking; a refresh is *not* required for durability. Loss window: only if primary and all in-sync replicas die before segment flush — bounded by replication factor, the same quorum reasoning as [quorum reads and writes](/courses/system-design-patterns/partitioning-and-replication/quorum-reads-and-writes/).

## Resources

- [The Tail at Scale — Dean & Barroso (CACM)](https://research.google/pubs/the-tail-at-scale/) — the canonical paper behind hedged requests and why fan-out p99 is a probability problem.
- [Elasticsearch from the Bottom Up — Alex Brasetvik](https://www.elastic.co/blog/found-elasticsearch-from-the-bottom-up) — the clearest walkthrough of term dictionaries, posting lists, and segments as they exist in Lucene.
- [Elasticsearch: Near Real-Time Search (definitive guide)](https://www.elastic.co/guide/en/elasticsearch/guide/current/near-real-time.html) — short and precise on the refresh/segment/merge mechanics you should narrate in the interview.
- [The Anatomy of a Large-Scale Hypertextual Web Search Engine — Brin & Page](http://infolab.stanford.edu/~backrub/google.html) — historical grounding: barrels, hit lists, and the original doc-partitioned architecture.
- [Web Search for a Planet: The Google Cluster Architecture](https://research.google/pubs/web-search-for-a-planet-the-google-cluster-architecture/) — why replicated commodity shards with scatter-gather beat big-iron; the paper that justifies "replicas for throughput."
- [Practical BM25 — Elastic blog series](https://www.elastic.co/blog/practical-bm25-part-2-the-bm25-algorithm-and-its-variables) — the k1/b parameters and saturation curves, at exactly the depth an interviewer probes.
- [Sharding and index-sizing guidance — Elastic](https://www.elastic.co/guide/en/elasticsearch/reference/current/size-your-shards.html) — the operational source for the 10–50 GB shard heuristic used in the capacity math.

Continue with the hands-on companion: [Inverted indexes and Lucene internals](/courses/tech-deep-dives/elasticsearch/inverted-indexes-and-lucene-internals/) and [Elasticsearch cluster architecture](/courses/tech-deep-dives/elasticsearch/cluster-architecture/).
