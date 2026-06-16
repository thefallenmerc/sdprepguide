---
title: "Retries, Backoff & Jitter"
description: "Retrying safely: exponential backoff, full jitter, retry budgets, and the retry-storm anti-pattern."
order: 2
status: stub
chapterType: pattern
difficulty: intermediate
tags: [retries, exponential-backoff, jitter, idempotency]
companies: [AWS, Google, Stripe, Ola]
---

## What & Why

- Retries mask transient failures but amplify load exactly when the system is weakest — the double-edged sword.
- Naive synchronized retries create retry storms that turn a blip into an outage.

## How It Works

- Exponential backoff math; capped backoff; full vs equal jitter (the AWS analysis) to decorrelate clients.
- Retry budgets (e.g., ≤10% extra load) and token buckets instead of fixed per-request counts.
- Only retry idempotent operations, or make them idempotent with keys.

## Variations & Alternatives

- Client-side vs server-side (queue redelivery) retries; hedged requests for tail latency instead of failure.
- Circuit breakers + retries: breaker decides IF, backoff decides WHEN.

## Where It Shows Up in Interviews

- Every external call in a design: interviewers listen for jitter and idempotency unprompted.
- Root-causing "the outage got worse when clients retried" scenarios.

## Trade-offs & Failure Modes

- Retry amplification through layered services (3 layers × 3 retries = 27×).
- Retrying non-idempotent writes causing duplicates; work amplification on timeouts where the request actually succeeded.

## Interview Follow-up Questions

- 5-8 pushes: retries at which layer, computing worst-case amplification, retry-after headers, giving up strategies (DLQ vs error).

## Resources

- AWS Architecture Blog "Exponential Backoff and Jitter", Google SRE book cascading failures chapter, Stripe idempotency post, Finagle retry budget docs.
