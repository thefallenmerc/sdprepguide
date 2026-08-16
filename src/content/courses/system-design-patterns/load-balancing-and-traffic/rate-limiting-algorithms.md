---
title: "Rate Limiting Algorithms"
description: "Token bucket, leaky bucket, fixed and sliding windows, and GCRA — the exact refill math, burst semantics, memory cost, and atomic distributed enforcement."
order: 6
status: complete
chapterType: pattern
difficulty: intermediate
tags: [rate-limiting, token-bucket, leaky-bucket, sliding-window, gcra, redis]
companies: [Stripe, Cloudflare, GitHub, Razorpay, Kong]
---

## What & Why

A rate limiter answers one question, evaluated on every request: **"is this request allowed right now, or rejected?"** The interesting part is *how* you decide, because the naive answer — "count requests per second" — hides a family of algorithms with materially different **burst behavior**, **memory cost**, **accuracy**, and **atomicity requirements**.

This chapter is about the algorithms themselves — the counters, the math, and the exact semantics — not the service around them. For the full system-design treatment (keying strategy, edge-vs-gateway placement, `429` + `Retry-After`, multi-tenant quotas, fail-open policy), see [Design a Rate Limiter](/courses/system-design/foundational-problems/design-a-rate-limiter/). Here we go one level deeper on the five algorithms every senior candidate is expected to be able to derive, diagram, and compare on a whiteboard.

The axes that separate them:

- **Burst allowance** — does the algorithm permit a short spike above the average rate, or strictly smooth output?
- **Boundary accuracy** — can a client sneak 2× the limit around a time boundary?
- **Memory per key** — one integer, one timestamp, or a list of every request?
- **Atomicity** — how hard is the read-modify-write to make correct under concurrency?

> **Interview tip:** Almost every candidate names "token bucket" and "sliding window." What separates a staff-level answer is stating the *refill math*, the *fixed-window seam flaw numerically*, and *why the check-and-decrement must be atomic*. Lead with the mechanism, not the name.

## How It Works

### Token bucket — the default

A bucket holds up to `B` tokens (the **burst capacity**). Tokens refill at a constant rate `r` tokens/second. Each request removes one token (or `cost` tokens for weighted requests); if the bucket has enough, the request is **allowed**, otherwise **rejected**. The bucket never holds more than `B`.

The key trick is **lazy refill** — you don't run a background timer per key. You store `(tokens, last_refill_ts)` and compute the refill on access:

```
now      = current_time()
elapsed  = now - last_refill_ts
tokens   = min(B, tokens + elapsed * r)     # accrue, capped at capacity
last_refill_ts = now
if tokens >= cost:
    tokens -= cost
    allow
else:
    reject   # optionally: retry_after = (cost - tokens) / r
```

```mermaid
flowchart LR
    R[Refill: r tokens/s] -->|adds up to B| Bucket[(Token bucket<br/>capacity B)]
    Req[Request<br/>cost = 1] -->|take 1| Bucket
    Bucket -->|tokens >= 1| Allow[Allow]
    Bucket -->|tokens < 1| Reject[Reject 429]
```

**Burst semantics:** a client that has been idle accumulates up to `B` tokens, so it can fire `B` requests instantly, then is throttled to the steady rate `r`. This is usually what you *want* for APIs — bursty-but-bounded clients are legitimate. Tuning `B` versus `r` is a product decision: `r = 10/s, B = 10` allows a 10-request spike; `r = 10/s, B = 100` tolerates a 100-request spike after idle.

**Refill math example:** `r = 5/s`, `B = 5`. Bucket full at t=0; client spends all 5 (bucket → 0). At t=0.6s, refill = `0.6 * 5 = 3` tokens → 3 available. The client averages 5/s over any long window but never exceeds `B` in a single instant.

### Leaky bucket — the two interpretations

"Leaky bucket" is ambiguous in interviews because it names **two different constructs**. Say which you mean.

**1. Leaky bucket as a queue (traffic shaper).** Requests enter a FIFO queue of size `Q`; a worker drains ("leaks") them at a fixed rate `r`. Output is perfectly smooth regardless of input burstiness. If the queue is full, new requests are dropped. This *shapes* output — downstream sees a constant rate — but adds **latency** (queued requests wait) and needs real buffer memory. Used where the protected resource cannot absorb bursts at all (e.g., a legacy system with a hard concurrent-write ceiling).

**2. Leaky bucket as a meter.** No real queue — a counter representing the "water level" rises by 1 per request and leaks at rate `r`. A request is allowed only if the level after incrementing stays under capacity. This is mathematically the **mirror image of token bucket**: token bucket counts *available* capacity refilling upward; leaky-bucket-as-meter counts *consumed* capacity leaking downward. For the same `r` and capacity they admit the same requests. GCRA (below) is the elegant single-timestamp form of this meter.

