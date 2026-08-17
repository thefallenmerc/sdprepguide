---
title: "Workloads & Services"
description: "Deployments, StatefulSets, DaemonSets, Services, and Ingress — the vocabulary for actually running apps on Kubernetes."
order: 4
status: complete
chapterType: concept
difficulty: intermediate
tags: [kubernetes, deployments, statefulsets, services, ingress, kube-proxy]
companies: [Amazon, Google, Uber, Airbnb, Stripe]
---

## What & Why

The [architecture chapter](/courses/tech-deep-dives/docker-and-kubernetes/kubernetes-architecture/) explained the machine. This chapter is the vocabulary you actually type: the workload objects that run your code and the networking objects that expose it. In interviews, *"how would you run this on Kubernetes?"* expects you to reach for the right object per workload without hesitation — a stateless API is a Deployment, a database is a StatefulSet, a log agent is a DaemonSet, a nightly report is a CronJob — and to explain the exposure path from external client to Pod.

Two problems Kubernetes solves here are worth naming because they are the same problems from distributed systems, just with cluster-native answers:

- **Service discovery and load balancing.** Pods are cattle — they come and go with random IPs. A **Service** is a stable virtual IP and DNS name in front of a changing set of Pods, and kube-proxy load-balances across them. It's Kubernetes's built-in answer to [service discovery](/courses/system-design-patterns/load-balancing-and-traffic/service-discovery/).
- **The edge.** An **Ingress** (or the newer **Gateway API**) is the L7 front door: TLS termination, host/path routing, one external IP fanning out to many Services.

> **Interview tip:** The fastest way to sound fluent is to pair each workload with *why its controller exists*. "Deployment, because I need rolling updates and I don't care which Pod is which" beats "Deployment, because that's what you use."

## How It Works

### Workload objects

Everything runs in a **Pod** — one or more co-scheduled containers sharing a network namespace and volumes. You rarely create bare Pods; a controller manages them so they survive node failures.

| Object | Identity model | Killer feature | Typical use |
| --- | --- | --- | --- |
| **Deployment** | Interchangeable, random names | Rolling update + instant rollback via ReplicaSets | Stateless services, APIs, web front ends |
| **StatefulSet** | Stable, ordinal (`db-0`, `db-1`) | Sticky identity + per-Pod persistent storage + ordered rollout | Databases, Kafka, ZooKeeper, anything with peers |
| **DaemonSet** | One Pod per node | Follows nodes, not replica counts | Log shippers, CNI agents, node exporters |
| **Job** | Run-to-completion | Retries until N successes, then stops | Batch, migrations, one-off tasks |
| **CronJob** | Scheduled Jobs | Cron-syntax schedule creating Jobs | Nightly reports, cleanup, backups |

**Deployments** are the workhorse. A Deployment owns ReplicaSets; a spec change creates a *new* ReplicaSet and shifts Pods from old to new under a `RollingUpdate` strategy governed by two knobs:

- `maxUnavailable` — how many old Pods can be down at once (availability floor).
- `maxSurge` — how many extra Pods above desired can exist during the roll (capacity ceiling).

Because the old ReplicaSet is retained (scaled to 0), `kubectl rollout undo` simply scales it back up — rollback is cheap and instant.

**StatefulSets** trade flexibility for identity. Each Pod gets a stable ordinal name, a stable DNS entry, and its *own* PersistentVolumeClaim that survives reschedules. Pods are created and deleted in order (`0`, then `1`, then `2`), which is what quorum-based systems need to bootstrap safely. They pair with a **headless Service** (`clusterIP: None`) so each Pod is individually addressable by DNS (`kafka-0.kafka.default.svc`).

```mermaid
flowchart LR
  subgraph D[Deployment - stateless]
    P1[pod xk2] --- P2[pod 9fa] --- P3[pod q7z]
  end
  subgraph S[StatefulSet - stateful]
    S0[db-0] --- V0[(pvc db-0)]
    S1[db-1] --- V1[(pvc db-1)]
    S2[db-2] --- V2[(pvc db-2)]
  end
```

**ConfigMaps and Secrets** externalize configuration and credentials from images — mounted as files or injected as env vars. Secrets are base64-encoded (not encrypted) at rest by default; enable etcd encryption-at-rest and RBAC to make them meaningfully secret.

### Services and kube-proxy

A **Service** selects Pods by label and gives them a stable identity. The **EndpointSlice** controller continuously tracks which selected Pods are *ready* and publishes their IPs; **kube-proxy** on every node programs the kernel packet path so traffic to the Service's virtual IP is DVR-load-balanced to a ready backend.

| Service type | What you get | Reaches Pods how |
| --- | --- | --- |
| **ClusterIP** (default) | Internal virtual IP + DNS | In-cluster only |
| **NodePort** | Same, plus a port on every node's IP | External via `nodeIP:port` |
| **LoadBalancer** | NodePort + a cloud L4 load balancer | External via cloud LB (ELB/GLB) |
| **Headless** (`clusterIP: None`) | DNS returns Pod IPs directly, no VIP | Client picks the Pod (StatefulSets) |

