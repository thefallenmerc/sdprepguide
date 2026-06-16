---
title: "Rate Limiting Algorithms"
description: "Token bucket, leaky bucket, fixed and sliding windows — the algorithms, their burst behavior, and distributed enforcement."
order: 6
status: stub
chapterType: pattern
difficulty: intermediate
tags: [rate-limiting, token-bucket, leaky-bucket, sliding-window, redis]
companies: [Stripe, Cloudflare, GitHub, Razorpay]
---

## What & Why

- What limits protect: capacity (overload), fairness (noisy neighbors), abuse (scraping, credential stuffing), and cost (per-tenant quotas)
- The design axes: what you key on (user, IP, API key, endpoint), where you enforce (edge, gateway, service), and what you do on breach (429 + Retry-After, queue, degrade)
- Why it's a top-5 interview question: "design a rate limiter" is a complete HLD problem in miniature

## How It Works

- Token bucket: refill rate + burst capacity — the default choice; leaky bucket as its smoothing dual (output shaping vs burst allowance)
- Window families: fixed window (cheap, boundary-burst flaw — 2x at the seam), sliding log (exact, memory-heavy), sliding window counter (the weighted interpolation compromise)
- Distributed enforcement: centralized counters in Redis (atomic Lua for check-and-decrement), local buckets with async sync, and the accuracy-vs-latency spectrum

## Variations & Alternatives

- Stripe/GitHub-style tiered limits: per-key + per-endpoint + global, with cost-weighted requests (GraphQL point systems)
- Concurrency limits (max in-flight) vs rate limits — different failure modes they catch
- Adaptive/feedback-driven limiting bordering on load shedding (next chapter); GCRA as the elegant leaky-bucket formulation

## Where It Shows Up in Interviews

- The direct design question: expected to cover algorithm choice, Redis data model, atomicity, and multi-node behavior
- As a component in every public-API design: "how do you stop one client from taking the system down?"
- Client-side etiquette follow-up: honoring Retry-After, exponential backoff with jitter

## Trade-offs & Failure Modes

- Fixed-window seam bursts; sliding-log memory at high QPS; token-bucket burst tuning as a product decision
- The Redis dependency: fail-open vs fail-closed when the limiter store is down — and the race conditions of non-atomic check-then-set
- Hot-key contention on global limits; clock skew across enforcement nodes

## Interview Follow-up Questions

- 6-8 pushes: implement token bucket in Redis atomically, why sliding-window-counter approximates well, limiter for 10M keys, fail-open defense
- Each with a 1-3 sentence model answer

## Resources

- Stripe's "Scaling your API with rate limiters" post, Cloudflare's sliding-window approach write-up
- The GCRA explainer from Brandur and Kong/Envoy rate-limit plugin docs
