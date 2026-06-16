---
title: "Idempotency"
description: "The retry-safety pattern behind every payment API: idempotency keys, dedup stores, and designing naturally idempotent operations."
order: 9
status: stub
chapterType: pattern
difficulty: intermediate
tags: [idempotency, retries, dedup, payments, api-design]
companies: [Stripe, PayPal, Razorpay, Amazon]
---

## What & Why

- The ambiguous-failure premise: a timed-out request may or may not have executed — retrying is only safe if repeats are harmless
- Definition with precision: f(f(x)) = f(x) at the effect level — same request replayed yields the same outcome and one side effect
- The canonical example: Stripe's Idempotency-Key header preventing double charges

## How It Works

- Idempotency-key flow: client generates a key per logical operation, server checks a dedup store, executes once, caches the response, replays it on retry
- The atomicity requirement: recording the key and executing the effect must be atomic (same transaction or conditional write) — otherwise you've rebuilt the dual-write bug
- Key scoping and TTLs: per endpoint + client, retention windows, handling concurrent duplicates (in-flight locking or 409/retry)

## Variations & Alternatives

- Naturally idempotent designs: absolute updates (set balance vs increment), conditional writes (If-Match, version checks), UPSERTs keyed on natural IDs
- Consumer-side dedup in messaging (event ID tables) as the same pattern at-least-once delivery forces everywhere
- Exactly-once claims decomposed into at-least-once + idempotency — link to the next chapter

## Where It Shows Up in Interviews

- Payment, order, and booking APIs — "how do you prevent double charge on retry?" is near-universal
- Queue consumers: processing a redelivered message safely
- Webhook receivers and third-party integrations

## Trade-offs & Failure Modes

- Dedup-store sizing and eviction: an evicted key means a replay executes twice
- Response caching for non-deterministic operations; what to return when the original is still in flight
- Distributed dedup stores introduce their own consistency questions (use conditional writes, not read-then-write)

## Interview Follow-up Questions

- 6-8 pushes: design the dedup table schema, concurrent same-key requests, idempotency across a saga's steps
- Each with a 1-3 sentence model answer

## Resources

- Stripe's idempotency blog post and API docs, AWS Builders' Library "Making retries safe with idempotent APIs"
- Brandur Leach's "Implementing Stripe-like idempotency keys in Postgres"
