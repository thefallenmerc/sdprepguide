---
title: "Build a Rate Limiter with Redis"
description: "Implement fixed-window and token-bucket limiters as atomic Lua scripts on Homebrew Redis, prove the naive check-then-act race over-admits, and watch allow/deny flip under a burst."
order: 5
status: complete
chapterType: hands-on
difficulty: intermediate
tags: [redis, rate-limiting, lua, lab, atomicity]
companies: [Cloudflare, Stripe, Amazon, Uber, GitHub, Shopify]
---

## What & Why

"Design a rate limiter" is a top-five interview question, and the difference between a shaky answer and a confident one is having actually built one. This lab has you implement two algorithms as atomic Lua scripts on the Redis you installed in the [Data Structure Lab](/courses/tech-deep-dives/redis/redis-on-macos-data-structure-lab/), then *prove* — with output on your own machine — the one thing candidates most often get wrong: that a naive `GET`-then-`INCR` limiter races under concurrency and over-admits, and that wrapping the decision in a single Lua script fixes it.

The algorithm theory is in [Rate-Limiting Algorithms](/courses/system-design-patterns/load-balancing-and-traffic/rate-limiting-algorithms/) and the full design question in [Design a Rate Limiter](/courses/system-design/foundational-problems/design-a-rate-limiter/); the Redis-shaped recipes are in [Redis Patterns](/courses/tech-deep-dives/redis/redis-patterns/). Here you build and break them. Budget ~40 minutes.

## How It Works

Every rate limiter answers one question atomically: *given this client's recent history, is this request allowed, and what's the new state?* The trap is that "read history, decide, write new state" is three operations, and if another request interleaves between the read and the write, both can read "1 request used" and both write "2" — over-admitting. On Redis you close that gap two ways:

- **`INCR`** is itself atomic, so fixed-window counting needs no script — but the *first-request `EXPIRE`* still needs care.
- **Lua via `EVAL`** runs the whole read-decide-write block as one non-preemptible unit on Redis's single main thread, so nothing interleaves. This is the general tool for token bucket and sliding-window log.

| Algorithm | Redis structure | Property to observe |
| --- | --- | --- |
| Fixed window | `INCR` + `EXPIRE` | 2× burst across a window boundary |
| Token bucket | hash `{tokens, ts}` + Lua refill | controlled burst, steady average |
| (compare) naive GET/INCR | two round-trips | over-admits under concurrency |

The race you'll reproduce in Step 4 is exactly this interleaving — two clients reading the same pre-increment count and both deciding "allowed":

```mermaid
sequenceDiagram
  participant A as Request A
  participant R as Redis
  participant B as Request B
  Note over A,B: limit = 10, current count = 9
  A->>R: GET count → 9
  B->>R: GET count → 9
  Note over A,B: both see 9 < 10 → both decide ALLOWED
  A->>R: INCR → 10
  B->>R: INCR → 11
  Note over A,B: 11 admitted against a limit of 10 (over-admit)
```

Wrapping GET-decide-INCR in one Lua script collapses those two round-trips into a single non-preemptible step, so B can never read A's stale count.

## Mac Setup (Apple Silicon / Homebrew)

Reuse the Redis from the previous lab. If it isn't running:

```bash
brew services start redis
redis-cli ping
```

Expected:

```
PONG
```

You'll drive the scripts from `redis-cli` and from a tiny load generator. Install a simple concurrency tool (`oha`, a Rust HTTP/load tool, or use plain shell `xargs -P` — both shown):

```bash
brew install oha        # optional HTTP load generator
```

Create a working directory for the Lua files:

```bash
mkdir -p ~/redis-ratelimit && cd ~/redis-ratelimit
```

> **Note:** No HTTP server is required to prove atomicity — we drive Redis directly with parallel `redis-cli EVAL` calls, which is a cleaner demonstration than adding a web framework. An optional HTTP wrapper is shown at the end for completeness.

## Step-by-Step Lab

### Step 1 — Fixed window with INCR + EXPIRE

Create `fixed_window.lua`:

```lua
-- KEYS[1] = rate key (e.g. rl:fixed:user123)
-- ARGV[1] = limit (max requests per window)
-- ARGV[2] = window seconds
-- returns {allowed(1/0), current_count, ttl}
local current = redis.call("INCR", KEYS[1])
if current == 1 then
  redis.call("EXPIRE", KEYS[1], tonumber(ARGV[2]))
end
local ttl = redis.call("TTL", KEYS[1])
if current > tonumber(ARGV[1]) then
  return {0, current, ttl}
end
return {1, current, ttl}
```

