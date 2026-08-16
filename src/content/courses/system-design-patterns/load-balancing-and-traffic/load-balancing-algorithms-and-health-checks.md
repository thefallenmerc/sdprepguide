---
title: "Load Balancing Algorithms & Health Checks"
description: "Round-robin through power-of-two-choices and consistent hashing, plus health-check design: active vs passive, outlier ejection, fail-open panic thresholds, and slow-start."
order: 2
status: complete
chapterType: pattern
difficulty: intermediate
tags: [load-balancing-algorithms, power-of-two-choices, health-checks, outlier-detection, envoy, slow-start]
companies: [Netflix, AWS, Twitter, Google, Uber]
---

## What & Why

The algorithm a load balancer uses to pick a backend is not about spreading requests evenly — it's about **tail latency**. p50 barely moves between algorithms; p99 moves enormously, because tail latency is dominated by the occasional request that lands on an overloaded, GC-pausing, or cold backend. A good algorithm's real job is *avoiding the worst backend at this instant*.

The other half of the problem is the balancer's **view of backend health**. Every algorithm degrades to garbage if it keeps sending traffic to a dead or dying node — or, more subtly, if the health-checking system itself misfires and ejects healthy nodes. Some of the largest real-world outages (AWS has written about this repeatedly) were caused not by failures but by *health checks reacting badly to failures*.

The lineup you should be able to compare on demand: round robin, weighted round robin, least connections, least response time (EWMA), power-of-two-choices, and consistent hashing. Modern defaults: Envoy and Netflix converged on **P2C least-request**; NGINX defaults to round robin; consistent hashing appears wherever cache affinity matters.

> **Interview tip:** After you draw the LB in a design, volunteer the algorithm: "least-request with power-of-two-choices, plus outlier ejection." It's one sentence, it's the modern production default, and it invites exactly the deep-dive questions you want.

## How It Works

### The algorithms

