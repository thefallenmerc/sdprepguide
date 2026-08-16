---
title: "Indexes in Depth"
description: "Clustered vs heap, composite indexes and the leftmost-prefix rule, covering and partial indexes, inverted and geo indexes — plus the write-amplification math and a query-driven selection method for interviews."
order: 3
status: complete
chapterType: pattern
difficulty: intermediate
tags: [indexes, covering-index, composite-index, leftmost-prefix, geospatial, inverted-index, query-planner]
companies: [PostgreSQL, MongoDB, Elasticsearch, Uber, Shopify, DynamoDB]
---

## What & Why

An index is a **redundant, ordered copy of part of your data**, maintained on every write so that some class of reads becomes a lookup instead of a scan. That sentence contains the whole trade: reads you chose to accelerate get O(log n) access; **every write now pays once per index**. A table with five secondary indexes does six B-tree maintenance operations per insert.

This chapter covers the taxonomy interviews actually probe — primary (clustered vs heap), secondary, composite, covering, partial/filtered, inverted (text), and geo — plus the two skills that distinguish senior candidates: **quantifying the write cost** of each index you propose, and running a **query-driven selection method** instead of indexing by vibes. Index reasoning shows up in LLD/schema rounds, "why is this query slow?" probes, and every HLD where you claim a lookup is fast.

Most indexes below are B-trees; the [B-trees vs LSM-trees chapter](/courses/system-design-patterns/storage-engines/b-trees-vs-lsm-trees/) covers the underlying structure, and note that in LSM engines like Cassandra, secondary-index writes are additional LSM writes with their own compaction cost.

## How It Works

### Primary index: clustered vs heap — what the leaf stores

The primary organization of a table splits engines into two camps:

| | Clustered (InnoDB, SQL Server default) | Heap + separate index (PostgreSQL) |
|---|---|---|
| Table itself is | A B-tree ordered by primary key; **leaves hold full rows** | An unordered heap of pages; the PK index is just another B-tree whose leaves hold **row locations (TIDs)** |
| PK lookup | One tree descent → row | Tree descent → then a heap fetch |
| Secondary index leaf holds | The **primary key** of the row | The heap **TID** directly |
| Secondary lookup | Index descent + **second descent** of the PK tree | Index descent + one heap page fetch |
| Consequence | Fat PKs (UUIDs) bloat *every* secondary index; range scans on PK are superb | Any update that moves a row must touch every index (mitigated by HOT updates) |

```mermaid
flowchart TB
  subgraph InnoDB [Clustered - InnoDB]
    S1[Secondary index on email] -->|leaf stores PK| P1[Clustered PK B-tree] -->|leaf stores full row| R1[(Row)]
  end
  subgraph PG [Heap - PostgreSQL]
    S2[Secondary index on email] -->|leaf stores TID| H1[(Heap page: row)]
  end
```

That secondary-lookup **indirection** is a favorite probe: in InnoDB a secondary-index read is *two* B-tree descents; in Postgres it's one descent plus a heap hit, but Postgres must also check row visibility ([MVCC](/courses/system-design-patterns/storage-engines/transaction-isolation-and-mvcc/)) in the heap unless the visibility map allows an index-only scan.

### Composite indexes and the leftmost-prefix rule

An index on `(a, b, c)` is a single B-tree sorted by `a`, then `b` within equal `a`, then `c`. It can serve any query that constrains a **leftmost prefix** with equality, plus at most one trailing range.

Worked examples against `INDEX orders_idx ON orders (user_id, status, created_at)`:

| Query | Uses index? | Why |
|---|---|---|
| `WHERE user_id = 7` | Yes | Prefix `(a)` |
| `WHERE user_id = 7 AND status = 'paid'` | Yes | Prefix `(a, b)` |
| `WHERE user_id = 7 AND status = 'paid' AND created_at > now() - '30 days'` | Yes, fully | Equality on prefix, range on last column |
| `WHERE user_id = 7 AND created_at > …` | Partially | Seeks on `user_id`, then must scan all statuses filtering on `created_at` — the range can't seek because `status` is skipped |
| `WHERE status = 'paid'` | No (seek) | Not a leftmost prefix; entries for `status` are scattered across all `user_id`s |
| `WHERE user_id = 7 ORDER BY created_at` | Sorts free only if `status` also pinned | Order within the index is `(status, created_at)` after fixing `user_id` |

The design rule that follows: **equality columns first, then the range/sort column, most selective equality columns benefiting most from leading position** — and one index on `(a, b)` also serves `(a)`, so drop the redundant single-column index.

