---
title: "Design a Rate Limiter"
description: "Distributed rate limiting: five algorithms compared, Redis+Lua atomicity, race conditions, and fail-open vs fail-closed."
order: 2
status: complete
chapterType: problem
difficulty: intermediate
tags: [rate-limiting, redis, distributed-systems]
companies: [Stripe, Amazon, Cloudflare, Atlassian]
---

## Problem Statement

Design a rate limiter that caps how many requests a client may make in a time window — e.g., 100 requests/minute per API key — returning `429 Too Many Requests` beyond the cap. Every serious API (Stripe, GitHub, Cloudflare) runs one to protect backends, enforce pricing tiers, and blunt abuse. The interview tests three things: whether you know the standard algorithms and their *actual* differences, whether you can make counting atomic across a fleet of gateway nodes, and what happens when the limiter itself fails.

## Functional Requirements

- **Enforce limits** per key — client ID, API key, IP, or user — with configurable rules (e.g., `100 req/min per api_key on POST /payments`).
- **Multiple rules** may apply to one request (per-user AND per-IP AND per-endpoint); the request passes only if all pass.
- **Informative rejection:** `429` with `Retry-After` and rate-limit headers, so well-behaved clients can back off instead of hammering.
- **Dynamic configuration:** operators change rules without redeploying gateways.
- **Server-side, not client-side:** client-side throttling (SDK backoff) is a courtesy, trivially bypassed by anyone malicious; enforcement must live server-side. Say this distinction out loud.

**Where in the stack?** Options: in each application service (duplicated logic, polyglot pain), a standalone sidecar/service (flexible, extra hop), or **in the API gateway** — the standard choice: it kills bad traffic before any backend and centralizes rules. We design for the gateway, backed by a shared counter store.

## Non-Functional Requirements

- **Low latency:** the limiter sits on *every* request; budget < 2–3 ms added p99.
- **Accuracy:** small over-admission (a few %) is acceptable for most APIs; billing-grade enforcement needs stricter guarantees — clarify which with the interviewer.
- **Fault tolerance:** the limiter must not become the outage. Define fail-open vs fail-closed behavior explicitly (deep dive below).
- **Scalability:** millions of distinct keys, hundreds of thousands of decisions/sec, across N stateless gateway nodes that must agree on counts.
- **Memory-bounded:** state per tracked key must be small and self-expiring.

## Capacity Estimation

Work the numbers step by step.

**Decision throughput.** 10M DAU, average 50 requests/user/day:

```
10M × 50 = 500M requests/day
500M / 86,400 s ≈ 5,800 req/s average;  peak (×5) ≈ 29,000 req/s
```

Every request needs a limit decision → the counter store must sustain ~30K ops/s peak. One Redis node does 100K+ simple ops/s, so a small clustered deployment covers it with headroom; we cluster for availability and key distribution, not raw throughput. Each decision is one Lua script call — a single round trip, not 3–4 commands.

**State size.** Counter-based algorithms (token bucket / sliding window counter) need per active key roughly:

```
key string (~40 B) + 2 numbers (count/tokens + timestamp, ~16 B) + Redis overhead (~50 B)
≈ ~100 B per key
10M daily-active keys × 100 B ≈ 1 GB
```

Fits in one Redis node's RAM easily. Contrast: **sliding window log** stores every request timestamp:

```
Key allowing 100 req/min, fully utilized: 100 entries × ~20 B ≈ 2 KB per key
10M keys × 2 KB ≈ 20 GB — 20× more, and O(limit) per key.
```

That arithmetic is *why* the log algorithm is reserved for low-volume, high-precision limits.

**Bandwidth.** ~30K ops/s × ~200 B request+response ≈ 6 MB/s to Redis — negligible; latency (round trips) is the constraint, not bytes.

## API Design

The limiter's public surface is mostly HTTP response semantics, per the IETF RateLimit headers draft plus the de-facto `X-RateLimit-*` convention:

```http
HTTP/1.1 200 OK
X-RateLimit-Limit: 100
X-RateLimit-Remaining: 37
X-RateLimit-Reset: 1755324000
```

