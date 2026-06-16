---
title: "Diagnose a Slow Query"
description: "A guided investigation: take a deliberately slow query from symptom to fix using EXPLAIN ANALYZE, pg_stat_statements, and targeted indexes."
order: 5
status: stub
chapterType: hands-on
difficulty: advanced
tags: [postgresql, explain, performance, debugging, lab]
---

## What & Why

- "Tell me about a slow query you fixed" is a guaranteed interview prompt; this lab manufactures that story end-to-end.
- Trains the diagnosis loop: measure → read the plan → hypothesize → change one thing → re-measure.

## How It Works

- The seeded pathology set: missing index, wrong composite order, stale statistics, non-sargable predicate (function on column), and an OFFSET-based pagination cliff.
- Reading EXPLAIN (ANALYZE, BUFFERS): row-estimate mismatches, node timings, shared-read counts as the ground truth.

## Mac Setup (Apple Silicon / Homebrew)

- Reuse the brew Postgres + pg_stat_statements from the tuning lab; seed the provided multi-million-row orders/users schema via `psql`.
- Optional visualizers: paste plans into explain.dalibo.com or pgMustard for annotated rendering.

## Step-by-Step Lab

- Find the worst query via pg_stat_statements (mean_exec_time × calls), not by guessing.
- Capture EXPLAIN (ANALYZE, BUFFERS); identify the seq scan over 5M rows and the estimate-vs-actual gap.
- Fix in stages: add the right composite index, rewrite the non-sargable predicate, ANALYZE to refresh stats — measuring after each step.
- Replace OFFSET 100000 pagination with keyset pagination and compare plans.
- Write the one-paragraph incident summary: symptom, root cause, fix, verification — interview-ready.

## Variations & Alternatives

- Same investigation with auto_explain capturing plans of live slow queries.
- When the answer isn't an index: denormalization, materialized views, or caching instead.

## Where It Shows Up in Interviews

- Debugging rounds and behavioral "deep technical problem" stories; also validates every claim from the indexes chapter.

## Trade-offs & Failure Modes

- Index fixed the read but slowed hot-path writes — quantifying that cost.
- CONCURRENTLY index builds on live tables; the danger of testing on cold vs warm cache.

## Interview Follow-up Questions

- Why did the planner mis-estimate, and which command fixed the estimate without touching the query?
- Why does keyset pagination stay fast at page 10,000 when OFFSET doesn't?

## Resources

- Curated links: EXPLAIN glossary (pgMustard), Markus Winand on pagination, auto_explain docs, real slow-query post-mortems.
