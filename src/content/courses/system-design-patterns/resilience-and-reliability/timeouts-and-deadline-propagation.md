---
title: "Timeouts & Deadline Propagation"
description: "Timeouts that add up: percentile-based values, the timeout taxonomy, gRPC deadline propagation, cancellation, and per-hop latency budgets."
order: 3
status: complete
chapterType: pattern
difficulty: intermediate
tags: [timeouts, deadlines, deadline-propagation, grpc, latency-budget]
companies: [Google, Uber, Slack, CRED, Stripe]
---

## What & Why

Every network call is a bet that a response will come back. A timeout is the moment you stop waiting and cut your losses. A call *without* a timeout is a call that can block a thread, a connection, and a slice of memory **forever** — and "forever" is exactly how long a hung downstream will hold them. Timeouts are the base layer of resilience; circuit breakers, retries, and bulkheads all assume that a stuck call eventually returns control.

The failure they prevent is the **thread-pool death spiral**, the single most common "walk me through the cascade" question in senior loops:

1. Downstream service B slows from 20 ms to 20 s (GC pause, lock contention, bad deploy).
2. Service A calls B synchronously with no timeout. Each A-thread now parks 20 s instead of 20 ms.
3. A's thread pool (say 200 threads) fills with threads all parked on B. New requests to A — even ones that don't touch B — queue with no worker to serve them.
4. A's health checks time out. A is now "down," though A's own code is perfectly healthy. One sick dependency has taken down its caller, and A's callers are next.

A timeout converts a **slow failure into a fast failure**: A gives up on B after ~200 ms, frees the thread, and can shed or degrade instead of dying. But a per-call timeout alone isn't enough in a multi-hop system — you also need **deadline propagation**: the original request carries an absolute deadline, and every hop passes the *remaining* budget downstream so work is abandoned the instant the caller has given up. Without it, service D spends 5 s computing a result for a request A discarded 4 s ago — wasted capacity, often exactly the capacity you need to recover.

> **Interview tip:** When you hear "service B starts timing out, what happens to A?", the interviewer is testing whether you see the resource-exhaustion chain. Walk it — threads park, pool drains, A's own latency explodes, A's callers park — *then* introduce the timeout as the circuit that breaks the chain. Naming "timeout" without the chain is a junior answer.

## How It Works

### Choosing timeout values: percentiles, not vibes

