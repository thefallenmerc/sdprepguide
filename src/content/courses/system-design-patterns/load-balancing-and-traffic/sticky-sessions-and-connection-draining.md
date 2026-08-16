---
title: "Sticky Sessions & Connection Draining"
description: "Session affinity mechanics, why stickiness fights elasticity, when it's legitimately needed, and the exact choreography of a zero-downtime deploy."
order: 8
status: complete
chapterType: pattern
difficulty: intermediate
tags: [sticky-sessions, session-affinity, connection-draining, graceful-shutdown, websockets, zero-downtime]
companies: [AWS, Discord, Shopify, Atlassian, Kubernetes]
---

## What & Why

**Session affinity ("sticky sessions")** makes a load balancer route all requests from one client to the same backend instance. **Connection draining** (AWS calls it *deregistration delay*) is the discipline of letting an instance finish its in-flight work before you kill it. They're taught together because they answer the same underlying question: *what state lives on an individual server, and what happens to it when that server goes away?*

Stickiness exists because servers accumulate per-client state: a legacy session object in heap memory, a warm local cache, an open WebSocket. Routing the client elsewhere loses that state — a logout, a cold cache, a dropped connection. Affinity papers over the statefulness instead of removing it.

That's also the case against it. A sticky fleet is a collection of small pet servers rather than an interchangeable herd: load skews toward instances that happened to attract heavy users, scaling in strands sessions, and every instance death is a user-visible event. The modern default is **stateless services + externalized session state** (Redis, signed tokens), with stickiness reserved for the cases where state on the instance is the point — long-lived connections and deliberately warm caches.

Connection draining, by contrast, is non-negotiable everywhere. Deploys, autoscaling, and spot reclamation kill instances constantly; without a drain sequence, every one of those events truncates in-flight requests into a burst of 502s. Zero-downtime operations are mostly the art of getting the shutdown ordering right.

## How It Works

### Affinity mechanisms compared

| Mechanism | How it binds | Survives client IP change | Survives target death | Load distribution | Notes |
|---|---|---|---|---|---|
| **LB-generated cookie** (e.g., ALB `AWSALB`) | LB sets an opaque cookie encoding the target; duration-based expiry | Yes | No — LB re-routes, state lost | Good (initial pick is balanced) | Zero app changes; cookie is LB-owned |
| **Application cookie** (e.g., `JSESSIONID`, ALB app-cookie mode) | App sets the cookie; LB keys affinity on it | Yes | No | Good | App controls session lifetime; affinity follows login/logout |
| **Source-IP hash** | `hash(client IP) → target` | No — NAT/mobile roaming rebinds | No — hash re-shuffles broadly unless consistent | Poor behind large NATs (one office = one backend) | Only option for L4 LBs with no cookie visibility |
| **Consistent-hash affinity** (ring/Maglev/rendezvous) | `consistent_hash(key) → target`; key = user ID, session ID | Yes (key-based) | Partially — only keys on the dead node move | Good with virtual nodes | "Soft stickiness": survives topology change with minimal reshuffle; ideal for cache locality |

Cookie stickiness is the L7 default: precise, per-browser, TTL-controlled. IP hash is the blunt L4 fallback with well-known pathologies (mega-NATs creating hot backends, mobile clients hopping networks). Consistent hashing is the interesting one — because only `1/N` of keys move when a node joins or leaves, it gives you cache-locality affinity that *degrades gracefully* instead of shattering, which is why Envoy and HAProxy offer ring-hash/Maglev balancing. (Mechanics in [Consistent Hashing](/courses/system-design-patterns/partitioning-and-replication/consistent-hashing/).)

> **Pitfall:** Stickiness is *routing preference*, not a guarantee. Every mode breaks on target death, LB failover, or cookie expiry. If your correctness depends on the same server being hit twice, you don't have affinity — you have a distributed-state bug waiting for a deploy.

### Why stickiness fights elasticity and resilience

