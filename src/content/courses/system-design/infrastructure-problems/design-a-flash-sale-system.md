---
title: "Design a Flash Sale System"
description: "10M people, 10K iPhones: a rejection funnel from CDN to atomic decrement, cheap shedding math, bounded oversell under failover, and lottery-vs-FCFS fairness."
order: 9
status: complete
chapterType: problem
difficulty: advanced
tags: [flash-sale, load-shedding, inventory, queues, hot-key]
companies: [Alibaba, Flipkart, Amazon, Shopify, Nike, JD.com]
---

## Problem Statement

At exactly 12:00:00, sell 10,000 iPhones to 10,000,000 people who all press Buy in the same second. Inventory is fixed and tiny; demand is enormous, synchronized, and partly robotic; the sale is over in minutes.

Reframe it before designing: **999 of every 1,000 requests must fail — the product is deciding *where* and *how cheaply* they fail.** A normal e-commerce flow (this is [Ticketmaster](/courses/system-design/commerce-and-transactions/design-ticketmaster/)'s extreme cousin — seconds-long window, undifferentiated inventory instead of seats) tries to serve everyone; a flash sale is a funnel engineered to destroy traffic in cheap layers so the expensive core only ever sees survivors. Get the mental model wrong and the interviewer watches your database melt at T+1s.

## Functional Requirements

- Sale page with countdown; at T-0, users can enter the purchase flow.
- Buy exactly 1 unit per user (hard limit); clear real-time sold-out signal.
- Order confirmation with payment completing after stock is secured.
- Fairness as a product requirement: humans get a real chance; bots get filtered.
- The rest of the platform (normal browsing/checkout) keeps working throughout.

## Non-Functional Requirements

- **Never oversell** — the hard invariant (bounded, reconciled exceptions only by explicit business sign-off).
- Underselling is also a failure: don't strand stock behind dead reservations.
- Absorb 100–1000× baseline for the first 60 s; reject cheaply, not by falling over.
- Blast-radius isolation: sale infrastructure failure must not take down the main store.
- Sold-out signal propagates in ≤ 1–2 s so millions stop hammering a dead sale.

## Capacity Estimation

**The mismatch, in numbers.** 10M users, T-0 synchronized by a countdown clock; assume 80% click within the first 10 seconds, and page assets + retries multiply requests ×3:

- Users/s at peak ≈ 8M / 10 s = 800K users/s → **~2.4M HTTP requests/s at T+0**, with the first single second the worst (call it 3M RPS spike)
- Units available: 10K → success ratio 10K / 10M = **0.1%** — 99.9% of buyers must be turned away
- Connection storm: 10M devices opening TLS within seconds — new-connection/TLS-handshake rate, not steady RPS, is what kills load balancers; this must terminate at the CDN edge, which is built for it

**Cost budget per rejection layer** (the argument that justifies the funnel):

| Layer | Serves | Unit cost | Traffic surviving |
|---|---|---|---|
| CDN static + edge token check | ~2.4M RPS | ~free (cache hit / edge compute μs) | → ~800K/s API attempts |
| Waiting room (append + poll) | 800K/s | O(1) counter/queue op | → admitted at drain rate |
| Purchase service + Redis DECR | ~2–5K/s | one Lua script exec | → 10K total successes |
| Orders DB + payment | ~1K/s writes | full transaction | 10K orders |

> **Interview tip:** Open with the 0.1% number before drawing anything. "10K units, 10M buyers — 99.9% of this traffic exists to be rejected, so I'm designing a rejection funnel with a small correct core" instantly signals you understand the problem's actual shape.

Sizing the core: purchase attempts admitted = checkout capacity, not demand. If order writing + payment sustains ~1K orders/s, admit ~2K users/s (some abandon); the sale's hot phase drains 10K units in ~10–20 s of admissions. Redis: a single node doing ~100K ops/s is 20–50× overprovisioned for admitted traffic — the funnel, not Redis, is doing the scaling. Orders storage: 10K orders × ~2 KB ≈ 20 MB — nothing; this problem is QPS-shaped, not data-shaped.

## API Design

```
GET  /sale/{id}                      # static shell, fully CDN-cached, countdown client-side
POST /sale/{id}/enter                # → { queue_token (signed), position, poll_after_ms }
GET  /sale/{id}/queue-status         # or push; returns admission_token when admitted
POST /sale/{id}/purchase             # Authorization + admission_token + Idempotency-Key
  → 200 { order_id, pay_by: "T+10m" } | 409 SOLD_OUT | 403 BAD_TOKEN
POST /orders/{id}/pay                # async completion within the hold window
```

Tokens are signed (JWT-style: user ID, sale ID, expiry, one-time nonce) so the edge can verify them **statelessly** — no DB lookup to reject a line-jumper who calls `/purchase` without queueing. `Idempotency-Key` makes purchase retries safe: same key → same order, never a second decrement. Sold-out flips a CDN-cached flag so post-sale traffic never leaves the edge.

## Data Model

- **Inventory**: one Redis key `stock:{sale}` = 10000, pre-warmed before T-0; decremented atomically (Lua below). The single source of truth *during* the sale window.
- **Purchase guard**: Redis SET `buyers:{sale}` — enforces 1-per-user in the same atomic script.
- **Reservations/orders** (DB, on the isolated sale fleet): `orders(id, user_id, sale_id, state: RESERVED→PAID | EXPIRED, reserved_at, pay_by)` — written asynchronously from a queue after the decrement.
- **Audit log**: every decrement emits an event (Kafka) — this is what reconciliation replays after any Redis incident.

```lua
-- atomic: 1-per-user check + stock check + decrement, one round trip
if redis.call('SISMEMBER', KEYS[2], ARGV[1]) == 1 then return 'DUP' end
local s = tonumber(redis.call('GET', KEYS[1]))
if s <= 0 then return 'SOLDOUT' end
redis.call('DECR', KEYS[1])
redis.call('SADD', KEYS[2], ARGV[1])
return 'OK'
```

Without the script, check-then-decrement is two operations and a race; with it, oversell inside a healthy Redis is impossible.

## High-Level Design

```mermaid
flowchart TB
  U[10M clients] --> CDN[CDN: static shell + sold-out flag<br/>~2.4M RPS]
  CDN --> EG[Edge gate: signed-token check, per-user/IP rate limit<br/>~800K/s]
  EG --> WR[Waiting room queue<br/>admit ~2K/s = checkout capacity]
  WR --> PS[Purchase service<br/>Lua: 1-per-user + DECR]
  PS --> RQ[[Order queue Kafka]]
  RQ --> OS[Order service → orders DB RESERVED]
  OS --> PAY[Payment async, 10 min hold]
  PS -. stock=0 .-> CDN
```

Each layer discards an order of magnitude of traffic at that layer's price. The CDN absorbs the connection storm and everything static. The edge gate rejects tokenless and rate-limited requests with stateless checks (the [rate limiter](/courses/system-design/foundational-problems/design-a-rate-limiter/) chapter's algorithms, deployed at the edge). The waiting room converts a 3M-RPS spike into a controlled ~2K/s drip sized to checkout capacity. Only survivors reach the one piece of truly serialized state — the atomic decrement — and everything after stock is secured (order write, payment) is asynchronous via queues, so a slow orders DB backs up a Kafka topic instead of stalling the decrement path.

