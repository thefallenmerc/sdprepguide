---
title: "Elasticsearch on macOS: Build a Search API"
description: "Run Elasticsearch in a container on Apple Silicon, define a mapping with a custom analyzer, bulk-load a product catalog, and run match/bool/filter queries plus a faceting aggregation — with the JSON output shown."
order: 4
status: complete
chapterType: hands-on
difficulty: intermediate
tags: [elasticsearch, macos, docker, colima, lab, search-api]
companies: [Elastic, Shopify, Etsy, Instacart, Wayfair]
---

## What & Why

Reading about [inverted indexes](/courses/tech-deep-dives/elasticsearch/inverted-indexes-and-lucene-internals/),
[cluster architecture](/courses/tech-deep-dives/elasticsearch/cluster-architecture/),
and [relevance scoring](/courses/tech-deep-dives/elasticsearch/relevance-scoring-and-query-dsl/)
builds intuition; building **one real search endpoint** cements it. In this lab you
run Elasticsearch in a container on your Apple Silicon Mac, define an index with an
explicit mapping and a custom analyzer, bulk-load a small product catalog, and run
the exact queries a storefront search box needs — full-text match, filtered bool
queries, typo tolerance, and a faceting aggregation — inspecting the JSON at each
step.

The payoff is an artifact you can screen-share in an interview: *"here's the search
service I built, and here's why each mapping choice exists."* Every decision in the
lab maps to a concept: a custom analyzer for product names, a `keyword` sub-field
for facets, `filter` context for hard constraints, `fuzziness` for typos, and a
`terms` aggregation for the facet sidebar.

## How It Works

The lab architecture is a single-node Elasticsearch, a bulk-indexed product
catalog, and `curl` standing in for a thin HTTP API (any language would wrap the
same REST calls):

```mermaid
flowchart LR
  Cli["curl / your API"] -->|REST :9200| ES[(Elasticsearch<br/>single node<br/>arm64 container)]
  subgraph ES
    M["products index<br/>mapping + custom analyzer"]
    M --> Seg["Lucene segments"]
  end
  Cli -->|_bulk| M
  Cli -->|_search match/bool/filter| Seg
  Cli -->|_search aggs| Seg
```

Where each concept lands:

| Concept | Lab realization |
|---------|-----------------|
| Custom analyzer | lowercase + `asciifolding` on `name` for accent/case-insensitive matching |
| Multi-field | `name` (analyzed `text`) + `name.raw` (`keyword`) for exact/facet |
| Filter context | `category` / `price` constraints in `bool.filter` (cacheable) |
| Typo tolerance | `fuzziness: AUTO` on the match query |
| Faceting | `terms` aggregation on `brand` (`keyword`) |

## Mac Setup (Apple Silicon / Homebrew)

You need a container runtime. **Colima** (lightweight, CLI-only) is the least
fussy on Apple Silicon; Docker Desktop works identically if you already have it.

```bash
# 1. Install Colima + the Docker CLI (skip if you run Docker Desktop)
brew install colima docker

# 2. Start a VM with enough memory — ES wants headroom for the JVM heap + OS cache
colima start --arch aarch64 --cpu 2 --memory 4

# 3. Confirm the runtime is up
docker info | grep -i "server version"
```

The official Elasticsearch image is **multi-arch**, so `docker` automatically pulls
the native `linux/arm64` variant on Apple Silicon — no emulation, no `--platform`
flag needed. Run a single node with security disabled (local dev only) and a small,
explicit heap:

```bash
docker run -d --name es01 \
  -p 9200:9200 \
  -e "discovery.type=single-node" \
  -e "xpack.security.enabled=false" \
  -e "ES_JAVA_OPTS=-Xms1g -Xmx1g" \
  docker.elastic.co/elasticsearch/elasticsearch:8.13.4
```

Notes that matter on a laptop:

- **`ES_JAVA_OPTS=-Xms1g -Xmx1g`** pins the JVM heap to 1 GB (set min = max so the
  heap never resizes). Keep heap ≤ 50% of the VM's RAM — the other half is the OS
  filesystem cache that Lucene segments live in.
