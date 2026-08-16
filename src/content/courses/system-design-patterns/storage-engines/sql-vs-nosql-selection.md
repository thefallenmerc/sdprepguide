---
title: "SQL vs NoSQL Selection Framework"
description: "A workload-first decision framework — name the queries before the database, know what leaving SQL costs, and when NewSQL collapses the choice."
order: 5
status: complete
chapterType: pattern
difficulty: intermediate
tags: [sql, nosql, database-selection, data-modeling, dynamodb, newsql]
companies: [Amazon, Google, MongoDB, Discord, Flipkart]
---

## What & Why

"SQL vs NoSQL" is the wrong question, and interviewers know it. The real question is: **what are the queries, what are the consistency requirements, and what is the write volume** — and only then, which storage model fits. The single most common interview failure mode in the "what database and why" moment is naming a database before naming the access patterns. The framework in this chapter is the skeleton of a strong answer.

The honest framing of the trade is an exchange, not an upgrade. Moving off a relational database, you **give up**:

- **Joins** — the engine's ability to combine data ad hoc at query time; in most NoSQL stores you either denormalize or join in application code.
- **Multi-row ACID transactions** — cross-entity invariants ("decrement stock and create order atomically") stop being one `COMMIT`. (Modern NoSQL has narrowed this: DynamoDB transactions, MongoDB multi-document transactions — but with limits, cost, and reduced throughput.)
- **Constraints** — foreign keys, unique constraints, checks. The database stops defending your invariants; every writer must.
- **Ad-hoc queryability** — the ability to answer tomorrow's question with an index and a `WHERE` clause. Query-first stores answer only the questions you modeled for.

And you **buy**:

- **Horizontal write scale** — partitioned stores like Cassandra and DynamoDB scale writes linearly by adding nodes, past where a single-primary relational setup taps out.
- **Availability and geo-distribution** — leaderless/multi-leader replication keeps accepting writes through node and even region failure (at the price of eventual consistency — the CAP/PACELC trade).
- **Schema flexibility** — heterogeneous documents without migrations; valuable when entities genuinely vary, a liability when it just hides missing discipline.
- **Predictable latency at scale** — single-digit-millisecond point reads regardless of table size, because access is by partition key, never by plan.

> **Interview tip:** Open the database discussion with the queries: "The access patterns are: fetch conversation by id sorted by time, fetch user's recent conversations, full-text search on messages. Given those…" — this one habit signals more seniority than any database name-drop.

## How It Works

### The NoSQL taxonomy

| Category | Data model | Canonical system(s) | Canonical use case | Query model |
|---|---|---|---|---|
| Key-value | Opaque value by key | Redis, DynamoDB (KV-style), Memcached | Sessions, caches, feature flags, carts | GET/PUT by key only |
| Document | JSON-ish documents, secondary indexes | MongoDB, Couchbase, Firestore | Product catalogs, user profiles, CMS content | Query on fields, no/limited joins |
| Wide-column | Partition key → sorted rows of columns | Cassandra, HBase, ScyllaDB, Bigtable | Time series, chat messages, write-heavy event logs | Partition key + clustering-key range scans |
| Graph | Nodes + edges, traversal-first | Neo4j, Neptune | Fraud rings, recommendations, dependency graphs | Multi-hop traversals (Cypher/Gremlin) |
| Search (honorary member) | Inverted index | Elasticsearch, OpenSearch | Full-text search, log analytics, faceting | Relevance-ranked text queries |

Two anchor systems are worth knowing at mechanism level: **DynamoDB** (descended from the Dynamo paper: consistent hashing, replication, predictable p99 by restricting the query model to keys) and **Cassandra** (Dynamo's partitioning + Bigtable's wide-column storage, tunable consistency per query via `QUORUM`/`ONE`).

### Query-first data modeling

Relational modeling is entity-first: normalize the entities, and any query can be composed later. NoSQL modeling inverts this — **enumerate the access patterns first, then design tables (or one table) so each pattern is a single key lookup or one contiguous range scan.**

For a chat app on a wide-column store:

```text
Access pattern                          → Table design
"messages in conversation, recent first" → PARTITION KEY (conversation_id),
                                           CLUSTERING KEY (sent_at DESC)
"conversations for user, recent first"   → second table: PARTITION KEY (user_id),
                                           CLUSTERING KEY (last_activity DESC)
```

