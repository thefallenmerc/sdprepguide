---
title: "L4 vs L7 Load Balancing"
description: "Transport vs application layer balancing: what each layer can see, NAT vs DSR vs Maglev-style datapaths, two-connection L7 proxying, and how real stacks layer both."
order: 1
status: complete
chapterType: pattern
difficulty: intermediate
tags: [load-balancing, l4, l7, nginx, envoy, maglev, grpc]
companies: [Google, AWS, Cloudflare, Netflix, Meta]
---

## What & Why

The one-line distinction: an **L4 load balancer** forwards packets or connections based on the transport-layer **5-tuple** (source IP, source port, destination IP, destination port, protocol) without ever parsing what's inside; an **L7 load balancer** terminates the protocol — usually TLS + HTTP — and routes **individual requests** based on their content (path, host, headers, cookies, gRPC method).

That difference in visibility drives everything else:

- **L4 sees:** IPs, ports, protocol, TCP flags, packet sizes. It cannot tell `/checkout` from `/healthz`, cannot see a `Host:` header, cannot distinguish two HTTP requests multiplexed on one connection.
- **L7 sees:** the full request — method, URL, headers, body (if it wants), TLS SNI, HTTP/2 streams, gRPC metadata. It can rewrite, retry, mirror, rate-limit, and authenticate per request.

Both exist because they optimize different things. L4 gives you raw throughput, protocol-agnosticism (works for MySQL, Redis, SMTP, QUIC, anything over IP), and near-zero added latency. L7 gives you routing intelligence, TLS termination, request-level retries, and rich observability — at the cost of CPU, latency, and a stateful proxy hop.

Real production stacks don't choose — they **layer**: anycast/ECMP spreads traffic to an L4 tier (Google Maglev, AWS NLB, Meta Katran, IPVS), which forwards to an L7 fleet (Envoy, ALB, nginx, HAProxy), which routes to services. Interviewers at staff level expect you to know which box in your diagram is which layer and why.

> **Interview tip:** When you draw "LB" in a high-level design, immediately say which layer it is. "An L7 load balancer like ALB or Envoy, because I need path-based routing and TLS termination here" signals seniority in one sentence. See [From Zero to Millions](/courses/system-design/interview-foundations/from-zero-to-millions/) for where the LB first appears in a scaling story.

## How It Works

### L4 mechanics

An L4 balancer picks a backend when the **first packet** of a connection (TCP SYN, or first UDP datagram) arrives, then must send every subsequent packet of that flow to the same backend. Three datapath designs:

| Datapath | How packets flow | Return path | Pros / cons |
|---|---|---|---|
| **NAT (full proxy at L4)** | LB rewrites dst IP → backend; rewrites src on reply | Through the LB both ways | Simple; LB sees both directions (can do conntrack); LB bandwidth is 2× the traffic |
| **DSR (Direct Server Return)** | LB rewrites only L2 MAC (or tunnels); backend has the VIP on loopback | Backend replies **directly to client** | LB handles only inbound (~request bytes, tiny vs responses); backend must accept VIP; same-L2 or tunnel required |
| **IP-in-IP / GUE encapsulation** | LB encapsulates the packet to the backend's real IP; backend decapsulates | Direct to client (DSR-style) | Works across L3 networks; used by Maglev and Katran; needs tunnel config on backends |

The scale trick used by **Google Maglev** and **Meta Katran**: run a *fleet* of stateless-ish L4 balancers behind **ECMP**. Routers hash each flow's 5-tuple and spray flows across N identical LB machines, all announcing the same VIP via BGP. Each LB machine then applies **consistent hashing (Maglev hashing)** over the backend set, so that *any* LB machine, given the same 5-tuple, picks the *same* backend — even a packet that lands on a different LB after an ECMP reshuffle still reaches the right server. A small local connection table papers over the residual disruption when backends change. Katran implements this in **XDP/eBPF**, processing packets in the NIC driver before the kernel stack, reaching tens of millions of packets per second per machine.

Because L4 never terminates the connection, the backend sees the client's IP only if you preserve it — via DSR/tunneling (packet unmodified), or with NAT via the **PROXY protocol** (a small header HAProxy invented that prepends the original 5-tuple).

### L7 mechanics

The defining fact of L7: there are **two TCP connections** (and usually two TLS sessions). The client's connection terminates *at the proxy*; the proxy opens (or reuses from a pool) a separate connection to the backend. Consequences:

- The proxy can **terminate TLS**, inspect the request, and re-encrypt to the backend (or send plaintext inside the trusted network).
- It routes **per request**: `Host: api.example.com` + `path: /v2/users/*` → user-service; `Cookie: canary=1` → canary pool; gRPC method → specific cluster.
- It can **retry a failed request** against a different backend, add tracing headers, enforce timeouts and rate limits, compress, and emit per-route metrics — none of which L4 can do.
- Connection pooling decouples client behavior from backend load: 100k mobile clients on flaky connections can map to a few hundred warm HTTP/2 connections to backends.

### The two-tier stack, end to end

