---
title: "Inverted Indexes & Lucene Internals"
description: "Terms, postings lists, analyzers, immutable segments, and the refresh/flush/translog lifecycle — the Lucene machinery under every Elasticsearch query."
order: 1
status: complete
chapterType: concept
difficulty: intermediate
tags: [elasticsearch, lucene, inverted-index, segments, near-real-time]
companies: [Elastic, Uber, Netflix, Shopify, GitHub, Wikimedia]
---

## What & Why

Elasticsearch is not a database that happens to do search. It is a distributed
orchestration layer wrapped around **Apache Lucene**, a single-node Java search
library that has existed since 1999. Almost every behavior that surprises people
new to Elasticsearch — why a document you just wrote isn't instantly searchable,
why you can't update a field in place cheaply, why heavy deletes bloat disk — is
Lucene leaking through the abstraction. If you understand Lucene, Elasticsearch
stops being magic.

The reason a search engine exists at all is a data-structure mismatch. A B-tree
(the workhorse of Postgres and MySQL) answers *"give me the row where `id = 42`"*
or *"rows where `price BETWEEN 10 AND 20`"* in logarithmic time because it keeps
keys sorted. But the query *"documents that contain the words `wireless` and
`headphones`"* is hopeless for a B-tree: you would scan every row and run a
substring match, which is O(N × document length). The **inverted index** flips
the problem. Instead of mapping document → words (the "forward" direction), it
maps word → list of documents. Now "find documents containing `wireless`" is a
single dictionary lookup returning a precomputed list.

> **Interview tip:** When asked "why not just use `LIKE '%term%'` in Postgres?",
> the crisp answer is: a leading-wildcard `LIKE` cannot use a B-tree index, so it
> degrades to a full scan, and it has no notion of relevance ranking. An inverted
> index makes the lookup O(1)-ish per term and precomputes the term statistics
> (frequency, document frequency) that ranking needs.

This chapter is the foundation for the rest of the module. The
[cluster architecture](/courses/tech-deep-dives/elasticsearch/cluster-architecture/)
chapter distributes these Lucene indexes across nodes; the
[relevance & Query DSL](/courses/tech-deep-dives/elasticsearch/relevance-scoring-and-query-dsl/)
chapter ranks the postings you retrieve here. If you want the storage-engine
generalization beyond search, see
[indexes in depth](/courses/system-design-patterns/storage-engines/indexes-in-depth/).

## How It Works

### Anatomy of the inverted index

Suppose we index three tiny documents:

| doc | text |
|-----|------|
| 1 | "the quick brown fox" |
| 2 | "the lazy brown dog" |
| 3 | "quick brown foxes run" |