- **Hot instances.** Affinity freezes the client→server mapping, so load follows historical assignment, not current capacity. One instance that collected the heavy tenants runs hot while neighbors idle — and least-outstanding-requests balancing can't help, because it's not allowed to move anyone.
- **Scale-in strands sessions.** Removing an instance orphans everything sticky to it. Autoscalers either become session-aware (complex) or ignore sessions (lossy). Spot/preemptible instances make this a constant event, not a rare one.
- **Deploys multiply the cost.** Every rolling deploy replaces every instance, so with in-memory sessions, *every deploy logs out every user* unless you drain for as long as your longest session — which is forever.
- **The real fix is externalizing state.** Sessions in Redis/DynamoDB (millisecond lookup, TTL for expiry) or stateless signed tokens (JWTs — with their own revocation and size trade-offs) make every backend interchangeable. Then the LB balances on load alone, scale-in is free, and instance death costs nothing but a cache warm-up.

### When stickiness is legitimately needed

1. **Long-lived connections** — WebSockets, gRPC streams, SSE. The "session" is a TCP connection; it is *physically* on one server. This isn't optional affinity, it's the nature of the beast — the design question moves to reconnect protocols.
2. **Warm server-side caches.** If request cost drops 10× when the user's working set is in local memory (per-user ML feature caches, document editing sessions, game-server state), consistent-hash affinity is a deliberate performance architecture, not a smell.
3. **Stateful protocols and legacy apps** — multi-request handshakes, FTP-style protocols, or a framework whose session refactor you haven't paid for yet. Legitimate as a bridge, with an exit plan.

### Connection draining: the exact choreography

Graceful shutdown is an ordering problem. The invariant: **stop receiving new work before you stop doing work, and don't exit until accepted work is done or a deadline passes.**

1. **Deregister / fail readiness.** Remove the instance from the LB target pool (or flip the readiness probe). Critically, propagation isn't instant — the LB or kube-proxy on every node needs seconds to observe the change, and traffic keeps arriving in that window.
2. **Wait out the propagation race.** Keep serving normally for a few seconds *after* deregistration begins. This is exactly what Kubernetes' `preStop: sleep 5-15s` hack is: SIGTERM is delayed until endpoint removal has actually propagated, so no request arrives at a server that has stopped accepting.
3. **Stop accepting, finish in-flight.** Close the listener, let active requests run to completion, and terminate idle keep-alive connections (send `Connection: close` on final responses so clients re-resolve to live instances).
4. **Drain deadline.** A bounded wait — ALB's deregistration delay (default 300s), Kubernetes' `terminationGracePeriodSeconds` (default 30s). Whatever is still running when it expires is forcibly cut (SIGKILL). The timeout must exceed your slowest legitimate request, or deploys will truncate it.
5. **Exit cleanly** — flush logs/metrics, close DB pools, then exit.

```mermaid
sequenceDiagram
    participant O as Orchestrator (deploy)
    participant LB as Load Balancer
    participant S as Server instance
    participant C as Clients

    O->>LB: Deregister instance / readiness=false
    Note over LB: Propagation lag (1–10s)<br/>traffic still arrives
    C->>S: Requests keep landing
    S->>C: Served normally (still accepting)
    O->>S: SIGTERM (after preStop sleep)
    S->>S: Close listener — no NEW connections
    C->>S: In-flight requests continue
    S->>C: Responses + "Connection: close" on keep-alives
    Note over S: Drain window<br/>(deregistration delay / grace period)
    alt All in-flight complete
        S->>O: Exit 0
    else Deadline expires
        O->>S: SIGKILL — remaining requests fail
    end
    C->>LB: New requests
    LB->>C: Routed to remaining healthy instances
```

> **Deep dive:** The deploy-time 502s that "only happen during rollouts" almost always come from step 2 being skipped: the app dies on SIGTERM immediately, while the LB — which hasn't finished propagating the deregistration — sends one more request into a closed socket. The fix is embarrassing but correct: sleep before shutting down. Kubernetes 1.29+ lets you declare it natively (`lifecycle.preStop.sleep`).