```mermaid
flowchart LR
  C[Client] -->|"anycast VIP"| R[Edge routers<br/>ECMP on 5-tuple]
  R --> M1[L4 LB #1<br/>Maglev / Katran]
  R --> M2[L4 LB #2]
  M1 -->|"consistent hash,<br/>IP-in-IP encap"| E1[L7 proxy<br/>Envoy / nginx]
  M2 --> E1
  M2 --> E2[L7 proxy]
  E1 -->|"route: /api/*<br/>retry, TLS"| S1[Service A]
  E1 --> S2[Service B]
  E2 --> S2
```

The L4 tier scales the *entry point* (one VIP, N machines, no single choke) and protects the L7 tier; the L7 tier does everything intelligent. AWS mirrors this: NLB (L4, millions of connections, static IPs) often fronts or sits beside ALB (L7, path routing); internally, ALB itself sits behind an L4 substrate.

## Variations & Alternatives

**Cloud-managed L4 vs L7 — the NLB/ALB decision:**

| Dimension | L4 (NLB, GCP passthrough NLB) | L7 (ALB, GCP HTTP(S) LB, Envoy) |
|---|---|---|
| Sees | 5-tuple, TCP/UDP | Full HTTP/2/3, gRPC, WebSocket upgrade |
| Routing granularity | Per connection | Per request |
| TLS | Passthrough (or TLS offload without HTTP parsing) | Terminates; SNI-based cert selection |
| Latency added | ~microseconds–sub-ms | ~ms-level (parse + TLS + queue) |
| Client IP | Preserved (DSR/tunnel) or via PROXY protocol | Via `X-Forwarded-For` |
| Retries / mirroring / auth | No | Yes |
| Static IP / non-HTTP protocols | Yes | No (HTTP-family only) |
| Cost model | Cheap per GB | More per request/LCU |

**Other placements of the same ideas:**