> **Pitfall:** "Index every WHERE column separately" is the classic junior mistake. Five single-column indexes on `orders` cost five write penalties and *still* can't serve `WHERE user_id = ? AND status = ? ORDER BY created_at` without a sort — one composite index does, for one write penalty.

### Covering indexes and index-only scans

If the index contains **every column the query touches**, the engine never visits the table: an *index-only scan*. `INDEX (user_id, status, created_at)` covers `SELECT created_at FROM orders WHERE user_id = 7 AND status = 'paid'`. Postgres lets you append non-key payload columns with `INCLUDE (total)` — carried in leaves, not part of the sort order. This is routinely a 2-10× win on hot read paths because it eliminates the heap/clustered-tree indirection entirely — and it is why `SELECT *` silently defeats the optimization.

### Partial (filtered) and expression indexes

- **Partial:** `CREATE INDEX ON orders (created_at) WHERE status = 'pending'` — indexes only the 0.1% of rows that are pending. Tiny index, and completed orders pay **zero** index-maintenance cost for it. Ideal for skewed predicates: unshipped orders, unverified users, soft-deleted-is-false.
- **Expression:** `CREATE INDEX ON users (lower(email))` — matches `WHERE lower(email) = ?`. Necessary because an index on `email` cannot serve a function applied to the column (see failure modes).

### Inverted indexes (text search)

A B-tree maps *key → row*. Full-text search needs *word → all rows containing it*, so an **inverted index** maps each term to a **posting list** of document IDs (plus positions for phrase queries). Queries intersect/union posting lists, then rank (TF-IDF/BM25). This is Elasticsearch/Lucene's core structure — and Lucene's segments are themselves immutable and merged in the background, an LSM-shaped design. Postgres offers it natively as GIN over `tsvector`, the right first answer before "add Elasticsearch"; you graduate to a dedicated search system for relevance ranking, typo tolerance, faceting, and scale — never for `LIKE '%term%'`, which no B-tree can serve (leading wildcard defeats the sort order).

### Geo indexes

B-trees order one dimension; "drivers within 2 km" needs two. The families:

- **Geohash / space-filling curves:** interleave lat/lng bits into a sortable string so nearby points *usually* share prefixes — turns geo search into B-tree prefix scans (plus neighbor-cell checks for boundary cases). Uber's **H3** hexagonal grid is the production-hardened variant.
- **Quadtrees:** recursively split cells until each holds few points — adaptive to density (Manhattan vs Nevada).
- **R-trees / Postgres GiST:** bounding-box trees, the standard for PostGIS.

Mechanics and trade-offs are covered in [geohashing & quadtrees](/courses/system-design-patterns/probabilistic-structures/geohashing-and-quadtrees/), and the full design context in [Design a Proximity Service](/courses/system-design/search-and-discovery/design-a-proximity-service/).

### The write cost: amplification math

Make the tax concrete for a 100-byte row insert into a table with a PK and 4 secondary B-tree indexes:

- 1 heap/clustered write + 4 secondary-index leaf writes = **5 modified pages**, each a potential 8 KB random write plus WAL records (and full-page images after checkpoints — see the [WAL chapter](/courses/system-design-patterns/storage-engines/write-ahead-log/)).
- Each index insert may **split** a leaf; random-valued keys (UUIDv4) split constantly and keep pages ~70% full, while sequential keys append neatly.
- Updates: changing one indexed column rewrites that index; in Postgres, a non-HOT update inserts a new heap version and **new entries in every index**, even unchanged ones.
- Each additional index also inflates the working set the buffer pool must hold, and slows `VACUUM`/compaction.

Rule of thumb worth saying aloud: **each secondary index costs roughly 10-30% write-throughput degradation on a write-heavy table**; five casual indexes can halve insert rate. In DynamoDB the tax is billed explicitly — every GSI doubles the write-capacity units consumed per write.

## Variations & Alternatives

- **Hash indexes:** O(1) equality, no ranges, no prefix use — rarely worth it over B-trees except in-memory (and Postgres hash indexes only became WAL-safe in v10).
- **Secondary indexes in distributed stores** — the framing DynamoDB makes explicit:
  - **Local (LSI / Cassandra 2i):** index co-partitioned with base data; writes stay local and atomic, but a query not scoped to a partition key must **scatter-gather** every partition.
  - **Global (GSI):** index partitioned by the indexed attribute; queries hit one partition, but every base write triggers an **asynchronous cross-partition index write** — so GSIs are eventually consistent and can lag.
