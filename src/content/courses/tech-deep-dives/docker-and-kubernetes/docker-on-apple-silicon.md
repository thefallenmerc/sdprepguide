---
title: "Docker on Apple Silicon"
description: "Docker Desktop vs colima, the hidden Linux VM, multi-arch images, and a Compose stack that exercises it all."
order: 5
status: stub
chapterType: hands-on
difficulty: beginner
tags: [docker, macos, apple-silicon, colima, compose, lab]
---

## What & Why

- Every later lab in this course rides on a working container runtime — this chapter sets it up properly and demystifies the Mac-specific weirdness.
- Knowing that macOS containers live in a Linux VM explains 90% of "works on my machine" Mac issues (networking, file perf, architecture).

## How It Works

- The VM layer: Docker Desktop (Virtualization.framework, VirtioFS) vs colima (Lima VM + Docker or containerd engine); where the docker socket points.
- Architecture reality: arm64-native images vs amd64 under Rosetta 2 emulation; manifest lists picking the platform; `--platform` overrides.

## Mac Setup (Apple Silicon / Homebrew)

- Route A: Docker Desktop cask (`brew install --cask docker`) — GUI, VirtioFS, licensing caveat for large employers.
- Route B: `brew install colima docker docker-compose`, `colima start --cpu 4 --memory 8` — free, headless, scriptable; buildx and compose plugin notes.
- Verify: `docker info`, `docker run --rm hello-world`, `docker run --rm alpine uname -m` (expect aarch64).

## Step-by-Step Lab

- Run the same image with `--platform linux/amd64` and native arm64; time both and inspect `docker image inspect` architecture fields.
- Build a multi-stage Dockerfile for a small web app; measure layer cache behavior by touching source vs dependencies; produce a multi-arch image with `docker buildx`.
- Compose a two-service stack (app + Postgres) with healthcheck-gated depends_on and a named volume; kill and restart to prove data survival.
- Exec into the VM (`colima ssh` or Desktop's debug shell) and find your container's veth and overlayfs mount — see the Linux underneath.

## Variations & Alternatives

- OrbStack and Podman Desktop as drop-in alternatives; containerd/nerdctl mode in colima.
- Rancher Desktop when you want the k3s pairing out of the box.

## Where It Shows Up in Interviews

- Multi-arch build fluency is a real differentiator now that arm64 runs laptops *and* production (Graviton).

## Trade-offs & Failure Modes

- Bind-mount I/O cost for database workloads; VM memory ceiling starving multi-service stacks.
- Emulated amd64 gotchas: slow, occasional QEMU faults — pin arm64 images where possible.

## Interview Follow-up Questions

- Why does `host.docker.internal` exist on Mac but plain `localhost` works differently inside containers?
- Your CI builds amd64 but you develop on arm64 — what breaks and how does buildx fix it?

## Resources

- Curated links: colima README, Docker Desktop Mac networking docs, buildx multi-platform guide, VirtioFS benchmarks.