```mermaid
flowchart LR
    subgraph Queue[As a queue - shaper]
        In1[Bursty in] --> Buf[FIFO buffer Q] --> Out1[Smooth out at r]
    end
    subgraph Meter[As a meter - mirror of token bucket]
        In2[Request] --> Lvl[Level += 1, leak at r] --> Chk{level <= cap?}
        Chk -->|yes| A2[Allow]
        Chk -->|no| D2[Drop]
    end
```

> **Deep dive:** The distinction that scores points: token bucket allows bursts (spend accumulated tokens at once); leaky-bucket-*as-queue* eliminates bursts (smooths output, at the cost of latency and buffering). They solve opposite problems — burst *tolerance* vs burst *removal*. Leaky-bucket-*as-meter* and token bucket are the same admission decision expressed from opposite directions.

### Fixed window — cheap, but seam-flawed

Divide time into fixed windows (e.g., each wall-clock minute). Keep one counter per key per window; increment on each request; reject when it exceeds the limit `L`. At the window boundary the counter resets to zero. Storage is a single integer with a TTL — the cheapest option.

The flaw is the **boundary burst**. Because each window resets independently, a client can place `L` requests in the last instant of one window and `L` more in the first instant of the next — **2L requests within a span shorter than one window**, violating the intended rate.

**Numerically:** limit `L = 100`/min. At `10:00:59.9` the client sends 100 (fills window `10:00`); at `10:01:00.1` it sends 100 more (fills window `10:01`). That's **200 requests in ~0.2s** across a boundary treated as a hard reset — a 2× burst the limit was meant to prevent.

### Sliding window log — exact, memory-heavy

Store a **timestamp for every request** in a per-key sorted set. On each request: drop timestamps older than `now - window`, count what remains, and allow only if the count `< L`. This is **exact** — the count is the true number of requests in the trailing `window` at any instant, no boundary artifact.

The cost is memory and CPU: you store up to `L` timestamps **per key**. Cost math: `L = 1000` requests/min, `1M` active keys, ~16 bytes per entry (score+member overhead is higher in practice, but as a floor) → `1000 * 1M * 16 B = 16 GB` just for the logs, plus the O(log N) trimming per request. It's precise but rarely justifiable at scale — reserve it for low-`L`, high-value limits (e.g., 5 login attempts / hour).

### Sliding window counter — the weighted approximation

The workhorse compromise: keep the fixed-window counters for the **current** and **previous** window, and **interpolate** by how far into the current window you are. Estimated count:

```
weight     = (window - elapsed_in_current) / window     # fraction of prev window still "in view"
estimate   = current_count + previous_count * weight
allow if estimate < L
```

**Worked example:** `L = 100`/min. Previous minute saw 90 requests; current minute so far 20; we are 30s (50%) into the current minute. `estimate = 20 + 90 * 0.5 = 65 < 100` → allow. As the current window advances, the previous window's weight decays linearly to 0, smoothly retiring its influence instead of resetting at a seam.

**Error bound:** the approximation assumes the previous window's requests were spread *uniformly*. The worst case is when they were all clustered at the window's end; the estimate can then under- or over-count, but the error is bounded and small — Cloudflare reported ~0.003% of requests wrongly allowed/denied in production, with a rounding error under a few percent of `L`. You trade the fixed-window 2× seam flaw for a bounded few-percent error, using just **two integers per key** instead of `L` timestamps. This is the algorithm most production API limiters actually ship.

### GCRA — the single-timestamp formulation

The **Generic Cell Rate Algorithm** (from ATM networking) implements leaky-bucket-as-meter storing **one value per key**: the **Theoretical Arrival Time** (`TAT`) — the earliest time the *next* request should arrive to stay within rate. Define the emission interval `T = 1/r` (spacing between requests at the steady rate) and burst tolerance `τ = (B-1) * T`.

```
if now < TAT - τ:                 # arrived too early, even accounting for burst
    reject
    retry_after = TAT - τ - now
else:
    TAT = max(now, TAT) + T       # advance the theoretical arrival time
    allow
```

One timestamp per key, O(1), no window boundaries, exact burst semantics equivalent to a token bucket of capacity `B` — this is why Redis's `redis-cell` module and many gateways (Envoy, Kong) use GCRA. The `retry_after` falls out of the math for free, which fixed/sliding windows can't cleanly give you.

### Comparison table

