---
title: "Relevance Scoring & Query DSL"
description: "BM25, query vs filter context, bool queries, and aggregations — making Elasticsearch return the right ten documents."
order: 3
status: stub
chapterType: concept
difficulty: intermediate
tags: [elasticsearch, bm25, relevance, query-dsl]
---

## What & Why

- Search quality is a ranking problem: matching is easy, ordering is the product.
- Query DSL fluency (bool/must/should/filter) is the practical skill; BM25 intuition is the interview differentiator.

## How It Works

- BM25 intuition: term frequency saturation, inverse document frequency, field-length normalization — what each term in the formula rewards.
- Query context (scores) vs filter context (cacheable yes/no); bool composition: must, should, must_not, filter, and minimum_should_match.
- Field boosting, multi_match strategies (best_fields/cross_fields), function_score/rank_feature for recency/popularity signals; `_explain` for score debugging.
- Aggregations alongside search: terms/date_histogram facets on doc values, and their memory profile.

## Variations & Alternatives

- Hybrid ranking: BM25 + kNN vectors with reciprocal rank fusion; learning-to-rank plugins.
- When to precompute (index-time boosts, popularity fields) vs score at query time.

## Where It Shows Up in Interviews

- "How do you rank results?" in any search design — product search, log search, typeahead each want different scoring.
- Filters vs queries as a performance question (filter cache reuse).

## Trade-offs & Failure Modes

- Relevance tuning whack-a-mole without an evaluation set (judged queries, offline metrics).
- function_score cost on large result sets; boosting wars between fields.
- Shard-local IDF skew on small indexes (dfs_query_then_fetch).

## Interview Follow-up Questions

- Why does a rare term outrank a common one, and where does BM25 cap repeated-term influence?
- When should a clause live in filter instead of must, and what does the cluster gain?
- How would you blend text relevance with recency for a news search?

## Resources

- Curated links: BM25 explainers (Elastic blog), "Relevant Search" book notes, query DSL reference, _explain API walkthroughs.
