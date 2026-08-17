---
title: "Local Kubernetes with kind: Deploy & Scale"
description: "Spin up a multi-node kind cluster on your Mac, deploy a real app with probes and Ingress, then scale, break, and heal it."
order: 6
status: complete
chapterType: hands-on
difficulty: intermediate
tags: [kubernetes, kind, macos, lab, deployment, ingress]
companies: [Amazon, Google, Uber, Shopify, Datadog]
---

## What & Why

Reading about reconciliation loops is one thing; watching a Pod you just deleted get re-created in front of you is another. **kind** (Kubernetes-IN-Docker) gives you a real, multi-node cluster on your laptop — same API server, same scheduler, same kubelet as production, just with each "node" running as a Docker container. Everything you practice here (`kubectl apply`, rolling updates, cordon/drain, probe debugging) transfers directly to EKS or GKE.

This lab turns the [architecture](/courses/tech-deep-dives/docker-and-kubernetes/kubernetes-architecture/) and [workloads](/courses/tech-deep-dives/docker-and-kubernetes/workloads-and-services/) chapters into muscle memory. By the end you'll have deployed an app behind an Ingress, scaled it, done a rolling update *and a rollback*, and deliberately broken readiness vs liveness to *see* the difference the [probes chapter](/courses/tech-deep-dives/docker-and-kubernetes/autoscaling-probes-and-operators/) describes.

> **Interview tip:** "Have you actually run Kubernetes?" is answered by stories, not certifications. Cordon/drain honoring a PDB, a `rollout undo` on a stalled deploy, a readiness-vs-liveness debug — those only come from doing this lab.

## How It Works

kind's trick is that each Kubernetes *node* is a Docker container running `kubelet` + `containerd` inside it. A control-plane container runs the API server, etcd, scheduler, and controller-manager; worker containers run your Pods. The cluster config file declares roles and — because there's no cloud load balancer on your Mac — `extraPortMappings` to punch a hole from `localhost` to the ingress controller.

```mermaid
flowchart TB
  subgraph Mac[Your Mac - Docker]
    subgraph CP[kind control-plane container]
      API[apiserver + etcd + scheduler]
    end
    subgraph W1[kind worker container]
      K1[kubelet + containerd]
    end
    subgraph W2[kind worker2 container]
      K2[kubelet + containerd]
    end
  end
  KUBECTL[kubectl on host] -->|localhost:port| API
  LOCAL[curl localhost] -->|extraPortMapping :80| W1
```

> **Pitfall:** kind has **no shared image cache with your Docker daemon**. A locally built image must be pushed to a registry *or* loaded with `kind load docker-image <name>` — otherwise Pods fail with `ImagePullBackOff` even though `docker images` shows it. This lab uses public images to sidestep that, but remember it for your own builds.

## Mac Setup (Apple Silicon / Homebrew)

**Prerequisite:** a working Docker engine — Docker Desktop or [colima](/courses/tech-deep-dives/docker-and-kubernetes/docker-on-apple-silicon/) — with at least 4 GB of memory allocated (3 nodes plus an ingress controller and app is not free). Confirm the engine is up:

```bash
docker info | grep -i "server version"
# Server Version: 27.x.x
```

Install the tools (all are arm64-native on Apple Silicon via Homebrew):

```bash
brew install kind kubectl k9s
kind version      # kind v0.24.0 go1.22.x darwin/arm64
kubectl version --client --output=yaml | grep gitVersion
```

Create a cluster config with one control-plane and two workers, plus port mappings so an Ingress can reach `localhost`:

```bash
cat > /tmp/kind-lab.yaml <<'EOF'
kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
nodes:
  - role: control-plane
    kubeadmConfigPatches:
      - |
        kind: InitConfiguration
        nodeRegistration:
          kubeletExtraArgs:
            node-labels: "ingress-ready=true"
    extraPortMappings:
      - containerPort: 80
        hostPort: 80
        protocol: TCP
      - containerPort: 443
        hostPort: 443
        protocol: TCP
  - role: worker
  - role: worker
EOF

kind create cluster --name lab --config /tmp/kind-lab.yaml
```

Verify three arm64 nodes are `Ready`:

```bash
kubectl get nodes -o wide
```
```
NAME                STATUS   ROLES           AGE   VERSION   INTERNAL-IP   ...   ARCHITECTURE
lab-control-plane   Ready    control-plane   90s   v1.31.0   172.18.0.3    ...   arm64
lab-worker          Ready    <none>          70s   v1.31.0   172.18.0.2    ...   arm64
lab-worker2         Ready    <none>          70s   v1.31.0   172.18.0.4    ...   arm64
```

Optional: run `k9s` for a live TUI of the cluster while you work.

## Step-by-Step Lab

