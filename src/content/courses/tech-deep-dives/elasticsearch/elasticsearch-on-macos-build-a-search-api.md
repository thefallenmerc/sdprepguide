---
title: "Elasticsearch on macOS: Build a Search API"
description: "Run Elasticsearch in a container on Apple Silicon, index a product catalog with custom analyzers, and ship a small search API with facets and typo tolerance."
order: 4
status: stub
chapterType: hands-on
difficulty: intermediate
tags: [elasticsearch, macos, lab, search-api]
---

## What & Why

- Building one real search endpoint — mappings, analyzers, ranking, facets — cements every concept chapter in this module.
- The result is a demo you can screen-share in interviews: "here's the search service I built and why each mapping choice exists."

## How It Works

- Lab architecture: ES single node → bulk-indexed product catalog → thin HTTP API (any language) exposing search + filters + suggestions.
- Where each concept lands: custom analyzer for names, keyword subfields for facets, bool query with filter context, fuzziness for typos.

## Mac Setup (Apple Silicon / Homebrew)

- `brew install colima docker` then `colima start --memory 4` (or Docker Desktop); run the official `docker.elastic.co/elasticsearch/elasticsearch` arm64 image single-node with security disabled for local work.
- Heap and memory-lock flags that matter on a laptop; verify with `curl localhost:9200`.
- Optional: Kibana container for Dev Tools console, or just curl/httpie.

## Step-by-Step Lab

- Define explicit mappings: text-with-keyword multi-fields, custom analyzer (lowercase + edge n-grams for typeahead), scaled_float price.
- Bulk-index ~10K products with the `_bulk` API; verify analysis with the `_analyze` endpoint.
- Build the search endpoint: multi_match over name/brand/description, filters for category/price, terms aggregation for facet counts.
- Add fuzziness for typo tolerance and a completion/edge-ngram suggester; compare the two approaches.
- Tune ranking with field boosts and a function_score popularity signal; verify with `_explain` on a bad result.

## Variations & Alternatives

- Swap ES for OpenSearch (same lab, different image) or add a kNN vector field for semantic search.
- Index the same catalog into Postgres full-text and compare capability/latency.

## Where It Shows Up in Interviews

- The "design product search" question end-to-end, with concrete mapping and ranking decisions you've actually made.

## Trade-offs & Failure Modes

- Edge n-grams inflating index size vs query-time fuzziness cost.
- Dynamic mapping surprises when skipping explicit mappings; single-node yellow health as expected state.

## Interview Follow-up Questions

- Why keyword subfields for facets instead of aggregating on the text field?
- How would this design change at 100M products and 5K QPS?

## Resources

- Curated links: ES Docker install docs (Apple Silicon notes), bulk API reference, analyzer guides, search-relevance tuning posts.
