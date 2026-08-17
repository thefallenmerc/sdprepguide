---
title: "Kubernetes Architecture"
description: "API server, etcd, scheduler, controllers, and kubelet — the reconciliation machine behind every kubectl apply."
order: 3
status: complete
chapterType: concept
difficulty: advanced
tags: [kubernetes, control-plane, etcd, scheduler, kubelet, reconciliation]
companies: [Google, Amazon, Uber, Datadog, Shopify]
---

## What & Why

Kubernetes looks sprawling — dozens of components, a wall of `kubectl` verbs, an API with hundreds of object kinds. But it is really one idea repeated everywhere: **declare desired state, store it durably, and run control loops that drive actual state toward desired state.** Once you internalize that, every component has an obvious job and every interview question has a spine to answer along.

The canonical infrastructure interview question is *"walk me through what happens when you `kubectl apply` a Deployment."* It is a great question because a complete answer touches authentication, admission, persistence, consensus, scheduling, the container runtime, and networking — the whole system in one trace. This chapter is that trace, plus the mental model that makes it memorable.

> **Interview tip:** When asked how Kubernetes does anything, start with "it's a reconciliation loop" and then name the specific controller. That framing alone signals you understand the platform rather than having memorized `kubectl` incantations.

Two properties fall out of the design and are worth stating up front because interviewers probe them:

- **Declarative, not imperative.** You submit the *what* (three replicas of this image), never the *how*. No component is told "start a container" by a caller; controllers observe a gap and close it.
- **Level-triggered, not edge-triggered.** Controllers act on the current observed state, not on events. If a controller misses an event, its next re-list catches the drift anyway. This is why Kubernetes self-heals and why it tolerates restarts, network blips, and lost messages.

## How It Works

### The two halves: control plane and nodes

A cluster splits into a **control plane** (the brain, which decides what should run) and a set of **worker nodes** (the muscle, which actually run containers). The control plane never runs your app containers directly; it manipulates objects, and the nodes make those objects real.

```mermaid
flowchart TB
  subgraph CP[Control Plane]
    API[kube-apiserver]
    ETCD[(etcd - Raft)]
    SCH[kube-scheduler]
    CM[controller-manager]
    API <--> ETCD
    SCH -->|watch/bind| API
    CM -->|watch/write| API
  end
  subgraph N1[Worker Node]
    KUBELET[kubelet]
    KP[kube-proxy]
    CRI[containerd - CRI]
    KUBELET -->|CRI| CRI
    KUBELET -->|watch pods| API
    KP -->|watch services| API
  end
  USER[kubectl] -->|REST over TLS| API
```

**The API server is the hub.** Every other component talks *only* to `kube-apiserver`; none of them read or write etcd directly, and none call each other. This is the single most important architectural fact in the system. The API server owns authentication, authorization (RBAC), admission control (mutating and validating webhooks, quota, defaulting), schema validation, and it is the only process with an etcd client. Centralizing this means one place enforces policy, one audit log, one consistency boundary.

**etcd is the source of truth.** It is a Raft-replicated, strongly consistent key-value store. Cluster state — every Pod, Service, ConfigMap, Node — lives here as versioned objects. etcd is exactly the kind of small, critical, coordination-focused datastore that Raft was built for; it is worth studying as a concrete example of consensus in production (see [Raft in Depth](/courses/system-design-patterns/consensus-and-coordination/raft-in-depth/) and [etcd & ZooKeeper in Practice](/courses/tech-deep-dives/coordination-and-rpc/etcd-and-zookeeper-in-practice/)). Because it is Raft, it needs a quorum (majority) of members alive to accept writes.

**The scheduler assigns Pods to nodes.** It watches for Pods with no `nodeName` set, then runs a two-phase decision: **filter** (which nodes are even feasible — enough CPU/memory, matching node selectors, tolerating taints, satisfying affinity) and **score** (rank the feasible nodes — spread, least-loaded, image locality). It writes the winner back by setting `spec.nodeName`. That is the scheduler's entire job: it binds a Pod to a node and moves on. It never starts a container.

**The controller-manager runs the reconciliation loops.** It is a single binary hosting dozens of controllers: the Deployment controller, ReplicaSet controller, Node controller, Job controller, endpoint/EndpointSlice controller, and more. Each loop follows the same shape.

```
for {
  desired  := read spec from API server (watch cache)
  actual   := read status / list real objects
  if actual != desired {
    take one step to close the gap (create/delete/update via API)
  }
}
```

On the node side:

- **kubelet** is the node agent. It watches the API server for Pods bound to its node, then drives the **container runtime** through the **CRI** (Container Runtime Interface) — typically `containerd` — to pull images and start containers. It runs the probes, reports Pod status back, and mounts volumes.
- **kube-proxy** watches Services and EndpointSlices and programs the node's packet path (iptables or IPVS rules) so that traffic to a Service's virtual IP is load-balanced to healthy Pod IPs. (More in [Workloads & Services](/courses/tech-deep-dives/docker-and-kubernetes/workloads-and-services/).)
- **CNI** plugins wire each Pod's network namespace into the cluster network so every Pod gets a routable IP.