```http
HTTP/1.1 429 Too Many Requests
Retry-After: 23
X-RateLimit-Limit: 100
X-RateLimit-Remaining: 0
X-RateLimit-Reset: 1755324023
{ "error": { "code": "rate_limited",
             "message": "Limit 100 req/min exceeded for key ak_live_x1.",
             "retry_after_seconds": 23 } }
```

Return headers on **success too** — clients can then self-throttle before hitting the wall (this is how Stripe and GitHub do it).

**Internal check API** (gateway → limiter library/sidecar):

```
allow(key: "user:42|POST:/payments", cost: 1)
→ { allowed: true, remaining: 37, reset_at: 1755324000, rule_id: "payments-per-user" }
```

`cost` supports weighted limits (a batch call consuming 10 tokens).

**Rules config** (operator-facing, stored centrally):

```yaml
- id: payments-per-user
  match: { path: "/payments", method: POST }
  key: user_id
  limit: 100
  window: 60s
  algorithm: sliding_window_counter
```

> **Interview tip:** Mentioning that limit headers appear on 200s, not just 429s, signals you've operated a real public API rather than only read about them.

## Data Model

Rate limiter "data" is two very different things:

**Counter state** (hot, ephemeral, in Redis) — token bucket per key:

```
Key:   rl:{tb}:{rule_id}:{client_key}     e.g. rl:tb:payments:user:42
Value: HASH { tokens: 63.4, last_refill_ms: 1755323977123 }
TTL:   2 × window  (idle keys self-evict; memory stays bounded)
```

Sliding window counter per key: two integer buckets, `rl:swc:{rule}:{key}:{window_start}`, each with TTL = 2 × window. The `{…}` hash-tag around a shard key keeps a key's state on one Redis Cluster node so Lua scripts stay single-node atomic.

**Rules** (cold, durable, in a config store — Postgres/etcd/S3-backed):

```sql
CREATE TABLE rate_limit_rules (
  id         TEXT PRIMARY KEY,
  match_expr JSONB   NOT NULL,   -- path/method/tier matchers
  key_expr   TEXT    NOT NULL,   -- user_id | api_key | ip
  limit_n    INT     NOT NULL,
  window_s   INT     NOT NULL,
  algorithm  TEXT    NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);
```

Gateways never query this table per request — they hold an in-memory snapshot refreshed by a propagation pipeline (deep dive below).

## High-Level Design

```mermaid
flowchart LR
  C[Client] --> GW[API Gateway\n+ limiter middleware]
  GW -->|allowed| S[Backend services]
  GW -->|denied| R429[429 + Retry-After]
  GW --> L1[Local in-memory\ncache & hot-key guard]
  GW <-->|Lua script, 1 RTT| RC[(Redis Cluster\ncounters, TTL'd)]
  CFG[(Rules store)] --> CP[Config service]
  CP -.push/poll.-> GW
  RC -.metrics.-> M[Monitoring & top-K\nabuse detection]
```

Gateways are stateless; all shared counting lives in Redis Cluster; rules flow through a config-propagation path that is completely off the request path.

### Algorithms in depth

**Token bucket** — bucket of capacity B refills at r tokens/sec; each request takes a token; empty bucket → reject. Two parameters give you both *rate* and *burst*. Refill is computed lazily from `last_refill` — no background timers.

```mermaid
flowchart TD
  A[Request arrives] --> B["elapsed = now − last_refill\ntokens = min(B, tokens + elapsed × r)"]
  B --> C{tokens ≥ cost?}
  C -->|yes| D[tokens −= cost → ALLOW]
  C -->|no| E[REJECT 429\nRetry-After = deficit ÷ r]
```

*Pros:* allows controlled bursts (real traffic is bursty); tiny state (2 numbers); industry default (Stripe, AWS API Gateway). *Cons:* two knobs to tune; "100/min" phrasing maps less literally than a window.

**Leaky bucket** — requests join a FIFO queue drained at a constant rate; full queue → reject. *Pros:* perfectly smooth outflow — ideal when the *downstream* needs a constant rate (shaping calls to a fragile third party). *Cons:* queued requests add latency; bursts wait rather than pass; queue state per key. It's a traffic *shaper*; token bucket is a *policer* — know which the problem needs.

