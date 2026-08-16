---
title: "Fallacies of Distributed Computing"
description: "The eight classic fallacies, the production incident each one causes, and the defensive pattern that answers it — retries, timeouts, backpressure, and topology-aware design."
order: 4
status: complete
chapterType: pattern
difficulty: beginner
tags: [fallacies, reliability, networking, failure-modes, retries, timeouts]
companies: [Amazon, Netflix, Uber, Google, Swiggy]
---

## What & Why

In 1994, Peter Deutsch at Sun Microsystems wrote down assumptions that "everyone, when they first build a distributed application" makes — and that are all false. James Gosling added the eighth. Thirty years later, the list still reads like a post-mortem index:

1. The network is reliable
2. Latency is zero
3. Bandwidth is infinite
4. The network is secure
5. Topology doesn't change
6. There is one administrator
7. Transport cost is zero
8. The network is homogeneous

The fallacies persist because our tooling actively hides the network. An RPC stub *looks* like a local function call: same syntax, same return type. But a local call has exactly two outcomes — return or raise. A remote call has three: **success, failure, or ambiguity** — the request timed out and you have no idea whether the other side executed it. That third outcome is the defining property of distributed systems, and every fallacy is a different way of forgetting it.

This matters in interviews because senior loops rarely ask "list the fallacies." Instead the interviewer takes your clean whiteboard design and pokes it: *"What happens when this call times out?" "The payment service returned a 500 — did the customer get charged?"* The fallacies are the checklist behind those questions. Candidates who volunteer the failure mode and its countermeasure before being asked signal staff-level judgment.

## How It Works

Walk each fallacy as a triple: wrong assumption → production incident it causes → architectural countermeasure.

### 1. The network is reliable

**Incident pattern:** A service calls a downstream API without a retry. A transient TCP reset (a load balancer deploy, a dropped packet during a NIC failover) turns into a user-visible 500. Worse: the team then adds naive retries, and the next downstream brownout becomes a **retry storm** — every client retries 3×, tripling load on a service that is already drowning.

**Countermeasure:** retries with **exponential backoff and jitter**, capped by a **retry budget** (e.g., retries may add at most 10% extra load), and **idempotency keys** so a retried write can't double-execute. AWS's Builders' Library treats this trio as one inseparable pattern. See [Retries, Backoff & Jitter](/courses/system-design-patterns/resilience-and-reliability/retries-backoff-and-jitter/) and [Idempotency](/courses/system-design-patterns/consensus-and-coordination/idempotency/).

> **Pitfall:** Retrying a non-idempotent write on an ambiguous timeout is how customers get double-charged. The retry is only safe once the operation is idempotent — the two patterns must ship together.

### 2. Latency is zero

**Incident pattern:** A page render fans out to 30 sequential microservice calls that were "fast in staging" (same rack, 0.2 ms). In production, cross-AZ hops cost ~1 ms and cross-region ~70 ms; the page now takes seconds. The classic N+1 query problem, re-created at the RPC layer.

**Countermeasure:** budget latency explicitly ([latency numbers](/courses/system-design-patterns/distributed-fundamentals/latency-numbers/) every engineer should know), batch and parallelize fan-outs, cache aggressively, colocate chatty services, and set **deadlines that propagate** down the call tree so a doomed request stops consuming resources ([Timeouts & Deadline Propagation](/courses/system-design-patterns/resilience-and-reliability/timeouts-and-deadline-propagation/)). gRPC encodes this directly: deadlines flow with the request and every hop can check `context` cancellation.

### 3. Bandwidth is infinite

**Incident pattern:** An event pipeline ships full entity snapshots on every change. It works at 100 msg/s; at 50k msg/s it saturates NICs, consumer lag climbs unbounded, and the queue becomes a multi-hour time machine. Or: a mobile app ships a chatty JSON protocol and users on 3G in low-connectivity regions churn.

**Countermeasure:** **backpressure** — bounded queues, load shedding, and flow control so producers slow down instead of drowning consumers ([Backpressure & Load Shedding](/courses/system-design-patterns/load-balancing-and-traffic/backpressure-and-load-shedding/)); delta encoding, compression, and compact wire formats (protobuf/Avro over JSON).

### 4. The network is secure