**Queue-based ordering after the stock check:** once `OK` returns, the unit is that user's (state RESERVED); writing the order row can lag seconds behind with no correctness cost because the decision already happened in Redis and is journaled in the audit log.

**Payment as async completion:** the reservation carries `pay_by = T+10 min`:

```mermaid
sequenceDiagram
  participant U as User
  participant PS as Purchase service
  participant R as Redis stock
  participant OS as Order service
  participant P as Payment
  U->>PS: purchase(admission_token)
  PS->>R: Lua(check user, DECR)
  R-->>PS: OK (unit secured)
  PS-->>U: order RESERVED, pay by T+10m
  U->>P: pay (async, retries allowed)
  P->>OS: captured → state PAID
  Note over OS,R: if no payment by T+10m: CAS RESERVED→EXPIRED, INCR stock, re-admit from queue
``` Payment success → PAID. Expiry sweeper (or Redis key-TTL trigger) → EXPIRED, then stock is *returned*: `INCR stock` and, if the sale had gone sold-out, flip the flag back and admit more from the queue. Holds are what let payment be slow and flaky without holding the hot path hostage — and expiring them is what prevents underselling.

> **Pitfall:** Putting payment inside the purchase request is the classic fatal answer: a 2-second payment call pins millions of connections, and payment-provider throttling at T-0 takes down your entire sale. Reserve fast, pay slow, expire holds.

## Deep Dives & Bottlenecks

### Why the DB row dies (and Redis doesn't)

The naive core is `UPDATE items SET stock = stock - 1 WHERE id = ? AND stock > 0`. Correct — and a **single-row hot spot**: every transaction must take the same row lock, so throughput is 1/(lock hold time) ≈ maybe 500–2,000 TPS with fsync and contention collapse (lock queues grow, throughput *drops* as offered load rises). At even 10K attempts/s, latency explodes and connection pools exhaust — the DB dies from convoying, not CPU.