### Draining long-lived connections

A WebSocket doesn't "complete" — a 30-second drain would sever every live connection. Draining becomes a **client migration protocol**:

- **Tell clients to move.** HTTP/2's `GOAWAY` frame is the protocol-level version: "finish open streams, open new ones elsewhere." For WebSockets, send an application-level "reconnect" message or a close frame with a resumable code.
- **Jitter the reconnects.** 100k connections told to reconnect simultaneously is a self-inflicted thundering herd onto the remaining fleet. Spread reconnects over tens of seconds and cap per-instance accept rates.
- **Resume, don't restart.** Discord's gateway is the reference design: clients hold a `session_id` and last-received sequence number; on reconnect they `RESUME` and the server replays missed events, so a server drain is invisible above the transport layer. Session state (or the event buffer) must live off-instance — or the resume has nowhere to land.
- **Budget realistic drain times.** Realtime fleets drain in minutes, not seconds — deploy tooling and grace periods must reflect that, and deploys become rolling waves sized so the surviving fleet can absorb each wave's reconnections.

### Zero-downtime deploy checklist

- [ ] LB health/readiness check hits a real endpoint the app controls (not TCP-open)
- [ ] Deregistration (readiness flip) happens **before** SIGTERM, with a propagation sleep between
- [ ] App handles SIGTERM: close listener → drain in-flight → exit; never dies instantly
- [ ] Drain deadline > slowest legitimate request/stream wind-down (align ALB deregistration delay and `terminationGracePeriodSeconds`)
- [ ] Keep-alive connections actively closed (`Connection: close`), not left to idle into a dead server
- [ ] Long-lived connections get a reconnect signal (GOAWAY / app-level) with jitter + session resume
- [ ] Sessions externalized — a deploy must not log anyone out
- [ ] Rollout waves sized so remaining capacity absorbs drained traffic + reconnect herd
- [ ] Deploy-time dashboards watch 5xx and p99 *during* rollout, with automatic pause/rollback

## Variations & Alternatives

- **Externalized session store (the stickiness killer).** Redis/Memcached/DynamoDB with TTLs: one extra ~1ms lookup per request buys a fully interchangeable fleet. The standard answer for web sessions.
- **Stateless tokens (JWT).** No lookup at all — state travels in the signed token. Trade-offs: revocation requires a denylist (reintroducing the store), tokens bloat cookies/headers, and secrets rotation needs care. Best for short-lived auth claims, not shopping carts.
- **Consistent-hash "soft stickiness."** Affinity for cache locality that survives topology change — only the dead node's keys move. The middle path when warm caches matter but correctness can't depend on affinity.
- **Connection-layer indirection for realtime.** A thin, rarely-deployed gateway tier holds the WebSockets and proxies to stateless logic services behind it — deploys of business logic no longer touch connections at all. (Slack and Discord both converge on this shape.)
- **Blue-green / traffic-shifted deploys.** Instead of draining instance by instance, shift traffic between whole fleets (ALB weighted target groups, service-mesh traffic splitting). Draining still happens — once, on the old fleet — but rollback becomes instant.

## Where It Shows Up in Interviews

- **"Your servers hold a million WebSockets — how do you deploy?"** The signature question in chat/realtime designs (Discord, Slack, trading dashboards). Expected: GOAWAY/reconnect signaling, jittered migration, session resume with off-instance state, wave-sized rollouts.
- **The scaling-flaw probe.** You mention sticky sessions; the interviewer asks what happens on scale-in or instance death. Expected: name the hot-instance and lost-session problems unprompted and pivot to an external session store.
- **Zero-downtime deploy walkthroughs.** "A request arrives 50ms after shutdown starts — trace it." Tests whether you know the deregistration→SIGTERM ordering and the propagation race.
- **Kubernetes-flavored rounds.** preStop sleeps, readiness vs. liveness, `terminationGracePeriodSeconds` — the same pattern in platform vocabulary.
- **Flash-sale and gaming designs** where per-instance state (game servers, auction rooms) makes affinity load-bearing and draining a product feature ("finish the match, then recycle the server"). Related: [flash-sale system](/courses/system-design/infrastructure-problems/design-a-flash-sale-system/).

