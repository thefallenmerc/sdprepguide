---
title: "Container Internals"
description: "Namespaces, cgroups, union filesystems, and the OCI spec — what a container actually is when the marketing stops."
order: 1
status: stub
chapterType: concept
difficulty: intermediate
tags: [docker, containers, linux, namespaces, cgroups, oci]
---

## What & Why

- "A container is just a process" — with namespaces for isolation, cgroups for limits, and a layered filesystem for packaging.
- Interviewers use "containers vs VMs" and "what happens on `docker run`" to test whether you know the primitives or just the tooling.

## How It Works

- Namespaces one by one: pid, net, mnt, uts, ipc, user, cgroup — what each hides and a command that proves it (`unshare`, `nsenter`).
- cgroups v2: cpu/memory limits and throttling, the OOM killer inside containers; requests-vs-limits foreshadowing for K8s.
- Image anatomy: layered union filesystems (overlayfs), copy-on-write, content-addressable layers, build cache; image vs container distinction.
- The OCI split: image spec, runtime spec, distribution spec; Docker → containerd → runc call chain; where Podman and alternative runtimes plug in.

## Variations & Alternatives

- gVisor and Kata for stronger isolation; VM-vs-container security boundary honestly compared.
- Multi-arch images and manifests — the reason arm64 Macs need care.

## Where It Shows Up in Interviews

- "Walk me through `docker run nginx`" as an infra-depth probe.
- Sizing/limits questions: what happens when a container exceeds its memory limit.

## Trade-offs & Failure Modes

- Shared kernel as attack surface; root-in-container pitfalls and user namespaces.
- Fat images: slow pulls, big attack surface — multi-stage builds and distroless as fixes.
- CPU throttling from limits causing tail latency mysteries.

## Interview Follow-up Questions

- Why does PID 1 in a container matter for signals and zombies?
- What exactly is shared between two containers on one host?
- How does a layer cache miss cascade in a Dockerfile, and how do you order instructions?

## Resources

- Curated links: "Containers from scratch" (Liz Rice), namespaces/cgroups man-page guides, OCI specs, container-security primers.