| Algorithm | Memory / key | Burst behavior | Accuracy | Complexity | `Retry-After` |
|---|---|---|---|---|---|
| Token bucket | 1 counter + 1 ts | Allows burst up to `B` | Exact | O(1) | Derivable |
| Leaky bucket (queue) | Buffer of `Q` | Removes burst (smooths) | Exact rate out | O(1) enqueue | Adds latency instead |
| Leaky bucket (meter) | 1 level + 1 ts | Allows burst up to cap | Exact | O(1) | Derivable |
| Fixed window | 1 counter | 2× at the seam | Coarse (boundary flaw) | O(1) | Coarse |
| Sliding window log | up to `L` timestamps | Exact, no burst artifact | Exact | O(log N) trim | Exact |
| Sliding window counter | 2 counters | Bounded ~few % error | ~Approximate | O(1) | Estimable |
| GCRA | 1 timestamp | Allows burst up to `B` | Exact | O(1) | Exact, free |

### Atomicity requirements

Every algorithm above is a **read-modify-write**: read the counter/timestamp, decide, write the new value. Across many limiter nodes hitting a shared store, a non-atomic check-then-set races — two nodes both read `tokens = 1`, both allow, and you've admitted 2 requests against a limit of 1. The fix is to make the whole decision atomic **on the store**. In Redis, a Lua script executes atomically on a single shard:

```lua
-- KEYS[1] = bucket key; ARGV: now, rate, capacity, cost
local state = redis.call('HMGET', KEYS[1], 'tokens', 'ts')
local tokens = tonumber(state[1]) or tonumber(ARGV[3])   -- default: full
local ts     = tonumber(state[2]) or tonumber(ARGV[1])
local elapsed = math.max(0, tonumber(ARGV[1]) - ts)
tokens = math.min(tonumber(ARGV[3]), tokens + elapsed * tonumber(ARGV[2]))
local cost = tonumber(ARGV[4])
local allowed = tokens >= cost
if allowed then tokens = tokens - cost end
redis.call('HMSET', KEYS[1], 'tokens', tokens, 'ts', ARGV[1])
redis.call('PEXPIRE', KEYS[1], math.ceil(tonumber(ARGV[3]) / tonumber(ARGV[2]) * 1000))
return { allowed and 1 or 0, tokens }
```

The script does refill, check, decrement, and TTL in one atomic step — no separate `GET`/`SET` window for a race. `INCR` with `EXPIRE` covers fixed window atomically; sorted-set `ZREMRANGEBYSCORE` + `ZADD` + `ZCARD` in one script covers the sliding log. The universal rule: **the admission decision and the state mutation must be one atomic operation**, or the limit leaks under concurrency.

## Variations & Alternatives

- **Cost-weighted / point-based limiting.** Not every request costs 1. GitHub's GraphQL API and Stripe assign each call a point cost; the bucket decrements by `cost`. Token bucket and GCRA handle this natively (`tokens -= cost`); windows need the counter to increment by `cost`.
- **Concurrency limits (max in-flight)** are a *different* control: they cap simultaneously-executing requests (a semaphore), not the arrival rate. They catch slow-request pile-ups that a rate limit misses, and vice-versa — many systems run both.
- **Tiered composition.** Real limiters evaluate several buckets per request (per-API-key, per-endpoint, global), rejecting if *any* is exhausted. Each tier is one of the algorithms above; the composition is an AND.
- **Adaptive limiting** adjusts `r` from a feedback signal (latency, error rate, queue depth), shading into [backpressure and load shedding](/courses/system-design-patterns/load-balancing-and-traffic/backpressure-and-load-shedding/) — where the goal shifts from "enforce a fixed quota" to "protect the system dynamically."

## Where It Shows Up in Interviews

- **The direct "design a rate limiter" problem** — algorithm choice is the core of the middle third; you're expected to defend token bucket vs sliding window counter and justify the Redis data model and atomicity. The service architecture around it lives in [Design a Rate Limiter](/courses/system-design/foundational-problems/design-a-rate-limiter/).
- **As a component in every public-API design** — "how do you stop one tenant from taking the system down?" Name the algorithm, the key, and the store.
- **Behind gateways** — "how does [the API gateway](/courses/system-design-patterns/load-balancing-and-traffic/api-gateway-and-reverse-proxy/) enforce quotas across N replicas?" leads straight to centralized atomic counters vs local buckets with async sync.

## Trade-offs & Failure Modes