### The `kubectl apply` walk-through

Here is the end-to-end flow, told as a chain of watches. Nobody in this story issues a direct command to anybody else; each actor watches the API server and reacts.

```mermaid
sequenceDiagram
  participant U as kubectl
  participant A as apiserver
  participant E as etcd
  participant D as deployment-ctrl
  participant R as replicaset-ctrl
  participant S as scheduler
  participant K as kubelet
  U->>A: POST Deployment (authn, authz, admission, validate)
  A->>E: persist Deployment object
  D->>A: watch sees new Deployment
  D->>A: create ReplicaSet
  A->>E: persist ReplicaSet
  R->>A: watch sees ReplicaSet (0/3 pods)
  R->>A: create 3 Pods (nodeName empty)
  S->>A: watch sees unscheduled Pods
  S->>A: bind Pods -> nodes (set nodeName)
  K->>A: watch sees Pod bound to my node
  K->>K: pull image, start container (CRI), run probes
  K->>A: report Pod status = Running
```

Trace it in words:

1. `kubectl apply` sends the Deployment manifest to the API server, which authenticates you, checks RBAC, runs admission webhooks, defaults and validates the object, then writes it to etcd. The write returns and `apply` reports success — **success means "recorded desired state," not "app is running."**
2. The **Deployment controller** sees the new Deployment via its watch and creates a **ReplicaSet** describing the desired 3 replicas.
3. The **ReplicaSet controller** sees a ReplicaSet with 0 of 3 Pods and creates 3 Pod objects — with no node assigned yet.
4. The **scheduler** sees 3 unscheduled Pods, filters and scores nodes, and binds each Pod to a node by writing `nodeName`.
5. Each target node's **kubelet** sees a Pod assigned to it, pulls the image via containerd, sets up networking via CNI, starts the container, and runs the probes.
6. kubelet reports status back to the API server; the ReplicaSet's `status` fills in; the Deployment reports `3/3 available`.

> **Deep dive:** Notice there are two levels of controller indirection (Deployment → ReplicaSet → Pods). That extra layer is not bureaucracy — the ReplicaSet is what makes rolling updates possible: a Deployment update creates a *new* ReplicaSet and shifts replicas from old to new, so a rollback is just "scale the old ReplicaSet back up." See [Workloads & Services](/courses/tech-deep-dives/docker-and-kubernetes/workloads-and-services/).

### Why reconciliation, not RPC

If a kubelet crashes mid-start and restarts, it re-lists its Pods and resumes — no orchestrator has to remember where it was. If you `kubectl delete pod`, the ReplicaSet controller observes 2 of 3 and creates a replacement within its next loop. Self-healing is not a feature bolted on; it is the *default behavior* of a level-triggered loop that constantly compares desired to actual. This is the same control-loop pattern the operator model generalizes to your own domain objects (see [Autoscaling, Probes & Operators](/courses/tech-deep-dives/docker-and-kubernetes/autoscaling-probes-and-operators/)).

## Variations & Alternatives

| Variant | What changes | When to use |
| --- | --- | --- |
| **Managed control plane** (EKS, GKE, AKS) | Cloud runs and scales apiserver/etcd/scheduler; you only see nodes | Almost all production; you stop patching etcd |
| **k3s / k0s** | Lightweight distro; etcd swappable for SQLite/embedded; single binary | Edge, IoT, dev, CI |
| **kind / minikube / k3d** | Cluster runs inside Docker containers or a VM on one machine | Local dev and labs — see the [kind lab](/courses/tech-deep-dives/docker-and-kubernetes/local-kubernetes-with-kind-deploy-and-scale/) |
| **Virtual Kubelet / Fargate** | Nodes are virtual; Pods run on a serverless backend, no real kubelet host | Nodeless, pay-per-Pod, bursty workloads |

The key insight for interviews: managed control planes change *who operates* the control plane, not *how it works*. The reconciliation model, the API-server-as-hub, and the object model are identical whether you run `kubeadm` yourself or click "create cluster" in GKE.

## Where It Shows Up in Interviews

- **The `kubectl apply` trace** — the single most common Kubernetes systems question. Interviewers want the chain of watches and the two-level controller indirection.
- **"How does self-healing work?"** — answer with level-triggered reconciliation and the ReplicaSet controller re-creating deleted Pods.
- **etcd as a real Raft example** — in consensus discussions, "Kubernetes stores all state in etcd, which is Raft-based and needs a quorum" is a concrete, credible reference point.
- **Platform-design rounds** — the control-loop architecture as a reusable pattern; interviewers building internal platforms love candidates who can generalize it to operators.

## Trade-offs & Failure Modes

**Control plane down ≠ workloads down.** If the API server or etcd is unavailable, *running Pods keep running* — kubelet and kube-proxy already have their assigned state and container runtimes are independent. What freezes is *change*: no new deployments, no rescheduling of failed Pods, no scaling, no Service endpoint updates. A cluster with a dead control plane is a photograph — stable but frozen. This is a favorite follow-up.

