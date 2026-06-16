---
title: "Local Kubernetes with kind: Deploy & Scale"
description: "Spin up a multi-node kind cluster on your Mac, deploy a real app with probes and Ingress, then scale, break, and heal it."
order: 6
status: stub
chapterType: hands-on
difficulty: intermediate
tags: [kubernetes, kind, macos, lab, deployment]
---

## What & Why

- kind (Kubernetes-in-Docker) gives a real multi-node cluster on a laptop — close enough to production APIs that everything you practice transfers.
- This lab converts the architecture and workloads chapters into muscle memory: apply, watch, break, heal.

## How It Works

- kind's trick: each "node" is a Docker container running kubelet + containerd; the cluster config maps control-plane/worker roles and port mappings.
- Image path peculiarity: local images must be `kind load`-ed or pulled from a registry — there is no shared daemon cache.

## Mac Setup (Apple Silicon / Homebrew)

- Prereq: working Docker engine from the previous lab (Docker Desktop or colima with enough memory).
- `brew install kind kubectl k9s`; create a 1-control-plane + 2-worker cluster from a kind config YAML with extraPortMappings for Ingress.
- Verify: `kubectl get nodes -o wide` shows three arm64 nodes; optional `k9s` for a live TUI.

## Step-by-Step Lab

- Deploy a small HTTP app as a Deployment (3 replicas) with resource requests, liveness + readiness probes; expose via ClusterIP Service.
- Install ingress-nginx for kind and route `localhost` traffic to the Service; curl through the full edge path.
- Scale to 10 replicas and watch spreading across workers; cordon + drain a worker and watch rescheduling honor a PodDisruptionBudget.
- Break things deliberately: fail the readiness probe (endpoint removal without restarts), then the liveness probe (restart loop) — observe the difference in `kubectl get endpoints` and restart counts.
- Roll out a bad image, watch the rollout stall on readiness, and `kubectl rollout undo`; read events and describe output as the debugging trail.

## Variations & Alternatives

- minikube, k3d (k3s-in-Docker), Rancher Desktop, and Docker Desktop's built-in Kubernetes — trade-offs for local work.
- Multi-cluster kind for practicing cross-cluster ideas cheaply.

## Where It Shows Up in Interviews

- "Have you actually run Kubernetes?" — cordon/drain, rollout-undo, and probe-debugging stories only come from doing this.

## Trade-offs & Failure Modes

- kind clusters vanish with the Docker VM — treat them as disposable; laptop memory pressure with 3 nodes + apps.
- No cloud LoadBalancer: the extraPortMappings/ingress workaround and its limits.

## Interview Follow-up Questions

- What exactly happens during `kubectl drain` — which objects protect availability and which evictions can block?
- Why did the failed-readiness pod keep running while the failed-liveness pod restarted?

## Resources

- Curated links: kind quickstart and ingress guide, kubectl cheatsheet, k9s, probe-configuration best practices.
