---
title: "Build a Rate Limiter with Redis"
description: "Implement fixed-window, sliding-window, and token-bucket limiters as atomic Lua scripts, then load-test them locally."
order: 5
status: stub
chapterType: hands-on
difficulty: intermediate
tags: [redis, rate-limiting, lua, lab]
---

## What & Why

- "Design a rate limiter" is a top-5 interview question; having built three algorithms makes the trade-off discussion effortless.
- Atomicity is the crux — this lab shows why naive GET/INCR check-then-act races, and how Lua/EVAL fixes it.

## How It Works

- The three algorithms mapped to Redis: INCR+EXPIRE fixed window, ZSET sliding log, hash-based token bucket with lazy refill.
- Why each check-and-decrement must be one atomic script; returning retry-after metadata to callers.

## Mac Setup (Apple Silicon / Homebrew)

- Reuse the brew Redis from the data-structure lab; `brew install oha` (or `hey`/`wrk`) for load generation.
- A minimal HTTP wrapper in your language of choice (Node/Go/Python) fronting the limiter scripts.

## Step-by-Step Lab

- Implement fixed window with INCR/EXPIRE; hammer the boundary with oha and demonstrate the 2x burst at window edges.
- Implement the sliding-window log with ZADD/ZREMRANGEBYSCORE/ZCARD in Lua; verify boundary smoothness, measure memory per client.
- Implement token bucket in Lua (stored tokens + last-refill timestamp); confirm burst allowance and steady-state rate.
- Race test: fire concurrent requests at limit-1 remaining quota and prove the Lua version never over-admits where the naive version does.

## Variations & Alternatives

- Sliding-window counter (two-bucket interpolation) as the memory-cheap middle ground.
- Local in-process token buckets synced to Redis for hot paths; comparison with API-gateway built-ins.

## Where It Shows Up in Interviews

- The full rate-limiter design question: algorithm choice, atomicity, multi-node behavior, fail-open vs fail-closed.

## Trade-offs & Failure Modes

- Redis down: fail-open (availability) vs fail-closed (protection) — who decides, per endpoint.
- Sliding log memory blowup under attack traffic; clock reliance and TTL hygiene.

## Interview Follow-up Questions

- How does your limiter behave across 5 API-gateway replicas? Where does the state live and what's the latency cost?
- What happens at exactly the window boundary in fixed-window, and which algorithm fixes it?

## Resources

- Curated links: Cloudflare/Stripe/Figma rate-limiting engineering posts, Redis EVAL docs, redis-cell module.
