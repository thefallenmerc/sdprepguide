---
title: "Relevance Scoring & Query DSL"
description: "TF-IDF to BM25, query vs filter context, bool composition, analyzers at index vs query time, aggregations, and function_score — making Elasticsearch return the right ten documents."
order: 3
status: complete
chapterType: concept
difficulty: intermediate
tags: [elasticsearch, bm25, relevance, query-dsl, aggregations, function-score]
companies: [Elastic, Algolia, Shopify, Airbnb, Etsy, LinkedIn]
---

## What & Why

Matching is easy; **ranking is the product.** For the query "wireless
headphones," a hundred documents may *match*, but the user only ever sees the top
ten — so search quality is almost entirely about **ordering**. This chapter is
about the two skills that ordering demands: fluency in the **Query DSL** (how you
express what to match and how to combine clauses), and intuition for **BM25** (how
Elasticsearch scores relevance). The DSL is the practical, everyday skill; BM25
intuition is what separates a senior answer from "I called `/_search` and it
worked."

The scoring machinery reads the [inverted index and doc values](/courses/tech-deep-dives/elasticsearch/inverted-indexes-and-lucene-internals/)
built at index time, and runs across the shards described in
[cluster architecture](/courses/tech-deep-dives/elasticsearch/cluster-architecture/).
Here we focus on the query layer that sits on top.

## How It Works

### From TF-IDF to BM25

Classic **TF-IDF** scores a document for a term with two intuitions:

- **Term frequency (TF):** a document mentioning "headphones" five times is more
  about headphones than one mentioning it once.
- **Inverse document frequency (IDF):** a term appearing in *few* documents (e.g.
  "Sennheiser") is more discriminating than a common one (e.g. "the"), so rare
  terms get more weight.

TF-IDF has two well-known flaws: TF grows **unboundedly** (a spam page repeating a
word 500 times dominates), and it doesn't account for **document length** (a long
document naturally repeats terms more). **BM25** (Best Matching 25, the default in
Elasticsearch since 5.0) fixes both. Its score for a term is:

```
score(term, doc) = IDF(term) ×  ( tf × (k1 + 1) )
                                 ---------------------------------------
                                 ( tf + k1 × (1 − b + b × |doc|/avgdl) )
```

You do not memorize this formula for an interview — you explain what each knob
does:

| Symbol | Meaning | Effect |
|--------|---------|--------|
| `tf` | term frequency in the document | more mentions → higher score |
| `IDF` | inverse document frequency | rarer term → higher weight |
| `k1` (default **1.2**) | TF **saturation** | caps the payoff of repeated terms — the 10th mention adds far less than the 2nd |
| `b` (default **0.75**) | length **normalization** strength | `b=1` fully penalizes long docs; `b=0` ignores length |
| `|doc|` / `avgdl` | this doc's length vs the average | longer-than-average docs get discounted |

The crucial behavioral difference from TF-IDF: BM25's TF **saturates**. The term
frequency contribution asymptotically approaches `k1 + 1`, so keyword stuffing
stops helping after a few repetitions. That's the single best thing to say about
BM25.

```mermaid
flowchart LR
  A["TF-IDF: score grows<br/>linearly with tf<br/>(stuffing wins)"] --> B
  B["BM25: score saturates<br/>via k1; long docs<br/>penalized via b"]
  B --> C["Rare terms (high IDF)<br/>+ concise docs rank higher"]
```

> **Interview tip:** "Why does a rare term outrank a common one?" → IDF. "Where
> does BM25 stop rewarding repetition?" → the `k1` saturation term; past a few
> occurrences the marginal gain flattens. Saying both, with the `k1`/`b` names,
> signals real depth.

### Query context vs filter context

Every clause in the DSL runs in one of two contexts, and knowing the difference is
a performance *and* correctness point:

| | Query context | Filter context |
|---|---------------|----------------|
| Question it answers | "How *well* does this match?" | "Does this match, yes/no?" |
| Produces | a relevance **`_score`** | no score (boolean) |
| Cacheable? | No (scores depend on stats) | **Yes** — the node caches the matching-doc bitset |
| Typical clauses | `match`, `multi_match`, `match_phrase` | `term`, `range`, `terms`, `exists` on `keyword`/numeric/date |
| Cost | higher (scoring) | lower (bitset intersection, reusable) |

