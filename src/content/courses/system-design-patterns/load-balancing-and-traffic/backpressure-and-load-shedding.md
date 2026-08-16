---
title: "Backpressure & Load Shedding"
description: "Overload physics: Little's Law, the goodput-collapse curve, bounded queues, credit-based flow control, adaptive concurrency limits, and shedding by priority."
order: 7
status: complete
chapterType: pattern
difficulty: advanced
tags: [backpressure, load-shedding, overload, queueing, adaptive-concurrency, goodput]
companies: [Amazon, Netflix, Google, Uber, Meta]
---

## What & Why

Every server has a capacity: some number of requests per second it can complete at acceptable latency. The uncomfortable truth of overload is that **past that point, accepting more work reduces the amount of useful work you finish**. Queues grow, latency climbs past client timeouts, and the server ends up burning CPU on requests whose callers have already given up. Measured throughput can look fine while *goodput* — responses delivered before the client's deadline — collapses toward zero.

The physics is queueing theory. **Little's Law** says `L = λ × W`: the average number of requests in the system equals arrival rate times average time in the system. Rearranged, `W = L / λ`. Once arrivals exceed service capacity, the only variable free to move is `L` — the queue. An unbounded queue converts overload into unbounded latency instead of prompt errors. A server with a 10,000-deep queue draining at 1,000 req/s has, by Little's Law, a *ten-second* wait for the newest arrival. If clients time out at 2 seconds, every one of those 10,000 requests is already dead — the server just doesn't know it yet.

This produces the classic **throughput-collapse curve**: as offered load rises past saturation, completed-useful-work rises, plateaus, then falls off a cliff, because an increasing fraction of capacity is spent on expired work, context switching, and GC pressure from bloated queues.

```mermaid
flowchart LR
  subgraph Offered load increasing →
    A[Under capacity:\ngoodput = load] --> B[At capacity:\ngoodput plateaus,\nqueue builds]
    B --> C[Past capacity:\nlatency > client timeout,\ngoodput collapses]
    C --> D[Congestion collapse:\nserver busy,\nnearly zero useful work]
  end
```

Two complementary tools prevent the cliff:

- **Backpressure** — propagate the slowdown *upstream* so producers send less. The system self-regulates; nothing is discarded, work is deferred at the source.
- **Load shedding** — deliberately reject excess work as *early and cheaply* as possible, so the work you do accept completes within its deadline.

Backpressure is the right answer when the producer can wait (pipelines, stream processing, internal RPC). Shedding is the right answer when it can't (public traffic spikes, flash sales) — you choose which requests fail instead of letting the queue choose for you.

## How It Works

### Backpressure mechanisms

The pattern is always the same: a **bounded buffer** plus a signal that tells the producer "stop, I'm full."

- **Bounded queues + blocking or rejection.** The simplest form: a fixed-size thread pool with a bounded work queue. When full, either the submitting thread blocks (backpressure via blocking) or the submit fails fast (shedding at the pool boundary). Unbounded executors are how Java services classically melt.
- **TCP flow control — the original backpressure.** The receiver advertises a window (`rwnd`) of how many bytes it can buffer; the sender may not exceed it. When the receiver's application stops reading, the window closes to zero and the sender stalls. Every socket you've ever used carries backpressure end to end for free — which is why a slow downstream naturally slows a well-behaved streaming upload.
- **Reactive-streams demand signaling.** Reactive Streams (Project Reactor, RxJava, Akka Streams) inverted push into *pull*: a subscriber calls `request(n)` to grant the publisher permission to emit `n` items. The producer can never outrun the consumer, because it only produces against explicit demand.
- **Credit-based flow control in HTTP/2 and gRPC.** HTTP/2 layers per-stream and per-connection flow-control windows on top of TCP: the receiver grants byte credits via `WINDOW_UPDATE` frames, and a sender that exhausts its credits must pause that stream. gRPC exposes this to applications — a slow server-side handler stops reading, credits stop replenishing, and the client's stream writes block. This is why gRPC streaming has built-in backpressure while naive HTTP/1.1 request fan-out does not.
- **Consumer lag as implicit backpressure.** Kafka consumers pull; a slow consumer simply falls behind, and lag becomes a visible, monitorable buffer instead of memory pressure on a broker. This is backpressure by architecture rather than protocol.

> **Deep dive:** Backpressure only works if the *entire chain* is bounded. One unbounded buffer anywhere (an in-memory `ArrayList` batching writes, an unbounded channel) absorbs the signal and hides the problem until it OOMs. Audit the path hop by hop: every queue needs a size and a defined behavior when full.

### Load shedding mechanisms

