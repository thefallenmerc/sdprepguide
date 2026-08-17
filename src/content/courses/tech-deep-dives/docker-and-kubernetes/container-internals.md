---
title: "Container Internals"
description: "Namespaces, cgroups v2, union filesystems and copy-on-write, the OCI spec, and rootless — what a container actually is once you strip away the tooling."
order: 1
status: complete
chapterType: concept
difficulty: intermediate
tags: [docker, containers, linux, namespaces, cgroups, oci, overlayfs, rootless]
companies: [Google, Docker, Red Hat, AWS, Cloudflare, Datadog]
---

## What & Why

A container is **a normal Linux process with a restricted view of the machine**. There is no "container" object in the kernel — no `struct container` anywhere. What Docker assembles is three independent kernel features glued together: **namespaces** (which subsystems the process can *see*), **cgroups** (how much it can *use*), and a **union filesystem** (what its root directory *is*). Everything else — the daemon, the CLI, registries, Compose — is packaging around those three primitives.

That "it's just a process" framing is exactly why interviewers reach for containers as a probe. If you can walk from `docker run nginx` down to `clone()` with the right flags, `setns()`, an overlayfs mount, and a cgroup write, you understand the isolation model and its limits — the shared kernel, the security boundary, the resource-limit failure modes. If you only know `-p` and `-v`, you don't. This chapter builds that vertical slice, and it's the foundation the [Kubernetes architecture](/courses/tech-deep-dives/docker-and-kubernetes/kubernetes-architecture/) chapters assume you already have.

## How It Works

### Namespaces: what the process can see

A namespace wraps a global kernel resource so that processes inside see their own isolated instance. Linux has eight; these are the ones that matter:

| Namespace | Isolates | Proof it works |
|---|---|---|
| **pid** | Process IDs | Container's main process is PID 1; can't see host PIDs |
| **net** | Interfaces, routes, iptables, ports | Own `lo`, own `eth0` (a veth), own port space |
| **mnt** | Mount points / filesystem tree | Its `/` is the image, not the host's |
| **uts** | Hostname + domainname | `hostname` returns the container ID, not the host |
| **ipc** | System V IPC, POSIX message queues | Can't see host shared-memory segments |
| **user** | UID/GID mappings | root (0) inside maps to an unprivileged UID outside |
| **cgroup** | The cgroup root the process sees | Hides the host's cgroup hierarchy |

Namespaces are created with `clone()`/`unshare()` (flags like `CLONE_NEWPID`) and *joined* with `setns()` — which is exactly what `docker exec` and `nsenter` do. You can build one by hand:

```bash
# New UTS + PID + mount namespace, running a shell as PID 1
sudo unshare --fork --pid --uts --mount-proc bash
hostname isolated-box   # only changes the hostname in here
echo $$                 # prints 1 — you are PID 1
```

> **Deep dive:** PID 1 is special. The kernel gives it no default signal handlers, so a naive app as PID 1 ignores `SIGTERM` unless it explicitly handles it — which is why `docker stop` seems to hang for 10s then `SIGKILL`s. PID 1 is also the reaper for orphaned children; an app that doesn't reap leaks zombies. The fix is a tiny init (`tini`, `docker run --init`, or Kubernetes' `shareProcessNamespace`) that forwards signals and reaps.

### cgroups v2: what the process can use

Namespaces isolate *visibility*; cgroups (control groups) enforce *consumption*. cgroups v2 (the unified hierarchy, now default on modern distros and inside Docker Desktop/colima VMs) exposes one tree under `/sys/fs/cgroup`, and each container gets a directory with controller files:

| Control | File | `docker run` flag |
|---|---|---|
| Memory hard cap | `memory.max` | `-m 512m` |
| CPU quota/period | `cpu.max` | `--cpus 1.5` |
| CPU weight (shares) | `cpu.weight` | `--cpu-shares` |
| PID count cap | `pids.max` | `--pids-limit` |
| I/O throttle | `io.max` | `--device-write-bps` |

When a container's RSS exceeds `memory.max`, the kernel's **OOM killer fires inside that cgroup** and kills the offending process — usually your app, exit code 137 (128 + SIGKILL 9). It does *not* take down the host. CPU limits behave differently and more insidiously: `--cpus 1.5` sets `cpu.max` to `150000 100000` (150ms of CPU per 100ms period). A burst of threads that would use 4 cores gets **throttled** — paused until the next period — producing mysterious p99 latency spikes with the CPU sitting apparently idle. This requests-vs-limits distinction is the direct ancestor of Kubernetes resource specs.

> **Pitfall:** A JVM or Go runtime that reads `/proc/cpuinfo` instead of the cgroup sees *all* host cores and sizes its thread pools and GC accordingly, then gets throttled hard. Modern JVMs (`-XX:+UseContainerSupport`, on by default since 8u191) and `GOMAXPROCS`-aware setups read the cgroup instead. Naming this is a strong senior signal.

