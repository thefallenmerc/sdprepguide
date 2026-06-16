---
title: "Denormalization & Materialized Views"
description: "Trading write complexity for read speed: precomputed reads, fan-out strategies, and keeping copies in sync."
order: 9
status: stub
chapterType: pattern
difficulty: intermediate
tags: [denormalization, materialized-views, read-models, fan-out, cqrs]
companies: [Twitter, Instagram, PostgreSQL, Materialize]
---

## What & Why

- The core trade: normalization optimizes writes and integrity; reads at scale want data pre-joined in read shape
- Materialized views as institutionalized denormalization: a stored, refreshable query result
- The famous instance: Twitter's fan-out-on-write timeline — a materialized view per user

## How It Works

- Denormalization mechanics: embedded copies, counter caches, duplicated attributes — and every copy needs an update path
- Refresh strategies: full refresh, incremental view maintenance, trigger-based, and log-driven (CDC feeding read models)
- Fan-out on write vs fan-out on read: the cost model, and the hybrid (celebrities fan-out-on-read) that answers the hot-user problem

## Variations & Alternatives

- Database-native: Postgres materialized views (manual refresh) vs incremental engines (Materialize, streaming SQL)
- CQRS as the architectural form: separate write model and derived read models (deep-dived in a later module)
- Caches as ephemeral denormalization — when a TTL cache is enough instead

## Where It Shows Up in Interviews

- Feed/timeline designs (the canonical arena), dashboards, leaderboards, notification counters
- "This query joins five tables at 10K QPS — what do you do?"
- Consistency follow-up: what happens between source update and view refresh

## Trade-offs & Failure Modes

- Staleness windows and their user-visible artifacts (wrong unread counts)
- Write amplification: one write fanning to N copies — bounded by the celebrity problem
- Drift bugs: a missed update path leaves a copy permanently wrong — reconciliation jobs as the safety net

## Interview Follow-up Questions

- 6-8 pushes: fan-out strategy for 50M-follower accounts, rebuild a corrupted view, sync mechanism choice (trigger vs CDC)
- Each with a 1-3 sentence model answer

## Resources

- Twitter's timeline architecture talks, DDIA's derived-data chapters
- Materialize/incremental-view-maintenance explainers and Instagram's counter-denormalization posts