**etcd is the scaling ceiling.** etcd holds all state in memory-mapped B-tree pages and every write goes through Raft. Large clusters strain it via **watch amplification** (thousands of clients watching many objects) and total object count. Practical limits: keep individual objects small (the default 1.5 MB request cap exists for a reason), watch total DB size (default ~2–8 GB quota), and shard huge fleets into multiple clusters rather than one giant one. etcd losing quorum (e.g., 2 of 3 members gone) means the whole cluster's writes stop.

**Scheduler constraint conflicts.** Affinity rules, anti-affinity, taints/tolerations, topology spread, and resource requests can combine into an infeasible set, leaving Pods `Pending` forever. Debugging is a fixed drill: `kubectl describe pod` → read the scheduler's `Events` ("0/5 nodes are available: 3 Insufficient memory, 2 node(s) had taint …").

> **Pitfall:** Treating `kubectl apply` returning `created`/`configured` as "my app is up." It only means etcd recorded intent. Always follow with `kubectl rollout status` or watch the Pods — the reconciliation may stall at scheduling (no capacity), image pull (bad tag), or readiness (failing probe).

| Failure | Symptom | First thing to check |
| --- | --- | --- |
| etcd lost quorum | All writes hang; reads may serve stale | etcd member health, disk latency |
| apiserver overloaded | Slow/failed `kubectl`; controllers lag | apiserver request latency, priority & fairness |
| Scheduler can't place Pod | Pod stuck `Pending` | `kubectl describe pod` events |
| Image pull fails | Pod `ImagePullBackOff` | image name/tag, registry creds |
| kubelet down on a node | Node `NotReady`; Pods later evicted | kubelet logs, node conditions |

## Interview Follow-up Questions

**1. `kubectl apply` succeeds but the Pod never starts — list the reconciliation stages you'd inspect, in order.**
Confirm the object exists (`kubectl get deploy`), then the ReplicaSet (`get rs`), then the Pods (`get pods`). For a Pending Pod, `describe pod` and read scheduler events (capacity/affinity/taints). For a scheduled-but-not-running Pod, check kubelet: `ImagePullBackOff` (bad image/creds), `CrashLoopBackOff` (app exits), or failing probes. Each stage maps to a specific controller.

**2. Why must all state pass through the API server rather than components sharing etcd directly?**
Centralization gives one enforcement point for authn/authz/admission, one validation and defaulting layer, one audit trail, and one consistency and versioning contract (optimistic concurrency via `resourceVersion`). If components hit etcd directly, every one would have to re-implement policy and could corrupt invariants. It also lets etcd be swapped (k3s uses SQLite) without touching any other component.

**3. What happens to running Pods if etcd loses quorum for ten minutes?**
They keep running. kubelets already hold their Pod specs and containers run independently of the control plane. What stops is any *change*: no new scheduling, no scaling, no self-healing of crashes, no Service endpoint updates. When quorum returns, controllers reconcile the accumulated drift. The cluster is frozen, not dead.

**4. The scheduler binds a Pod to a node, but the node is full by the time kubelet tries to run it. What happens?**
kubelet admits Pods against its own view of node resources and can reject a Pod that no longer fits, setting it to `Failed`/`OutOfcpu`. The scheduler's decision is a point-in-time bet; kubelet is the final admission gate. The Pod's owning controller then creates a replacement, which the scheduler re-places.

**5. How is a level-triggered controller more robust than an edge-triggered (event-driven) one?**
An edge-triggered system that misses an event is permanently wrong. A level-triggered controller re-lists and compares current state on every loop, so a missed watch event is corrected on the next resync. This tolerates restarts, dropped messages, and network partitions — the loop just re-observes reality and closes the gap.

**6. Where do admission webhooks fit, and what's the risk of a mutating one?**
They run inside the API server's request path, after authn/authz and before persistence: mutating webhooks can rewrite the object (inject a sidecar, set defaults), validating ones can reject it. The risk: a webhook with `failurePolicy: Fail` that is itself down can block *all* writes cluster-wide — including the writes needed to fix it. Scope webhooks tightly and consider `failurePolicy: Ignore` for non-critical ones.

## Resources

- **Kubernetes Components (official docs)** — the authoritative one-page map of control-plane and node components. Short and canonical.
- **"What happens when I type kubectl apply?" (jamiehannaford, GitHub)** — a legendary line-by-line walk from CLI to kubelet; the definitive deep dive for this chapter's core question.
- **Kubernetes the Hard Way (Kelsey Hightower)** — builds a cluster component by component with no automation; nothing teaches the architecture like wiring apiserver-to-etcd-to-kubelet yourself.
- **"Kubernetes scheduler" (official docs) + "Scheduling Framework"** — how filter/score plugins work and how to reason about Pending Pods.
- **etcd docs: "Why etcd" and "Data model"** — the consistency and Raft properties that make it the cluster's source of truth.
- **"Events, the DNA of Kubernetes" and the controller pattern docs** — grounds the reconciliation mental model with real controller behavior.