Note the second table: with no joins and no ad-hoc indexes over partitions, you **denormalize per query** — the same fact stored twice, kept in sync by your write path (or streams/CDC). DynamoDB single-table design takes this to its extreme: all entities in one table with composite generic keys (`PK = USER#123`, `SK = ORDER#2026-08-17#...`), overloading GSIs so every access pattern is one query. It's a differentiating deep-cut in interviews — mention it when the problem is DynamoDB-shaped, and also mention its cost: the model is brilliant at serving known patterns and hostile to new ones.

### The decision flow

```mermaid
flowchart TD
    A[List every access pattern + consistency need] --> B{Cross-entity transactions,<br/>constraints, or ad-hoc queries needed?}
    B -- yes --> C{Will one primary + replicas +<br/>caching carry the write volume?}
    C -- yes --> D[(Postgres / MySQL)]
    C -- no --> E{Need relational semantics<br/>at multi-node scale?}
    E -- yes --> F[(NewSQL: Spanner /<br/>CockroachDB / Vitess)]
    E -- no --> G[Shard by hand or rethink model]
    B -- no --> H{Dominant pattern?}
    H -- key lookup, tiny latency --> I[(Redis / DynamoDB)]
    H -- massive append + range reads --> J[(Cassandra / ScyllaDB)]
    H -- flexible docs, field queries --> K[(MongoDB / Firestore)]
    H -- multi-hop traversals --> L[(Neo4j / Neptune)]
    H -- full-text / faceted search --> M[(Elasticsearch)]
```

### "Postgres until proven otherwise" — argued honestly

The strong default position: start with Postgres, because (1) you don't know your access patterns yet, and relational + indexes keeps every future query open; (2) transactions and constraints prevent whole bug classes for free; (3) one Postgres instance comfortably serves thousands of transactions/sec and multi-TB datasets, which exceeds most systems that will ever be built; (4) its extension surface (JSONB for document shapes, full-text search, pgvector, LISTEN/NOTIFY) postpones polyglot sprawl.

The honest limits — what actually "proves otherwise":

- **Sustained write volume beyond one primary.** Read replicas scale reads, not writes. Six-figure writes/sec of events or messages is Cassandra/DynamoDB territory (or Vitess-style sharding, which is a real engineering program, not a config flag).
- **Hard multi-region active-active availability.** Single-primary Postgres puts cross-region writes on one region's latency and failover path.
- **Genuinely key-value access at huge scale**, where you're paying for a query planner you never use and vacuum/bloat you must operate around.
- **Workload shape mismatch**: full-text relevance ranking, deep graph traversals, and petabyte analytics each have engines that beat Postgres by orders of magnitude — see the [column-stores chapter](/courses/system-design-patterns/storage-engines/column-stores-and-olap/) for the analytics case.

> **Pitfall:** "Will Postgres scale to a billion rows?" is a trap only if you answer with vibes. A billion narrow rows is a few hundred GB — fine on one machine with the right indexes and partitioning. The scaling wall is write throughput and working-set size, not row count. Answer with the dimension that actually breaks.

## Variations & Alternatives

**NewSQL / distributed SQL collapses the dichotomy.** The original SQL-vs-NoSQL trade assumed you couldn't have relational semantics *and* horizontal scale. Three systems broke that assumption in different ways:

| System | Approach | What you pay |
|---|---|---|
| Spanner | Sharded, Paxos-replicated relational store; TrueTime gives external consistency | Commit-wait latency; GCP-only; cost |
| CockroachDB | Spanner-style ranges + Raft, hybrid logical clocks, Postgres wire protocol | Higher write latency than single-node PG; occasional txn retries |
| Vitess | Sharding middleware over MySQL (YouTube-scale, now PlanetScale) | Cross-shard queries/transactions are limited; operational complexity |

The catch is physics: a distributed transaction crossing replicas costs consensus round-trips, so single-row writes go from sub-millisecond to several milliseconds. NewSQL is the right call when you need transactions *and* scale *and* can afford the latency — not a free Postgres upgrade.

