---
title: "Outbox Pattern & Transactional Messaging"
description: "The dual-write problem and its standard fix: commit events with state, then relay them — plus CDC and Debezium."
order: 8
status: stub
chapterType: pattern
difficulty: intermediate
tags: [outbox, dual-write, cdc, debezium, transactional-messaging]
companies: [Debezium, Stripe, Shopify, Uber]
---

## What & Why

- The dual-write bug: update the DB and publish to Kafka as two operations — one succeeds, one fails, state and events diverge forever
- The outbox fix: write the event into an outbox table in the same local transaction as the state change — atomicity by construction
- Why interviewers love it: it's a small pattern that reveals whether you actually think about partial failure

## How It Works

- The write path: business tables + outbox row committed together; the relay tails the outbox and publishes
- Relay implementations: polling publisher vs log-based CDC (Debezium reading the WAL/binlog) — latency and load compared
- Delivery semantics: at-least-once out of the box, consumer-side dedup via event IDs — link to the idempotency chapter

## Variations & Alternatives

- Change data capture as the generalized form: streaming every table change, outbox as a curated event contract on top
- Listen-to-yourself and event-sourcing-first designs where the event is the write
- Kafka transactions as an alternative when both writes live in Kafka's world

## Where It Shows Up in Interviews

- Any "update DB and notify other services" flow: order events, search-index sync, cache invalidation feeds
- The pointed question: "what if the service crashes between the DB commit and the publish?"
- Feeding sagas and materialized views reliably

## Trade-offs & Failure Modes

- Outbox table growth and cleanup; publish lag under relay backpressure
- Event ordering guarantees per aggregate (partition by aggregate ID, single relay per partition)
- CDC operational surface: connector failures, schema changes breaking serialization, snapshot storms

## Interview Follow-up Questions

- 5-7 pushes: exactly-once claims scrutinized, ordering across aggregates, outbox vs direct Kafka transaction
- Each with a 1-3 sentence model answer

## Resources

- microservices.io outbox page, Debezium outbox-event-router docs
- A Stripe/Shopify-style post on reliable event publishing and DDIA's "keeping systems in sync" section