> **Interview tip:** When stickiness comes up, volunteer the strong default — "I'd externalize sessions to Redis so the fleet stays stateless" — *then* name the exceptions (WebSockets, warm caches) where affinity is the right call. Showing you know when the rule bends is the senior signal; clinging to either extreme is not.

## Trade-offs & Failure Modes

- **Hot backends.** Affinity concentrates heavy users; the LB can't rebalance without breaking sessions. Detectable as high variance in per-instance CPU with equal request counts. Mitigations: cap per-instance sessions, shorter affinity TTLs, or consistent-hash with bounded loads.
- **Session loss on death.** In-memory sessions + instance failure = logged-out users, emptied carts. The failure is invisible in tests (single instance, no churn) and constant in production (autoscaling, spot reclaim, deploys).
- **Mega-NAT skew with IP hash.** A university or carrier NAT maps thousands of users to one IP → one backend. IP-hash stickiness should never carry meaningful traffic behind large NATs.
- **Drain timeout vs. the 10-minute upload.** A 30s drain truncates long requests; a 900s drain makes every deploy glacial and every autoscale-in slow and expensive. Resolution: move long transfers off the request path (multipart to object storage, resumable uploads) so the drain window can stay short.
- **Propagation races.** Readiness flips and target deregistration take seconds to reach every LB node/kube-proxy. Shutting down before that propagates is *the* source of deploy-only 502s. Symmetrically, registration lag on scale-out means new capacity arrives late — health-check intervals bound both.
- **Cookie-eaten affinity.** Privacy modes, cookie clearing, and cross-device usage silently break cookie stickiness; the user lands on a cold instance mid-flow. Any flow that breaks when affinity breaks is a correctness bug, not a performance issue.
- **Reconnect thundering herd.** Draining a large WebSocket instance dumps its connections onto the fleet at once; without jitter and accept-rate caps, the herd can knock over the next instance and cascade — overload mechanics from [Backpressure & Load Shedding](/courses/system-design-patterns/load-balancing-and-traffic/backpressure-and-load-shedding/) apply directly.

> **Pitfall:** Treating `terminationGracePeriodSeconds` as the fix by itself. The grace period only bounds how long the app *may* take after SIGTERM — if the app exits instantly on SIGTERM, or if SIGTERM arrives before endpoint removal propagates, you still drop requests. All three pieces (propagation delay, SIGTERM handling, adequate deadline) must be present.

## Interview Follow-up Questions

**1. Sticky sessions vs. a shared session store — how do you decide?**
Default to the shared store (Redis with TTLs): a ~1ms lookup buys a stateless, freely balanced, freely scalable fleet where deploys and instance deaths are invisible to users. Choose stickiness only when the state genuinely can't be externalized — live connections, warm caches with 10×-cost differentials — or as a scoped bridge for a legacy app, with consistent-hash affinity preferred so failures reshuffle minimally.

**2. Walk me through deploying to a fleet of WebSocket servers with zero user impact.**
Roll in waves: mark a wave unready, send app-level reconnect/GOAWAY messages with jittered delays so clients migrate gradually, let each server drain its connections within a generous grace period, then replace it. Clients resume (session ID + last sequence number, Discord-style) against state held off-instance, so users see at most a sub-second transparent reconnect; size waves so the surviving fleet absorbs both traffic and reconnect herds.

**3. How do you choose a drain timeout number?**
Bound it below by your slowest legitimate request — p99.9 request duration plus a margin — and above by operational patience (deploy duration = waves × drain time, and autoscale-in speed). If a handful of endpoints (uploads, exports, streams) dominate the tail, fix them instead: resumable uploads to object storage, async jobs — so the drain window can be ~30–60s rather than minutes.