kube-proxy has two data-plane modes worth knowing:

- **iptables** — the default; installs DNAT rules. Simple and ubiquitous, but rule evaluation is roughly linear, so tens of thousands of Services degrade update and match performance.
- **IPVS** — kernel-native L4 load balancing with a hash table (O(1) lookups) and real algorithms (round-robin, least-conn). Scales to large Service counts far better. (This is the same L4 vs data-plane trade-off from [load balancing algorithms](/courses/system-design-patterns/load-balancing-and-traffic/load-balancing-algorithms-and-health-checks/).)

### Ingress and the edge

A LoadBalancer per Service is expensive and L4-only. An **Ingress** puts one L7 proxy (nginx-ingress, Traefik, HAProxy) behind a single external IP and routes by host and path, terminates TLS, and does header/rewrite rules.

```mermaid
flowchart LR
  C[Client] -->|HTTPS| LB[Cloud LB]
  LB --> IC[ingress-nginx pod]
  IC -->|Host: api.foo.com| SA[Service A - ClusterIP]
  IC -->|/checkout| SB[Service B - ClusterIP]
  SA --> PA[Pods A]
  SB --> PB[Pods B]
```

The Ingress *resource* is just declarative routing rules; an **Ingress controller** (a Pod watching those rules) does the actual proxying. The **Gateway API** is the successor: it splits the single overloaded Ingress object into role-oriented resources (`GatewayClass`, `Gateway`, `HTTPRoute`), supports non-HTTP protocols, and gives platform teams and app teams separate surfaces. New designs should prefer Gateway API where the controller supports it.

> **Deep dive:** Readiness is the hinge that ties workloads and Services together. A Pod that fails its readiness probe is *removed from EndpointSlices* — so the Service stops sending it traffic — but the Pod is **not** restarted. This is how zero-downtime rollouts work: new Pods only receive traffic once ready, and a Pod overloaded or warming up can shed traffic without a restart. Probes are covered fully in [Autoscaling, Probes & Operators](/courses/tech-deep-dives/docker-and-kubernetes/autoscaling-probes-and-operators/).

## Variations & Alternatives

- **Service meshes (Istio, Linkerd)** move L7 routing, retries, and mTLS into per-Pod sidecar proxies, taking over responsibilities Ingress can't do between services (east-west traffic). See [Sidecar & Service Mesh](/courses/system-design-patterns/architecture-patterns/sidecar-and-service-mesh/). Use one when you need mTLS everywhere, fine-grained traffic splitting, or uniform observability — not before, because the operational cost is real.
- **Operators/CRDs for stateful systems** (CloudNativePG, Strimzi for Kafka, the Zalando postgres-operator) encode failover, backups, and version upgrades that a raw StatefulSet leaves to you. For anything with consensus or backup semantics, an operator usually beats hand-rolled StatefulSet YAML.
- **Gateway API over Ingress** for new L7 edges, as above.

## Where It Shows Up in Interviews

- **"How would you deploy this service on Kubernetes?"** — object choice, rollout strategy (`maxSurge`/`maxUnavailable`), and exposure path (ClusterIP → Ingress) in one coherent answer.
- **"Stateful workloads on Kubernetes — yes or no?"** — the nuanced take: stateless APIs are trivial; databases need StatefulSets *and* an operator, or you run them outside the cluster on managed services. Show you know the trade-off rather than dogma.
- **"Trace a request from the internet to a Pod"** — Cloud LB → Ingress controller → ClusterIP Service → kube-proxy → ready Pod, naming EndpointSlices and readiness.
- **Zero-downtime deploys** — precisely which fields and probes cooperate.

## Trade-offs & Failure Modes

**Rolling update without a readiness probe = traffic to dead Pods.** With no readiness probe, a Pod is considered ready the moment its container starts — before the app can serve. During a roll, the Service sends real traffic to warming-up (or crashing) Pods and users see errors. The readiness probe is *not optional* for a real service.

**PodDisruptionBudgets (PDBs) protect availability during voluntary disruptions.** A `kubectl drain` (node upgrade, scale-down) evicts Pods, but a PDB (`minAvailable: 2`) blocks evictions that would drop below the floor — the drain waits. Without a PDB, a rolling node upgrade can take all replicas of a Service down at once. Note PDBs only guard *voluntary* disruptions, not node crashes.

**StatefulSet rigidity.** No surge on updates (updates are one-Pod-at-a-time, in reverse ordinal order, by design), PVCs are *not* deleted when you scale down (data safety, but manual cleanup), and a Pod stuck `Terminating` on a lost node won't be replaced automatically because replacing `db-0` while the old `db-0` might still be writing would risk split-brain. That last one surprises people.