| | Redis Lua DECR | DB serialized row | Pre-sharded stock buckets |
|---|---|---|---|
| Throughput on one SKU | ~100K/s | ~1–2K/s, collapses under contention | N × per-shard rate |
| Atomicity | Script is atomic | Transactional, durable | Per-bucket only |
| Durability of the decision | In-memory — needs audit log + reconciliation | Native | Depends on store |
| Failure mode | Failover may lose tail of decrements (bounded oversell) | Lock convoy, pool exhaustion | Bucket imbalance strands stock |
| Verdict | The hot path | Truth *after* the sale, never during | For multi-SKU/mega-scale (Alibaba-style) |

Pre-sharding splits 10K units into e.g. 20 buckets of 500 across shards; a request tries its assigned bucket, then steals from others near sell-out. It removes even the single-key ceiling — needed at Singles'-Day scale — at the cost of stranded-remainder logic. For one SKU at our numbers, one Redis key behind the funnel is sufficient and simpler; say the bucket option exists and when you'd reach for it.

### Oversell under Redis failover: bounded oversell + reconciliation

The staff-level question: Redis is async-replicated; the primary can acknowledge decrements 9,990→10,000 and die before the replica sees them. The promoted replica says stock = 10 and re-sells those 10 units. Facing it honestly:

- **Bound it:** the exposure is (replication lag in ops) — single-digit-to-tens of units with sub-ms lag, never thousands. `WAIT`/synchronous replication shrinks it toward zero at a latency cost; only a consensus store (etcd-class) eliminates it, at ~100× worse throughput.
- **Detect it:** every `OK` also produced an audit event. Reconciliation continuously compares `10000 − stock` against distinct successful purchases; after failover it replays the log against the buyer set and computes exact oversell within seconds.
- **Resolve it:** business decision made *before* the sale — honor the extras (10 iPhones at cost is cheap PR) or cancel-by-latest-reservation with an apology + voucher. Also pause admissions for ~2 s during failover: at a 2K/s drip, the funnel makes the exposure window almost free.

> **Deep dive:** "Never oversell" and "five-nines available at 100K TPS" are jointly unsatisfiable with async replication — you pick two. The mature answer is *bounded* oversell with guaranteed detection and a pre-agreed remedy. Saying "we accept ≤ lag-window oversell, measured and reconciled" is a stronger answer than pretending a distributed counter is perfect.

### Fairness vs speed: lottery vs FCFS

Pure FCFS rewards whoever arrives first — i.e., bots on datacenter fiber; humans lose systematically. Alternative: a **lottery window** — everyone entering in the first N seconds (say 30) goes into a pool; at N, randomly sample winners up to (stock × overbook factor ~1.5) and admit them; the rest get an honest "not selected." Randomization deletes the speed advantage entirely, which is why sneaker drops (Nike SNKRS) run draws. Costs: T-0 dopamine becomes a 30-second wait, and "random" invites rigging accusations — publish the mechanism. Hybrid: random-within-arrival-cohorts keeps rough arrival order while blunting per-millisecond racing. This is a product decision; the architecture supports either by swapping the waiting room's admission policy.

### Bot and abuse defense in depth