A filter like `{"range": {"price": {"lte": 100}}}` yields a bitset of matching
documents that the node **caches and reuses** across requests — the next query
with the same filter skips the work entirely. It also skips scoring math. So the
rule is: **anything that's a yes/no constraint (category, in-stock, price range,
date window) belongs in filter context, not `must`.** You only pay for scoring on
the clauses that actually affect ranking.

### bool composition

`bool` is the workhorse compound query. Its four clause types:

| Clause | Semantics | Context |
|--------|-----------|---------|
| **must** | all must match; **contributes to score** | query |
| **should** | optional; matches **boost** score; `minimum_should_match` can require some | query |
| **must_not** | must not match; no score effect | filter |
| **filter** | must match; **no** score effect, cacheable | filter |

A canonical product-search query — full-text relevance on the text, hard
constraints as filters:

```json
{
  "query": {
    "bool": {
      "must":   [ { "multi_match": { "query": "wireless headphones",
                                     "fields": ["name^3", "brand^2", "description"] } } ],
      "filter": [ { "term":  { "category": "audio" } },
                  { "range": { "price": { "lte": 200 } } },
                  { "term":  { "in_stock": true } } ],
      "should": [ { "term": { "brand": "Sony" } } ],
      "minimum_should_match": 0
    }
  }
}
```

The `must` clause scores relevance; the three `filter` clauses narrow the set for
free and get cached; the `should` clause gently boosts Sony without excluding
anyone. `name^3` is a **field boost** — a match in `name` counts 3× a match in
`description`.

### Analyzers at index time vs query time

The query string is analyzed too, and — as the internals chapter stresses — the
index-time and query-time analyzers must be **compatible** or nothing matches. A
`match` query analyzes your input (lowercase, tokenize, stem) and looks up the
resulting terms. A `term` query does **not** analyze — it looks up the literal
string. This is the #1 beginner bug:

> **Pitfall:** `{"term": {"name": "Wireless Headphones"}}` on an analyzed `text`
> field returns nothing, because the index stored the tokens `wireless` and
> `headphones` (lowercased), never the literal string `"Wireless Headphones"`. Use
> `match` on `text` fields; reserve `term` for `keyword`, numeric, boolean, and
> date fields. This is exactly why mappings define a `keyword` sub-field for exact
> matching and faceting alongside the analyzed `text`.

You can also deliberately *differ* the two: index with an `edge_ngram` analyzer
(so "head" is stored as `h`, `he`, `hea`, `head` for typeahead) but set a
`search_analyzer: standard` so the query "head" isn't itself expanded into
n-grams. That's the standard [typeahead](/courses/system-design/search-and-discovery/design-typeahead-autocomplete/)
setup.

### Aggregations

Search and analytics share the same request. **Aggregations** compute facets and
metrics over the matching set, reading **doc values** (the columnar store), not the
inverted index:

```json
{
  "size": 0,
  "query": { "term": { "category": "audio" } },
  "aggs": {
    "by_brand":   { "terms": { "field": "brand", "size": 10 } },
    "avg_price":  { "avg":   { "field": "price" } },
    "price_hist": { "histogram": { "field": "price", "interval": 50 } }
  }
}
```

`terms` (bucket by value → the facet counts a storefront shows), `date_histogram`
(time buckets), `avg`/`percentiles` (metrics). Because aggregations read doc
values, you aggregate on `keyword`/numeric/date fields — **never** an analyzed
`text` field, which would require heap-hungry fielddata. `size: 0` says "I want the
aggregations, not the hits."

### Relevance-tuning levers

The senior toolkit, from cheapest to most powerful:

1. **Field boosts** (`name^3`) — weight matches by field importance.
2. **`multi_match` type** — `best_fields` (default; take the single best-scoring
   field — good for "find the one field that matches well"), `most_fields`
   (sum across analyzed variants of one field), `cross_fields` (treat multiple
   fields as one big field — good for names split across `first`/`last`).