**Polyglot persistence and its tax.** Real mature systems run several stores (Postgres for orders, Redis for sessions, Elasticsearch for search, ClickHouse for analytics). The tax is the synchronization machinery: every additional store needs a pipeline from the source of truth (dual writes are the classic bug — use CDC), monitoring for lag, and a story for when the copies disagree. Add a store per *proven* workload, not per hype cycle.

**Worked selection walkthroughs:**

1. **Chat messages (Discord-scale).** Patterns: append message; read recent messages per channel; billions of messages, write-heavy, per-channel ordering, no cross-channel transactions. → Wide-column: partition by `channel_id` (bucketed to cap partition size), cluster by time. This is literally Discord's path: MongoDB → Cassandra → ScyllaDB as write volume and GC pauses forced each move. Postgres loses here on sustained write volume and unbounded table growth.
2. **Product catalog.** Patterns: fetch product by id; filter/facet by category, brand, price; frequent attribute-schema variation across categories; moderate write volume; needs consistency with inventory/pricing. → Postgres with JSONB attributes is the defensible default (transactions with orders/inventory, ad-hoc merchandising queries); MongoDB is reasonable if document flexibility dominates; either way, faceted search offloads to Elasticsearch fed by CDC. The catalog is read-heavy and cacheable, so relational scale is rarely the issue.
3. **Social graph.** Patterns: follow/unfollow; list followers/following; mutual-friend and 2-hop "people you may know." → For 1-hop patterns at huge scale, a sharded relational or KV design wins: Facebook's TAO is a graph *API* over sharded MySQL + caches, not a graph database. A native graph DB (Neo4j) earns its place only when multi-hop traversal queries are the core product (fraud rings, recommendations) — traversals in a partitioned store amplify into fan-out storms.

> **Deep dive:** The social-graph answer is a great interview differentiator precisely because "graph problem → graph database" is the hype trap. Say the sentence "Facebook runs the world's largest social graph on MySQL" and explain that access pattern (1-hop adjacency lists, cache-friendly) beats data-model aesthetics.

## Where It Shows Up in Interviews

- **Every HLD has the "what database and why" beat.** Use the framework order aloud: patterns → consistency/transactions → volume math → category → representative system → one sentence on what you gave up.
- **The pushback round**: "will Postgres handle it?", "why not MongoDB here?", "DynamoDB or Cassandra?" — the interviewer is testing whether your choice was reasoned or memorized; defend with the dimension that matters (write path, consistency, query shape).
- **Single-table DynamoDB design** shows up in Amazon loops specifically; knowing partition-key design and hot-partition avoidance is table stakes there.
- **LLD/financial rounds** flip the pressure: here the trap is proposing NoSQL and then hand-waving the invariants that constraints and transactions were silently protecting.

## Trade-offs & Failure Modes