When producers won't slow down — the public internet doesn't respond to `request(n)` — you reject.

- **Admission control at the front.** Rejecting a request costs microseconds at the edge and grows more expensive at every hop (TLS done, auth done, DB connection held). Shed at the cheapest layer that has enough information to decide.
- **Priority / criticality tiers.** Not all requests are equal: drop analytics beacons and prefetches before checkout and login. Google's approach (described in the SRE book) tags every RPC with a criticality (`CRITICAL_PLUS`, `CRITICAL`, `SHEDDABLE_PLUS`, `SHEDDABLE`) that propagates through the call tree, so every layer sheds from the bottom tier up.
- **Deadline propagation.** Attach the client's remaining deadline to every RPC (gRPC does this natively). A server that receives a request with 50ms left on a call that needs 200ms should reject *immediately* — working on it is pure waste. Deadline checks before each expensive phase are a form of continuous shedding. See [Timeouts & Deadline Propagation](/courses/system-design-patterns/resilience-and-reliability/timeouts-and-deadline-propagation/).
- **Adaptive concurrency limits.** Static limits ("max 200 in-flight") are wrong the moment hardware, payloads, or downstream latency change. Adaptive algorithms discover capacity from observed latency:
  - **Gradient / Vegas-style** (Netflix's `concurrency-limits` library): track the ratio of minimum observed RTT to current RTT; when latency inflates, queueing has started, so shrink the limit. Modeled on TCP Vegas congestion control.
  - **AIMD** (additive increase, multiplicative decrease): raise the limit by 1 on success, cut it (e.g., ×0.9) on timeout/rejection — TCP Reno's sawtooth applied to request concurrency. Cruder but robust.

  Both exploit the same insight: **concurrency, not rate, is what saturates a server**, and the right concurrency limit is roughly capacity × acceptable latency (Little's Law again).

### Queue management: CoDel and adaptive LIFO

Facebook's queuing work (the "Fail at Scale" paper) contributed two counterintuitive tools for the queue you *do* keep:

- **CoDel (controlled delay)**, borrowed from network bufferbloat research: instead of capping queue *length*, cap queue *sojourn time*. Run with a generous timeout (e.g., 100ms) normally, but if the queue hasn't fully drained within an interval, switch to an aggressive timeout (e.g., 10ms) for newly enqueued items. Bursts are absorbed; *standing* queues — the killers — are prevented.
- **Adaptive LIFO.** Under overload, flip the queue from FIFO to LIFO. The newest request has the most remaining client deadline and the freshest chance of being useful; the oldest has probably already been abandoned. FIFO fairness is exactly wrong when the queue is long. Paired with CoDel (LIFO picks who to serve, CoDel picks who to drop), this dramatically improves goodput during spikes.

### Brownout, not blackout

Graceful **brownout** means degrading response *quality* to preserve response *availability*: serve cached or stale data, drop recommendations from the page, disable expensive personalization. Shedding and brownout compose: brownout first (everyone gets a cheaper answer), shed second (lowest tiers get errors). Contrast with collapse, where everyone gets a timeout. See [Graceful Degradation & Feature Flags](/courses/system-design-patterns/resilience-and-reliability/graceful-degradation-and-feature-flags/).

### The retry-amplification trap

Overload interacts viciously with client retries. At 2× capacity, if every failed request retries twice, offered load becomes ~6× capacity — rejection *created* traffic. Worse, this is the engine of **metastable failure**: a system that entered overload from a brief trigger stays down after the trigger passes, because retry amplification plus cold caches sustain the overload. The fixes are cooperative: retry budgets (retries ≤ 10% of requests), exponential backoff with jitter, circuit breakers, and — critically — shedding responses that are *cheap and explicit* (a fast 429/503 with `Retry-After`) so clients back off instead of timing out and hammering again. Full treatment in [Retries, Backoff & Jitter](/courses/system-design-patterns/resilience-and-reliability/retries-backoff-and-jitter/).

## Variations & Alternatives

| Approach | Signal | Work is… | Best for | Weakness |
|---|---|---|---|---|
| Backpressure (bounded queues, credits) | Producer blocks / demand signal | Deferred | Internal pipelines, streams, RPC meshes | Can't slow the public internet; can stall shared producers |
| Load shedding (admission control) | Fast 429/503 | Rejected | Edge traffic, spikes, flash sales | Needs priority info early; visible errors |
| Adaptive concurrency limits | Latency gradient / AIMD | Rejected at limit | Services with variable capacity | Needs tuning to avoid oscillation |
| Rate limiting | Per-client token bucket | Rejected per client | Fairness, abuse, quotas | Static; doesn't track real capacity ([previous chapter](/courses/system-design-patterns/load-balancing-and-traffic/rate-limiting-algorithms/)) |
| Circuit breaker | Client-side trip on error rate | Skipped by client | Protecting *callers* from a sick dependency | Reactive; coarse-grained ([chapter](/courses/system-design-patterns/resilience-and-reliability/circuit-breaker/)) |
| Sync-to-async conversion | Queue + 202 Accepted | Buffered durably | Write-heavy bursts (orders, uploads) | Latency becomes eventual; queue still needs a bound |
| Brownout / degradation | Cheaper responses | Downgraded | Read paths with cacheable fallbacks | Product must tolerate staleness |

Rate limiting and shedding are often confused: a rate limiter enforces *per-client fairness against a policy*; a load shedder enforces *aggregate survival against real capacity*. You typically want both — the limiter can be perfectly satisfied while the fleet is drowning.

## Where It Shows Up in Interviews

- **The staff-level overload probe.** After any design: *"Traffic is 5× capacity for ten minutes — walk me through what happens, component by component."* Weak answers say "we autoscale" (too slow for a spike). Strong answers trace the queues: where they are, whether they're bounded, what the rejection behavior is, and which requests get sacrificed first.
- **Flash sales and ticket drops**, where the shedding strategy *is* the product decision — who gets in, who gets a waiting room, who gets a fast failure. The [flash-sale system design](/courses/system-design/infrastructure-problems/design-a-flash-sale-system/) is essentially this chapter as an HLD problem.
- **Queue-based designs**: "What happens when consumers fall behind?" Expected: lag monitoring, bounded retention, backpressure to producers or shedding of low-value events, and the sync-to-async trade-off.
- **Streaming/pipeline questions**: reactive backpressure, why pull beats push for consumer protection, Kafka lag semantics.
- **Postmortem-style questions**: "the outage recovered only after we blocked all traffic for a minute — why?" is a metastable-failure recognition test.

> **Interview tip:** Say the word **goodput** early and define it. Then anchor on Little's Law with concrete numbers ("1,000 req/s service rate and a 10k queue means 10s queueing delay — everything in that queue is already timed out"). Those two moves signal you've operated overloaded systems, not just read about them.

## Trade-offs & Failure Modes

- **Shedding needs priority information where requests are cheapest** — at the edge, often before authentication, where you know the least about the request. Practical compromises: route-based tiers (POST /checkout > GET /recommendations), lightweight identity hints in headers or cookies, and a second shedding layer post-auth for fine-grained criticality.
- **Naive backpressure spreads the pain.** If one slow consumer backpressures a shared producer, every other consumer of that producer stalls — head-of-line blocking at the system level. HTTP/2's per-stream windows exist precisely to isolate this; application pipelines need the same isolation (per-destination queues, bulkheads).
- **Bounded queues need a sizing argument.** Too small rejects normal bursts; too large just delays the latency explosion. A defensible bound: `queue depth ≈ service rate × (client timeout − expected service time)` — the largest queue whose last element can still be served in time. CoDel sidesteps sizing by bounding *time* instead.
- **Adaptive limits can oscillate or ratchet down.** Latency-gradient algorithms react to downstream latency changes that aren't local overload (a slow DB makes the app layer throttle itself). Some floor/smoothing is required, and limits should be per-dependency, not global.
- **Shedding that isn't cheap isn't shedding.** If your 503 path renders an error page, logs synchronously, and holds the connection, rejection costs approach acceptance costs and the math stops working. The rejection path must be orders of magnitude cheaper than the serve path.
- **Fairness and starvation.** Strict priority shedding can starve low tiers indefinitely during long incidents; adaptive LIFO is deliberately unfair. Both are correct under overload but need product sign-off — "analytics loses data during incidents" is a business decision.

> **Pitfall:** Testing only at expected load. The collapse curve lives *past* saturation, so a load test that stops at 100% capacity validates nothing about overload behavior. Push tests to 2–10× capacity and measure goodput and recovery time, not throughput.

## Interview Follow-up Questions

**1. Why is an unbounded queue a bug rather than a safety feature?**
By Little's Law, once arrival rate exceeds service rate, queue length — and therefore queueing delay — grows without bound. Every queued request eventually exceeds its client's timeout, so the server does 100% work for 0% goodput, plus the memory growth usually kills the process. A bounded queue converts that into fast, cheap errors for the overflow while everything accepted still completes in time.

**2. Design the overload behavior for an e-commerce site: checkout vs. browse traffic.**
Tag requests by criticality at the edge (route-based: checkout/payment/login are critical; browse/search/recommendations are sheddable). Under pressure, brownout browse first (cached category pages, no personalization), then shed it with fast 503 + Retry-After, and protect checkout with a reserved concurrency budget so browse load can never starve it. Autoscaling runs in parallel but shedding is the answer for the first minutes.

**3. How does deadline propagation interact with load shedding?**
The client's total timeout is attached to the request and decremented at each hop (gRPC deadlines). Any server receiving a request whose remaining deadline is below its expected service time rejects instantly — that's shedding of provably useless work, and it prevents the pattern where tier 4 computes an answer tier 1 already abandoned. It also caps retry damage: a retry inherits the *remaining* deadline, not a fresh one.

**4. Explain how you'd break a metastable retry loop during an incident.**
Reduce load below the recovered-capacity threshold so the sustaining feedback stops: enable aggressive shedding or a full traffic dip at the edge, disable client retries (or slash retry budgets) via config, and warm critical caches before reopening. The counterintuitive move — briefly rejecting *more* than you must — is what lets queues drain and hit ratios recover so the system can re-enter its stable state.

**5. Static concurrency limit of 200 vs. Netflix-style adaptive limits — when is each right?**
Static limits are fine when capacity is stable and well-measured (fixed hardware, uniform requests) and are simpler to reason about. Adaptive limits win when capacity varies — heterogeneous instances, mixed request costs, downstream slowness — because they infer the true limit from the latency gradient, like TCP Vegas infers path capacity. The hybrid used in practice: adaptive algorithm bounded by static floor and ceiling.

**6. Why do CoDel and adaptive LIFO beat a plain bounded FIFO queue under overload?**
A bounded FIFO still serves its *oldest* items — the ones most likely past their client deadline — and permits a standing queue right at the bound, adding constant latency. CoDel bounds sojourn *time*, allowing bursts but collapsing standing queues; LIFO serves the freshest requests, which still have live clients. Together they maximize the fraction of served responses that anyone is still waiting for.

**7. Where should shedding happen in a typical edge → gateway → service → DB stack?**
At every layer, but with different jobs: the edge/CDN sheds bulk volume cheapest (before TLS to origin, before auth); the gateway sheds by route/tier/quota with identity available; each service enforces its own adaptive concurrency limit as self-defense (never trust callers); the DB is protected by connection pool bounds and statement timeouts. Defense in depth matters because any single layer's picture of downstream capacity is stale.

**8. Your service's throughput graph is flat at max but customers report timeouts — what's happening?**
Classic goodput collapse: the server is saturated and completing requests, but queueing delay has pushed total latency past client timeouts, so completions no longer count as successes. Confirm by comparing server-side completion rate against client-side success rate and by plotting queue wait time. Fix: bound the queue, add deadline checks so expired work is dropped, and shed the excess at admission.

## Resources

- [Using load shedding to avoid overload — AWS Builders' Library](https://aws.amazon.com/builders-library/using-load-shedding-to-avoid-overload/) — the canonical practitioner's treatment of the goodput-collapse curve and cheap early rejection, written by Amazon engineers from real outage scars.
- [Fail at Scale — ACM Queue (Facebook)](https://queue.acm.org/detail.cfm?id=2839461) — the source of the CoDel-for-request-queues and adaptive-LIFO insights; short and dense with production numbers.
- [Netflix: Performance under load (adaptive concurrency limits)](https://netflixtechblog.medium.com/performance-under-load-3e6fa9a60581) — explains the gradient algorithm behind the `concurrency-limits` library and why static tuning always drifts wrong.
- [Metastable Failures in Distributed Systems — HotOS '21](https://sigops.org/s/conferences/hotos/2021/papers/hotos21-s11-bronson.pdf) — Bronson et al. name and formalize the sustained-overload-after-trigger pattern; the mental model behind "why didn't it recover when load dropped?"
- [Applying Back Pressure When Overloaded — Martin Thompson](https://mechanical-sympathy.blogspot.com/2012/05/apply-back-pressure-when-overloaded.html) — the classic mechanical-sympathy post on bounded queues and why blocking beats buffering.
- [SRE Book, Ch. 21: Handling Overload — Google](https://sre.google/sre-book/handling-overload/) — criticality tiers, client-side adaptive throttling, and per-customer quotas as Google runs them.
- [Timeouts, retries, and backoff with jitter — AWS Builders' Library](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/) — the companion piece for the retry-amplification half of the story.
- [Reactive Streams specification](https://www.reactive-streams.org/) — the `request(n)` demand contract; skim the spec to understand what "backpressure-aware" actually guarantees in Reactor/RxJava/Akka.
