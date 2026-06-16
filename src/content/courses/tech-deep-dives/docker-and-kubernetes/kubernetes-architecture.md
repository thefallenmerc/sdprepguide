---
title: "Kubernetes Architecture"
description: "API server, etcd, scheduler, controllers, and kubelet — the reconciliation machine behind every kubectl apply."
order: 3
status: stub
chapterType: concept
difficulty: advanced
tags: [kubernetes, control-plane, etcd, scheduler, kubelet]
---

## What & Why

- Kubernetes is one idea repeated: desired state in etcd, controllers reconciling actual toward desired — everything else is detail.
- "What happens when you kubectl apply a Deployment?" is the canonical infra interview question; this chapter is its complete answer.

## How It Works

- Control plane roles: API server (the only thing that touches etcd; authn/authz/admission), etcd (Raft-replicated state), scheduler (filter + score), controller-manager (reconciliation loops).
- Node side: kubelet watching for assigned pods, CRI → containerd, CNI wiring pod networking, kube-proxy programming Service routing.
- The apply walk-through: Deployment → ReplicaSet → Pods → scheduling → kubelet start, told as a chain of watches — nobody calls anybody imperatively.
- Reconciliation and level-triggering: why controllers re-list, how self-healing falls out of the loop design.

## Variations & Alternatives

- Managed control planes (EKS/GKE/AKS) — what you stop seeing; k3s and other lightweight distros embedding components.
- Virtual kubelet and Fargate-style nodeless variants.

## Where It Shows Up in Interviews

- The apply question, the "how does self-healing work" question, and etcd as a real-world Raft example for consensus discussions.
- Platform-design rounds: control-loop architecture as a reusable pattern (operators come later).

## Trade-offs & Failure Modes

- Control plane down ≠ workloads down: what keeps running and what freezes.
- etcd limits: object size, watch amplification, why huge clusters shard into many.
- Scheduler constraints conflicting (affinity + taints + resources) → Pending pods and how to debug them.

## Interview Follow-up Questions

- kubectl apply succeeds but the pod never starts — list the reconciliation stages you'd inspect in order.
- Why must all state pass through the API server rather than components sharing etcd?
- What happens to running pods if etcd loses quorum for ten minutes?

## Resources

- Curated links: "Kubernetes the Hard Way," official architecture docs, what-happens-when-k8s (GitHub), scheduler deep-dive talks.
