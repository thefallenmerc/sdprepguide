---
title: "SQL vs NoSQL Selection Framework"
description: "A workload-first decision framework — access patterns, consistency needs, scale math — instead of dogma."
order: 5
status: stub
chapterType: pattern
difficulty: intermediate
tags: [sql, nosql, database-selection, data-modeling]
companies: [Amazon, MongoDB, Google, Flipkart]
---

## What & Why

- Reframe the question: not SQL vs NoSQL but relational/document/wide-column/key-value/graph/search — pick by access pattern
- Why the default answer is Postgres until proven otherwise — and what actually proves otherwise (write volume, key-value access at scale, flexible fan-out)
- The interview failure mode: naming a database before naming the queries

## How It Works

- The selection checklist: query patterns (known vs ad hoc), consistency and transaction needs, scale trajectory, secondary-index needs, operational maturity
- Category tour with the canonical representative and its sweet spot: Postgres/MySQL, DynamoDB/Cassandra, MongoDB, Redis, Neo4j, Elasticsearch
- Worked examples: pick stores for an e-commerce order flow, a chat app, a metrics pipeline — with the reasoning aloud

## Variations & Alternatives

- NewSQL (Spanner, CockroachDB, TiDB): relational semantics at horizontal scale — what you pay in latency
- Polyglot persistence and its integration tax (sync pipelines, dual-source-of-truth bugs)
- Postgres-as-everything (JSONB, pgvector, LISTEN/NOTIFY) and where it genuinely runs out

## Where It Shows Up in Interviews

- Every HLD's "what database and why" moment — this framework is the answer's skeleton
- Pushback handling: "will Postgres scale to 1B rows?" — sharding vs switching
- Single-table DynamoDB modeling as a differentiating deep-cut

## Trade-offs & Failure Modes

- NoSQL early: giving up joins/transactions before you needed to give them up
- SQL late: emergency sharding of an unshardable schema under growth pressure
- Choosing by hype: graph DBs for non-graph problems, Kafka as a database

## Interview Follow-up Questions

- 6-8 pushes: store choice for feeds vs payments vs sessions, when to add a search engine, DynamoDB vs Cassandra
- Each with a 1-3 sentence model answer

## Resources

- DDIA chapters 2-3, the DynamoDB single-table-design talk (Rick Houlihan)
- "Just Use Postgres" style essays paired with an AWS database-selection flowchart for balance