Setting `EXPIRE` only when `current == 1` is deliberate: it stamps the window's lifetime on the first request and never extends it, so the window is a true fixed interval. Run it five times with a limit of 3 per 10 seconds:

```bash
cd ~/redis-ratelimit
redis-cli DEL rl:fixed:alice
for i in 1 2 3 4 5; do
  redis-cli EVAL "$(cat fixed_window.lua)" 1 rl:fixed:alice 3 10
done
```

Expected output:

```
1) (integer) 1
2) (integer) 1
3) (integer) 10
1) (integer) 1
2) (integer) 2
3) (integer) 10
1) (integer) 1
2) (integer) 3
3) (integer) 10
1) (integer) 0
2) (integer) 4
3) (integer) 10
1) (integer) 0
2) (integer) 5
3) (integer) 10
```

The first three return `1` (allowed); the fourth and fifth return `0` (denied). The limiter works.

### Step 2 — Demonstrate the fixed-window boundary burst

The known weakness: a client can send `limit` requests at the very end of one window and `limit` more at the start of the next — 2× the limit in a short span. Show it:

```bash
redis-cli DEL rl:fixed:bob
# Use a 3s window so the demo is quick; limit 3.
# Fire 3 near the end of the window...
redis-cli EVAL "$(cat fixed_window.lua)" 1 rl:fixed:bob 3 3
redis-cli EVAL "$(cat fixed_window.lua)" 1 rl:fixed:bob 3 3
redis-cli EVAL "$(cat fixed_window.lua)" 1 rl:fixed:bob 3 3
echo "waiting for window to roll..."
sleep 3
# ...then 3 more immediately after it rolls
redis-cli EVAL "$(cat fixed_window.lua)" 1 rl:fixed:bob 3 3
redis-cli EVAL "$(cat fixed_window.lua)" 1 rl:fixed:bob 3 3
redis-cli EVAL "$(cat fixed_window.lua)" 1 rl:fixed:bob 3 3
```

All six return `1` (allowed) — 6 requests admitted in a few seconds against a "3 per window" limit. That burst at the boundary is exactly why sliding-window and token-bucket algorithms exist.

### Step 3 — Token bucket in Lua

Create `token_bucket.lua` — the algorithm most public APIs use, because it allows a controlled burst while enforcing a steady average refill rate:

```lua
-- KEYS[1] = bucket key
-- ARGV[1] = capacity (max tokens / burst size)
-- ARGV[2] = refill_rate (tokens per second)
-- ARGV[3] = now (unix time, seconds, fractional)
-- ARGV[4] = requested tokens (usually 1)
-- returns {allowed(1/0), tokens_remaining}
local capacity   = tonumber(ARGV[1])
local rate       = tonumber(ARGV[2])
local now        = tonumber(ARGV[3])
local requested  = tonumber(ARGV[4])

local data = redis.call("HMGET", KEYS[1], "tokens", "ts")
local tokens = tonumber(data[1])
local ts     = tonumber(data[2])

if tokens == nil then
  tokens = capacity
  ts = now
end

-- refill based on elapsed time, capped at capacity
local elapsed = math.max(0, now - ts)
tokens = math.min(capacity, tokens + elapsed * rate)

local allowed = 0
if tokens >= requested then
  tokens = tokens - requested
  allowed = 1
end

redis.call("HSET", KEYS[1], "tokens", tokens, "ts", now)
redis.call("EXPIRE", KEYS[1], math.ceil(capacity / rate) * 2)
return {allowed, tostring(tokens)}
```

Drive it: capacity 5, refill 1 token/sec. Empty the burst, get denied, wait, get one back:

```bash
cd ~/redis-ratelimit
redis-cli DEL rl:tb:carol
# Fire 6 requests instantly against a bucket of 5
for i in 1 2 3 4 5 6; do
  NOW=$(date +%s.%N)
  redis-cli EVAL "$(cat token_bucket.lua)" 1 rl:tb:carol 5 1 "$NOW" 1
done
```

Expected output:

```
1) (integer) 1
2) "4"
1) (integer) 1
2) "3"
1) (integer) 1
2) "2"
1) (integer) 1
2) "1"
1) (integer) 1
2) "0"
1) (integer) 0
2) "0"
```

The first five drain the burst (tokens 4→0), the sixth is denied. Now wait 2 seconds and try again — the bucket has refilled ~2 tokens:

```bash
sleep 2
NOW=$(date +%s.%N)
redis-cli EVAL "$(cat token_bucket.lua)" 1 rl:tb:carol 5 1 "$NOW" 1
```

Expected (approximately — refill is time-based):

```
1) (integer) 1
2) "1"
```