- **Bloom filters and zone maps as "negative indexes":** analytical formats (Parquet, ClickHouse, Snowflake) store per-block min/max values and [bloom filters](/courses/system-design-patterns/probabilistic-structures/bloom-filters/) so scans *skip* blocks that can't match — pruning rather than pointing.
- **Materialized views** are the index idea generalized to whole precomputed queries — see [denormalization & materialized views](/courses/system-design-patterns/storage-engines/denormalization-and-materialized-views/).

## Where It Shows Up in Interviews

- **Schema/LLD rounds:** "here are the queries, design the tables and indexes" — use the selection method below and *defend the write cost* of each index you add.
- **Slow-query probes:** "this query got slow at 10M rows, why?" — expected answers: missing composite index, function on an indexed column, leading wildcard, or low selectivity making the planner scan. The [Postgres query-planner deep dive](/courses/tech-deep-dives/postgresql/indexes-and-the-query-planner/) and [diagnose-a-slow-query lab](/courses/tech-deep-dives/postgresql/diagnose-a-slow-query/) drill this with `EXPLAIN ANALYZE`.
- **Geo designs:** ride-hailing/delivery ("find drivers within 2 km") — name geohash/H3 vs quadtree and why plain B-trees fail on two dimensions.
- **Search-adjacent designs:** justify Elasticsearch by inverted-index mechanics and relevance features, not "it's fast."

### A query-driven selection method (use this on the whiteboard)

Given a job-board schema `jobs(id, company_id, city, seniority, salary, posted_at, description)` and the access patterns:

1. **List queries, with frequency.** Q1: jobs in a city at a seniority, newest first (hot). Q2: a company's postings (warm). Q3: text search on description (warm). Q4: admin full scans (cold — never index for these).
2. **For each hot query, mark equality / range / sort columns.** Q1: equality `city, seniority`; sort `posted_at DESC`.
3. **Build composites: equality columns → then the sort/range column.** Q1 ⇒ `(city, seniority, posted_at DESC)`. Q2 ⇒ `(company_id, posted_at DESC)`.
4. **Cover if the row fetch dominates:** if Q1 renders only title+salary, `INCLUDE (title, salary)` makes it index-only.
5. **Collapse redundancy:** an index on `(city, seniority, posted_at)` already serves `(city)` and `(city, seniority)` prefixes — delete those.
6. **Route non-B-tree shapes elsewhere:** Q3 ⇒ GIN/tsvector or Elasticsearch, not `LIKE`.
7. **State the bill:** "3 indexes ⇒ 4 structures maintained per insert; postings are read-heavy, so the trade is right."

> **Interview tip:** Step 7 is the differentiator. Interviewers see candidates propose indexes all day; they rarely hear "and here's what each one costs on the write path, and why this workload's read/write ratio justifies it."

## Trade-offs & Failure Modes

**When indexes get ignored** — the planner's reasoning, which you should be able to replay:

- **Low selectivity:** `WHERE status = 'active'` matching 90% of rows — a full scan reads pages sequentially once; the index would visit most pages anyway *in random order*. The planner's crossover is a few percent of rows; below that, index; above, scan.
- **Functions on columns:** `WHERE lower(email) = ?` or `WHERE date(created_at) = ?` — the index is sorted by the raw value, so the predicate can't seek. Fix with an expression index or by rewriting to a range (`created_at >= d AND created_at < d + 1 day`).
- **Leading wildcards:** `LIKE '%gmail.com'` — no usable prefix; needs an inverted/trigram index.
- **Type mismatches** (string column compared to int) silently insert a cast — a function in disguise.
- **Stale statistics** after bulk loads: the planner believes the table is tiny and scans; `ANALYZE`.

**Ongoing costs and operational failure modes:**

- **Write amplification and stalls:** every index is on the commit path of every write; over-indexed tables show up as mysterious insert-latency growth.
- **Bloat:** deletes/updates leave dead entries; B-tree pages settle at ~70% fill, and Postgres indexes historically needed `REINDEX CONCURRENTLY` after heavy churn. Lucene pays the analogous cost in segment merges.
- **Unused indexes** are pure tax — audit with `pg_stat_user_indexes` (near-zero `idx_scan` ⇒ drop candidates).
- **Global secondary index lag:** DynamoDB GSIs (and any async global index) can return stale results and, when a GSI is under-provisioned, **throttle base-table writes** — a famous production gotcha.
- **Fat PKs on clustered engines:** a 36-char UUID PK in InnoDB is copied into *every* secondary index leaf, multiplying total index size.

> **Deep dive:** Postgres HOT (heap-only tuple) updates skip all index maintenance when no indexed column changed *and* the new version fits on the same heap page. This means adding an index on a frequently-updated column can disable HOT for the whole table and multiply write I/O — an index's cost can exceed its own maintenance.

## Interview Follow-up Questions