**Incident pattern:** "It's inside the VPC" becomes the security model. One compromised pod can then read every internal API — no authn between services, secrets in plaintext env vars. Capital One's 2019 breach was an SSRF pivoting through exactly this kind of trusted-interior assumption.

**Countermeasure:** **zero trust**: mTLS between services (service meshes like Istio make this a config flag), per-service identity and least-privilege authorization, encrypt in transit *and* at rest. Assume the attacker is already inside the perimeter.

### 5. Topology doesn't change

**Incident pattern:** A client caches downstream IPs at startup (or the JVM caches DNS forever). A deploy replaces the fleet; the client keeps hammering dead IPs and takes a full outage during what should have been an invisible rolling restart. Kubernetes makes this worse: pods churn constantly by design.

**Countermeasure:** **service discovery** with health-checked registration and TTL-respecting resolution ([Service Discovery](/courses/system-design-patterns/load-balancing-and-traffic/service-discovery/)), connection draining on shutdown, and topology-aware placement — spread replicas across AZs, keep quorums AZ-balanced so losing one zone can't lose a majority.

### 6. There is one administrator

**Incident pattern:** Your service is fine, but a partner team's config push changes a shared load balancer's timeout from 60 s to 5 s and your long-running exports start failing. Nobody in your on-call rotation changed anything. Debugging takes a day because there is no shared change log across the org boundary.

**Countermeasure:** explicit contracts (SLOs, versioned APIs, deprecation policies), decentralized observability with distributed tracing so a request can be followed across ownership boundaries, and designing for **graceful degradation** when a dependency you don't control misbehaves.

### 7. Transport cost is zero

**Incident pattern:** The AWS bill arrives. Cross-AZ traffic ($0.01–0.02/GB each direction) from a chatty replication scheme costs more than the compute. Serialization is also not free: a service spends 30% of CPU marshalling JSON.

**Countermeasure:** treat data movement as a line item — colocate chatty components, compress, use binary formats, and know that "just fan out to another region" has a dollar cost that belongs in the design discussion (staff-level candidates mention it unprompted).

### 8. The network is homogeneous

**Incident pattern:** A protocol works between identical Linux boxes in one datacenter, then breaks against a partner's stack that fragments differently, an MTU-mismatched VPN path (silent blackholing of large packets), or mobile clients on high-loss links. Or: a "uniform" fleet quietly contains three instance generations, and tail latency comes entirely from the oldest one.

**Countermeasure:** standard, self-describing protocols with explicit versioning and schema evolution ([Serialization & Schema Evolution](/courses/system-design-patterns/storage-engines/serialization-and-schema-evolution/)); test across the real diversity of paths; monitor tail latency per hardware/network segment, not just fleet-wide averages.

### The map, in one table

| # | Fallacy | Typical symptom in production | Primary defense |
|---|---------|-------------------------------|-----------------|
| 1 | Network is reliable | Transient 500s; retry storms; duplicate writes | Retries + backoff + jitter, retry budgets, idempotency keys, circuit breakers |
| 2 | Latency is zero | Sequential fan-out makes pages take seconds; timeouts under load | Latency budgets, batching, caching, deadline propagation |
| 3 | Bandwidth is infinite | Saturated NICs, unbounded consumer lag | Backpressure, load shedding, compression, deltas |
| 4 | Network is secure | Lateral movement after one compromised node | mTLS, zero trust, least-privilege service identity |
| 5 | Topology is stable | Clients hammering dead IPs after a deploy | Service discovery, health checks, connection draining, AZ-aware placement |
| 6 | One administrator | Cross-team config change breaks you silently | SLO contracts, versioned APIs, distributed tracing |
| 7 | Transport cost is zero | Surprise cross-AZ bill; CPU burned on serialization | Colocation, binary formats, cost-aware data placement |
| 8 | Homogeneous network | Works in DC, breaks on mobile/partner/mixed fleet | Standard protocols, schema versioning, per-segment tail monitoring |

### The partial-failure model ties it together

```mermaid
sequenceDiagram
    participant C as Client
    participant N as Network
    participant S as Server
    C->>N: request
    Note over N: Outcome 1 — lost before arrival<br/>(safe to retry)
    N->>S: request delivered
    S->>S: executes side effect
    S-->>N: response
    Note over N: Outcome 2 — response lost<br/>(side effect HAPPENED, client sees timeout)
    N-->>C: timeout either way
    Note over C: Client cannot distinguish the two.<br/>Retry is only safe if the operation is idempotent.
```

