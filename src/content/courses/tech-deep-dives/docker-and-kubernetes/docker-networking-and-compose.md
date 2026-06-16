---
title: "Docker Networking & Compose"
description: "Bridge networks, port publishing, embedded DNS, and multi-service Compose stacks — how containers find each other."
order: 2
status: stub
chapterType: concept
difficulty: intermediate
tags: [docker, networking, compose, dns]
---

## What & Why

- Networking is where local container setups actually break; Compose is the tool every lab in this course leans on.
- Understanding bridge + DNS mechanics locally maps directly onto Kubernetes Services later.

## How It Works

- Network drivers: bridge (veth pairs, NAT via iptables/nftables), host, none, overlay — what `-p 8080:80` really wires up.
- Container DNS: the embedded resolver, service names on user-defined networks, why default-bridge containers can't resolve each other.
- Compose anatomy: services, networks, volumes, depends_on + healthchecks, profiles, env files; one network per stack by default.
- Volumes vs bind mounts; lifecycle and where data survives `compose down`.

## Variations & Alternatives

- host.docker.internal and the Mac reality: every container runs inside a Linux VM (Docker Desktop or colima), so "host" is not your Mac.
- Compose vs Kubernetes manifests: when a Compose file is genuinely enough.

## Where It Shows Up in Interviews

- "How do two containers talk?" and "what happens on published port 8080?" — precise answers signal ops fluency.
- Local-dev architecture questions: replicating a service mesh of 5 services on a laptop.

## Trade-offs & Failure Modes

- Port conflicts and orphaned networks; depends_on without healthcheck starting apps before their DBs.
- Bind-mount performance on macOS (VirtioFS) vs named volumes for database data.
- NAT hairpin surprises and containers reaching the host.

## Interview Follow-up Questions

- Trace a request from your Mac's browser to a container's port 80 through the VM and bridge.
- Why can `web` resolve `db` in Compose but not on the default bridge?
- Where would you put Postgres data locally, and why not a bind mount?

## Resources

- Curated links: Docker networking docs, Compose spec, VirtioFS performance notes, iptables-flow diagrams for the bridge driver.