**ClusterIP/conntrack quirks.** kube-proxy load-balances at *connection* setup via conntrack, so long-lived connections (gRPC, HTTP/2, database pools) pin to one backend and don't rebalance when you scale up — new Pods get no traffic from existing clients. Fixes: client-side load balancing, a service mesh, or periodic connection cycling. Also, the default iptables random balancing plus conntrack can produce uneven distribution under few long connections.

| Failure | Cause | Fix |
| --- | --- | --- |
| Users see 500s during deploy | No readiness probe | Add readiness probe gating rollout |
| All replicas down during node upgrade | No PDB | Add `PodDisruptionBudget` |
| New Pods get no gRPC traffic after scale-up | conntrack pins long-lived conns | Client LB / mesh / connection cycling |
| StatefulSet Pod stuck `Terminating` | Node lost, safety hold | Manual force-delete after confirming node dead |
| Service has no endpoints | Selector/label mismatch or no ready Pods | `kubectl get endpointslices`, check labels & readiness |

> **Pitfall:** A Service with a label selector that doesn't match any Pod labels silently has zero endpoints and every request fails with connection refused. `kubectl get endpointslices -l kubernetes.io/service-name=<svc>` (or `kubectl describe svc`) is the first debug step, not the app logs.

## Interview Follow-up Questions

**1. Why does Kafka need a StatefulSet + headless Service while your API server doesn't?**
Kafka brokers have identity: each owns specific partitions and on-disk data, peers address each other by stable hostname, and startup order matters for quorum. A StatefulSet gives stable names, per-broker PVCs, and ordered rollout; the headless Service gives each broker its own DNS record. A stateless API has none of that — any replica serves any request, so a Deployment behind a ClusterIP is correct and simpler.

**2. Trace a request from an external client through LoadBalancer, Service, and into a Pod.**
Client hits the cloud LB's public IP → LB forwards to a node's NodePort → kube-proxy on that node DNATs to a *ready* Pod IP from the Service's EndpointSlice → CNI routes to the Pod. With `externalTrafficPolicy: Local`, the LB only targets nodes running the Pod, preserving the client source IP and avoiding an extra hop. With an Ingress in front, the LB targets the ingress controller Pods, which do L7 routing to the right ClusterIP Service.

**3. How do you deploy with zero downtime — which fields and probes cooperate?**
Set `strategy: RollingUpdate` with `maxUnavailable: 0` (never drop below desired capacity) and a small `maxSurge`. Add a **readiness probe** so new Pods receive traffic only when serving, and a `preStop` hook plus `terminationGracePeriodSeconds` so draining Pods finish in-flight requests before SIGKILL. A PDB protects the roll from colliding with a concurrent node drain. Together: new Pods come up ready before old ones leave, and leaving Pods drain gracefully.

**4. What's the difference between iptables and IPVS mode for kube-proxy, and when does it matter?**
iptables installs sequential DNAT rules — fine for small clusters but rule count grows with Services × endpoints and matching is roughly linear, so large clusters see slow rule sync and latency. IPVS uses in-kernel hash tables (O(1)) with real LB algorithms and scales to thousands of Services. It matters at scale (thousands of Services) or when you need least-connection balancing.

**5. A Service has endpoints but half the requests fail. What are the usual suspects?**
Readiness probe too lax (unready Pods still in rotation), long-lived-connection pinning after scale-up, `externalTrafficPolicy: Local` on nodes without a Pod (dropped traffic), MTU/CNI issues, or an app that crashes on specific inputs. Check `kubectl get endpointslices` for ready count, then per-Pod logs.

**6. Why can't you just run PostgreSQL as a Deployment with a shared volume?**
A Deployment gives interchangeable Pods with random identity and no ordering; two replicas mounting the same RWO volume can't (most block storage is single-attach) and two writing the same data would corrupt it. Postgres needs one primary with stable identity, its own volume, ordered failover, and backup orchestration — a StatefulSet handles identity/storage, and an operator handles failover and backups.

## Resources

- **Kubernetes Concepts: Workloads (official docs)** — the reference for Deployment, StatefulSet, DaemonSet, Job semantics and their spec fields.
- **"Kubernetes Services, Ingress, and networking" (official docs)** — Service types, EndpointSlices, and DNS behavior, authoritative and current.
- **"A deep dive into Kubernetes StatefulSets" — various engineering blogs** — grounds identity/storage guarantees with real database examples and failover gotchas.
- **kube-proxy modes: "Comparing kube-proxy modes: iptables vs IPVS" (Calico / Tigera blog)** — clear benchmarks and the scaling story behind the two data planes.
- **Gateway API documentation (gateway-api.sigs.k8s.io)** — the successor to Ingress; the role-oriented model and migration guidance.
- **"Configuring Probes" + "Zero-downtime deployments" (official docs & CNCF blogs)** — how readiness, PDBs, and graceful termination combine for safe rollouts.