- **Fixed-window seam burst** — the 2× flaw above; never propose fixed window for a limit that must be tight without noting it.
- **Sliding-log memory** — `O(L)` per key explodes at high `L` × many keys; bounded value only for small `L`.
- **Token-bucket burst tuning** — set `B` too high and a limiter "protecting" a service still admits a crippling spike after idle; `B` is a real capacity decision, not a default.
- **The store as a dependency and hot key.** A global limit is a single hot key — every request contends on one Redis shard, and cross-node clock skew perturbs lazy-refill math. Mitigate with local buckets synced asynchronously or sharded sub-limits summed periodically.
- **Fail-open vs fail-closed.** When the limiter store is unreachable, allow all traffic (fail-open — availability over protection, risks overload) or reject all (fail-closed — protection over availability, risks an outage from a Redis blip)? No universal answer; state the choice per limit — auth endpoints often fail closed, read APIs fail open.

> **Pitfall:** A non-atomic "GET count; if under limit, INCR" is the single most common correctness bug. Under concurrency both callers read the same sub-limit value and both proceed. Always collapse the decision into one atomic server-side operation (Lua script, atomic `INCR`, or a store with native rate primitives).

## Interview Follow-up Questions

**Q: Implement token bucket in Redis atomically — why can't you use GET then SET?**
Because two nodes can both read the same token count, both decide "allowed," and both decrement — admitting more than the limit. Wrap refill+check+decrement in a single Lua script (or use `redis-cell`'s GCRA command); Redis runs the script atomically on the shard, closing the race.

**Q: Why does the sliding window counter approximate well?**
It weights the previous window's count by the fraction still inside the trailing window, assuming uniform distribution within that window. Real traffic deviates from uniform, but the resulting error is bounded to a few percent of the limit (Cloudflare measured ~0.003% misclassified requests) — vastly better than the fixed-window 2× seam, at the cost of only two integers per key.

**Q: Design a limiter for 10M keys — which algorithm and why?**
Sliding window counter or GCRA: both are O(1) time and O(1) memory per key (two ints / one timestamp), so 10M keys is single-digit GB in Redis with TTLs pruning idle keys. Sliding-window-log is disqualified — its O(L) per-key memory would blow up.

**Q: How do you give clients an accurate `Retry-After`?**
Token bucket / GCRA give it from the math: time until enough tokens refill = `(cost - tokens) / r`, or `TAT - τ - now` for GCRA. Fixed and sliding windows can only return "time to window reset," which is coarser. This is a concrete reason to prefer bucket-family algorithms for developer-facing APIs.

**Q: Token bucket vs leaky bucket — when each?**
Token bucket when bursts are legitimate and you want to allow bounded spikes (most APIs). Leaky-bucket-as-queue when the protected resource cannot tolerate bursts at all and you'd rather add latency by smoothing output to a constant rate. Leaky-bucket-as-meter is just token bucket's mirror — same admission decision.

**Q: How do you rate-limit across many nodes without a hot central key?**
Give each node a local token bucket holding a slice of the global budget and reconcile asynchronously (periodically redistribute unused allowance). You trade exactness for latency and blast radius — slightly over/under the global limit, but no per-request round-trip to one hot shard. Use a strict central atomic counter only when the limit must be exact.

**Q: A GraphQL query costs more than a REST call — how do you limit fairly?**
Cost-weighted limiting: assign each request a point cost (query complexity) and decrement the bucket by `cost` instead of 1. Token bucket and GCRA support this directly — it's why point-based systems (GitHub GraphQL) use bucket semantics, not request counts.

## Resources

- [Stripe — Scaling your API with rate limiters](https://stripe.com/blog/rate-limiters) — production rationale for layering token buckets (per-key, per-endpoint, load-shedder) and why bursts are allowed; the canonical industry write-up.
- [Cloudflare — How we built rate limiting capable of scaling to millions of domains](https://blog.cloudflare.com/counting-things-a-lot-of-different-things/) — the sliding-window-counter derivation with the real-world error measurement (~0.003%) that justifies the approximation.
- [Brandur Leach — Rate limiting, cells, and GCRA](https://brandur.org/rate-limiting) — the clearest GCRA explainer, deriving the single-timestamp `TAT` formulation and mapping it to `redis-cell`.
- [Kong — How to design a scalable rate limiting algorithm](https://konghq.com/blog/engineering/how-to-design-a-scalable-rate-limiting-algorithm) — gateway-side view comparing fixed/sliding/bucket trade-offs with the distributed-counter concerns.
- [Figma — An alternative approach to rate limiting](https://www.figma.com/blog/an-alternative-approach-to-rate-limiting/) — a real token-bucket-in-Redis implementation with the Lua atomicity discussion and lock-free reasoning.
- [Redis — redis-cell (GCRA module)](https://github.com/brandur/redis-cell) — the `CL.THROTTLE` command implementing GCRA atomically; reading its interface makes the single-timestamp formulation concrete.