3. **`function_score` / `rank_feature`** — blend text relevance with **signals**:
   recency, popularity, rating, distance. `function_score` multiplies/adds a
   function of a field into the score (e.g. a `gauss` decay on `published_date` for
   news, or `field_value_factor` on `sales_count`). `rank_feature` is the newer,
   cheaper, purpose-built field type for such static boosts.
4. **`_explain`** — the debugger. `GET /index/_explain/<id>` (or `"explain": true`)
   returns the full BM25 breakdown for a document, showing exactly which clause and
   which term contributed what. This is how you diagnose "why is this bad result
   ranked #1?"

A recency-blended news query:

```json
{
  "query": {
    "function_score": {
      "query": { "match": { "headline": "election results" } },
      "functions": [
        { "gauss": { "published_at": { "origin": "now", "scale": "2d", "decay": 0.5 } } },
        { "field_value_factor": { "field": "views", "modifier": "log1p", "factor": 0.1 } }
      ],
      "score_mode": "sum",
      "boost_mode": "multiply"
    }
  }
}
```

## Variations & Alternatives

| Approach | When | Trade-off |
|----------|------|-----------|
| **Hybrid BM25 + kNN vectors** | semantic + lexical retrieval (modern default) | fuse with **RRF** (reciprocal rank fusion) or a linear combo; more infra |
| **Learning-to-Rank (LTR) plugin** | you have click/judgment data and scale to justify a model | training pipeline, feature logging, model ops |
| **Index-time boosts / popularity fields** | signal is expensive to compute per query | staleness — must reindex to update |
| **Query-time `function_score`** | signal changes often (recency) | paid on every query, every candidate |
| **`constant_score`** | you want filtering with a fixed score (pure boolean) | no relevance ordering |