**4. Why does the Kubernetes `preStop` sleep hack work, and what problem does it solve?**
Pod deletion sends SIGTERM and removes the pod's endpoint *concurrently and independently* — kube-proxy rules and LB targets update seconds later, so traffic keeps arriving after SIGTERM. A preStop sleep delays SIGTERM until endpoint removal has propagated, closing the race; the app then begins its drain having already stopped receiving new traffic. It works because it converts a distributed-ordering problem into a timing margin.

**5. What exactly happens to a request that arrives 50ms after shutdown begins?**
Depends on which phase: during the propagation window the instance is still accepting and must serve it normally (this is why you don't close the listener at deregistration time). After the listener closes, the TCP SYN is refused and the LB retries another target — invisible to the client if the LB retries idempotently on connect failure. The only lost requests are ones in flight past the drain deadline, which the deadline is sized to make ~zero.

**6. Your sticky fleet shows one instance at 90% CPU while others idle at 30%. Diagnose and fix.**
Affinity has pinned a skewed population — a few heavy tenants or a mega-NAT (if IP hash) landed on one instance, and the balancer can't move them without breaking sessions. Short-term: shorten affinity TTL or shed that instance's new-session assignment. Real fix: externalize the state so balancing can use least-outstanding-requests, or move to consistent-hash-with-bounded-loads if cache locality is the reason for affinity.

**7. How does HTTP/2 GOAWAY improve draining over plain HTTP/1.1 keep-alive handling?**
GOAWAY is an explicit protocol signal: it tells the client the highest stream ID that will be processed, so the client finishes those streams and opens new connections elsewhere — no guessing, no severed mid-flight requests. HTTP/1.1 has no equivalent; the server can only mark responses `Connection: close` and hope idle connections aren't reused into a closing socket, which is why H1 drains rely more heavily on LB-side connection management.

**8. Do JWTs eliminate the need for session stores entirely?**
No — they relocate the trade-off. Claims become verifiable without a lookup (great for fan-out auth), but instant revocation requires a denylist check, which is a session store again; token size taxes every request; and anything mutable (cart contents, preferences) doesn't belong in a signed client-held blob. Typical production shape: short-lived JWT for identity + server-side store for mutable session data.

## Resources

- [Sticky sessions for your Application Load Balancer — AWS docs](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/sticky-sessions.html) — the concrete mechanics of duration-based vs. application-based cookies (`AWSALB`/`AWSALBAPP`) on the LB you'll most likely be asked about.
- [Deregistration delay (connection draining) — AWS ALB docs](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/edit-target-group-attributes.html#deregistration-delay) — exact drain semantics, defaults, and what happens to in-flight requests at the deadline.
- [Graceful shutdown and zero-downtime deployments in Kubernetes — learnk8s](https://learnk8s.io/graceful-shutdown) — the best illustrated walkthrough of the SIGTERM/endpoint-propagation race and why the preStop sleep exists; interview-ready diagrams.
- [Kubernetes docs: Pod termination lifecycle](https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#pod-termination) — the authoritative ordering of preStop, SIGTERM, grace period, and SIGKILL.
- [Discord Gateway: Resuming sessions](https://discord.com/developers/docs/topics/gateway#resuming) — a production reconnect-and-resume protocol (session ID + sequence replay); the reference design for draining WebSocket fleets invisibly.
- [How Discord handles push request bursts of over a million per minute](https://discord.com/blog/how-discord-handles-push-request-bursts-of-over-a-million-per-minute-with-elixirs-genstage) — reconnect-herd and demand-management war story that pairs affinity with backpressure thinking.
- [RFC 9113 (HTTP/2), §6.8 GOAWAY](https://httpwg.org/specs/rfc9113.html#GOAWAY) — the protocol-level definition of graceful connection shutdown; skim to speak precisely about "finish current streams, go elsewhere."
- [Zero downtime deploys — GitHub engineering on graceful restarts](https://github.blog/engineering/how-we-deploy-github/) — a production deploy pipeline's view of draining, health checks, and rollout waves at scale.