This diagram is the whole chapter in one picture: because the client cannot tell "request lost" from "response lost," every mitigation for fallacy #1 must assume the side effect may have happened. That single ambiguity is why idempotency, exactly-once illusions, and [distributed locks with fencing tokens](/courses/system-design-patterns/consensus-and-coordination/distributed-locks-and-fencing-tokens/) exist.

> **Deep dive:** Mature RPC stacks encode the countermeasures so you don't hand-roll them: gRPC has deadlines and cancellation propagation; Envoy has retry budgets, outlier detection, and circuit breaking; service meshes add mTLS. In an interview, saying "I'd push retries/mTLS/timeouts into the mesh layer so every service gets them uniformly" shows you know where the defense *lives*, not just that it exists.

## Variations & Alternatives

The original eight are datacenter-era; modern practice adds a few:

- **"The clock is correct."** NTP drifts, VMs pause, leap seconds happen. This one earned its own chapter: [Time, Clocks & Ordering](/courses/system-design-patterns/distributed-fundamentals/time-clocks-and-ordering/).
- **"Autoscaling is instant."** Scale-out takes minutes (image pull, warm-up, cache fill); traffic spikes take seconds. The gap is why you still need load shedding and over-provisioned headroom.
- **"The cloud provider is reliable."** Regional outages (S3 2017, us-east-1 2021, Crowdstrike-style correlated failures) mean single-region designs inherit the provider's blast radius.
- **"Failure domains are independent."** Correlated failure — shared power, shared certificate expiry, shared deploy pipeline — breaks the independence math behind "three replicas = safe."

**Chaos engineering** is institutionalized fallacy-testing: Netflix's Chaos Monkey kills instances (fallacies 1, 5), latency injection tests 2, region evacuation drills test the modern additions. Rather than assuming the fallacies away, you continuously prove your defenses work ([Chaos Engineering](/courses/system-design-patterns/resilience-and-reliability/chaos-engineering/)).

The alternative philosophy is to **stop hiding the network**: message-passing designs (queues, event-driven architectures) make asynchrony and failure explicit in the programming model instead of disguising them as function calls. That's a trade — you give up request/response simplicity for honesty about delivery semantics.

## Where It Shows Up in Interviews

- **The timeout probe.** In nearly every HLD ([payment system](/courses/system-design/commerce-and-transactions/design-a-payment-system/), booking, checkout) the interviewer will pick one arrow on your diagram and ask what happens when it times out. The strong answer names the ambiguity, then the pattern: "The charge may have happened, so I retry with the same idempotency key; the provider dedupes."
- **The design-review framing.** When you add a component, name the fallacy you're defending against: "I'm putting a circuit breaker here because the network isn't reliable and I don't want this dependency's brownout to cascade." Naming the assumption is what separates memorized boxes from reasoning.
- **Behavioral crossover.** "Tell me about your worst outage" stories almost always reduce to one of the eight — a cached IP after a topology change, a retry storm, a cross-team config change. Framing your incident story with the fallacy it violated is an easy credibility win.

> **Interview tip:** You don't need to recite the list. Internalize the three-outcome model (success / failure / ambiguous) and the table above; then, for any arrow you draw, be ready to say what breaks and which defense you'd deploy. Interviewers probe the fallacies implicitly — answer them explicitly.

## Trade-offs & Failure Modes

Defensive machinery is not free, and over-defense is its own outage class:

| Defense | Cost / failure mode when overdone |
|---------|-----------------------------------|
| Retries | Retry storms amplify brownouts N× per layer; retries stacked at every layer multiply (3 layers × 3 retries = 27 attempts) |
| Timeouts | Too short: false failures under normal p99 jitter. Too long: threads pile up and you exhaust connection pools before the timeout ever fires |
| Circuit breakers | Add latency and complexity; a badly tuned breaker flaps, or opens fleet-wide on a localized problem |
| mTLS everywhere | Cert rotation becomes an availability dependency — expired certs are a top-5 outage cause |
| Aggressive health checks | Health-check traffic itself becomes load; correlated check failures during a partial partition evict healthy nodes |

Two rules of thumb keep the machinery honest:

1. **Retries belong at one layer** (usually the outermost client that owns the user experience), with a budget, against idempotent operations.
2. **Timeouts must shrink as you go deeper** in the call tree (deadline propagation), or an inner call can outlive the request that spawned it.