No single filter survives; layer them, each cheap where it runs: CDN bot scoring and TLS/JA3 fingerprinting at the edge → signed tokens bound to authenticated accounts (created before the sale — registration freezes at T-24h beat account farms) → per-account/device/IP limits → CAPTCHA or proof-of-work challenge *only* for suspicious cohorts (don't tax every human) → the 1-per-user check in the Lua script as the hard backstop → **post-hoc sweep**: before shipping, batch-score orders (payment fingerprints, address clustering, device reuse) and cancel bot orders, returning stock to a second-chance queue. Post-hoc is the highest-precision layer because it can afford expensive signals.

### Pre-warming: the sale starts before T-0

- **Cache/CDN:** push the static shell and assets to edge PoPs at T-30m; a cold-cache origin surge at T-0 is self-inflicted.
- **Autoscaling:** scale to projected peak by T-15m on schedule — reactive autoscaling responds in minutes to a spike that lasts seconds; it will always be late.
- **Connections:** pre-open and keep warm LB→service and service→Redis/DB pools; TLS handshake storms between tiers at T-0 are avoidable work.
- **State:** write `stock=10000`, load token-signing keys, deploy-freeze from T-1h, and run a full-load game day on the isolated fleet beforehand.

### Graceful degradation of everything else

The sale runs on its **own fleet, own Redis, own DB** — a cell whose total death cannot touch normal checkout. During the window, the main site sheds optional weight: recommendations, reviews, personalization flip to cached/static variants (feature flags prepared in advance); shared dependencies (auth, payments) get per-tenant quotas so sale traffic cannot starve normal customers; and the sale page itself degrades honestly under duress — a static "high demand, you're in line" from the CDN beats an error page and stops retry storms.

## Trade-offs

| Decision | Chosen | Rejected | Why |
|---|---|---|---|
| Rejection point | Edge/waiting room (funnel) | Let core reject | Rejection cost must be ~0; core rejections cost a full request each |
| Stock counter | Redis Lua atomic script | DB row lock | Hot-row convoy collapses ~1K TPS; Redis gives 100K/s — accept bounded-oversell risk, reconcile |
| Payment timing | Async with 10-min hold | In purchase request | Decouples hot path from slowest dependency; holds + expiry prevent stranded stock |
| Admission policy | Pluggable: FCFS drip or lottery | Hardcoded FCFS | FCFS rewards bots; fairness is a product choice the waiting room should support |
| Order persistence | Queue → async writer | Sync write in hot path | Decision already made at decrement; DB slowness becomes queue lag, not user latency |
| Isolation | Dedicated sale cell | Shared main-store infra | Sale death must not take down the store; also enables honest game-day load tests |

## Interview Follow-up Questions

**"Redis says stock 0, but 50 of the async order writes failed. How many phones did you sell, and how do you find out?"**
Redis decided: 10,000 users got `OK`, and each success was journaled to the audit log before the order write. Reconciliation diffs the log (and `buyers` set) against the orders table, finds the 50 missing rows, and replays them idempotently — those users bought phones; the DB just hadn't heard yet. This is why the decrement must emit a durable event, not rely on the order write as its record.

**"Where does the 10-millionth request die, and what did it cost you?"**
At the CDN/edge: either a cache-served sold-out page or a stateless signed-token/rate-limit rejection — microseconds of edge compute, fractions of a cent, zero origin load. The design goal in one line: the marginal cost of a rejected request approaches zero.

**"How do you admit 10K buyers in the first seconds without FIFO rewarding the fastest bots?"**
Lottery admission: pool everyone from a 30 s entry window, randomly select ~15K (overbooking for abandonment), admit them through the drip. Randomness removes the speed advantage that is a bot's entire edge; layered bot filters and the post-hoc sweep handle the rest.

**"Sale Redis dies at T+5s. Walk through it."**
Edge and waiting room keep absorbing (they don't depend on it); admissions pause; replica promotes in seconds; reconciliation replays the audit log to bound any lost-decrement oversell (tens of units worst case); admissions resume. Users in the funnel see a few extra seconds of queue. The isolated-cell design means the main store never notices.

**"Why not just heavily rate-limit instead of building a waiting room?"**
A rate limiter drops the excess — 99.9% of users get errors and *retry*, multiplying load and guaranteeing the fastest-refreshing clients (bots) win the retry race. A waiting room converts the same rejection into held, ordered (or lotteried) state with honest feedback — no retry storm, fairness becomes controllable, and admission rate is tunable mid-sale. Shedding, but with a UX and a policy.

**"User pays at minute 9:59 of a 10-minute hold and the payment callback arrives after expiry. Oversold?"**
This is a race to design away: expiry must be a compare-and-set (EXPIRED only from RESERVED) and payment capture confirms state first. If the sweeper already expired and restocked the unit, the late capture is auto-refunded (or honored from a small buffer held back for exactly this). Never both restock *and* keep the payment — that's how you sell 10,001 phones.

**"How is this different from Ticketmaster?"**
Ticketmaster reserves *specific seats* — per-seat state machines, seat-map fan-out, longer holds; here inventory is fungible, so the core collapses to one counter, which is what makes the extreme funnel + atomic-decrement design viable. Same waiting-room and hold-expiry patterns; different inventory granularity drives different cores. See [Design Ticketmaster](/courses/system-design/commerce-and-transactions/design-ticketmaster/).

## Resources

- [Using load shedding to avoid overload — AWS Builders Library](https://aws.amazon.com/builders-library/using-load-shedding-to-avoid-overload/) — the cost-of-rejection framing this design's funnel math is built on, from operators of the largest fleets.
- [Avoiding insurmountable queue backlogs — AWS Builders Library](https://aws.amazon.com/builders-library/avoiding-insurmountable-queue-backlogs/) — why bounded queues and drain-rate thinking (our waiting room) beat unbounded buffering.
- [Shopify's architecture for the world's biggest flash sales — InfoQ talk](https://www.infoq.com/presentations/shopify-architecture-flash-sale/) — how Shopify actually isolates and scales celebrity-drop checkouts (pods = our cells).
- [Cloudflare Waiting Room announcement](https://blog.cloudflare.com/cloudflare-waiting-room/) — a production edge waiting room's design goals; useful for the build-vs-buy follow-up.
- [Stripe: designing robust and predictable APIs with idempotency](https://stripe.com/blog/idempotency) — the idempotency-key discipline that makes purchase retries and async payment completion safe.
- [Redis EVAL / Lua scripting](https://redis.io/commands/eval/) — the atomicity contract the stock-decrement script depends on; know exactly what "scripts are atomic" does and doesn't promise.