- **Round robin (RR):** cycle through backends in order. O(1), stateless, perfectly fair *by request count* — which is the problem: it's blind to the fact that request #7 took 8 seconds and backend 3 is still chewing on it.
- **Weighted RR:** same, but backend *i* gets `w_i` slots per cycle. The tool for heterogeneous instance sizes and **canary deploys** (send 1% to the new build). Smooth WRR (nginx's variant) interleaves picks to avoid bursts to the heavy node.
- **Least connections / least request:** pick the backend with the fewest in-flight requests. Active connection count is a live proxy for load, so slow backends automatically accumulate connections and stop receiving traffic. Weakness: needs accurate global counts — fine in one proxy process, wrong in a fleet of 50 proxies each seeing 1/50th of traffic.
- **Least response time:** pick by lowest recent latency, usually an **EWMA** (exponentially weighted moving average) combined with in-flight count — Twitter's Finagle ("Peak EWMA") and Envoy's `LEAST_REQUEST` variants live here. Reacts to degradation (GC storms, noisy neighbors) that connection counts miss, but latency signals are noisy and lag reality.
- **Power of two choices (P2C):** pick **two backends uniformly at random**, then send the request to the less-loaded of the two.
- **Consistent hashing:** hash a key (user ID, session, cache key) onto a ring or Maglev table so the same key always reaches the same backend. This optimizes *affinity*, not load — full treatment in [Consistent Hashing](/courses/system-design-patterns/partitioning-and-replication/consistent-hashing/).

> **Deep dive:** The P2C math is the most quotable result in load balancing. With *n* balls thrown into *n* bins **randomly**, the fullest bin holds ~`ln n / ln ln n` balls. Give each ball **two** random bins and put it in the emptier one, and the max drops to ~`ln ln n / ln 2 + O(1)` — an *exponential* improvement. Going from 2 choices to 3 only improves a constant factor. So two samples buy you nearly all the benefit of global least-connections while: (a) touching only 2 backends' state, O(1); (b) tolerating stale/partial load info; (c) avoiding the **herd problem** — if 50 independent proxies each did global least-connections on slightly stale data, they'd *all* stampede the same "least loaded" backend simultaneously, instantly making it the most loaded. Randomization is the fix, not a compromise. This is Mitzenmacher's "power of two choices" result, and it's why Envoy's least-request policy literally is P2C.

```mermaid
flowchart TB
  subgraph P2C["P2C least-request decision"]
    R[Request arrives] --> S["Sample 2 backends<br/>uniformly at random"]
    S --> C{"Compare in-flight<br/>request counts"}
    C -->|"B4: 3 in-flight"| B4[Backend 4]
    C -->|"B9: 11 in-flight — skip"| X[Backend 9 avoided]
  end
  subgraph HC["Health view feeding the pick"]
    A["Active checks:<br/>GET /healthz every 5s"] --> P["Healthy host set"]
    O["Passive outlier detection:<br/>eject on consecutive 5xx"] --> P
    P --> S
  end
```

### Health checks: the LB's eyes

**Active checks** probe each backend on a schedule (e.g., HTTP GET `/healthz` every 5 s, 2 s timeout). Thresholds prevent flapping: mark unhealthy after *N* consecutive failures (e.g., 3), healthy again after *M* consecutive successes (e.g., 2). Key design decision — **check depth**:

- **Shallow (liveness):** "process is up, can serve HTTP." Returns 200 unconditionally. Cheap, stable — but a **zombie** backend (up, yet failing every real request because its DB pool is exhausted) passes forever.
- **Dependency-aware (deep):** checks DB connectivity, cache reachability, disk. Catches zombies — but now a *shared dependency* blip makes **every** backend fail its check simultaneously.

**Passive checks (outlier detection)** watch *real* traffic: eject a backend after, say, 5 consecutive 5xxs or when its error rate deviates from the fleet (Envoy's success-rate ejection). No probe traffic, reacts to what actually matters, catches zombies — but it needs traffic to detect anything and can't pre-validate a recovering node. Production systems run **both**.

### The health-check-induced cascade — and fail-open

The classic catastrophe: load rises → backends slow down → deep health checks start timing out → LB ejects some backends → survivors get *more* load → they fail checks too → LB marks **everything** down → total outage, caused by the health checker. Mitigations every senior candidate should name:

- **Panic threshold / fail-open:** when more than X% of hosts look unhealthy (Envoy default: 50%), *disregard health status* and balance across all hosts. Serving some errors from possibly-bad hosts beats serving 100% errors from nobody. AWS calls the same idea "fail open" — when *all* targets are unhealthy, route to all of them.
- **Ejection caps:** never eject more than ~10% of the fleet via outlier detection.
- **Separate liveness from readiness:** deep signals gate *readiness* (take me out of rotation), never *liveness* (restart me) — otherwise a DB outage triggers a fleet-wide restart storm.

### Slow start and recovery

A backend that just booted (cold JIT, empty local caches, unwarmed connection pools) will have terrible latency; worse, least-request sees its zero in-flight count as "most attractive" and floods it. **Slow start** ramps a recovering/new host's effective weight linearly or exponentially over a window (e.g., 30 s) so it warms under partial load. The mirror image on the way *out* — finishing in-flight requests before removal — is **connection draining**, covered in [Sticky Sessions & Connection Draining](/courses/system-design-patterns/load-balancing-and-traffic/sticky-sessions-and-connection-draining/). Readmitting a whole recovered fleet at once also risks a stampede — the same shape as [thundering herd](/courses/system-design-patterns/caching-and-cdn/thundering-herd-and-cache-stampede/).

## Variations & Alternatives

| Algorithm | State needed | Load-awareness | Best for | Fails when |
|---|---|---|---|---|
| Round robin | None | None | Homogeneous, uniform fast requests | Variable request cost; slow backend keeps getting fed |
| Weighted RR | Static weights | Manual | Mixed instance sizes; canaries | Weights drift from reality |
| Least connections | Global in-flight counts | High (if counts accurate) | Single proxy, long-lived variable work | Distributed proxies with stale counts → herding |
| Least response time (EWMA) | Latency samples | High but laggy | Detecting degraded-but-alive nodes | Noisy latency; cold nodes look "fast" |
| **P2C least-request** | 2 samples per pick | Near-optimal | **Default choice** in proxy fleets | Very small backend sets (just use full compare) |
| Consistent hashing | Ring/Maglev table | None (affinity, not load) | Cache locality, session/state affinity | Hot keys → hot backends; needs bounded-load variant |

Other axes of variation:

- **Consistent hashing with bounded loads** (Google/Vimeo): cap any backend at ~1.25× average load and spill overflow to the next node — the practical answer to "hash affinity but a hot key melts one server."
- **Client-side balancing** (gRPC round-robin/pick-first over a resolver, Finagle): no proxy hop; each client balances across endpoints from [service discovery](/courses/system-design-patterns/load-balancing-and-traffic/service-discovery/). With huge client counts, use **deterministic subsetting** (each client sees ~10-20 backends) so connection counts stay sane.
- **Weighted algorithms as a deployment tool:** canary at 1% → 10% → 50% is just dynamic WRR; zonal weighted routing keeps traffic in-zone until a zone degrades — this is a building block of [multi-region designs](/courses/system-design/staff-level-dimensions/multi-region-active-active/).

## Where It Shows Up in Interviews

- **"Which algorithm and why?"** — the immediate follow-up whenever you draw an LB. The strong answer names P2C least-request and gives the one-line reason (near-optimal with O(1) state; randomization prevents herding on stale data).
- **Health-check design for a DB-backed service** — interviewers probe whether you know shallow vs deep, and whether you spot the shared-dependency cascade unprompted.
- **"A new instance joins and immediately falls over"** — slow-start/warmup; JVM/JIT-heavy services make this concrete.
- **"What happens when half your fleet fails checks at once?"** — panic thresholds and fail-open; this separates candidates who've operated systems from those who've read about them.
- The whole topic is the natural deep-dive after the [zero-to-millions scaling walk](/courses/system-design/interview-foundations/from-zero-to-millions/) reaches "add a load balancer."

> **Pitfall:** Answering "least connections is always best because it's load-aware." In a distributed proxy fleet, naive least-connections on partial, stale state performs *worse* than random — every proxy independently dogpiles the same apparently-idle backend. That failure is precisely why P2C exists; knowing this is the difference between a memorized list and understanding.

## Trade-offs & Failure Modes

- **Load-awareness vs state cost:** global least-connections is optimal with perfect information and pathological with stale information. P2C trades a hair of optimality for robustness to staleness — usually the right trade.
- **Deep checks vs cascade risk:** dependency-aware checks catch zombies but couple every backend's health to shared dependencies. Rule of thumb: check *local* resources deeply (own connection pool state, disk), *shared* dependencies shallowly or via passive signals, and always keep fail-open as the backstop.
- **Flapping:** aggressive thresholds (1 failure to eject, 1 success to readmit) make backends oscillate in/out of rotation, amplifying jitter into availability noise. Hysteresis (3-fail / 2-pass) plus ejection cool-downs that grow with repeat offenses (Envoy multiplies base ejection time by ejection count) damp it.
- **Zombies:** shallow checks pass while real traffic fails — the strongest argument for running passive outlier detection alongside active checks.
- **Cold-start flooding:** least-request without slow start actively hunts down and overloads every freshly booted instance.
- **Hot keys under consistent hashing:** affinity concentrates a celebrity user's traffic on one backend; mitigate with bounded-load hashing or key salting — the same hot-partition math as [Rebalancing & Hot Partitions](/courses/system-design-patterns/partitioning-and-replication/rebalancing-and-hot-partitions/).

## Interview Follow-up Questions

**Q: Explain power-of-two-choices in 30 seconds — why is two random samples nearly as good as checking everything?**
A: With one random choice, imbalance grows like `log n / log log n`; with two choices and picking the emptier, it collapses to `log log n` — an exponential improvement, and a third choice adds almost nothing. You get near-optimal balance with O(1) state, and the randomization prevents distributed proxies from herding onto one backend the way stale global least-connections does.

**Q: Design health checks for an API service backed by Postgres and Redis.**
A: Liveness = shallow (process serves HTTP), so a dependency outage never triggers restart storms. Readiness = local-state aware (own DB pool has spare connections) but not a live query against the shared DB, plus passive outlier ejection on real 5xx rates. Fail-open panic threshold at ~50% so a Postgres blip degrades gracefully instead of ejecting the entire fleet.

**Q: Your JVM service gets flooded and falls over every time a new instance joins. Fix it?**
A: Slow start: ramp the new instance's weight over 30–60 s so JIT and caches warm under partial load. Also cap the initial burst with per-host max-connections, and make readiness gate on a warmup routine (e.g., N synthetic requests served) before entering rotation.

**Q: When would you pick consistent hashing over least-request, and what breaks?**
A: When per-backend state matters — local caches, WebSocket session affinity, per-user rate counters — hashing the user/cache key preserves locality that least-request would destroy. What breaks: load skew from hot keys; fix with consistent-hashing-with-bounded-loads (spill past 1.25× average) or salting hot keys.

**Q: All backends started failing health checks during a traffic spike, though the processes were fine. What happened and what prevents it?**
A: Deep checks were competing with overloaded request paths (or a shared dependency slowed), so checks timed out; each ejection shifted load onto survivors and cascaded to a full ejection. Prevention: generous check timeouts distinct from request timeouts, ejection caps (~10%), and a panic/fail-open threshold that ignores health status when >50% of the fleet looks down.

**Q: Passive outlier detection vs active checks — why run both?**
A: Active checks pre-validate hosts without needing traffic and confirm recovery before readmission; passive detection catches zombies that pass probes but fail real requests, at zero probe cost. Each covers the other's blind spot: active = "can it probably serve?", passive = "is it actually serving?"

**Q: How do weighted algorithms support a canary deploy, and what must the health system do differently?**
A: Give the canary a 1% weight and ramp on success metrics — WRR makes the traffic split exact. The health system must evaluate the canary against its own baseline (or the fleet's success rate), and outlier ejection should auto-eject it fast, making the canary self-cancelling on regression.

**Q: A fleet of 200 proxies each does local least-connections to 20 backends. Users report periodic latency spikes on one backend at a time, rotating. Diagnosis?**
A: Herding on stale state: each proxy's local counts don't reflect what the other 199 just did, so they synchronize on the momentarily-idle backend, overload it, then collectively move to the next. Switch to P2C — randomization decorrelates the proxies' choices.

## Resources

- [The Power of Two Choices in Randomized Load Balancing — Mitzenmacher](https://www.eecs.harvard.edu/~michaelm/postscripts/tpds2001.pdf) — the original analysis; read the intro for the `log log n` intuition you'll quote in interviews.
- [Implementing health checks — Amazon Builders' Library](https://aws.amazon.com/builders-library/implementing-health-checks/) — the definitive practical treatment: liveness vs dependency checks, fail-open, and real AWS outage lessons; the single best read on this page.
- [Envoy docs: load balancers](https://www.envoyproxy.io/docs/envoy/latest/intro/arch_overview/upstream/load_balancing/load_balancers) and [outlier detection](https://www.envoyproxy.io/docs/envoy/latest/intro/arch_overview/upstream/outlier) — precise production semantics for P2C, slow start, panic thresholds, and ejection math.
- [NGINX blog: NGINX and the "Power of Two Choices" Load-Balancing Algorithm](https://www.nginx.com/blog/nginx-power-of-two-choices-load-balancing-algorithm/) — accessible walkthrough with benchmarks comparing random, RR, least-connections, and P2C.
- [Twitter Finagle: Aperture load balancers](https://finagle.github.io/blog/2019/02/20/aperture/) — deterministic subsetting + P2C at Twitter scale; the client-side balancing perspective.
- [Consistent Hashing with Bounded Loads — Google Research blog](https://research.google/blog/consistent-hashing-with-bounded-loads/) — how Vimeo/Google resolved the affinity-vs-load tension; short and directly quotable.
- [SRE Book, Ch. 20: Load Balancing in the Datacenter](https://sre.google/sre-book/load-balancing-datacenter/) — Google's treatment of subsetting, weighted round robin, and why naive least-loaded fails.