**Q: How do you order columns in a composite index?**
A: Equality-filtered columns first, then the single range or sort column last; among equality columns, put the most selective ones (or those used alone by other queries) leftmost. The index can only seek on a leftmost prefix of equalities plus one trailing range — a range in the middle turns everything after it into a filter.

**Q: Why does `SELECT *` defeat a covering index?**
A: An index-only scan requires every referenced column to live in the index; `*` drags in columns that don't, forcing the heap/clustered-row fetch per match — exactly the indirection the covering index existed to remove. It also breaks silently later: adding one column to the table de-covers every `SELECT *` query.

**Q: Local vs global secondary index in a distributed store — how do you choose?**
A: Choose by query scope: if lookups are always within a known partition key, a local index keeps writes atomic and local; if you must query across partitions by the indexed attribute (e.g., all orders by email), a global index avoids scatter-gather at the cost of async cross-partition index writes, eventual consistency, and separate capacity. State the failure mode of whichever you pick.

**Q: A query on an indexed column is doing a sequential scan. Give three causes.**
A: (1) Low selectivity — the predicate matches too large a fraction of rows, so random index-driven page visits would cost more than one sequential pass; (2) a function/cast applied to the column defeats the sort order; (3) stale planner statistics after a bulk load. `EXPLAIN ANALYZE` plus row-estimate vs actual distinguishes them in a minute.

**Q: Quantify the cost of adding a fifth index to a write-heavy table.**
A: Each insert now maintains six structures (heap/clustered + 5 indexes) — one more random page write, WAL record, and potential split per row, typically another 10-30% off insert throughput; it also grows the buffer-pool working set and may disable HOT updates if the column churns. I'd demand a hot read path that measurably needs it before paying that.

**Q: Why can't a B-tree serve `LIKE '%uber%'`, and what does?**
A: A B-tree can only seek on a sorted prefix, and a leading wildcard means there is no prefix — every key is a candidate. Serve it with an inverted index (term → posting list, as in Lucene/Elasticsearch or Postgres GIN/tsvector) or a trigram index (`pg_trgm`) for substring matching.

**Q: Why do UUIDv4 primary keys hurt, and what's the fix?**
A: Random keys land uniformly across the B-tree, so every insert dirties a random leaf, causes mid-page splits (~70% fill), and thrashes the buffer pool — and in clustered engines the fat key is duplicated into every secondary index. Use time-ordered IDs (UUIDv7, ULID, Snowflake IDs) so inserts append to the right edge, or keep a compact sequential PK and put the UUID in a unique secondary index.

**Q: When do you reach for a partial index?**
A: When a hot predicate selects a small, skewed slice — pending orders, unprocessed jobs, active sessions. You get a tiny always-cached index, and the 99% of rows outside the predicate pay zero maintenance for it; the only requirement is that queries repeat the WHERE clause so the planner can match it.

## Resources

- [Use The Index, Luke (Markus Winand)](https://use-the-index-luke.com/) — the definitive practical guide to B-tree indexing across engines; the chapters on concatenated indexes and function-based predicates map one-to-one onto interview probes.
- [PostgreSQL docs: Index Types + Index-Only Scans](https://www.postgresql.org/docs/current/indexes-types.html) — authoritative coverage of B-tree/GIN/GiST/BRIN and the exact conditions for index-only scans.
- [Uber engineering: H3, a hexagonal hierarchical geospatial index](https://www.uber.com/blog/h3/) — the production geo-index story to cite in ride-hailing designs, including why hexagons beat squares for neighbor math.
- [Elasticsearch: inverted index & analysis (definitive guide)](https://www.elastic.co/guide/en/elasticsearch/guide/current/inverted-index.html) — short, concrete posting-list mechanics; enough to justify "add Elasticsearch" from first principles.
- [AWS DynamoDB docs: GSI vs LSI](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/SecondaryIndexes.html) — the cleanest articulation of the local-vs-global secondary index trade-off, including GSI throttling back-pressure on base writes.
- [Designing Data-Intensive Applications, ch. 3 (Kleppmann)](https://dataintensive.net/) — situates every index variant (secondary, in distributed partitions, inverted) in one framework; re-read the partitioned secondary-index section before HLD loops.
- [Markus Winand: "UUIDs vs sequential keys"-style pagination & clustering essays (Modern SQL)](https://modern-sql.com/) — sharp, standards-grounded posts on key design and index-friendly SQL patterns.
- [Uber engineering: why Uber switched from Postgres to MySQL](https://www.uber.com/blog/postgres-to-mysql-migration/) — a real, contested case study of heap-vs-clustered secondary-index indirection and write amplification; ideal fodder for a nuanced discussion.