- **Service mesh sidecars** (Envoy per pod) push L7 balancing to the *client side of each hop* — every pod has a local L7 proxy with full endpoint knowledge. Centralized L7 tiers still front the edge. See [Sidecar & Service Mesh](/courses/system-design-patterns/architecture-patterns/sidecar-and-service-mesh/).
- **Client-side library LB** (gRPC's built-in policies, Finagle) removes the proxy hop entirely: the client resolves endpoints via [service discovery](/courses/system-design-patterns/load-balancing-and-traffic/service-discovery/) and balances itself. Cheapest datapath, hardest to upgrade fleet-wide.
- **Hardware appliances** (F5, Citrix ADC) — largely displaced by software L4 on commodity boxes + cloud L7, but still in enterprise datacenters.
- **DSR + XDP** for extreme cases: layer-4 at line rate for video/game/UDP workloads where responses vastly outweigh requests.

## Where It Shows Up in Interviews

- **Every HLD has an LB box.** The follow-up is always "what kind, and why?" — be ready to justify L7 for path routing/TLS or L4 for raw TCP throughput.
- **WebSockets / long-lived connections at scale:** millions of persistent connections (chat, live scoreboard) favor an L4 tier or a connection-optimized L7 tier; you must discuss what happens to connections when an LB instance deploys (see [Sticky Sessions & Connection Draining](/courses/system-design-patterns/load-balancing-and-traffic/sticky-sessions-and-connection-draining/)).
- **The gRPC trap** (a favorite senior-round probe): gRPC uses HTTP/2 — *one* long-lived TCP connection carrying many multiplexed streams. An L4 balancer balances **connections**, so all of a client's requests pin to whichever backend won the initial SYN. Result: perfect-looking connection counts, wildly skewed request load — a new backend gets *zero* traffic because no new connections are being opened. Fixes: an L7 proxy that balances per *stream/request* (Envoy, ALB with gRPC support), client-side LB with subsetting, or forcing periodic reconnects (`MAX_CONNECTION_AGE` on the server).
- **TLS termination placement:** edge termination (CDN/L7 edge) minimizes handshake RTTs for users; re-encryption to origin vs plaintext inside the VPC is a security/latency trade-off interviewers like to probe. This overlaps with [CDN internals](/courses/system-design-patterns/caching-and-cdn/cdn-internals/) and [Design a CDN](/courses/system-design/media-and-storage/design-a-cdn/).

> **Pitfall:** Saying "the load balancer retries the request" while pointing at an L4 box. An L4 balancer can't retry — it doesn't know where requests begin or end. Retries, timeouts per route, and circuit breaking are strictly L7 features.

## Trade-offs & Failure Modes

- **L7 costs real CPU and latency.** TLS handshakes, HTTP parsing, and buffering add ~1 ms and meaningful compute; the L7 fleet becomes a service you must capacity-plan, deploy carefully, and secure (it holds TLS keys).
- **L4 blindness.** No per-request routing, no request retries, health checks limited to "does TCP connect" unless you bolt on external checkers, and one hot connection (a gRPC firehose) cannot be split across backends.
- **The LB tier as SPOF.** A single LB VM is just a smaller bottleneck than the thing it fronts. Real answers: ECMP+BGP across an L4 fleet (any machine can die; flows re-hash and mostly survive thanks to consistent hashing), plus DNS spreading across multiple L7 IPs. Managed LBs hide this but you should be able to explain it.
- **Deploys and drains.** L7 restarts sever client connections unless you do graceful drain (stop accepting, finish in-flight, then exit). L4 with connection state loses conntrack entries on failover; stateless consistent hashing (Maglev) is precisely the mitigation.
- **Two-connection subtleties.** L7 idle-timeout mismatches (proxy pool keeps a connection the backend just closed) cause sporadic 502s; the standard fix is backend idle timeout > proxy idle timeout.

> **Deep dive:** Maglev's hashing is worth 60 seconds in an interview: each backend generates a permutation of table slots; backends take turns claiming slots until a ~65k-entry lookup table is full. Result: near-uniform load *and* minimal disruption — when one backend dies, only its slots move. That's why an ECMP reshuffle + backend change together still keep >99% of flows intact. Related math lives in [Consistent Hashing](/courses/system-design-patterns/partitioning-and-replication/consistent-hashing/).

## Interview Follow-up Questions

**Q: NLB or ALB for a public REST API — and what would change your answer?**
A: ALB — you want path/host routing, TLS termination, WAF integration, and per-request metrics. I'd switch to NLB (or add it in front) for non-HTTP protocols, a static-IP requirement (allowlisting), or millions of long-lived raw TCP connections.

**Q: Your gRPC service scaled from 3 to 10 pods but the 7 new pods get no traffic. Why, and what's the fix?**
A: gRPC multiplexes everything over long-lived HTTP/2 connections, and an L4 balancer only balances new connections — existing clients stay pinned. Fix: balance at L7 per-request (Envoy/ALB), use client-side load balancing with a resolver that sees all endpoints, or set server-side `MAX_CONNECTION_AGE` to force periodic re-balancing.

**Q: How does the load balancer itself avoid being a single point of failure?**
A: Run a fleet of identical L4 machines all BGP-announcing the same VIP; routers ECMP-hash flows across them. Consistent hashing (Maglev-style) ensures any machine maps a flow to the same backend, so losing an LB machine barely disrupts connections. At the DNS layer, publish multiple A records across zones.

**Q: Where do you terminate TLS and why?**
A: At the L7 edge (CDN or L7 LB) — it centralizes cert management and cuts handshake RTTs for users. Inside the network I'd re-encrypt (mTLS via mesh) for zero-trust posture, accepting the CPU cost; plaintext-in-VPC is defensible only with strong network isolation and a compliance sign-off.

**Q: How does an L4 balancer keep a TCP flow on the same backend if the balancer is stateless?**
A: Deterministic consistent hashing of the 5-tuple: every LB instance computes the same backend for the same tuple, so per-flow state is mostly unnecessary. A small local connection table handles the edge cases during backend-set changes.

**Q: Client IPs all show as the LB's IP in backend logs. Options?**
A: At L7, read `X-Forwarded-For` (trusting only your proxy chain). At L4 with NAT, enable PROXY protocol on both sides. With DSR/tunneling the packet is unmodified, so the real source IP is already there.

**Q: When is L4 alone the right answer, no L7 at all?**
A: Protocol isn't HTTP (databases, MQTT, game UDP, SMTP), latency budgets are sub-millisecond, or you're balancing massive long-lived TCP/WebSocket fan-in where per-request routing adds nothing. You give up request retries and content routing — acceptable when the protocol has its own semantics for that.

## Resources

- [Maglev: A Fast and Reliable Software Network Load Balancer (Google, NSDI '16)](https://research.google/pubs/pub44824/) — the canonical L4-at-scale paper: ECMP fleets, consistent hashing, kernel bypass; the design most cloud L4 products descend from.
- [Introduction to Modern Network Load Balancing and Proxying — Matt Klein](https://blog.envoyproxy.io/introduction-to-modern-network-load-balancing-and-proxying-a57f6ff80236) — the single best conceptual overview of L4 vs L7, written by Envoy's creator; interview-ready framing throughout.
- [Katran: an XDP-based load balancer (Meta engineering blog)](https://engineering.fb.com/2018/05/22/open-source/open-sourcing-katran-a-scalable-network-load-balancer/) — how eBPF/XDP moves L4 forwarding into the NIC driver; open-source, readable code.
- [Envoy architecture overview (docs)](https://www.envoyproxy.io/docs/envoy/latest/intro/arch_overview/arch_overview) — precise reference for L7 mechanics: listeners, connection pooling, per-request routing, retries.
- [AWS docs: ALB vs NLB comparison](https://docs.aws.amazon.com/elasticloadbalancing/latest/userguide/elb-product-comparison.html) — the feature matrix you'll be implicitly quizzed on in AWS-flavored interviews.
- [Cloudflare: Unimog, our edge load balancer](https://blog.cloudflare.com/unimog-cloudflares-edge-load-balancer/) — L4 balancing on every edge server (no dedicated tier), a clever variation on the Maglev pattern.
- [gRPC blog: Load Balancing in gRPC](https://grpc.io/blog/grpc-load-balancing/) — the authoritative explanation of the per-connection vs per-call problem and the proxy vs client-side options.