After analysis (lowercasing, tokenizing, and let's say stemming `foxes` → `fox`),
Lucene builds a **term dictionary** and, for each term, a **postings list**:

| term | postings (doc: positions) |
|------|---------------------------|
| brown | 1:[2], 2:[2], 3:[1] |
| dog | 2:[3] |
| fox | 1:[3], 3:[2] |
| lazy | 2:[1] |
| quick | 1:[1], 3:[0] |
| run | 3:[3] |
| the | 1:[0], 2:[0] |

A postings list stores, per matching document: the **document ID**, the **term
frequency** (how many times the term appears — needed for scoring), and
optionally **positions** and **offsets** (needed for phrase queries like
`"brown fox"` and for highlighting). Phrase matching is just "do these two terms
appear in adjacent positions in the same document?".

The term dictionary itself is not a plain hash map. Lucene stores it as a
**Finite State Transducer (FST)** held largely in memory — a compressed automaton
that shares prefixes *and* suffixes between terms. The FST gives you fast term
lookup, prefix scans (the basis of `prefix` and `wildcard` queries), and a tiny
memory footprint even for millions of unique terms.

```mermaid
flowchart LR
  Q["Query: 'brown fox'"] --> A[Analyze -> terms:<br/>brown, fox]
  A --> D[FST term dictionary<br/>in memory]
  D -->|brown| P1["postings: 1,2,3"]
  D -->|fox| P2["postings: 1,3"]
  P1 --> M[Intersect + positions check]
  P2 --> M
  M --> R["Matching docs: 1, 3"]
```

### Doc values: the columnar sibling

The inverted index is optimized for *"which documents contain term X?"*. It is
terrible at the opposite question: *"for document 42, what is its `price`?"* —
which is exactly what sorting, aggregations, and script fields need. So Lucene
maintains a second, **column-oriented** structure called **doc values**: for each
field, a densely packed array of `docID → value`, stored on disk and paged in via
the OS filesystem cache. Sorting by price, computing an `avg` aggregation, or
faceting all read doc values, not the inverted index.

> **Deep dive:** Before doc values existed (pre-1.0), Elasticsearch uninverted the
> index on the heap at query time into a structure called **fielddata**. That is
> the classic OOM footgun: a `terms` aggregation on a high-cardinality analyzed
> `text` field would load every term for every document into the JVM heap and melt
> the node. Modern ES defaults to disk-based doc values on `keyword`, numeric, and
> date fields, and *disables* fielddata on `text` fields unless you explicitly opt
> in. This is why you facet on a `keyword` sub-field, never on `text`.

### The analysis pipeline

Text does not go into the inverted index verbatim; it flows through an
**analyzer**, a three-stage pipeline:

1. **Character filters** — operate on the raw string (e.g. strip HTML tags, map
   `&` → `and`).
2. **Tokenizer** — splits the stream into tokens. The `standard` tokenizer breaks
   on word boundaries; `whitespace` splits only on spaces; `edge_ngram` emits
   prefixes for typeahead.
3. **Token filters** — transform the token stream: `lowercase`, `stop` (remove
   `the`, `a`), `stemmer` (`running` → `run`), `synonym` (`tv` → `television`),
   `asciifolding` (`café` → `cafe`).

The single most important rule: **index-time and query-time analysis must
agree**. If you index `iPhone` as `iphone` (lowercased) but your query analyzer
does *not* lowercase, the term `iPhone` in the query will never match the term
`iphone` in the index. Elasticsearch defaults to using the same analyzer at both
times for exactly this reason; you override the `search_analyzer` deliberately
(e.g. index with `edge_ngram` for prefixes but search with `standard` so the
query "iph" isn't itself expanded into n-grams).

```mermaid
flowchart LR
  Raw["'&lt;b&gt;Running Shoes&lt;/b&gt;'"] --> CF[char filter:<br/>strip HTML]
  CF --> TOK[tokenizer:<br/>standard]
  TOK --> TF["token filters:<br/>lowercase, stem"]
  TF --> Terms["terms: run, shoe"]
  Terms --> II[(Inverted index)]
```

### Segments: immutable, write-once files

Here is the mental model that unlocks everything. A Lucene index is not one file
you mutate — it is a set of **segments**. Each segment is a **fully independent,
immutable mini-index** (its own term dictionary, postings, doc values). Once
written, a segment is *never modified*. New documents accumulate in an in-memory
buffer and are periodically written out as a *brand new* segment. A search queries
*all* segments and merges the results.

Immutability is the design's core bargain, and it buys a lot:

- **No lock contention** on reads — readers never see a half-written segment.
- **OS filesystem cache friendliness** — an immutable file, once hot, stays cached
  and never gets invalidated by writes.
- **Cheap, consistent point-in-time views** — a search "pins" a set of segments.

What immutability makes *expensive*:

- **Updates** are delete + re-insert. You cannot patch one field of one document.
  ES fetches the old doc, applies your change, and indexes a whole new document.
- **Deletes** are tombstones. The document isn't removed from its segment; it's
  marked deleted in a `.liv` bitset and filtered out of results. The bytes only
  reclaim during a merge.

### Segment merging

Small segments pile up fast (one per refresh — see below). Lucene runs a
background **merge policy** (tiered by default) that combines several smaller
segments into one larger segment, physically dropping tombstoned documents in the
process. Merging is what keeps segment count bounded (fewer segments = faster
queries) and reclaims deleted space — but it is **I/O and CPU heavy**. A
heavy-update or heavy-delete workload triggers constant merges, a "merge storm"
that competes with indexing and search for disk bandwidth.

### The refresh / flush / commit lifecycle (near-real-time search)

This is the most interview-relevant sequence in the chapter. Walk through what
happens between `PUT /index/_doc/1` returning `200` and that document appearing in
search results:

```mermaid
sequenceDiagram
  participant C as Client
  participant B as In-memory buffer
  participant T as Translog (disk)
  participant S as Segment (filesystem cache)
  participant D as Disk (fsync'd)
  C->>B: index doc
  C->>T: append to translog (durability)
  Note over C: 200 OK returned here
  B->>S: refresh (default every 1s)<br/>new segment, now SEARCHABLE
  Note over S: doc is now visible to search
  T->>D: flush (periodic)<br/>fsync segments, clear translog
```

Three distinct operations, often conflated:

| operation | what it does | default trigger | makes doc… |
|-----------|--------------|-----------------|------------|
| **refresh** | writes the buffer to a new segment in the **filesystem cache** (not yet fsync'd) | every `1s` (if searched recently) | **searchable** |
| **flush** | fsyncs segments to disk and truncates the translog | ~every 30 min or 512 MB translog | **durable** |
| **commit** | Lucene's low-level fsync + write of the segments file | part of flush | crash-safe |

The gap between "indexed" and "searchable" is why Elasticsearch is **near-real-time
(NRT)**, not real-time: by default a document becomes visible up to ~1 second
after indexing, when the next refresh runs. Refresh is cheap-ish (no fsync) but
not free — each refresh creates a segment, so a 100 ms refresh interval on a
high-write index generates tiny segments and hammers the merge policy.

> **Pitfall:** During a bulk load, leave `refresh_interval` at its default or set
> it to `-1` and refresh manually at the end. Refreshing after every document (or
> using `?refresh=true` in a tight loop) can cut indexing throughput by an order
> of magnitude because of the segment/merge overhead.

### The translog: durability despite the refresh gap

Refresh does not fsync, so a crash between refresh and flush would lose the
searchable-but-not-durable documents. The **translog** (transaction log) closes
that hole. Every write is appended to a per-shard translog on disk *before* the
`200` returns (durable by default via `index.translog.durability: request`, an
fsync per request; `async` trades durability for throughput). On restart after a
crash, ES replays the translog to rebuild the in-memory state that hadn't been
flushed. Flush is what lets the translog be truncated — once segments are fsync'd,
their operations no longer need replaying.

## Variations & Alternatives

| Option | When it fits | Trade-off |
|--------|--------------|-----------|
| **OpenSearch** | You want the Apache-2.0 fork (post-2021 license split) | Same Lucene core; some feature/plugin divergence |
| **Postgres FTS** (`tsvector`/GIN) | You already run Postgres and search is secondary | No distributed sharding, weaker ranking, no analyzers ecosystem — the "do we even need ES?" baseline |
| **Typesense / Meilisearch** | Small catalog, typo-tolerant instant search, minimal ops | Not built for petabyte log analytics or complex aggregations |
| **Tantivy** | Embedding a Rust search library in an app | Library, not a cluster — you build the distribution yourself |
| **Vector search (HNSW kNN)** | Semantic / embedding retrieval | Complements, doesn't replace, the inverted index — modern ES stores both and does hybrid retrieval |

The industry trend is **hybrid retrieval**: an HNSW vector index for semantic
similarity living alongside the classic inverted index for lexical (keyword)
matching, fused at query time. Lucene added native kNN in 9.x, so a single
Elasticsearch index can serve both.

## Where It Shows Up in Interviews

- **"Design search for X"** ([distributed search](/courses/system-design/search-and-discovery/design-distributed-search/))
  — you're expected to explain tokenization, index-time analysis choices, and why
  updates are delete-and-reinsert.
- **The NRT question** — "I wrote a document and my read-after-write returned
  nothing. Why?" Answer: it isn't refreshed yet; the default 1 s refresh interval,
  or force a refresh (at a throughput cost), or use the `?refresh=wait_for` option.
- **Typeahead / autocomplete** ([design typeahead](/courses/system-design/search-and-discovery/design-typeahead-autocomplete/))
  — edge n-gram analyzers vs completion suggesters, an analysis-pipeline decision.
- **Log analytics scale** — why immutable segments and time-based indices make ES a
  natural fit for append-heavy, rarely-updated log data.

## Trade-offs & Failure Modes

- **Refresh interval vs indexing throughput.** Faster visibility (lower interval)
  means more, smaller segments and more merging. Slower interval means higher
  throughput but staler search.
- **Merge storms.** Heavy updates/deletes generate tombstones and force constant
  background merges that steal I/O from live traffic. Watch `merges.current` and
  segment count.
- **Mapping explosion.** Dynamic mapping auto-creates a field per new JSON key. A
  document with unbounded keys (e.g. user-supplied maps) can create tens of
  thousands of fields, bloating cluster state. Cap it with
  `index.mapping.total_fields.limit` and use `flattened` or `object` with
  `enabled: false` for arbitrary blobs.
- **Analyzer changes require reindex.** The inverted index is built at index time.
  Changing an analyzer (add a synonym, change stemming) does **not** retroactively
  re-analyze existing documents — you must reindex into a new index.
- **High-cardinality aggregations.** `terms` aggregations build **global ordinals**
  and can pressure the heap; on `text` fields with fielddata enabled they can OOM
  the node outright.

## Interview Follow-up Questions

**Q: Walk me through everything that happens between `PUT /doc` returning 200 and
that document appearing in search results.**
A: The doc is analyzed and added to the in-memory buffer, and the operation is
appended (and fsync'd) to the translog before the 200 returns — that gives
durability. It is **not** yet searchable. On the next refresh (default every 1 s),
the buffer is written to a new segment in the filesystem cache, and only then does
search see it. A later flush fsyncs segments to disk and truncates the translog.

**Q: Why are segments immutable, and what does that make cheap vs expensive?**
A: Immutability means readers never contend with writers, immutable files stay
warm in the OS cache, and point-in-time views are trivial. It makes appends and
reads cheap. It makes in-place updates impossible (they become delete+reinsert)
and deletes lazy (tombstones reclaimed only at merge time).

**Q: How would you make "iPhone" match "iphones" and "IPHONE 15 Pro"?**
A: Use an analyzer that lowercases (handles case) and stems or uses a
plural/possessive filter (handles the `s`), applied identically at index and query
time. For partial matches like "iph → iphone" you'd add an `edge_ngram` filter at
index time with a `standard` search analyzer.

**Q: What's the difference between the translog and a segment?**
A: The translog is a durability WAL — an append-only operations log replayed on
crash recovery, holding writes that are searchable-or-buffered but not yet
fsync'd into segments. Segments are the actual immutable inverted-index/doc-values
files that queries read. Flush moves data from "covered by translog" to "durable in
segments" and truncates the translog.

**Q: Why can't you facet (aggregate) on a `text` field by default?**
A: Aggregations read **doc values** (columnar `docID → value`). `text` fields are
analyzed and don't store doc values; aggregating on them requires **fielddata**,
which uninverts the index onto the heap and risks OOM. You add a `keyword`
sub-field and aggregate on that.

**Q: You changed the synonyms in an analyzer but old documents don't reflect it.
Why?**
A: Analysis happens at index time and is baked into the postings. Existing segments
were built with the old analyzer and are immutable. You must reindex (or use
query-time-only synonym expansion via a `search_analyzer`, which has its own
limitations) for the change to apply to already-indexed data.

**Q: What is a merge storm and how do you mitigate it?**
A: A flood of background segment merges triggered by many small segments and/or
heavy deletes, saturating disk I/O and hurting query latency. Mitigate by raising
`refresh_interval` during bulk loads, avoiding per-doc refreshes, sizing bulk
requests well, using time-based indices so old data stops changing, and
force-merging read-only indices down to a few segments.

## Resources

- **[Elasticsearch: The Definitive Guide — "Inside a Shard"](https://www.elastic.co/guide/en/elasticsearch/guide/current/inside-a-shard.html)** — the canonical walkthrough of segments, refresh, flush, translog, and merges. Version-dated but conceptually current.
- **["Elasticsearch from the Bottom Up" — Alex Brasetvik / Elastic blog](https://www.elastic.co/blog/found-elasticsearch-from-the-bottom-up)** — builds intuition from the inverted index outward to shards; the single best mental-model piece.
- **[Lucene `TieredMergePolicy` Javadoc](https://lucene.apache.org/core/9_0_0/core/org/apache/lucene/index/TieredMergePolicy.html)** — the actual merge algorithm ES uses, with the tuning knobs.
- **[Elastic docs — Near real-time search](https://www.elastic.co/guide/en/elasticsearch/reference/current/near-real-time.html)** — the official refresh/NRT explanation.
- **[Michael McCandless — "Visualizing Lucene's segment merges"](https://blog.mikemccandless.com/2011/02/visualizing-lucenes-segment-merges.html)** — a Lucene committer animates merge policies; makes merge storms viscerally clear.
- **[Elastic docs — Analysis (analyzers, tokenizers, token filters)](https://www.elastic.co/guide/en/elasticsearch/reference/current/analysis.html)** — reference for building the analysis pipeline, with `_analyze` examples.
- **[Andrew Gallant — "Finite State Transducers" (BurntSushi)](https://blog.burntsushi.net/transducers/)** — deep, approachable explanation of the FST data structure behind Lucene's term dictionary.