### 1. Deploy an app with resource requests and probes

We'll use `traefik/whoami`, a tiny HTTP server that echoes request info and exposes a health endpoint. Save the manifest:

```bash
cat > /tmp/whoami.yaml <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: whoami
spec:
  replicas: 3
  selector:
    matchLabels: { app: whoami }
  template:
    metadata:
      labels: { app: whoami }
    spec:
      containers:
        - name: whoami
          image: traefik/whoami:v1.10.2
          ports:
            - containerPort: 80
          resources:
            requests: { cpu: "50m", memory: "32Mi" }
            limits: { memory: "64Mi" }
          readinessProbe:
            httpGet: { path: /health, port: 80 }
            initialDelaySeconds: 2
            periodSeconds: 5
          livenessProbe:
            httpGet: { path: /health, port: 80 }
            initialDelaySeconds: 5
            periodSeconds: 10
---
apiVersion: v1
kind: Service
metadata:
  name: whoami
spec:
  selector: { app: whoami }
  ports:
    - port: 80
      targetPort: 80
EOF

kubectl apply -f /tmp/whoami.yaml
```
```
deployment.apps/whoami created
service/whoami created
```

Watch the rollout and confirm the Pods are spread across both workers:

```bash
kubectl rollout status deploy/whoami
kubectl get pods -o wide
```
```
deployment "whoami" successfully rolled out

NAME                      READY   STATUS    RESTARTS   AGE   NODE
whoami-6d9c8f7b5c-4mz8k   1/1     Running   0          25s   lab-worker
whoami-6d9c8f7b5c-lq2rp   1/1     Running   0          25s   lab-worker2
whoami-6d9c8f7b5c-xv7tn   1/1     Running   0          25s   lab-worker
```

Confirm the Service has three ready endpoints (this is EndpointSlices in action):

```bash
kubectl get endpointslices -l kubernetes.io/service-name=whoami
```
```
NAME           ADDRESSTYPE   PORTS   ENDPOINTS                          AGE
whoami-abc12   IPv4          80      10.244.1.4,10.244.2.3,10.244.1.5   40s
```

### 2. Install ingress-nginx and route localhost traffic

```bash
kubectl apply -f https://raw.githubusercontent.com/kubernetes/ingress-nginx/main/deploy/static/provider/kind/deploy.yaml

kubectl wait --namespace ingress-nginx \
  --for=condition=ready pod \
  --selector=app.kubernetes.io/component=controller \
  --timeout=120s
```
```
pod/ingress-nginx-controller-xxxxxxxxx-yyyyy condition met
```

Create an Ingress pointing `localhost/` at the Service:

```bash
cat > /tmp/ingress.yaml <<'EOF'
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: whoami
spec:
  ingressClassName: nginx
  rules:
    - http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: whoami
                port: { number: 80 }
EOF

kubectl apply -f /tmp/ingress.yaml
```

Curl through the full edge path (host → extraPortMapping → ingress-nginx → Service → Pod). Repeat it a few times and watch the `Hostname` change as kube-proxy load-balances:

```bash
for i in 1 2 3; do curl -s localhost/ | grep Hostname; done
```
```
Hostname: whoami-6d9c8f7b5c-4mz8k
Hostname: whoami-6d9c8f7b5c-xv7tn
Hostname: whoami-6d9c8f7b5c-lq2rp
```

### 3. Scale up and watch spreading

```bash
kubectl scale deploy/whoami --replicas=8
kubectl get pods -o wide --sort-by=.spec.nodeName | awk '{print $1, $7}'
```
```
whoami-6d9c8f7b5c-4mz8k lab-worker
whoami-6d9c8f7b5c-xv7tn lab-worker
whoami-6d9c8f7b5c-9k4dl lab-worker
whoami-6d9c8f7b5c-lq2rp lab-worker2
whoami-6d9c8f7b5c-mn6ws lab-worker2
...
```

The scheduler spreads Pods across both workers by default (topology spread + least-loaded scoring). This is the "manual HPA" step — in production an [HPA](/courses/tech-deep-dives/docker-and-kubernetes/autoscaling-probes-and-operators/) would issue this same scale command based on a metric.

### 4. Cordon + drain a worker, protected by a PDB

First add a PodDisruptionBudget so the drain can't take the service below a floor:

```bash
kubectl create poddisruptionbudget whoami-pdb --selector=app=whoami --min-available=6
kubectl cordon lab-worker2          # mark unschedulable
kubectl drain lab-worker2 --ignore-daemonsets --delete-emptydir-data
```
```
node/lab-worker2 cordoned
evicting pod default/whoami-6d9c8f7b5c-lq2rp
evicting pod default/whoami-6d9c8f7b5c-mn6ws
pod/whoami-6d9c8f7b5c-lq2rp evicted
node/lab-worker2 drained
```