The precompute-vs-query-time decision is the recurring judgment call: bake stable
signals (a product's base popularity) into a `rank_feature` field at index time;
compute volatile ones (recency, personalization, per-user distance) at query time.

## Where It Shows Up in Interviews

- **"How do you rank results?"** in any search design —
  [product search](/courses/tech-deep-dives/elasticsearch/elasticsearch-on-macos-build-a-search-api/),
  [distributed search](/courses/system-design/search-and-discovery/design-distributed-search/),
  log search, and typeahead each want *different* scoring.
- **Filters vs queries as a performance question** — filter-cache reuse and
  skipping scoring is a concrete latency win to name.
- **Blending relevance with a business signal** — recency for news, popularity for
  e-commerce, proximity for local; `function_score`/`rank_feature` is the answer.
- **Personalization / recommendations** — where ranking meets
  [recommendation systems](/courses/system-design/search-and-discovery/design-a-recommendation-system/)
  and [trending topics](/courses/system-design/social-and-feeds/design-trending-topics/),
  which layer collaborative signals on top of lexical retrieval.

## Trade-offs & Failure Modes

- **Tuning whack-a-mole.** Changing a boost to fix one query silently breaks
  others. Without an **evaluation set** (judged queries + offline metrics like
  NDCG/MRR, via the Rank Evaluation API), you're flying blind. Always measure.
- **`function_score` cost.** Scoring functions run on every candidate; heavy
  script scoring on large result sets is a latency risk. Prefer `rank_feature`
  or filter down before scoring.
- **Boosting wars.** Ever-escalating field boosts (`name^10`, then `brand^20`…)
  chase symptoms; step back to relevance evaluation instead.
- **Shard-local IDF skew.** On small indices, per-shard document-frequency stats
  diverge and rankings look wrong; use `dfs_query_then_fetch` (see cluster
  chapter).
- **High-cardinality `terms` aggregations.** Building global ordinals over millions
  of distinct values pressures heap; bound with `size`, use `composite`
  aggregations for pagination, or sampler aggregations.

## Interview Follow-up Questions

**Q: Why does a rare term outrank a common one, and where does BM25 cap
repeated-term influence?**
A: Rarity is IDF — a term in few documents is more discriminating, so it carries
more weight. Repetition is capped by the `k1` saturation term: the TF contribution
approaches an asymptote (`k1 + 1`), so after a few occurrences extra mentions add
almost nothing. That's BM25's defense against keyword stuffing.

**Q: When should a clause live in `filter` instead of `must`, and what does the
cluster gain?**
A: Whenever it's a yes/no constraint that shouldn't affect ranking — category,
in-stock, price range, date window. The cluster skips scoring math for that clause
and **caches the matching-document bitset**, so repeated queries with the same
filter reuse it and run much faster.

**Q: How would you blend text relevance with recency for a news search?**
A: Wrap the `match` in a `function_score` with a `gauss` decay on `published_at`
(`origin: now`, a `scale` like 2d) and `boost_mode: multiply` so fresh, relevant
articles rank highest without letting an old-but-perfect match disappear. Optionally
add a `log1p` `field_value_factor` on view count for popularity.

**Q: A `term` query on a `name` field returns nothing but `match` works. Why?**
A: `name` is an analyzed `text` field, so the index stores lowercased tokens, not
the literal string. `term` looks up the exact bytes and misses; `match` analyzes
the query the same way the field was analyzed, so its tokens line up. Use `term`
only on `keyword`/numeric/date fields.

**Q: `best_fields` vs `cross_fields` in `multi_match` — when each?**
A: `best_fields` scores by the single best-matching field — right when a good match
lives in *one* field (a product title). `cross_fields` treats several fields as one
combined field with shared term stats — right when the query terms are spread
*across* fields, like a person's name split into `first_name`/`last_name`.

**Q: How do you debug "this irrelevant document is ranked #1"?**
A: Run `_explain` (or `"explain": true`) on that document and the query. It returns
the per-clause, per-term BM25 breakdown, so you can see whether a stray field boost,
a missing filter, or shard-local IDF skew is inflating its score, then fix that
specific cause.

**Q: How do you avoid relevance tuning becoming guesswork?**
A: Build a judged evaluation set — representative queries with rated relevant
documents — and measure with the Rank Evaluation API (precision@k, NDCG, MRR).
Every boost or analyzer change is validated against the metric before shipping,
turning whack-a-mole into a regression-tested change.

**Q: Why aggregate on a `keyword` sub-field, not the `text` field?**
A: Aggregations read columnar **doc values**, which analyzed `text` fields don't
store; aggregating on `text` requires **fielddata**, which uninverts the index onto
the heap and can OOM the node. The `keyword` sub-field stores doc values and holds
the exact, un-analyzed value each facet bucket needs.

## Resources

- **["Practical BM25" (3-part series) — Elastic blog](https://www.elastic.co/blog/practical-bm25-part-1-how-shards-affect-relevance-scoring-in-elasticsearch)** — the definitive plain-English BM25 walkthrough, including `k1`/`b` tuning and shard-level IDF effects.
- **[Elastic docs — Query and filter context](https://www.elastic.co/guide/en/elasticsearch/reference/current/query-filter-context.html)** — the authoritative explanation of why filter context is cacheable and score-free.
- **[Elastic docs — `bool` query](https://www.elastic.co/guide/en/elasticsearch/reference/current/query-dsl-bool-query.html)** and **[`function_score`](https://www.elastic.co/guide/en/elasticsearch/reference/current/query-dsl-function-score-query.html)** — reference for clause composition and signal blending.
- **[*Relevant Search* — Turnbull & Berryman (Manning)](https://www.manning.com/books/relevant-search)** — the canonical book on relevance engineering with Elasticsearch/Solr; evaluation-driven tuning.
- **[Elastic docs — Aggregations](https://www.elastic.co/guide/en/elasticsearch/reference/current/search-aggregations.html)** — bucket/metric aggregations and their doc-values memory model.
- **[Elastic docs — Rank Evaluation API](https://www.elastic.co/guide/en/elasticsearch/reference/current/search-rank-eval.html)** — measuring relevance with judged queries (precision@k, NDCG) so tuning isn't guesswork.
- **["Improving search relevance with hybrid retrieval + RRF" — Elastic blog](https://www.elastic.co/search-labs/blog/hybrid-search-elasticsearch)** — combining BM25 with kNN vectors via reciprocal rank fusion, the modern relevance frontier.