The wrong way: pick a round number that "feels safe" (30 seconds is the classic disaster — it's so long it never fires until the whole pool is dead). The right way: derive the timeout from the dependency's **observed latency distribution**.

The rule of thumb: **timeout ≈ p99 (or p99.9) of the dependency's response time × a small safety factor.** You set the timeout just above the tail you're willing to wait for, so that healthy-but-slow requests succeed while genuinely stuck requests are cut quickly.

Worked example. Suppose dependency B's measured latency is:

```
p50  = 20 ms
p95  = 45 ms
p99  = 80 ms
p999 = 140 ms
```

- Set the timeout at, say, **p99.9 × 1.5 ≈ 210 ms**, round to **200–250 ms**.
- Consequence: you cut off the slowest ~0.1% of *healthy* calls (they'll be retried or degraded), but you fail fast — 200 ms, not 30 s — on anything genuinely hung.
- The trade-off is explicit: a **tighter** timeout means more spurious failures of slow-but-fine requests (and more retry load); a **looser** timeout means longer thread-holding during a real brownout. You tune where the p-line sits based on how expensive a held thread is versus a spurious retry.

> **Pitfall:** Setting a timeout below the dependency's own p99 turns every tail request into a failure. If B legitimately takes 80 ms at p99 and you set a 50 ms timeout, you are *manufacturing* a ~1%+ error rate and a retry storm out of a perfectly healthy dependency. Always base the value on real percentiles, and re-derive it when traffic patterns change.

### The timeout taxonomy

"Timeout" is not one setting. A single HTTP or RPC client exposes several, and conflating them is a frequent source of bugs.

| Timeout type | Clock starts | What it catches | Typical value |
|---|---|---|---|
| **Connect / connection** | Opening the TCP (+TLS) connection | Dead host, no route, SYN black-hole, saturated backlog | Short & fixed — 50–200 ms intra-DC |
| **TLS handshake** | After TCP connect | Slow/broken TLS negotiation | 100–500 ms |
| **Request / read (per-attempt)** | Request bytes sent | Server accepted but is slow to respond | Derived from p99 (above) |
| **Idle / socket** | Between bytes on an established stream | Stalled mid-response, half-open connection | A few seconds |
| **Overall / total (deadline)** | Start of the logical operation | The whole operation including retries | The budget for this hop |

Two things seniors get right here:

- **Connect timeout should be short and constant.** Establishing a TCP connection inside a datacenter takes single-digit milliseconds; if it hasn't connected in 200 ms, the host is almost certainly unhealthy — retry a *different* host rather than waiting. Don't set connect timeout from response-latency percentiles; they measure different things.
- **The per-attempt timeout is not the overall deadline.** If you retry, the *total* time can be `per_attempt × attempts`. A 200 ms per-attempt timeout with 3 retries can burn 600 ms+ — which must fit inside the overall deadline, or you have a bug (see timeout inversion below).

### Deadline propagation mechanics

A **deadline** is an *absolute point in time* ("respond by 15:00:00.500 UTC"), not a duration. Absolute is the key design choice: as the request travels through services, each hop computes its remaining budget as `deadline − now`, and there's no drift from re-deriving durations at every layer. This is exactly how gRPC deadlines and Go's `context.Context` work — a `Deadline()` is attached to the request context and travels with it across process boundaries (serialized into the `grpc-timeout` header on the wire).

The mechanics per hop:

1. The entry point (gateway) stamps the deadline: `now + total_budget` (e.g. `now + 500 ms`).
2. Before each downstream call, the service reads `remaining = deadline − now` and passes it as the child's timeout / `grpc-timeout` header.
3. If `remaining ≤ 0` — or `remaining < expected_cost_of_the_call` — the service **rejects immediately** without attempting the call. Spending a thread on work that can't finish in time is pure waste.
4. The child repeats for *its* children, each getting a strictly smaller budget.

```mermaid
sequenceDiagram
    participant C as Client
    participant G as API Gateway
    participant A as Service A
    participant B as Service B
    C->>G: request (budget 500ms)
    Note over G: deadline = now + 500ms
    G->>A: call (grpc-timeout: 480ms)
    Note over A: remaining = 480ms<br/>after 100ms work → 380ms left
    A->>B: call (grpc-timeout: 370ms)
    Note over B: remaining = 370ms<br/>does work in 60ms
    B-->>A: response (310ms budget unused)
    A-->>G: response
    G-->>C: response (within 500ms)
```

If, instead, A is slow and only 20 ms of budget remains when it's time to call B, A checks `remaining (20ms) < expected_cost_of_B (60ms)` and **fails fast** — returning an error or degraded response to G immediately rather than starting a call that is doomed to time out. This is **server-side deadline rejection**, and it saves B from doing work nobody will read.

### The cancelled-work problem

Propagating the deadline stops you *starting* doomed work. But what about work already **in flight** when the caller gives up? Say A has a 200 ms deadline, calls B, and B is 150 ms into a 300 ms query when A's deadline expires. A returns an error. Unless something tells B to stop, B finishes the full query, writes a result nobody wants, and holds a DB connection throughout. Under load this "ghost work" keeps a struggling system pinned — every timed-out request leaves a zombie computation consuming the exact resources you need to recover.

The fix is **cancellation propagation**: when the caller abandons a request, that cancellation flows downstream and abandoned work actually stops.

- In **gRPC**, deadline expiry cancels the RPC; the server observes it via the context (`ctx.Err() == context.DeadlineExceeded` in Go) and should bail out of long operations.
- In **Go**, a request-scoped `context.Context` is threaded through every function; a cancelled context makes downstream calls return immediately, and well-behaved libraries check `ctx.Done()`.
- **Cancel the expensive thing, not just the caller.** The hard part is propagating cancellation into the DB or CPU-bound loop — a `context`-aware driver that issues a query-cancel, plus checking the token inside long loops. Cancellation that only unwinds the call stack but leaves the DB query running has solved the cheap half.

> **Deep dive:** Cancellation is cooperative, not preemptive, in almost every runtime. You cannot forcibly kill a thread mid-computation safely; you can only *ask* it to notice and stop. So the discipline is: thread a deadline/cancellation token through every layer, and check it at every natural yield point (before each downstream call, each loop iteration, each DB round-trip). Code that never checks the token cannot be cancelled, deadline or not.

### Timeout inversion: the anti-pattern

The rule that ties it all together: **each layer's timeout must be shorter than its caller's remaining budget.** Violate it and you get *timeout inversion* — an inner timeout longer than the outer one — which quietly breaks the whole scheme.

Consider a client with a 1 s timeout calling a gateway with a **3 s** timeout to the backend. At 1 s the client gives up (and may retry); the gateway and backend keep working until 3 s on a request already abandoned — wasted work, on a fresh retry's worth of load — and the client never sees the eventual response. You've built a machine that does 3× the work and returns nothing.

The correct arrangement is a strictly **decreasing** budget outward-to-inward, with margin at each hop for its own processing and the network:

```
Client (1000ms) > Gateway (900ms) > Service A (800ms) > Service B (650ms) > DB (500ms)
```

The same rule applies to **load balancer / proxy timeouts vs app timeouts**. If your Envoy/nginx route timeout (e.g. 15 s) is *longer* than the app's own request timeout, fine. But the classic bug is the reverse — an LB idle timeout *shorter* than the app's processing time: the LB cuts the connection and returns 504 to the user while the app *keeps running the request to completion*, so the work happens, the user sees a failure, and a retry does it all again. Always order proxy timeout ≥ app total timeout ≥ downstream deadlines.

### Per-hop budget allocation for a latency SLA

The staple design question: *"Your API promises a 500 ms p99. You make four downstream calls. How do you divide the budget?"* This is deadline propagation applied to an SLA.

Start from the total, subtract fixed overheads, then allocate:

```
Total budget                        = 500 ms
− Gateway + serialization overhead  =  30 ms
− Network hops (4 × ~5ms RTT)       =  20 ms
= Remaining for actual work         = 450 ms
```

Now allocate the 450 ms across the four calls by their *criticality and cost*, not equally:

| Call | Nature | Budget | Notes |
|---|---|---|---|
| Auth check | Fast, cached, on critical path | 40 ms | Fail closed if it times out |
| Sequential DB read | On critical path, feeds the rest | 150 ms | Everything waits on this |
| Enrichment service | On critical path | 180 ms | The heaviest hop |
| Recommendations | **Optional / degradable** | 80 ms | On timeout, return without it |

Two levers seniors reach for immediately:

- **Parallelize independent calls.** If auth and the DB read don't depend on each other, fire them concurrently: the budget is `max(40, 150) = 150 ms`, not `190 ms`. Serial calls *add*; parallel calls take the *max*. Restructuring serial → parallel is often the cheapest way to hit a tight SLA.
- **Make non-critical calls degradable.** The recommendations call gets a tight 80 ms timeout and a "just skip it" fallback, so a slow rec service degrades the response instead of breaking the SLA — graceful degradation expressed as a timeout policy. (See [idempotency](/courses/system-design-patterns/consensus-and-coordination/idempotency/) for why the *retries* these timeouts trigger must be safe to repeat, and [retries, backoff & jitter](/courses/system-design-patterns/resilience-and-reliability/retries-backoff-and-jitter/) for how retries consume the budget.)

## Variations & Alternatives

- **Static per-service timeouts.** Simple, config-driven, no context plumbing. Fine for shallow call graphs; falls apart at depth because inner timeouts don't know the caller already gave up. Prone to inversion bugs.
- **Propagated deadlines.** The gRPC/Go model above — the request carries an absolute deadline, each hop subtracts. Correct for deep graphs; requires end-to-end context threading and a wire format (`grpc-timeout` header). The default at Google-scale systems.
- **Adaptive timeouts.** The client tracks the dependency's *live* latency distribution and sets the timeout dynamically (e.g. a rolling p99). Resilient to changing load, but harder to reason about and can mask a slowly degrading dependency.
- **Server-side deadline rejection / hedging.** The server checks the incoming deadline and rejects work it can't finish; hedged requests send a duplicate to a second replica if the first hasn't answered by, say, p95, and take the winner — trading extra load for tail-latency reduction.
- **Queue / message TTLs.** For async work, the equivalent of a timeout is a **message TTL** or a per-message deadline: a message that has sat in the queue past its useful lifetime is dead-lettered rather than processed late. A deadline stamped at enqueue time is the async version of deadline propagation.

## Where It Shows Up in Interviews

- **Latency-budget allocation.** "Your API promises 500 ms across 4 calls — divide it." Answer with fixed-overhead subtraction, criticality-weighted allocation, parallelization, and a degradable optional call.
- **The cascade debugging scenario.** "Threads are exhausted; a downstream is slow." Diagnose the thread-pool death spiral and prescribe timeouts + bulkheads + a circuit breaker.
- **Multi-hop microservices.** Interviewers probe whether you know deadlines must *propagate* and *decrease*, and whether you can spot a timeout-inversion bug in a config (LB 30 s, app 10 s, client 5 s).
- **Cancellation.** "The user hit cancel / the request timed out — is the backend still working?" Tests whether you understand cooperative cancellation and cancelling the DB query, not just unwinding the stack.

## Trade-offs & Failure Modes

- **Timeout too short** → spurious failures of healthy-but-slow requests, and a retry storm that adds load precisely when the dependency is already struggling. The retries can *cause* the outage they were meant to survive.
- **Timeout too long** (the 30 s default) → threads and connections held through a brownout, pool exhaustion, and the death spiral. Long timeouts don't fire until it's already too late.
- **Timeout inversion** → inner timeout ≥ outer; downstream keeps working on abandoned requests, tripling load and returning nothing. Includes the LB-timeout-shorter-than-app-timeout variant.
- **No cancellation** → ghost work. Deadlines stop new doomed work but in-flight queries and loops run to completion, holding the exact resources needed to recover.
- **Clock skew in deadlines** → because deadlines are absolute wall-clock times crossing machine boundaries, skew between hosts can make a downstream think a deadline already passed (or hasn't). Mitigate by propagating a *duration* on the wire (`grpc-timeout` is a duration, not a timestamp) and having each hop convert against its *own* clock, and by keeping clocks disciplined (NTP/PTP).
- **Uniform timeouts across heterogeneous calls** → a 500 ms timeout is absurd for a 20 ms cache and reckless for a 5 s report. Per-dependency values derived from per-dependency percentiles.

## Interview Follow-up Questions

**1. How is a timeout different from an SLA, and how are they related?**
An SLA is a promise about end-to-end latency to the user; a timeout is the per-call mechanism that *keeps* it. You work backward from the SLA (say 500 ms p99) to a per-hop deadline budget, each hop's timeout being a slice plus overhead. The timeout enforces the SLA locally; the SLA constrains the sum of timeouts.

**2. Deadlines are absolute timestamps but they cross machines. How do you handle clock skew?**
Don't put an absolute timestamp on the wire — put a *remaining duration* (what gRPC's `grpc-timeout` header does). Each service computes its own deadline as `local_now + remaining`, so only its own clock matters and cross-host skew never enters the arithmetic. Keep hosts NTP-synced as defense in depth.

**3. A request times out at the caller but the DB query is still running. How do you actually stop it?**
Thread a cancellation-aware context into the DB layer and use a driver that issues a real query cancellation to the server on context expiry (e.g. Postgres `pg_cancel_backend` wired to `ctx`). Check the token inside long loops too. Cancellation is cooperative — code that never checks the token cannot be stopped.

**4. What's the right timeout for a call, concretely?**
Base it on the dependency's observed latency: roughly p99/p99.9 times a small safety factor (p99.9 ≈ 140 ms → ~200 ms), tuned by how costly a held thread is versus a spurious retry. Never a round "feels safe" number, and never below the dependency's own p99 — that manufactures failures from healthy tail latency.

**5. You promise 300 ms and make three sequential downstream calls. Walk me through it.**
Subtract fixed overhead (~40 ms) to get ~260 ms of work budget, then first ask whether the calls are *truly* sequential — if any are independent, parallelize so the budget is the max, not the sum. Give each hop a shrinking deadline via propagation, and make the least-critical call degradable so its timeout drops the feature instead of breaking the SLA.

**6. How do timeouts interact with retries and circuit breakers?**
Timeouts bound the *per-attempt* time; retries re-attempt within the *overall* deadline (so `per_attempt × attempts` must fit the budget); the circuit breaker watches the timeout/error rate and trips to stop hammering a dead dependency. Timeout bounds one call, retry survives a blip, breaker survives a sustained outage. Retries must be idempotent.

**7. What's the timeout equivalent for an async / queue-based system?**
A message TTL or a deadline stamped at enqueue time: a message past its useful lifetime is dead-lettered rather than processed stale. It's deadline propagation for the async world — the producer's "how long is this still worth doing" travels with the message.

**8. Your load balancer returns 504s but the app logs show requests completing successfully. What's wrong?**
Timeout inversion at the proxy layer: the LB's idle/route timeout is shorter than the app's processing time, so the LB cuts the connection and returns 504 while the app runs to completion — wasted work, a user-visible failure, and a retry that repeats it. Fix by ordering proxy timeout ≥ app total timeout ≥ downstream deadlines.

## Resources

- **[The SRE Workbook — "Addressing Cascading Failures"](https://sre.google/sre-book/addressing-cascading-failures/)** — the definitive treatment of how missing/mis-set timeouts cause the thread-pool death spiral, plus deadline propagation guidance. Read the timeout and "latency budget" sections closely.
- **[gRPC — "Deadlines" blog post](https://grpc.io/blog/deadlines/)** — the clearest short explanation of why deadlines beat timeouts, how they propagate across hops, and the client/server code patterns. The reference for the propagation question.
- **[Marc Brooker — "Timeouts, retries, and idempotency"](https://brooker.co.za/blog/2022/02/28/retries.html)** — an AWS principal engineer on why timeout + retry tuning is subtle and how it interacts with idempotency and load. Excellent for the trade-offs.
- **[Marc Brooker — "The tail at scale is a property of the whole system"](https://brooker.co.za/blog/)** — on how tail latency compounds across hops, which is the intuition behind percentile-based timeout values and hedging.
- **[Google — "The Tail at Scale" (Dean & Barroso, CACM)](https://research.google/pubs/pub40801/)** — the foundational paper on tail-latency amplification in fan-out systems, motivating hedged requests and tight deadlines. Staff-level background.
- **[Envoy — timeouts documentation (route, idle, per-try)](https://www.envoyproxy.io/docs/envoy/latest/faq/configuration/timeouts)** — a precise breakdown of the many distinct timeouts in a real proxy and how they layer, which grounds the timeout-taxonomy and timeout-inversion discussion.
- **[Go — "Context" package docs & blog](https://go.dev/blog/context)** — the canonical model for request-scoped deadlines and cancellation propagation; even if you don't write Go, the mental model transfers directly.
</content>
