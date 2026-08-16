---
title: "Service Discovery"
description: "How services find each other when instances are ephemeral: client-side vs server-side discovery, registry patterns, health integration, DNS vs dedicated registries, and Kubernetes-native discovery."
order: 4
status: complete
chapterType: pattern
difficulty: intermediate
tags: [service-discovery, registry, consul, eureka, kubernetes, dns, health-checks]
companies: [Netflix, HashiCorp, Uber, Airbnb, Swiggy]
---

## What & Why

In a static world, service A calls service B at `10.0.4.12:8080`, and that address lives in a config file. Autoscaling, container orchestration, and spot instances destroyed that world. A modern service's instance set changes by the minute: deploys replace every pod, scale-out adds ten instances at 6 PM, a bad node takes three of them down at 2 AM. Any hardcoded address list is wrong within hours, and classic DNS with long TTLs lags reality by minutes — long enough to send real traffic to dead instances.

Service discovery is the pattern that closes this gap: a **registry** holds the live set of (service name → healthy endpoints) mappings, instances get **registered** into it as they come and go, and consumers **resolve** a logical name ("payments-service") into fresh, healthy addresses at call time.

Three questions define every discovery design, and interviewers probe all three:

1. **Who writes the registry?** The instance itself (self-registration) or an external agent/orchestrator (third-party registration)?
2. **Who reads it and balances?** The calling client (client-side discovery) or an intermediary like a load balancer or proxy (server-side discovery)?
3. **How does health flow in?** Heartbeats with TTLs, active health checks, or orchestrator readiness signals?