Allowed again, with ~1 token left after consuming one of the ~2 refilled. Steady-state throughput is now capped at the 1 token/sec refill rate, exactly as designed.

### Step 4 — Prove the race: atomic Lua vs naive check-then-act

This is the money step. First, a **naive** limiter that reads then writes in two separate round-trips. Create `naive_check.sh`:

```bash
#!/bin/bash
# Naive, RACY limiter: GET, decide, INCR — NOT atomic across the two calls.
KEY=$1
LIMIT=$2
current=$(redis-cli GET "$KEY")
current=${current:-0}
if [ "$current" -lt "$LIMIT" ]; then
  redis-cli INCR "$KEY" > /dev/null
  echo "ALLOWED"
else
  echo "DENIED"
fi
```

```bash
chmod +x naive_check.sh
```

Fire 50 requests **concurrently** at a limit of 10 and count how many were allowed:

```bash
redis-cli DEL rl:naive
seq 1 50 | xargs -P 50 -I{} ./naive_check.sh rl:naive 10 | sort | uniq -c
```

Expected output (the exact number varies run to run — that's the bug):

```
  10 DENIED
  40 ALLOWED
```

You asked for a limit of 10 and admitted ~40. The gap between `GET` and `INCR` let many concurrent shells all read a low count and all decide "allowed." Run it a few times — the allowed count jitters, which is the signature of a race.

Now the **atomic** version using the Lua fixed-window script, fired the same way:

```bash
redis-cli DEL rl:atomic
seq 1 50 | xargs -P 50 -I{} redis-cli EVAL "$(cat fixed_window.lua)" 1 rl:atomic 10 60 \
  | paste - - - \
  | awk '{print ($2==1)?"ALLOWED":"DENIED"}' | sort | uniq -c
```

Expected output (stable every run):

```
  40 DENIED
  10 ALLOWED
```

Exactly 10 allowed, 40 denied — every time. The Lua script's read-decide-write ran as one indivisible operation on Redis's single thread, so no two requests saw the same pre-increment count. **This is the atomicity argument you make in the interview, now demonstrated.**

> **Interview tip:** When you say "the check and the decrement must be atomic," follow with *why*: two gateway replicas (or two threads) doing `GET` then `INCR` both read `9`, both see `9 < 10`, both admit — you've over-admitted at exactly the moment the limit matters most. Lua (or `INCR`'s own atomicity) closes the window.

### Step 5 (optional) — Front it with HTTP

If you want the full request path, a minimal Node wrapper (needs `npm install redis express`):

```javascript
const express = require("express");
const { createClient } = require("redis");
const fs = require("fs");
const app = express();
const redis = createClient();
const script = fs.readFileSync("token_bucket.lua", "utf8");
redis.connect();

app.get("/api", async (req, res) => {
  const key = `rl:tb:${req.ip}`;
  const now = Date.now() / 1000;
  const [allowed, remaining] = await redis.eval(script, {
    keys: [key], arguments: ["5", "1", String(now), "1"],
  });
  if (allowed === 1) res.json({ ok: true, remaining });
  else res.status(429).json({ error: "rate_limited", remaining });
});
app.listen(3000);
```

Then hammer it and watch `429`s appear under burst:

```bash
oha -n 20 -c 20 http://localhost:3000/api
```

You'll see a cluster of `200`s (the burst capacity) and the rest `429 Too Many Requests`.

### Teardown

```bash
redis-cli DEL rl:fixed:alice rl:fixed:bob rl:tb:carol rl:naive rl:atomic
# or wipe everything: redis-cli FLUSHALL
brew services stop redis   # if you're done with Redis entirely
```

## Variations & Alternatives

- **Sliding-window log:** `ZADD key now now`, `ZREMRANGEBYSCORE key 0 (now-window)`, `ZCARD key` — exact rolling-window counting, at the cost of storing one member per request (memory grows with traffic and is attacker-inflatable).
- **Sliding-window counter:** keep the current and previous fixed-window counts and interpolate by how far into the current window you are — O(1) memory, smooths the boundary burst from Step 2, slight approximation. The memory-cheap middle ground.
- **`redis-cell` module:** a purpose-built `CL.THROTTLE` command implementing the GCRA algorithm in C — no Lua, one call. Great when you can install modules; not available on all managed Redis.
- **Local + Redis hybrid:** each gateway node keeps a small in-process bucket for the hot path and periodically reconciles with Redis, trading exactness for latency on ultra-high-QPS endpoints.

## Where It Shows Up in Interviews