- **`xpack.security.enabled=false`** drops TLS and auth so you can `curl
  http://localhost:9200` directly. **Never** do this outside local dev.
- **`discovery.type=single-node`** skips master election bootstrapping for one node.
- **Memory lock** (`bootstrap.memory_lock=true`) is ideal in production to prevent
  heap swapping but needs `ulimit` tuning; skip it for this lab.

> **Pitfall:** If the container exits immediately, the usual cause is the host's
> `vm.max_map_count` being too low. Colima's VM defaults are fine for a single
> node; on Docker Desktop it's handled automatically. Check logs with
> `docker logs es01` — you're looking for `max virtual memory areas
> vm.max_map_count [65530] is too low`.

Verify the node is healthy (give it ~20–30 s to boot):

```bash
curl -s localhost:9200 | python3 -m json.tool
```

```json
{
  "name": "es01",
  "cluster_name": "docker-cluster",
  "version": {
    "number": "8.13.4",
    "build_flavor": "default",
    "lucene_version": "9.10.0"
  },
  "tagline": "You Know, for Search"
}
```

Optional: run Kibana for a Dev Tools console, but everything below is plain `curl`
so you can skip it.

## Step-by-Step Lab

### Step 1 — Create the index with a mapping and custom analyzer

Define an analyzer that lowercases and folds accents, then a mapping that gives
`name` a searchable analyzed form *and* a `keyword` sub-field for exact match /
sorting. `price` uses `scaled_float` (integer cents under the hood — exact money,
compact storage).

```bash
curl -s -X PUT localhost:9200/products \
  -H 'Content-Type: application/json' -d '{
  "settings": {
    "number_of_shards": 1,
    "number_of_replicas": 0,
    "analysis": {
      "analyzer": {
        "product_name": {
          "type": "custom",
          "tokenizer": "standard",
          "filter": ["lowercase", "asciifolding"]
        }
      }
    }
  },
  "mappings": {
    "properties": {
      "name":     { "type": "text", "analyzer": "product_name",
                    "fields": { "raw": { "type": "keyword" } } },
      "brand":    { "type": "keyword" },
      "category": { "type": "keyword" },
      "description": { "type": "text", "analyzer": "product_name" },
      "price":    { "type": "scaled_float", "scaling_factor": 100 },
      "in_stock": { "type": "boolean" },
      "rating":   { "type": "half_float" }
    }
  }
}'
```

```json
{ "acknowledged": true, "shards_acknowledged": true, "index": "products" }
```

`number_of_replicas: 0` keeps the single node **green** instead of yellow (no
second node exists to hold a replica).

> **Deep dive:** Confirm the analyzer does what you think *before* indexing a
> million docs — the `_analyze` endpoint shows the exact token stream:
> ```bash
> curl -s -X POST 'localhost:9200/products/_analyze' \
>   -H 'Content-Type: application/json' \
>   -d '{ "analyzer": "product_name", "text": "Sony WH-1000XM5 Café Edition" }'
> ```
> returns tokens `sony`, `wh`, `1000xm5`, `cafe`, `edition` — note `Café` folded to
> `cafe` and everything lowercased. That's why a search for "cafe sony" will match.

### Step 2 — Bulk-load the catalog

The `_bulk` API takes newline-delimited JSON: an action line, then a document line,
repeated. (In a real load you'd stream ~10K products; here's the shape with a few.)

```bash
curl -s -X POST 'localhost:9200/products/_bulk' \
  -H 'Content-Type: application/x-ndjson' --data-binary '
{"index":{"_id":"1"}}
{"name":"Sony WH-1000XM5 Wireless Headphones","brand":"Sony","category":"audio","description":"Industry-leading noise cancelling over-ear headphones","price":399.99,"in_stock":true,"rating":4.7}
{"index":{"_id":"2"}}
{"name":"Bose QuietComfort Ultra Headphones","brand":"Bose","category":"audio","description":"Premium wireless noise cancelling headphones","price":429.00,"in_stock":true,"rating":4.6}
{"index":{"_id":"3"}}
{"name":"Anker Soundcore Wireless Earbuds","brand":"Anker","category":"audio","description":"Budget true wireless earbuds with long battery","price":49.99,"in_stock":true,"rating":4.2}
{"index":{"_id":"4"}}
{"name":"Sony Alpha a7 IV Mirrorless Camera","brand":"Sony","category":"cameras","description":"Full-frame hybrid mirrorless camera","price":2499.00,"in_stock":false,"rating":4.8}
{"index":{"_id":"5"}}
{"name":"JBL Flip 6 Portable Speaker","brand":"JBL","category":"audio","description":"Waterproof portable bluetooth speaker","price":129.95,"in_stock":true,"rating":4.5}
'
```

```json
{ "took": 42, "errors": false, "items": [
  { "index": { "_id": "1", "result": "created", "status": 201 } },
  { "index": { "_id": "2", "result": "created", "status": 201 } }
] }
```

Always check **`"errors": false`** — `_bulk` returns `200` even when individual
documents fail (a per-item `status` of `400` for a mapping conflict, say). Refresh
so the just-indexed docs are searchable immediately (in production you'd let the
1 s interval handle it):

```bash
curl -s -X POST 'localhost:9200/products/_refresh'
```

### Step 3 — A plain full-text match

```bash
curl -s 'localhost:9200/products/_search' \
  -H 'Content-Type: application/json' -d '{
  "query": { "match": { "name": "wireless headphones" } }
}'
```

```json
{
  "took": 6,
  "hits": {
    "total": { "value": 3, "relation": "eq" },
    "max_score": 2.13,
    "hits": [
      { "_id": "1", "_score": 2.13, "_source": { "name": "Sony WH-1000XM5 Wireless Headphones" } },
      { "_id": "2", "_score": 1.04, "_source": { "name": "Bose QuietComfort Ultra Headphones" } },
      { "_id": "3", "_score": 0.98, "_source": { "name": "Anker Soundcore Wireless Earbuds" } }
    ]
  }
}
```

Doc 1 wins — it matches both `wireless` **and** `headphones`. Doc 2 matches only
`headphones`, doc 3 only `wireless`. That ordering is BM25 at work.

### Step 4 — A bool query with filter context

Full-text relevance on the name, hard constraints as cached filters:

```bash
curl -s 'localhost:9200/products/_search' \
  -H 'Content-Type: application/json' -d '{
  "query": {
    "bool": {
      "must":   [ { "match": { "name": "headphones" } } ],
      "filter": [ { "term":  { "category": "audio" } },
                  { "term":  { "in_stock": true } },
                  { "range": { "price": { "lte": 430 } } } ]
    }
  }
}'
```

This returns only in-stock audio products under $430 that match "headphones", and
only the `match` clause contributes to `_score` — the three filters narrow the set
for free and get cached for reuse. Docs 1 and 2 come back; doc 4 (a camera, and out
of stock) is excluded by the filters, not down-ranked.

### Step 5 — Typo tolerance with fuzziness

Users mistype. `fuzziness: AUTO` matches within an edit distance scaled to term
length (1 edit for short terms, 2 for longer):

```bash
curl -s 'localhost:9200/products/_search' \
  -H 'Content-Type: application/json' -d '{
  "query": { "match": { "name": { "query": "wireles hedphones", "fuzziness": "AUTO" } } }
}'
```

Despite two typos, doc 1 still ranks first. For prefix-as-you-type suggestions
you'd instead index an `edge_ngram` sub-field (see the
[typeahead design](/courses/system-design/search-and-discovery/design-typeahead-autocomplete/))
— fuzziness handles *typos*, edge n-grams handle *incomplete words*; they solve
different problems.

### Step 6 — A faceting aggregation

The storefront sidebar ("Sony (2), Bose (1)…") is a `terms` aggregation on the
`brand` keyword. `size: 0` returns counts without hits:

```bash
curl -s 'localhost:9200/products/_search' \
  -H 'Content-Type: application/json' -d '{
  "size": 0,
  "query": { "term": { "category": "audio" } },
  "aggs": {
    "by_brand":  { "terms": { "field": "brand", "size": 10 } },
    "avg_price": { "avg": { "field": "price" } }
  }
}'
```

```json
{
  "hits": { "total": { "value": 4, "relation": "eq" }, "hits": [] },
  "aggregations": {
    "by_brand": {
      "buckets": [
        { "key": "Anker", "doc_count": 1 },
        { "key": "Bose",  "doc_count": 1 },
        { "key": "JBL",   "doc_count": 1 },
        { "key": "Sony",  "doc_count": 1 }
      ]
    },
    "avg_price": { "value": 252.2325 }
  }
}
```

The aggregation runs on `brand`'s **doc values**. Try it on the analyzed `name`
field and ES refuses (fielddata disabled by default) — the exact reason facets use
`keyword` fields.

### Step 7 — Debug ranking with `_explain`

When a result ranks surprisingly, `_explain` shows the BM25 math:

```bash
curl -s 'localhost:9200/products/_explain/1' \
  -H 'Content-Type: application/json' \
  -d '{ "query": { "match": { "name": "wireless headphones" } } }'