Watch the evicted Pods get rescheduled onto `lab-worker`, and note the drain *waits* if evicting would breach `min-available: 6`. Uncordon when done:

```bash
kubectl uncordon lab-worker2
```

### 5. Break readiness, then liveness — see the difference

Point the readiness probe at a path that doesn't exist. The Pods keep running but leave the Service:

```bash
kubectl set probe deploy/whoami --readiness --get-url=http://:80/nope 2>/dev/null \
  || kubectl patch deploy/whoami --type=json \
     -p='[{"op":"replace","path":"/spec/template/spec/containers/0/readinessProbe/httpGet/path","value":"/nope"}]'

kubectl get pods
```
```
NAME                      READY   STATUS    RESTARTS   AGE
whoami-7f4b9c6d8e-2p9lk   0/1     Running   0          30s
whoami-7f4b9c6d8e-8xr4m   0/1     Running   0          30s
```
`READY 0/1` but `STATUS Running` and `RESTARTS 0` — readiness removed them from endpoints without a restart:

```bash
kubectl get endpointslices -l kubernetes.io/service-name=whoami
# ENDPOINTS   <none>   ← Service now has zero ready backends
```

Now revert readiness and break *liveness* instead:

```bash
kubectl patch deploy/whoami --type=json \
  -p='[{"op":"replace","path":"/spec/template/spec/containers/0/readinessProbe/httpGet/path","value":"/health"},
       {"op":"replace","path":"/spec/template/spec/containers/0/livenessProbe/httpGet/path","value":"/nope"}]'

kubectl get pods -w
```
```
NAME                      READY   STATUS    RESTARTS      AGE
whoami-5c8d7f9b6a-abcde   0/1     Running   3 (10s ago)   90s
whoami-5c8d7f9b6a-abcde   0/1     Running   4 (2s ago)    98s
```
The `RESTARTS` counter climbs — liveness failure restarts the container, eventually `CrashLoopBackOff`. **Same broken endpoint, completely different behavior:** readiness = removed from traffic, liveness = restart storm. Revert:

```bash
kubectl patch deploy/whoami --type=json \
  -p='[{"op":"replace","path":"/spec/template/spec/containers/0/livenessProbe/httpGet/path","value":"/health"}]'
```

### 6. Roll out a bad image, watch it stall, then undo

```bash
kubectl set image deploy/whoami whoami=traefik/whoami:does-not-exist
kubectl rollout status deploy/whoami --timeout=40s
```
```
Waiting for deployment "whoami" rollout to finish: 2 out of 8 new replicas have been updated...
error: deployment "whoami" exceeded its progress deadline
```

The rollout stalls because new Pods never become ready (`ImagePullBackOff`) — and crucially the *old* Pods keep serving, so no downtime. Read the trail:

```bash
kubectl get pods | grep ImagePull
kubectl describe pod -l app=whoami | grep -A2 Events | tail -5
```
```
whoami-6ac...   0/1   ImagePullBackOff   0   45s
  Warning  Failed  ...  Failed to pull image "traefik/whoami:does-not-exist": not found
```

Roll back to the last good ReplicaSet:

```bash
kubectl rollout undo deploy/whoami
kubectl rollout status deploy/whoami
```
```
deployment.apps/whoami rolled back
deployment "whoami" successfully rolled out
```
`rollout undo` just scaled the previous ReplicaSet back up — the cheap, instant rollback from the [workloads chapter](/courses/tech-deep-dives/docker-and-kubernetes/workloads-and-services/).

### 7. Teardown

```bash
kind delete cluster --name lab
```
```
Deleting cluster "lab" ...
Deleted nodes: ["lab-control-plane" "lab-worker" "lab-worker2"]
```

The whole cluster — nodes, etcd, everything — is gone. That disposability is kind's point.

## Variations & Alternatives

| Tool | How it runs | Trade-off |
| --- | --- | --- |
| **kind** | Nodes as Docker containers | Fast, multi-node, CI-friendly; no built-in LoadBalancer |
| **minikube** | VM or Docker driver | Rich addons (`minikube tunnel` for LoadBalancer, dashboard); heavier |
| **k3d** | k3s in Docker | Very lightweight, fast; k3s trims some components |
| **Docker Desktop K8s** | Built-in single node | Zero setup; single node only, tied to Docker Desktop |

For multi-cluster practice (federation, cross-cluster failover) you can run several kind clusters side by side cheaply — each is just more containers.

## Where It Shows Up in Interviews