**Fixed window counter** — `INCR` a counter for the current window (`user:42:09:41`); reject above limit; TTL expires it. *Pros:* simplest possible; one counter. *Cons:* **boundary burst**: 100 requests at 09:41:59 + 100 at 09:42:01 = 200 in two seconds — 2× the intended rate. Fine for coarse internal quotas; wrong for abuse protection.

**Sliding window log** — store every request timestamp in a sorted set; on each request, drop entries older than `now − window`, count the rest. *Pros:* perfectly accurate at any instant. *Cons:* O(limit) memory per key (the 20 GB arithmetic above) and O(log n) ops per request. Use for low-QPS, high-stakes limits (login attempts, OTP sends).

**Sliding window counter** — keep counters for the current and previous fixed windows; estimate:

```
count ≈ curr + prev × (overlap fraction of previous window)
e.g. 15 s into a 60 s window: count ≈ curr + prev × 0.75
```

*Pros:* near-accurate (assumes uniform spread in the previous window — Cloudflare measured only 0.003% of requests wrongly judged across 400M requests), two counters of state, smooths the boundary problem. *Cons:* approximate; slightly harder to explain to a product owner than "100 per minute."

| Algorithm | Burst handling | Accuracy | Memory/key | Best for |
|---|---|---|---|---|
| Token bucket | Allows bursts up to B | Exact (rate) | ~2 numbers | General API limiting (default) |
| Leaky bucket | Queues/smooths | Exact (outflow) | Queue | Shaping calls to fragile downstreams |
| Fixed window | 2× at boundaries | Weak at edges | 1 counter | Coarse internal quotas |
| Sliding log | No overshoot | Perfect | O(limit) | Login/OTP, low-volume precision |
| Sliding counter | Minor approximation | ~99.997% | 2 counters | High-scale edges (Cloudflare-style) |

**Recommendation:** token bucket as the default; sliding window counter where strict window semantics are advertised; sliding log only for security-sensitive low-volume endpoints.

### Redis + Lua implementation sketch

Atomicity is the whole game. `GET` → compute → `SET` from the gateway is a read-modify-write race. A Lua script executes atomically on the Redis node — no interleaving, one round trip:

```lua
-- KEYS[1] = bucket key; ARGV = capacity, refill_rate, now_ms, cost
local b = redis.call('HMGET', KEYS[1], 'tokens', 'ts')
local tokens = tonumber(b[1]) or tonumber(ARGV[1])   -- new key starts full
local ts     = tonumber(b[2]) or tonumber(ARGV[3])
local elapsed = math.max(0, tonumber(ARGV[3]) - ts)
tokens = math.min(tonumber(ARGV[1]), tokens + elapsed * tonumber(ARGV[2]) / 1000)
local allowed = 0
if tokens >= tonumber(ARGV[4]) then
  tokens = tokens - tonumber(ARGV[4]); allowed = 1
end
redis.call('HMSET', KEYS[1], 'tokens', tokens, 'ts', ARGV[3])
redis.call('PEXPIRE', KEYS[1], 120000)               -- idle keys self-evict
return { allowed, tokens }
```

Deploy with `SCRIPT LOAD` + `EVALSHA`. Pass `now_ms` from the caller *consistently* or use Redis `TIME` — mixing gateway clocks with Redis clocks reintroduces skew.

```mermaid
sequenceDiagram
  participant G1 as Gateway A
  participant G2 as Gateway B
  participant R as Redis (Lua, atomic)
  par concurrent requests, same key, 1 token left
    G1->>R: EVALSHA check(user:42)
    G2->>R: EVALSHA check(user:42)
  end
  Note over R: scripts execute serially,<br/>never interleaved
  R-->>G1: allowed=1, tokens=0
  R-->>G2: allowed=0 → 429
```

> **Pitfall:** "I'll use MULTI/EXEC" doesn't fix the race — transactions batch writes but can't branch on a read mid-transaction without WATCH-and-retry loops. Lua (or the newer Redis functions) is the idiomatic answer.