```

The response breaks the score into per-term contributions — `idf`, `tf`, and the
length-normalization factor for `wireless` and `headphones` — so you can see
*exactly* why doc 1 scored 2.13.

### Step 8 — Teardown

```bash
# Delete the index
curl -s -X DELETE localhost:9200/products

# Stop and remove the container
docker rm -f es01

# Stop the Colima VM (optional — frees the 4 GB)
colima stop
```

## Variations & Alternatives

- **OpenSearch** — swap the image for
  `opensearchproject/opensearch:2` (also multi-arch/arm64); the mapping and query
  bodies are near-identical, a good way to feel the fork's divergence.
- **kNN vector field** — add a `dense_vector` field, index embeddings, and run a
  `knn` query for semantic search; fuse with BM25 via RRF for hybrid retrieval.
- **Postgres full-text baseline** — index the same catalog into a `tsvector` with a
  GIN index and compare capability and latency; it's the honest "do we even need
  Elasticsearch?" check ([indexes in depth](/courses/system-design-patterns/storage-engines/indexes-in-depth/)).
- **Real bulk scale** — generate 10K products and stream them in batches of
  ~5 MB / a few thousand docs per `_bulk` request with `refresh_interval: -1` during
  the load, then refresh once at the end.

## Where It Shows Up in Interviews

- **"Design product search" end-to-end** ([distributed search](/courses/system-design/search-and-discovery/design-distributed-search/))
  — you now have concrete mapping and ranking decisions you've actually made, not
  hand-waving. Naming `scaled_float` for money, `keyword` sub-fields for facets,
  and filter-context caching signals hands-on depth.
- **Explaining NRT** — Step 2's manual `_refresh` is the live demo of the
  near-real-time gap from the internals chapter.
- **Relevance debugging** — Step 7's `_explain` is exactly how you'd answer "why is
  this bad result ranked first?"

## Trade-offs & Failure Modes

- **Edge n-grams vs query-time fuzziness.** Edge n-grams inflate index size (many
  prefix tokens per term) but give instant prefix matching; `fuzziness` keeps the
  index small but costs more per query (it expands terms at query time). Typeahead
  usually wants n-grams; typo correction wants fuzziness.
- **Dynamic-mapping surprises.** Skip explicit mappings and ES guesses types from
  the first document — a price sent as `"399.99"` (string) becomes `text`, and now
  you can't do a numeric `range`. Define mappings explicitly.
- **Single-node yellow health.** With a replica configured, a one-node cluster is
  **yellow** forever (nowhere to place the replica). That's expected; set
  `number_of_replicas: 0` locally.
- **`_bulk` silent partial failures.** A `200` with `"errors": true` means some
  documents were rejected. Always inspect the per-item statuses.
- **Heap vs OS cache.** Give the JVM ≤ 50% of RAM; the rest is the filesystem cache
  that makes segment reads fast. Over-provisioning heap starves Lucene.

## Interview Follow-up Questions

**Q: Why keyword sub-fields for facets instead of aggregating on the text field?**
A: Aggregations read columnar **doc values**, which analyzed `text` fields don't
store; aggregating on `text` needs heap-hungry fielddata (disabled by default and a
classic OOM). The `name.raw` `keyword` sub-field stores the exact, un-analyzed value
with doc values — the right structure for both faceting and exact-match/sort.

**Q: Why `scaled_float` for price rather than `float` or `double`?**
A: `scaled_float` stores the value as a long integer of the smallest unit (cents,
via `scaling_factor: 100`), so money is exact and compresses well, while queries
still use decimal syntax. Binary floats introduce rounding error that's unacceptable
for prices and currency math.

**Q: How would this design change at 100M products and 5K QPS?**
A: Multiple primary shards sized to 30–50 GB each across dedicated data nodes;
replicas for read throughput and HA; dedicated coordinating nodes to absorb
scatter-gather; `search_after`/PIT instead of deep `from`/`size`; likely a
precomputed popularity `rank_feature` and possibly a hybrid BM25+kNN layer; caching
hot filters; and time/category-partitioned indices with ILM if the catalog is
churny.

**Q: A user indexed a product and it's not in search results. What happened?**
A: It isn't refreshed yet — Elasticsearch is near-real-time, so a new document is
visible only after the next refresh (default ~1 s). Force it with `_refresh`, use
`?refresh=wait_for`, or just wait. Don't refresh per-document in production; it
kills indexing throughput.

**Q: Why disable replicas and set one shard for the lab, but not in production?**
A: On one node a replica can never be allocated (it must live on a *different* node),
so it only produces yellow health and wastes nothing useful; one shard avoids
pointless scatter-gather over a tiny dataset. In production, multiple primaries give
parallelism and replicas give HA and read scaling.

**Q: When would you reach for `dfs_query_then_fetch` in this lab?**
A: With only 5 documents on 1 shard it's irrelevant, but on a small **multi-shard**
index, per-shard IDF statistics diverge and BM25 scores look wrong across shards.
`dfs_query_then_fetch` gathers global term stats first, at one extra round trip, to
correct the ranking.

## Resources

- **[Elastic docs — Install Elasticsearch with Docker](https://www.elastic.co/guide/en/elasticsearch/reference/current/docker.html)** — the official container guide, including single-node dev flags and Apple Silicon notes.
- **[Colima on GitHub](https://github.com/abiosoft/colima)** — the lightweight container runtime for macOS; `colima start --memory 4` is all this lab needs.
- **[Elastic docs — Bulk API](https://www.elastic.co/guide/en/elasticsearch/reference/current/docs-bulk.html)** — NDJSON format, error handling, and batching guidance for `_bulk`.
- **[Elastic docs — Create a custom analyzer](https://www.elastic.co/guide/en/elasticsearch/reference/current/analysis-custom-analyzer.html)** and **[`_analyze` API](https://www.elastic.co/guide/en/elasticsearch/reference/current/indices-analyze.html)** — building and testing the token pipeline before indexing.
- **[Elastic docs — `match` query & fuzziness](https://www.elastic.co/guide/en/elasticsearch/reference/current/query-dsl-match-query.html)** — full-text matching, `fuzziness: AUTO`, and operator/minimum-should-match tuning.
- **[Elastic docs — `terms` aggregation](https://www.elastic.co/guide/en/elasticsearch/reference/current/search-aggregations-bucket-terms-aggregation.html)** — the faceting workhorse and its doc-values memory profile.
- **["Getting started with the Elasticsearch Search API" — Elastic Search Labs](https://www.elastic.co/search-labs)** — hands-on tutorials that extend this lab toward vectors and hybrid search.