Named systems you should be able to place: Netflix **Eureka** (AP, client-side), HashiCorp **Consul** (CP registry with agent health checks), **ZooKeeper**/**etcd** (CP coordination stores used as registries), **Kubernetes Services + EndpointSlices** (third-party registration driven by the orchestrator), and **AWS Cloud Map** (managed registry behind DNS and API).

## How It Works

### Registration: self vs third-party

**Self-registration**: the instance, on startup, POSTs its own address to the registry and then keeps a heartbeat alive (Eureka clients renew a lease every 30s by default; Consul supports TTL checks the service must refresh). On shutdown it deregisters — and when it crashes without deregistering, the lease expiry cleans it up. Cost: every service embeds registry client logic, and a wedged process can keep heartbeating while serving nothing.

**Third-party registration**: something *outside* the process observes it and manages the registry entry. This is the Kubernetes model — the kubelet runs readiness probes, and the endpoint controller writes EndpointSlices; the app knows nothing about discovery. Registrator-style sidecars and Consul's agent mode are the same idea. Cost: one more moving piece, but the app stays clean and a crashed process is observed dead rather than trusted to report.

### Discovery: client-side vs server-side

```mermaid
flowchart TB
  subgraph CS["Client-side discovery"]
    A[Service A] -->|"1: resolve payments"| R[(Registry)]
    R -->|"2: endpoint list"| A
    A -->|"3: pick one, call directly"| B1[payments-1]
    A -.->|in-process LB| B2[payments-2]
  end
  subgraph SS["Server-side discovery"]
    C[Service A] -->|"1: call payments VIP"| LB[LB / proxy / kube-proxy]
    LB -->|"watches registry"| R2[(Registry)]
    LB -->|"2: forwards"| D1[payments-1]
    LB -.-> D2[payments-2]
  end
```

**Client-side**: the caller fetches (and caches) the endpoint list and load-balances in-process — Eureka + Ribbon, gRPC name resolvers against xDS or etcd, Finagle at Twitter. One less network hop, per-request routing intelligence (locality, outlier ejection), but every language and team now carries discovery + LB logic, and a registry bug ships inside every client binary.

**Server-side**: the caller hits a stable virtual address; an intermediary (cloud LB, kube-proxy-programmed VIP, Envoy sidecar) resolves and balances. Clients stay dumb — `http://payments/` just works — at the cost of an extra hop and a component whose capacity and health you now own.

| Dimension | Client-side | Server-side |
|---|---|---|
| Extra network hop | No | Yes (LB/proxy) |
| Client complexity | High — registry client + LB per language | Minimal — call a stable name/VIP |
| Routing intelligence | Rich, per-request (zone affinity, outlier ejection) | Limited to what the intermediary supports |
| Failure blast radius | Registry logic bug ships in every service | Intermediary is a shared dependency |
| Polyglot cost | Reimplement per language (or sidecar) | Free |
| Canonical examples | Eureka+Ribbon, gRPC xDS resolvers | K8s ClusterIP, AWS ALB, Envoy sidecar |

> **Interview tip:** When asked "how does A find B?", name the axis before the tool: "I'd use third-party registration via the orchestrator, and server-side discovery through a sidecar proxy — here's why" is a staff-level answer; "we'd use Consul" alone is not.

### Health integration

A registry of *addresses* is useless; the product is a registry of *healthy* addresses. Three signal types, in increasing depth:

- **TTL heartbeats (liveness lease)**: instance renews a lease; miss N renewals and you're evicted. Cheap, scales to tens of thousands of instances, but only proves the heartbeat thread is alive — a process with a deadlocked request pool still renews.
- **Shallow active checks**: registry agent hits `GET /healthz` every few seconds. Proves the HTTP stack answers.
- **Deep/readiness checks**: the endpoint verifies dependencies (DB connection, cache warm, config loaded). Kubernetes readiness probes gate EndpointSlice membership on exactly this — a pod that's alive but not ready receives no traffic.

> **Pitfall:** Deep health checks that fan out to dependencies convert one dependency's outage into total fleet ejection: if the DB blips, *every* instance fails its deep check simultaneously and the registry empties. Keep registry-facing checks about "can I serve," and let [circuit breakers](/courses/system-design-patterns/resilience-and-reliability/circuit-breaker/) handle dependency failure per-call.

The other health-timing problem is **propagation delay during deploys**. Registration lag (new instance serving but not yet discovered) wastes capacity; *de*registration lag (terminating instance still discovered) causes 503 bursts. The zero-503 recipe: fail readiness first, keep serving during the drain window, wait for propagation (a `preStop` sleep of 5–15s in Kubernetes), then exit — paired with [connection draining](/courses/system-design-patterns/load-balancing-and-traffic/sticky-sessions-and-connection-draining/).

## Variations & Alternatives

### DNS-based discovery

DNS is the discovery mechanism every client already speaks. **SRV records** carry port + weight + priority, not just IPs; Consul exposes its catalog over DNS (`payments.service.consul`); Kubernetes **headless Services** (`clusterIP: None`) return every ready pod IP as A/AAAA records, which is how StatefulSets and client-balancing gRPC clients enumerate peers.

Caveats: DNS TTLs are honored inconsistently (JVMs famously cache forever unless `networkaddress.cache.ttl` is set), there's no push — clients re-resolve on their own schedule — and plain A records lose port and weight information. DNS is fine for slowly-changing sets and cross-system boundaries; for minute-by-minute churn you want a watch/push API.

### Dedicated registries compared

| Registry | Consistency stance | Health model | Discovery interface | Notes |
|---|---|---|---|---|
| **Consul** | CP (Raft) | Agent-run checks (HTTP/TCP/TTL/script) | DNS + HTTP API + blocking queries | Also KV store + mesh (Connect); multi-DC federation |
| **Eureka** | AP by design | Client heartbeats, lease expiry | HTTP API, client-side caching | Netflix's stance: stale data beats no data; self-preservation mode stops mass-evicting on network partition |
| **etcd** | CP (Raft) | Lease-attached keys | gRPC watch streams | Building block (Kubernetes' own store), not a full discovery product |
| **ZooKeeper** | CP (ZAB) | Ephemeral znodes die with session | Watches (one-shot) | The 2000s-era standard (Kafka pre-KRaft, Curator recipes); session-expiry storms are a classic failure |

The **AP-vs-CP debate** is worth internalizing: for discovery, a slightly stale endpoint list is almost always better than an unavailable registry — a stale entry costs one failed call that retries elsewhere; an unavailable CP registry during partition can block resolution entirely. This is why Eureka chose AP, and why CP-registry users compensate with aggressive client caching. See [ZooKeeper & etcd](/courses/system-design-patterns/consensus-and-coordination/zookeeper-and-etcd/) for the consensus internals.

### Kubernetes-native discovery

Kubernetes bundles the whole pattern: a **Service** declares a logical name and selector; the endpoint controller performs third-party registration by writing **EndpointSlices** (sharded endpoint lists — the older single-object Endpoints hit size limits around thousands of pods); **kube-proxy** on every node programs iptables or **IPVS** rules so the Service ClusterIP DNATs to a ready pod — server-side discovery with no extra hop beyond the node's own kernel. CoreDNS layers names on top (`payments.default.svc.cluster.local`). At scale, IPVS beats iptables because rule evaluation is O(1) hash lookup vs O(n) chain traversal.

### Service mesh: discovery absorbed

A mesh (Istio/Linkerd) moves discovery into a sidecar Envoy fed by an **xDS control plane**: the proxy holds a warm, continuously-pushed endpoint set (EDS) plus L7 policy — retries, mTLS, outlier ejection — and the app just calls `localhost`. It's client-side discovery's intelligence with server-side's language-neutrality, bought with per-pod proxies and a control plane to operate. Full treatment in [Sidecar & Service Mesh](/courses/system-design-patterns/architecture-patterns/sidecar-and-service-mesh/).

## Where It Shows Up in Interviews

- **Every microservices HLD**: the moment you draw two services, "how does A find B?" is fair game. The expected ladder: logical name → registry → health-gated endpoints → who balances.
- **Deploy-safety follow-ups**: "you deploy payments and see a 30-second 503 burst — why?" tests whether you know the deregistration-lag/drain story.
- **Registry-outage reasoning**: "Consul is down — what happens to traffic?" separates candidates who know the fail-static principle from those who assume total outage.
- **Scale probes**: discovery for 10k services / 500k instances — push vs poll, watch fan-out, EndpointSlice-style sharding.
- **Multi-region**: resolving to local region first, failover routing when the local cell is unhealthy (Consul prepared queries, [DNS + Anycast](/courses/system-design-patterns/load-balancing-and-traffic/dns-and-anycast/) at the edge).

## Trade-offs & Failure Modes

**The registry is critical infrastructure.** It sits on the metadata path of every inter-service call. The mitigation is the **fail-static principle**: clients and proxies cache the last-known-good endpoint set and *keep using it* when the registry is unreachable. Envoy does exactly this — if xDS goes away, it serves with its current config. A registry outage should freeze topology, not break traffic. The corollary: never make a blocking registry call on the request path; resolve from cache, refresh in the background.

**Stale endpoints are unavoidable — budget for them.** Between an instance dying and its eviction propagating, callers will hit dead addresses. The complement is per-call resilience: connect timeouts, [retries with backoff](/courses/system-design-patterns/resilience-and-reliability/retries-backoff-and-jitter/) against a *different* endpoint, and outlier ejection (passively eject an endpoint after N consecutive failures without waiting for the registry).

**Thundering-herd refresh.** If 5,000 clients poll the registry every 10s, that's 500 QPS of pure metadata load — and a registry restart triggers simultaneous re-registration plus full-list fetches from everyone. Mitigations: watch/long-poll APIs with delta updates (Consul blocking queries, etcd watch, xDS incremental), jittered refresh intervals, and read replicas for the poll traffic.

**Health-check lies in both directions.** Shallow checks pass on a broken instance (heartbeat thread alive, worker pool dead); over-deep checks fail the whole fleet on one dependency blip. Eureka's **self-preservation mode** encodes the second lesson: if too many leases expire at once, assume it's a network problem and stop evicting — mass eviction is usually the registry mis-observing, not the fleet dying.

> **Deep dive:** Trace one instance's death end-to-end and sum the windows: failure detection (heartbeat interval × misses, e.g. 3×10s), registry commit, propagation to consumers (poll interval or push latency), local cache expiry. That sum — easily 30–90s in a poll-based system — is your stale-traffic window, and shrinking it is a tour of every trade-off in this chapter: faster heartbeats cost registry load; push costs fan-out infrastructure; shorter client caches cost resilience when the registry is down.

## Interview Follow-up Questions

**Q: Client-side or server-side discovery for a new microservices platform — how do you choose?**
A: Polyglot org or small platform team → server-side (or mesh): clients stay trivial. Single-stack org needing per-request routing control at large scale → client-side pays off. The modern default is the mesh compromise: sidecars give client-side intelligence without per-language libraries.

**Q: Your registry goes down completely. What happens to inter-service traffic?**
A: In a well-built system: nothing, immediately. Clients/proxies fail static on cached endpoints; existing traffic flows. What degrades is *change*: new instances can't join, dead ones can't be evicted, deploys must pause. The design requirement is that the registry is on the control path, never the data path.

**Q: How do you deploy with zero 503s given discovery propagation delay?**
A: Order the shutdown: fail readiness (stop *new* registration traffic) → keep serving during a drain window sized to worst-case propagation (K8s `preStop` sleep ~5–15s) → drain in-flight connections → exit. On the way up, gate readiness on true warm-up so registration never precedes servability.

**Q: Defend Eureka's AP choice against a Consul advocate.**
A: For discovery reads, staleness is cheap — one failed call, retried elsewhere — while unavailability is expensive: no resolution at all. During a partition, a CP registry may refuse reads/writes to stay consistent; Eureka keeps serving possibly-stale data everywhere. Discovery data is self-correcting (health checks + outlier ejection catch lies), so AP fits. CP registries win when you also store data that must not fork — locks, leader election, config.

**Q: Heartbeat TTLs vs deep health checks — which belongs in the registry?**
A: Registry-side: liveness lease + a shallow "can I serve" readiness signal owned by the instance. Not dependency reachability — deep dependency checks in the registry synchronize failure (whole fleet ejected when the DB blips). Dependency failure belongs to per-call mechanisms: circuit breakers, timeouts, fallbacks.

**Q: 500k instances, 10k services — what breaks in a naive registry design and how do you fix it?**
A: Poll fan-out (move to watch/push with deltas — xDS/etcd-style), full-list transfers (shard endpoint objects like EndpointSlices; send diffs), heartbeat write volume (batch renewals via per-node agents, longer TTLs + passive outlier ejection), and single-writer bottlenecks (partition the registry by service or cell).

**Q: Where does DNS-based discovery genuinely suffice?**
A: Stable or slowly-changing endpoint sets: cross-organization boundaries, managed databases, and edge/global routing (where DNS+Anycast is the only universal layer). Inside a high-churn cluster, TTL-caching inconsistency and the lack of push make it a poor primary — though Consul-DNS/headless Services work as a thin *interface* over a real registry.

## Resources

- [microservices.io — Service Discovery patterns](https://microservices.io/patterns/service-registry.html) — Richardson's pattern pages (client-side, server-side, registry, self/3rd-party registration); the cleanest vocabulary map for the whole space, and the taxonomy interviewers implicitly use.
- [Consul Architecture](https://developer.hashicorp.com/consul/docs/architecture) — how a production CP registry actually works: Raft servers, gossip pools, agent-run health checks, multi-DC federation.
- [Netflix Tech Blog — Eureka! Why You Need a Service Registry](https://netflixtechblog.com/netflix-shares-cloud-load-balancing-and-failover-tool-eureka-c10647ef95e5) — the original AP-registry argument straight from the source, including self-preservation mode reasoning.
- [Kubernetes docs — Services, and EndpointSlices](https://kubernetes.io/docs/concepts/services-networking/service/) — the reference for orchestrator-driven third-party registration; read alongside the EndpointSlices page to understand why Endpoints had to be sharded.
- [Envoy docs — xDS dynamic configuration](https://www.envoyproxy.io/docs/envoy/latest/intro/arch_overview/operations/dynamic_configuration) — how push-based discovery (CDS/EDS) and fail-static behavior work in the proxy that powers most meshes.
- [Learning Center: Service Discovery in Microservices (NGINX blog)](https://www.f5.com/company/blog/nginx/service-discovery-in-a-microservices-architecture) — practical walk through DNS vs registry approaches with concrete nginx/Consul-template mechanics.
- [etcd docs — Watch API and leases](https://etcd.io/docs/latest/learning/api/) — the primitives (leases, watch streams) underlying Kubernetes-style discovery; useful for the "how would you build a registry" follow-up.