### Union filesystems, image layers, and copy-on-write

A container's root filesystem is not copied — it's a **stack of read-only layers with a thin writable layer on top**, merged by a union filesystem (overlayfs on Linux). Each `Dockerfile` instruction that changes the filesystem produces one layer, content-addressed by the SHA-256 of its contents:

```mermaid
flowchart TB
  W["Writable container layer (upperdir) — copy-on-write"]
  L3["Layer 3: COPY app.js  (sha256:c3...)"]
  L2["Layer 2: RUN npm install  (sha256:b2...)"]
  L1["Layer 1: base debian:12  (sha256:a1...)"]
  W --> L3 --> L2 --> L1
  L1 --> Merged["Merged view = container's /"]
```

Reads fall through the stack top-to-bottom until a file is found. On the *first write* to a file that lives in a lower read-only layer, overlayfs performs a **copy-up**: it copies the file into the writable `upperdir`, then edits the copy. That is copy-on-write, and it has two consequences worth stating in an interview:

- **Sharing:** 50 containers from the same image share one on-disk copy of the read-only layers. Starting a container is cheap because nothing is copied — only a new `upperdir` and mount.
- **Layer discipline:** because layers are content-addressed and cached, **ordering `Dockerfile` instructions from least- to most-frequently-changed** maximizes cache hits. Copy `package.json` and run `npm install` *before* `COPY . .`; otherwise every source edit busts the dependency layer and reinstalls everything. A layer cache miss invalidates every layer after it.

Deleting a file that exists in a lower layer doesn't shrink the image — overlayfs writes a *whiteout* marker in the upper layer, and the bytes remain in the lower one. This is why `RUN apt-get install ... && rm -rf /var/lib/apt/lists/*` must happen **in the same `RUN`**; splitting them leaves the deleted data in an earlier layer.

### The OCI spec and the call chain

"Docker" is not one thing. The **Open Container Initiative (OCI)** standardized three specs so the ecosystem interoperates:

- **Image spec** — the on-disk/registry format: a manifest, a config (JSON with env, entrypoint, architecture), and layer tarballs.
- **Runtime spec** — how to turn an unpacked image + `config.json` into a running process (the namespaces, cgroups, mounts to set up).
- **Distribution spec** — the registry HTTP API for push/pull.

The runtime call chain on `docker run`:

```mermaid
flowchart LR
  CLI["docker CLI"] -->|REST| D["dockerd (daemon)"]
  D -->|gRPC| C["containerd (manages lifecycle, pulls, snapshots)"]
  C --> S["containerd-shim (per-container, reparents to init)"]
  S --> R["runc (sets up ns + cgroups, execs)"]
  R --> P["your process"]
```

`runc` is the reference OCI runtime — it does the actual `clone()`/`setns()`/cgroup writes, then `exec`s your binary and exits. The **shim** stays alive so the container survives a `dockerd` restart and to hold the container's stdio. Podman collapses this by being daemonless (fork/exec `runc` directly, or `crun`), which is why Podman containers can run as plain user processes with no root daemon.

## Variations & Alternatives

| Approach | Isolation boundary | Cost | When |
|---|---|---|---|
| **runc (default)** | Shared host kernel + namespaces | Near-zero | Trusted or same-tenant workloads |
| **gVisor (runsc)** | User-space kernel intercepts syscalls | ~sandbox syscall overhead | Untrusted code, multi-tenant PaaS (GKE Sandbox) |
| **Kata Containers** | A real lightweight VM per container/pod | VM boot + memory | Hard multi-tenancy, hostile workloads |
| **Firecracker microVM** | KVM microVM | ~125ms boot, ~5MB overhead | AWS Lambda / Fargate |

The honest **container-vs-VM** framing: a VM virtualizes hardware and runs its own kernel, so the boundary is the hypervisor — strong but with ~seconds of boot and hundreds of MB of overhead. A container shares the host kernel, so the boundary is the kernel's syscall surface — milliseconds to start, MBs of overhead, but *a kernel bug is a shared blast radius*. gVisor and Kata exist precisely to buy back VM-grade isolation at less-than-VM cost. Say this trade-off out loud; "containers are lightweight VMs" is wrong and interviewers notice.

**Multi-arch images** are a manifest *list* (a "fat manifest") that maps `linux/arm64`, `linux/amd64`, etc. to per-platform manifests. Pulling on an Apple Silicon Mac selects the arm64 entry automatically — the mechanism behind the platform gotchas covered in [Docker on Apple Silicon](/courses/tech-deep-dives/docker-and-kubernetes/docker-on-apple-silicon/).

## Where It Shows Up in Interviews