- **"Walk me through debugging a Pod stuck not-ready."** You've *lived* `describe pod` → Events → `ImagePullBackOff` vs `CrashLoopBackOff` vs failing readiness.
- **"How do you do a zero-downtime deploy and what if it goes wrong?"** You've watched a bad rollout stall while old Pods served, then `rollout undo`.
- **"What does `kubectl drain` do?"** You've seen it evict, reschedule, and respect a PDB.

## Trade-offs & Failure Modes

**kind clusters are ephemeral.** They live inside the Docker VM; restart Docker or your Mac and the cluster may be gone. Treat them as disposable scratch environments, never anything you care about.

**Memory pressure is real.** Three node containers plus ingress-nginx plus your app can push past a small Docker memory allocation; if Pods get `OOMKilled` or nodes go `NotReady`, raise Docker's memory to 6–8 GB.

**No cloud LoadBalancer.** `type: LoadBalancer` Services stay `<pending>` on kind forever. The `extraPortMappings` + ingress-nginx workaround in this lab is how you route external traffic; `cloud-provider-kind` or `minikube tunnel` are alternatives, but there is no free `EXTERNAL-IP` like in a real cloud.

> **Pitfall:** Building an image locally and referencing it in a Deployment without `kind load docker-image` — the Pod hangs in `ImagePullBackOff` because kind's containerd can't see your host Docker's images. Either `kind load` it or push to a registry.

## Interview Follow-up Questions

**1. What exactly happens during `kubectl drain`, and which objects can block it?**
Drain first cordons the node (marks it unschedulable), then evicts each Pod via the Eviction API. Evictions respect **PodDisruptionBudgets** — if evicting would drop a set below its `minAvailable`, the eviction is refused and drain retries until it can proceed or times out. DaemonSet Pods are skipped (they belong to the node), and Pods with local `emptyDir` data need `--delete-emptydir-data` to be evicted. Once empty, the node's Pods are recreated by their controllers on other nodes.

**2. Why did the failed-readiness Pod keep running while the failed-liveness Pod restarted?**
Readiness answers "can I serve traffic now?" — failing it removes the Pod from Service endpoints but leaves the container alive (restart count unchanged), so it can recover and rejoin. Liveness answers "am I unrecoverably wedged?" — failing it makes kubelet restart the container, so the restart count climbs and repeated failures produce `CrashLoopBackOff`. Same HTTP 404, opposite consequences.

**3. During the bad-image rollout, why was there no downtime?**
`RollingUpdate` with the default `maxUnavailable` keeps old Pods running until new ones are *ready*. The new Pods never became ready (`ImagePullBackOff`), so the Deployment never scaled the old ReplicaSet down — old Pods kept serving and the rollout simply stalled at its progress deadline instead of taking the service down.

**4. Why does kind need `extraPortMappings` when EKS doesn't?**
EKS provisions a real cloud L4 load balancer for `type: LoadBalancer` Services and gives it a public IP. kind runs on your laptop with no cloud LB, so you bridge host `localhost:80/443` into the node container's ports and run ingress-nginx behind them — a manual stand-in for the cloud LB.

**5. You curl the Ingress and get `503 Service Temporarily Unavailable`. Where do you look?**
503 from ingress-nginx usually means it has no ready backend: check `kubectl get endpointslices` for the Service (zero endpoints = no ready Pods, often a failing readiness probe or a selector mismatch), then `kubectl get pods` for `READY 0/1`, then `describe pod` events. Also confirm the Ingress `ingressClassName` matches the installed controller.

**6. How would you add real autoscaling to this lab, and what's missing on kind?**
Install `metrics-server` (with `--kubelet-insecure-tls` for kind), then create an HPA (`kubectl autoscale deploy/whoami --cpu-percent=70 --min=3 --max=10`) and drive load. What's missing is *node* autoscaling — kind can't provision new node containers on demand the way Karpenter/Cluster Autoscaler add cloud nodes, so you can demo HPA (Pods) but not cluster autoscaling (nodes).

## Resources

- **kind Quick Start (kind.sigs.k8s.io)** — cluster config, multi-node setup, and `kind load` semantics; the authoritative getting-started.
- **kind Ingress guide (kind.sigs.k8s.io/docs/user/ingress)** — the exact `extraPortMappings` + ingress-nginx recipe this lab uses.
- **kubectl Quick Reference / Cheat Sheet (official docs)** — the `get`, `describe`, `rollout`, `drain`, `scale` verbs you'll reach for constantly.
- **ingress-nginx documentation (kubernetes.github.io/ingress-nginx)** — controller install, annotations, and debugging 5xx from the edge.
- **k9s (k9scli.io)** — the terminal UI for watching Pods, logs, and events live; invaluable while breaking things in this lab.
- **"Configure Liveness, Readiness and Startup Probes" (official docs)** — pairs with step 5 to explain exactly why the two probes behave differently.