## Deep Dives & Bottlenecks

### Race conditions and distributed counting

With N gateways sharing one key, every correct design funnels the read-modify-write into a single atomic point: the Lua script on the key's home shard (hash-tags pin all of a key's state to one node). The remaining race is *cross-node*: nothing atomic spans two Redis Cluster nodes, so never split one rule's state across nodes. If a single key's decision rate exceeds one shard's capacity, shard the *limit* — give each of k shards `limit/k` (accepting unevenness), or move that key to local enforcement with async reconciliation (below).

### Synchronization and eventual consistency of counters

Strict global accuracy costs a synchronous round trip per request. The relaxation ladder, in decreasing accuracy and cost: (1) **sync Redis per request** — our default, ~1 ms, small over-admission only during failures; (2) **local counters + async flush** — each gateway admits against `limit/N` plus a periodically synced global view, over-admitting by at most the flush interval's traffic; (3) **CRDT-style G-counters** gossiped between nodes (how some service meshes do it) — eventually consistent, no central store, worst accuracy. State the ladder and pick per rule: payments limits ride tier 1; a coarse per-IP DDoS limit can ride tier 2. Cloudflare-scale systems pick (2)/(3) because a cross-datacenter sync hop is unacceptable on the hot path.

### Hot keys

One API key under a credential-stuffing attack generates 200K checks/s against a single Redis shard. Mitigations: **local negative cache** — once a key is limited, the gateway remembers `denied until reset_at` in-process and answers 429s locally, so the *most abusive* keys become the *cheapest* (this inverts the load profile — say that); **batch leasing** — a gateway leases 50 tokens in one call and serves them locally, trading ≤ lease-size accuracy for a 50× drop in Redis ops; **split shards** for legitimately hot keys as above. Detect hot keys with a count-min sketch over decisions.

### Rule config propagation

Operators edit a rule; 500 gateways must converge — without 500 gateways polling Postgres. Rules store → config service publishes a versioned snapshot (S3/etcd) → gateways poll or subscribe (~10 s) and atomically swap an immutable in-memory rules object. Convergence is eventual — briefly, different gateways enforce different limits, harmless for limit *tweaks* but not for emergency blocks, so give `block` rules a pub/sub fast path. Gateways log their rules version; alert on skew > 1 minute. Never let a bad config brick the fleet: validate snapshots; on parse failure keep the last good version.

### Fail-open vs fail-closed

Redis is down or timing out (budget: ~10 ms, then decide). **Fail-open** (admit everything) preserves availability, but the limiter is your abuse shield — an attacker who can degrade Redis unlocks unlimited traffic. **Fail-closed** (reject everything) protects backends but converts a cache outage into a total API outage. The senior answer is *per-rule policy with a local fallback*: fail-open for business quotas, fail-closed for abuse/security rules, and in all cases drop to in-process approximate limiting (each node enforces `limit/N` locally) so "open" is never *unbounded*. Emit a metric the moment fallback engages — silent fail-open is how you discover the outage from the bill.

> **Deep dive:** Stripe has written about exactly this: their limiters fail open by design, paired with load shedders that protect the core, because spuriously rejecting payments is worse than briefly under-limiting.

## Trade-offs

| Decision | Chose | Over | Because | Cost accepted |
|---|---|---|---|---|
| Algorithm (default) | Token bucket | Fixed window | Bursts handled; 2-number state; no boundary 2× | Two tuning knobs |
| Counting | Central Redis + Lua | Local-only counters | Correctness across N gateways, one RTT | ~1 ms/request; Redis on hot path |
| Consistency | Sync per request | Async batch/CRDT | Accuracy at our 30K/s scale is affordable | Doesn't extend to Cloudflare-scale edges |
| Placement | API gateway | Per-service | Stops bad traffic earliest; one implementation | Gateway becomes critical infra |
| Failure mode | Per-rule, local fallback | Blanket fail-open | "Open" bounded by local `limit/N` | More code paths to test |
| Rules distribution | Versioned snapshot, poll/push | Per-request DB read | Config reads off the hot path | ~10 s convergence lag |