- The full rate-limiter design question: algorithm choice, **atomicity** (this lab's core), multi-node state placement, and the fail-open vs fail-closed decision.
- As a subcomponent: per-user API quotas, login-attempt throttling, and protecting a downstream from a thundering herd.

## Trade-offs & Failure Modes

- **Redis down — fail-open vs fail-closed:** if the limiter can't reach Redis, do you admit everything (fail-open, favor availability) or reject everything (fail-closed, favor protection)? It's a per-endpoint product decision — fail-open a search box, fail-closed a payment or signup endpoint. Say who decides.
- **Sliding-log memory blowup:** under attack, one member per request means an attacker inflates *your* memory. Cap it, or use a counter variant.
- **Clock reliance:** token bucket and sliding log depend on time; if you pass wall-clock from many gateway nodes, skew shifts boundaries. Prefer `redis.call("TIME")` inside the script so the *server's* clock is the single source of truth.
- **State placement across replicas:** with 5 gateway replicas the limiter state must live in shared Redis, not in-process, or each replica enforces its own fraction of the limit — 5× the intended rate globally.

## Interview Follow-up Questions

**Q: How does your limiter behave across 5 API-gateway replicas, and what's the latency cost?**
State lives in shared Redis, so all 5 replicas enforce one global budget — each request pays one network round-trip to Redis (sub-millisecond in-region, a few ms cross-AZ). Keeping state in-process instead would let each replica admit the full limit independently, allowing ~5× the intended global rate.

**Q: What happens at exactly the fixed-window boundary, and which algorithm fixes it?**
A client can spend its whole budget at the end of one window and its whole budget again at the start of the next, admitting up to 2× the limit in a short burst (you saw 6 through a "3 per window" limit in Step 2). Sliding-window log/counter or token bucket smooth this by considering a rolling interval or a continuously refilling budget.

**Q: Why must the check-and-decrement be one atomic operation, and how did you prove it?**
Because "read count, compare, write count" is three steps; concurrent requests can interleave between the read and the write and all decide "allowed." Step 4 proved it: the naive two-round-trip limiter admitted ~40 against a limit of 10, while the Lua script admitted exactly 10 every run.

**Q: Should you pass the timestamp from the app or read it inside Redis?**
Prefer reading it inside the script via `redis.call("TIME")` so the server's clock is authoritative and immune to skew across many gateway nodes. Passing app time (as this lab does for clarity) works only if those clocks are tightly synced; server time removes that assumption.

**Q: Token bucket vs sliding-window log for a public API — pick one.**
Token bucket: it allows a friendly burst for clients that have been idle while capping the average rate, and it's O(1) memory per client. The sliding-window log is exact but stores one entry per request, which an attacker can weaponize into memory pressure — reserve it for when precise "N per rolling T" accounting is a hard requirement.

**Q: Redis is unreachable mid-request. What does your limiter do?**
It depends on the endpoint's risk profile. Fail-open (admit) preserves availability for low-risk, high-volume endpoints like search; fail-closed (reject with `429`/`503`) protects expensive or abusable endpoints like signup or payments. The key is that it's a deliberate, per-endpoint choice with a short-circuit timeout so a slow Redis doesn't hang every request.

**Q: How would you return a useful `Retry-After` to the client?**
For fixed window, return the key's `TTL` (you already compute it) as seconds-until-reset. For token bucket, compute `(requested - tokens) / refill_rate` seconds until enough tokens accrue and return that. Surfacing it as a `Retry-After` header lets well-behaved clients back off instead of hot-looping.

## Resources

- [Stripe — "Scaling your API with rate limiters"](https://stripe.com/blog/rate-limiters) — the token-bucket + Lua approach in production, plus the fail-open/closed framing.
- [Cloudflare — "How we built rate limiting capable of scaling to millions of domains"](https://blog.cloudflare.com/counting-things-a-lot-of-different-things/) — the sliding-window counter, the memory-cheap algorithm at edge scale.
- [Figma — "An alternative approach to rate limiting"](https://www.figma.com/blog/an-alternative-approach-to-rate-limiting/) — a clear walkthrough of sliding-window counter vs log with real trade-offs.
- [Redis `EVAL` / scripting documentation](https://redis.io/docs/latest/develop/interact/programmability/eval-intro/) — how Lua scripts run atomically and how `KEYS`/`ARGV` work.
- [`redis-cell` module](https://github.com/brandur/redis-cell) — the GCRA `CL.THROTTLE` command if you'd rather not hand-roll Lua.
- [GitHub Engineering — "Rate limiting REST APIs"](https://github.blog/2021-04-05-how-we-scaled-github-api-sharded-replicated-rate-limiter-redis/) — sharding and replicating a Redis rate limiter at scale.