- **"Walk me through `docker run nginx`."** The gold answer: pull manifest → resolve arch → pull missing layers → containerd unpacks + creates an overlayfs snapshot → runc creates namespaces and the cgroup → mounts the rootfs → execs nginx as PID 1 in its net namespace.
- **"Containers vs VMs — what's actually different?"** Shared kernel vs own kernel; the boundary and blast radius; boot time and density.
- **Resource-limit sizing:** "What happens when a container exceeds its memory limit?" (cgroup OOM kill, exit 137, host unaffected) vs CPU (throttling, not killing).
- **Image hygiene:** why a 1.2GB image is a problem (pull time, cold-start, attack surface) and how multi-stage builds and distroless fix it.

## Trade-offs & Failure Modes

- **Shared kernel = shared attack surface.** A container breakout is a kernel exploit. Defenses: drop capabilities (`--cap-drop ALL`), seccomp profiles, read-only rootfs, and above all **don't run as root**.
- **Root in container ≈ root on host** (with default `runc` and no user namespace). A UID 0 process that escapes is UID 0 on the host. **User namespaces** and **rootless** mode map container-root to an unprivileged host UID, so an escape lands as nobody. Rootless (Podman, rootless Docker) trades some networking/perf convenience for this.
- **Fat images:** slow pulls, larger CVE surface, slow autoscaling cold-starts. Multi-stage builds ship only the final binary; distroless/Alpine bases cut hundreds of MB.
- **CPU throttling tail latency:** the classic "CPU is idle but p99 exploded" — a too-tight `--cpus` throttling bursty request handling.
- **PID 1 signal/zombie bugs:** app ignores `SIGTERM` or leaks zombies without an init.

## Interview Follow-up Questions

**Why does PID 1 in a container matter for signals and zombies?**
The kernel installs no default handlers for PID 1, so it ignores signals like `SIGTERM` unless the app handles them explicitly — causing slow, `SIGKILL`ed shutdowns. PID 1 is also the reaper for orphaned processes; if it doesn't `wait()`, zombies accumulate. Use `--init`/`tini`.

**What exactly is shared between two containers on one host?**
The **kernel** (and thus the syscall interface, kernel version, and any kernel bug), the host's CPU/RAM/disk hardware, and read-only image layers they have in common (via overlayfs, deduplicated on disk). Not shared: PID space, network stack, mount tree, hostname — those are per-namespace.

**How does a layer cache miss cascade, and how do you order a Dockerfile?**
Layers are content-addressed and each depends on all prior layers, so a miss invalidates everything after it. Put stable instructions first: base image, then dependency manifests + install, then application source last. `COPY package.json` and `npm install` before `COPY . .` so code edits don't reinstall dependencies.

**Difference between a memory limit hit and a CPU limit hit?**
Memory over `memory.max` triggers the cgroup OOM killer — a hard kill (exit 137). CPU over `cpu.max` triggers **throttling** — the process is paused until the next scheduling period, not killed. Memory limits kill; CPU limits slow down.

**What does `--privileged` actually do, and why is it dangerous?**
It grants all capabilities, disables seccomp/AppArmor confinement, and exposes host devices — effectively removing the security boundary while keeping the shared kernel. A privileged container is trivially a host takeover; it's needed only for things like Docker-in-Docker and should be scoped with specific `--cap-add` instead.

**How does rootless mode change the isolation story?**
Rootless runs the daemon/runtime as an unprivileged user and uses a user namespace to map container-root to that user's UID. An escape lands as an unprivileged host user, not root. The cost is slower/less-capable networking (slirp4netns/pasta userspace networking) and some filesystem quirks.

**Why doesn't deleting a file in a later layer shrink the image?**
overlayfs implements deletion as a *whiteout* in the writable/upper layer; the file's bytes still exist in the lower read-only layer. To actually reclaim space, remove the file in the **same** `RUN` that created it, or use multi-stage builds.

## Resources

- [Containers from Scratch — Liz Rice (GOTO talk)](https://www.youtube.com/watch?v=8fi7uSYlOdc) — live-codes a container in Go using raw `clone()` and namespace flags; the single best "it's just a process" demonstration.
- [namespaces(7) man page](https://man7.org/linux/man-pages/man7/namespaces.7.html) — the authoritative per-namespace reference, including `setns`/`unshare` semantics.
- [The kernel cgroups v2 documentation](https://docs.kernel.org/admin-guide/cgroup-v2.html) — controller files (`memory.max`, `cpu.max`), the unified hierarchy, and OOM behavior straight from the source.
- [OCI Image and Runtime specifications](https://github.com/opencontainers/image-spec) — the manifest/config/layer format and the runtime `config.json`; skim to see exactly what a runtime consumes.
- [Julia Evans — "How containers work" zine/blog posts](https://jvns.ca/blog/2016/10/10/what-even-is-a-container/) — approachable, accurate mental models for namespaces, cgroups, and overlayfs.
- [Docker docs — About storage drivers (overlay2)](https://docs.docker.com/storage/storagedriver/overlayfs-driver/) — how copy-on-write, `lowerdir`/`upperdir`, and whiteouts work in practice.
- [gVisor — What is gVisor?](https://gvisor.dev/docs/) — the user-space-kernel sandbox model, when the default `runc` boundary isn't enough.