## Interview Follow-up Questions

1. **Why does fixed window over-admit 2× and how does sliding window counter fix it?** All of window 1's quota can land in its final second and window 2's in its first second — 2× the rate across the boundary. Sliding window counter weights the previous window's count by its overlap with the trailing 60 s, so the boundary burst is counted against the estimate.

2. **Client retries hammering you after 429s — what do you do?** Return `Retry-After` and limit headers on every response so compliant SDKs back off with jitter; for non-compliant clients the local negative cache makes 429s nearly free to serve, and persistent offenders get escalated to longer bans at the WAF/edge layer.

3. **How would you rate limit by cost rather than count (e.g., GraphQL query complexity)?** Token bucket already supports it: compute a cost for the request (fields, depth, DB reads) and pass it as the token cost. GitHub's GraphQL API works this way — points per query against an hourly point budget.

4. **Redis restarts and loses all counters. Impact?** Buckets are reborn full, so every client gets a one-time burst of at most B extra requests — bounded and brief, which is precisely why we keep limiter state ephemeral rather than durable. If that burst is unacceptable (login limiting), back the sliding log with AOF persistence or accept a short strict-local-limit period after restart.

5. **How do you rate limit unauthenticated traffic where the only key is an IP?** IP keying with care: CGNAT and corporate proxies fold thousands of users behind one IP (over-limiting), and attackers rotate IPs (under-limiting). Use generous per-IP limits purely as an abuse backstop, combine with device/TLS fingerprinting at the edge, and keep tight limits tied to authenticated identity.

6. **Interviewer: "Make it exact — no over-admission ever."** Then every decision must be a linearizable read-modify-write on a single authority per key: single-shard Lua, no local caches, no batch leases, fail-closed. Accept the availability and latency cost, and note that "exact" across multiple regions means cross-region consensus on the hot path — at which point push back on whether the requirement is real.

7. **Where does the limiter sit relative to authentication?** Both orders, different rules: a cheap per-IP limit *before* auth (auth itself is attackable — credential stuffing burns CPU on bcrypt), and per-user/per-key rules *after* auth once identity is known. Saying "both, with different rules" is the senior answer.

8. **How is this different from a circuit breaker or load shedder?** Rate limiting is per-client fairness enforcement, decided on identity; load shedding drops excess load based on *server* health regardless of who sends it; circuit breakers are a *client-side* pattern to stop calling an unhealthy dependency. Mature systems (Stripe's stack) run all three; conflating them is a common mid-level tell.

## Resources

- [Stripe — Scaling your API with rate limiters](https://stripe.com/blog/rate-limiters) — the canonical practitioner post: four limiter/shedder types Stripe runs and why they fail open.
- [Cloudflare — How we built rate limiting capable of scaling to millions of domains](https://blog.cloudflare.com/counting-things-a-lot-of-different-things/) — origin of the sliding window counter approximation and its measured 0.003% error rate.
- [Figma — An alternative approach to rate limiting](https://www.figma.com/blog/an-alternative-approach-to-rate-limiting/) — a clear build-log of choosing sliding window over token bucket, with Redis specifics.
- [Redis Docs — Scripting with Lua](https://redis.io/docs/latest/develop/interact/programmability/eval-intro/) — the atomicity guarantees the implementation sketch relies on.
- [IETF draft — RateLimit header fields for HTTP](https://datatracker.ietf.org/doc/draft-ietf-httpapi-ratelimit-headers/) — the standardization effort behind the response headers in API Design.
- [GitHub Docs — Rate limits for the REST API](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api) — a well-documented real-world scheme including secondary limits and cost-based GraphQL points.
- [ByteByteGo / Alex Xu — Design a Rate Limiter](https://bytebytego.com/courses/system-design-interview/design-a-rate-limiter) — the interview-format treatment; useful as the baseline your answer should exceed.
- [Envoy Proxy — Global rate limiting](https://www.envoyproxy.io/docs/envoy/latest/intro/arch_overview/other_features/global_rate_limiting) — how a production gateway wires local vs global limit services, mirroring this chapter's architecture.