> **Pitfall:** The most common senior-candidate mistake is proposing every defense at once ("retries, plus circuit breakers, plus hedging, everywhere"). Layered retries without budgets convert a 10-second brownout into a self-sustaining overload. Say where each defense lives and why only there.

## Interview Follow-up Questions

**1. "Design a safe retry policy for a payment capture call."**
Idempotency key generated client-side and persisted before the first attempt; exponential backoff with full jitter; cap at 2–3 attempts within the user-facing deadline; retry only on ambiguous outcomes (timeout, 5xx), never on 4xx; and a retry budget so retries can't exceed ~10% of baseline traffic.

**2. "Your service calls three downstreams sequentially with a 1 s timeout each, and your SLA is 2 s. What's wrong?"**
Worst case is 3 s before my own work — timeouts don't compose. Fix with deadline propagation: give the whole request one 2 s budget, pass the remaining deadline to each hop, and parallelize independent calls.

**3. "What breaks when topology changes mid-deploy, and how do you make deploys invisible?"**
Cached IPs/connections point at terminated instances. Defense: registry-based discovery with health checks, DNS TTLs actually honored, connection draining (stop accepting, finish in-flight, deregister before SIGKILL), and client-side outlier detection to eject bad endpoints fast.

**4. "A timeout fires on a call that moves money. Walk me through your options."**
Never blind-retry, never assume failure. Options in order: retry with the same idempotency key if the provider supports dedup; otherwise query the provider for the transaction's status (read-your-write reconciliation); otherwise emit to a reconciliation queue that settles ambiguous transactions asynchronously and only then notify the user.

**5. "Why is 'add a retry' sometimes the change that causes the next outage?"**
Retries multiply load exactly when the system is least able to absorb it — a 50% capacity brownout with 3× retries becomes 300% offered load, which is a metastable failure: the overload persists even after the trigger clears. Budgets, jitter, and circuit breakers exist to break that feedback loop.

**6. "How would you defend a design against a whole AZ disappearing?"**
Topology-aware placement: replicas spread across ≥3 AZs, quorum systems sized so one AZ is a minority, load balancers with cross-zone failover, and capacity headroom (each AZ pair must absorb the third's traffic). Then test it — a game-day AZ evacuation, not a diagram.

**7. "When would you use hedged requests, and what's the risk?"**
For latency-critical, idempotent reads with heavy tails: send a second request to a different replica after the p95 latency elapses and take the first response. Risk: hedging adds load (bounded, since only ~5% of requests hedge), and it's unsafe for non-idempotent operations.

## Resources

- [The 8 Fallacies of Distributed Computing — Deutsch's list with commentary (Architecture Notes)](https://architecturenotes.co/p/fallacies-of-distributed-systems) — modern, illustrated walkthrough of all eight with production framing; the best single-page refresher.
- [AWS Builders' Library: Timeouts, retries, and backoff with jitter](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/) — Amazon's canonical treatment of fallacy #1's countermeasures, including the retry-budget reasoning most blog posts skip.
- [Notes on Distributed Systems for Young Bloods — Jeff Hodges](https://www.somethingsimilar.com/2013/01/14/notes-on-distributed-systems-for-young-bloods/) — battle-earned aphorisms ("distributed systems are different because they fail often") that map straight onto the fallacies.
- [Marc Brooker: Timeouts, and why they're hard](https://brooker.co.za/blog/2021/05/24/metastable.html) — metastable failures and retry storms explained by an AWS engineer; the definitive answer to follow-up #5.
- [Fallacies of Distributed Computing Explained — Arnon Rotem-Gal-Oz (PDF)](https://www.researchgate.net/publication/322500050_Fallacies_of_Distributed_Computing_Explained) — the classic long-form paper expanding each fallacy with examples; worth one careful read.
- [Netflix Tech Blog: The Chaos Monkey / Chaos Engineering upgraded](https://netflixtechblog.com/chaos-engineering-upgraded-878d341f15fa) — how Netflix institutionalized fallacy-testing in production.
- [A Note on Distributed Computing — Waldo et al. (Sun, 1994)](https://scholar.harvard.edu/files/waldo/files/waldo-94.pdf) — the academic companion piece arguing local and remote calls can never be unified; the theoretical backbone of this chapter.