- **NoSQL too early**: you give up joins and transactions before scale demanded it, then reimplement them badly in application code — the "MongoDB, but every service does its own referential integrity" failure. Symptom: orphaned references and duplicated data that drifts.
- **SQL too late**: emergency sharding of a schema full of cross-entity joins and auto-increment keys, under growth pressure. Sharding is tractable when designed for (tenant-id everywhere, no cross-shard transactions); brutal when retrofitted.
- **Choosing by hype**: graph databases for 1-hop lookups, Kafka as a system of record, Elasticsearch as a primary store (it's a search index — it can lose acknowledged writes under partition and resyncs from the source of truth).
- **Hot partitions**: the NoSQL scaling promise assumes uniform key distribution. Partitioning chat by `channel_id` makes the one 10M-member channel a hot shard; celebrity users do the same to social data. Mitigations: key salting/bucketing, adaptive capacity, caching in front.
- **Denormalization drift**: every duplicated copy is a consistency liability; without CDC or streams keeping copies in sync, they diverge silently.
- **The unknown-query wall**: query-first stores answer next quarter's product question ("show sellers their top returning customers") with a data export and a batch job, where Postgres answered with an index.

## Interview Follow-up Questions

**Q: Feed service, payments service, session store — pick a database for each and justify it in one breath.**
A: Sessions: Redis or DynamoDB — pure key-value, TTL-friendly, loss is an inconvenience not corruption. Payments: Postgres (or Spanner at global scale) — invariants, transactions, and auditability dominate; write volume is small relative to its value. Feeds: precomputed timelines in Redis/Cassandra fed by a fan-out pipeline — read-heavy, eventually consistent by nature, and relational semantics buy nothing.

**Q: When do you add Elasticsearch next to your primary database?**
A: When queries need relevance ranking, fuzzy matching, or faceting over text — patterns B-tree indexes fundamentally can't serve well (Postgres FTS covers simple cases). Feed it via CDC from the source of truth, never dual writes, and treat it as a rebuildable index: it must be able to lose data and reindex.

**Q: DynamoDB vs Cassandra — how do you choose?**
A: Same lineage, different operating model. DynamoDB: fully managed, pay-per-request, transactions and streams built in, but AWS lock-in, item-size limits, and cost that balloons at high sustained throughput. Cassandra/ScyllaDB: you operate it, but you get tunable consistency, no per-request pricing at massive scale, and multi-cloud freedom. Small team on AWS → DynamoDB; huge sustained write volume with an infra team → Cassandra.

**Q: The interviewer says "just use MongoDB for everything." Push back.**
A: Ask what the transactional invariants are. If orders, payments, and inventory need cross-entity atomicity and constraints, a relational store defends those at the engine level; MongoDB's multi-document transactions exist but cost throughput and aren't the design center. I'd keep the system of record relational and use document storage where documents are genuinely the shape — content, catalogs, profiles.

**Q: How would you shard Postgres if you had to stay relational?**
A: Pick a shard key that colocates each transaction — usually tenant/user id — route in a middleware layer (Citus or Vitess-style), forbid cross-shard transactions in the application contract, and move shared reference data to a replicated lookup. The design cost is that every query must carry the shard key; that's why you decide this before the schema ossifies.

**Q: What breaks first if you model a many-to-many relationship in a document store?**
A: You either embed (duplicates drift, documents grow unboundedly — the 16MB document limit is the hard stop) or store references (now every read is an application-level join with N+1 fan-out). The moment both sides of the relationship need to be queried and updated frequently, you're reimplementing what a join table gave you for free.

**Q: Does CockroachDB make the SQL-vs-NoSQL question obsolete?**
A: It removes "relational can't scale horizontally" from the decision, but not the rest: consensus per write means several-millisecond minimum write latency, so a session store or counter workload is still better on Redis/DynamoDB, and cost/operational maturity still matter. The question shifts from "SQL or scale?" to "is this workload worth consensus latency?"

## Resources

- [Designing Data-Intensive Applications, ch. 2-3 (Kleppmann)](https://dataintensive.net/) — the definitive treatment of data models and storage trade-offs; chapter 2's relational-vs-document history immunizes you against hype in both directions.
- [Rick Houlihan — Advanced Design Patterns for DynamoDB (AWS re:Invent)](https://www.youtube.com/watch?v=HaEPXoXVf2k) — the famous single-table-design talk; the best hour available on query-first modeling, even if you never use DynamoDB.
- [The Dynamo paper (DeCandia et al., 2007)](https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf) — the origin of the availability-first, key-value design point; read it to understand *why* the NoSQL trade-offs exist rather than memorizing them.
- [Discord — How Discord Stores Trillions of Messages](https://discord.com/blog/how-discord-stores-trillions-of-messages) — a real migration narrative (MongoDB → Cassandra → ScyllaDB) with the concrete failure modes (hot partitions, GC pauses) that drove each move; perfect interview ammunition.
- [Just Use Postgres for Everything (Amazing CTO)](https://www.amazingcto.com/postgres-for-everything/) — the maximalist default-to-Postgres essay; read it for the argument, then stress-test it against the limits section above.
- [AWS — Choosing the Right Database](https://aws.amazon.com/startups/start-building/how-to-choose-a-database/) — a vendor's workload-first selection flowchart; useful as a counterweight and for the category vocabulary AWS interviewers use.
- [TAO: Facebook's Distributed Data Store for the Social Graph (2013)](https://www.usenix.org/system/files/conference/atc13/atc13-bronson.pdf) — proof that the world's largest graph workload runs on sharded MySQL + caches; skim the data model and consistency sections.
- [Spanner: Google's Globally-Distributed Database (OSDI 2012)](https://research.google/pubs/spanner-googles-globally-distributed-database-2/) — the paper that started NewSQL; read the TrueTime and commit-wait sections to understand what global relational consistency costs.
