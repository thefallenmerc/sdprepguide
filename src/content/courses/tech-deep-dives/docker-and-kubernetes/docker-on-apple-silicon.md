---
title: "Docker on Apple Silicon"
description: "Set up colima or Docker Desktop on an M-series Mac, build a multi-stage image, run a healthcheck-gated Compose stack, inspect the bridge and DNS, and defuse the arm64/amd64 platform trap."
order: 5
status: complete
chapterType: hands-on
difficulty: beginner
tags: [docker, macos, apple-silicon, colima, compose, buildx, lab]
companies: [Docker, AWS, Shopify, GitLab, Datadog, Airbnb]
---

## What & Why

Every other lab in this module rides on a working container runtime, so this chapter sets one up properly and demystifies the Mac-specific weirdness. The single most important fact about Docker on macOS: **there is no Docker on macOS**. The Docker Engine is Linux software; the kernel primitives it needs — namespaces, cgroups, overlayfs — don't exist on Darwin. So on a Mac, Docker runs inside a **lightweight Linux VM**, and the `docker` CLI on your Mac talks to a daemon *in that VM* over a socket.

Internalizing that one VM boundary explains ~90% of "works on my machine" Mac issues: why file I/O on bind mounts is slow (it crosses the VM boundary), why `localhost` inside a container isn't your Mac (`host.docker.internal` is), and why an image built for `linux/amd64` runs *emulated* on your arm64 Mac. On top of that sits the architecture reality every M-series developer eventually trips over: your Mac is arm64, much of production and older CI is amd64, and mixing them silently invokes emulation. This lab makes all of that visible and gives you the commands to control it.

## How It Works

### The VM layer

Two mainstream ways to get the Linux VM on Apple Silicon:

| | **Docker Desktop** | **colima** |
|---|---|---|
| VM tech | Apple `Virtualization.framework` | Lima (also `Virtualization.framework`) |
| File sharing | VirtioFS | VirtioFS / sshfs |
| Interface | GUI app + CLI | CLI only, scriptable |
| Engine | dockerd | dockerd **or** containerd |
| Cost | Paid for large orgs (>250 employees / >$10M rev) | Free / open source |
| Socket | `unix:///var/run/docker.sock` (symlinked) | `~/.colima/default/docker.sock` |

Both boot a VM, run `dockerd` inside it, and expose a Unix socket that the Mac-side `docker` CLI (installed separately by `brew install docker`) connects to. colima is the better default for interview prep: free, headless, and it makes the VM boundary explicit.

```mermaid
flowchart LR
  subgraph mac["macOS (Darwin, arm64)"]
    cli["docker CLI"]
    app["your app on localhost"]
  end
  subgraph vm["Linux VM (Virtualization.framework)"]
    d["dockerd + containerd + runc"]
    subgraph ctr["container (net ns)"]
      p["your process"]
    end
    d --> ctr
  end
  cli -->|docker.sock| d
  app -.->|host.docker.internal| vm
```

### Architecture reality: arm64 vs amd64

Apple Silicon is `arm64` (a.k.a. `aarch64`). Most well-maintained images are **multi-arch** — a manifest list that includes both `linux/arm64` and `linux/amd64`, and Docker automatically pulls the arm64 variant, running it natively and fast. The trap is images that are amd64-only, or when you *force* amd64 with `--platform linux/amd64`: those run under **Rosetta 2 / QEMU emulation** — slower, occasionally buggy for CPU-heavy or JIT workloads, and a source of "it built fine but crashes with `exec format error` or SIGILL." The tools to control this are `--platform` on `run`/`build` and `docker buildx` for producing multi-arch images.

## Mac Setup (Apple Silicon / Homebrew)

Pick **one** route. If you already have Docker Desktop working, skip to the lab.

### Route A — Docker Desktop (GUI)

```bash
brew install --cask docker      # installs the Docker.app cask
open -a Docker                   # launch it once to start the VM and finish setup
```

Wait for the whale icon in the menu bar to stop animating, then verify below. Note the licensing caveat if you work at a large employer.

### Route B — colima (free, headless — recommended)

```bash
brew install colima docker docker-compose   # VM manager + Mac-side CLI + compose plugin
colima start --cpu 4 --memory 8 --disk 60    # boot the Linux VM (arm64 by default)
```

`colima start` provisions an arm64 Linux VM and points the `docker` CLI at its socket. `buildx` ships with recent `docker`; if `docker buildx version` fails, `brew install docker-buildx`.

### Verify (either route)

```bash
docker info --format '{{.ServerVersion}} on {{.OSType}}/{{.Architecture}}'
# Expected e.g.:  27.1.1 on linux/aarch64      <- note: linux, even though you're on macOS

docker run --rm hello-world
# Expected: "Hello from Docker!" paragraph

docker run --rm alpine uname -m
# Expected: aarch64                              <- native arm64
```

> **Note:** `OSType` is `linux` and `Architecture` is `aarch64` — proof you're driving a Linux VM, not Darwin. If you ever see `amd64` here unexpectedly, something forced emulation.

## Step-by-Step Lab

We'll build a small multi-stage Node image, run it, stand up a two-service Compose stack (API + Postgres) with a healthcheck gate and a named volume, inspect the network, and expose the platform trap. Work in a scratch directory.

### Step 1 — See the platform trap directly

```bash
docker run --rm alpine uname -m
# Expected: aarch64   (native)

docker run --rm --platform linux/amd64 alpine uname -m
# Expected: x86_64    (emulated via Rosetta/QEMU — note the pull of the amd64 variant)
```

The second command pulls the amd64 layer and runs it under emulation. Time them (`time docker run ...`) on a CPU-heavy image and the emulated one is visibly slower. **Takeaway:** the same image tag can give you two different architectures depending on `--platform`.

### Step 2 — A multi-stage Dockerfile

Create `app.js`:

```javascript
const http = require("http");
const { Client } = require("pg");
const server = http.createServer(async (_req, res) => {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  try {
    await client.connect();
    const r = await client.query("select now() as t");
    res.end(`ok from ${process.arch} — db time ${r.rows[0].t}\n`);
  } catch (e) { res.statusCode = 500; res.end(`db error: ${e.message}\n`); }
  finally { await client.end().catch(() => {}); }
});
server.listen(3000, () => console.log("listening on 3000"));
```

Create `package.json`:

```json
{ "name": "lab", "version": "1.0.0", "dependencies": { "pg": "^8.11.0" } }
```

Create `Dockerfile` — note the **two stages** (build vs runtime) and the cache-friendly ordering:

```dockerfile
# ---- build stage: has npm, dev tooling ----
FROM node:20-alpine AS build
WORKDIR /app
COPY package.json ./            # copied first so deps cache survives code edits
RUN npm install --omit=dev
COPY app.js ./

# ---- runtime stage: only what we ship ----
FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app /app
USER node                        # don't run as root
EXPOSE 3000
CMD ["node", "app.js"]
```

Build it:

```bash
docker build -t lab-api:local .
# Expected: steps run; final line "naming to docker.io/library/lab-api:local"
```

### Step 3 — Prove the layer cache

Touch the source, then rebuild:

```bash
touch app.js && docker build -t lab-api:local .
# Expected: the "npm install" step shows "CACHED"; only the COPY app.js
#           step and after re-run. Editing code did NOT reinstall deps.
```

Now edit `package.json` and rebuild — the `npm install` layer busts and everything after it reruns. This is the least-changed-first ordering rule from [Container Internals](/courses/tech-deep-dives/docker-and-kubernetes/container-internals/) in action.

### Step 4 — Compose a two-service stack

Create `compose.yaml`:

```yaml
services:
  api:
    build: .
    ports:
      - "8080:3000"                 # publish only the entry service to the Mac
    environment:
      DATABASE_URL: "postgres://postgres:secret@db:5432/postgres"
    depends_on:
      db:
        condition: service_healthy  # wait for the DB healthcheck, not just "started"
  db:
    image: postgres:16              # multi-arch — pulls arm64 natively on M-series
    environment:
      POSTGRES_PASSWORD: "secret"
    volumes:
      - pgdata:/var/lib/postgresql/data   # named volume: fast + survives 'down'
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U postgres"]
      interval: 5s
      timeout: 3s
      retries: 5
volumes:
  pgdata:
```

Bring it up:

```bash
docker compose up -d
# Expected: "Container <proj>-db-1  Healthy" then "Container <proj>-api-1  Started"

curl -s localhost:8080
# Expected: ok from arm64 — db time 2026-08-17T...   <- note: arm64, and the DB replied
```

The `arm64` in the response is `process.arch` inside the container — native. `api` reached `db` by **service name** over the Compose network's embedded DNS, and it only started after Postgres passed `pg_isready`.

### Step 5 — Inspect the network and DNS

```bash
docker network ls | grep $(basename $PWD)
# Expected: a "<proj>_default" bridge network Compose created

docker compose exec api getent hosts db
# Expected: 172.x.x.x   db      <- embedded DNS resolved the service name

docker compose exec api sh -c 'cat /etc/resolv.conf'
# Expected: nameserver 127.0.0.11   <- Docker's embedded DNS resolver
```

`127.0.0.11` is the embedded DNS server that makes service discovery work — the same mechanism covered in [Docker Networking & Compose](/courses/tech-deep-dives/docker-and-kubernetes/docker-networking-and-compose/).

### Step 6 — Prove the volume survives

```bash
docker compose exec db psql -U postgres -c "create table t(x int); insert into t values(1);"
docker compose down            # stops + removes containers, KEEPS the named volume
docker compose up -d
docker compose exec db psql -U postgres -c "select count(*) from t;"
# Expected: count = 1   <- data survived because pgdata is a named volume
```

Run `docker compose down -v` to also delete the volume; a subsequent `up` would show the table gone.

### Step 7 — See the Linux VM underneath (colima)

```bash
colima ssh                     # drop into the VM's shell
ip link | grep -E 'veth|docker'   # the veth pairs + docker0 bridge live here, in the VM
mount | grep overlay              # the container rootfs is an overlayfs mount
exit
```

This is the payoff: the bridge, veth pairs, and overlayfs mounts exist inside the VM, not on your Mac — the concrete form of "containers on macOS run in a Linux VM." (Docker Desktop's equivalent is `docker run -it --privileged --pid=host justincormack/nsenter1`.)

### Step 8 — Build a multi-arch image with buildx

```bash
docker buildx create --use --name labbuilder     # a builder that supports multi-platform
docker buildx build --platform linux/amd64,linux/arm64 -t lab-api:multi .
# Expected: buildx builds BOTH arch variants (amd64 emulated) into one manifest.
#           Add --push to send the manifest list to a registry.
```

This is what CI does so a single tag serves arm64 laptops *and* amd64/Graviton servers.

### Teardown

```bash
docker compose down -v                 # remove containers + the pgdata volume
docker buildx rm labbuilder            # remove the multi-arch builder
docker image rm lab-api:local lab-api:multi 2>/dev/null
docker system prune -f                 # reclaim dangling images/networks
colima stop                            # (Route B) shut down the VM to free RAM/CPU
# colima delete   # only if you want to destroy the VM entirely
```

## Variations & Alternatives

- **OrbStack** — a fast, low-overhead commercial Docker/Linux runtime for Mac; popular for quick startup and low battery drain, a drop-in for Docker Desktop.
- **Podman Desktop** — daemonless, rootless-by-default; `podman` is largely CLI-compatible with `docker` and pairs with the [rootless model from Container Internals](/courses/tech-deep-dives/docker-and-kubernetes/container-internals/).
- **colima containerd mode** — `colima start --runtime containerd` gives you `nerdctl` and containerd directly, closer to what Kubernetes nodes actually run.
- **Rancher Desktop** — bundles a k3s cluster, so you get Docker *and* local Kubernetes out of the box; a lighter path than the kind-based lab in [Local Kubernetes with kind](/courses/tech-deep-dives/docker-and-kubernetes/local-kubernetes-with-kind-deploy-and-scale/).

## Where It Shows Up in Interviews

- **Multi-arch build fluency** is a genuine differentiator now that arm64 runs both laptops (Apple Silicon) and production (AWS Graviton). "How do you ship one image that runs on both?" → `docker buildx` producing a manifest list.
- **"Why is your container slow / why did it crash on CI but not locally?"** → arm64 dev vs amd64 CI, emulation, `exec format error`. Naming `--platform` and buildx signals real-world ops experience.
- **The VM boundary** underlies Mac networking and file-perf questions — `host.docker.internal`, VirtioFS bind-mount cost.

## Trade-offs & Failure Modes

- **Bind-mount I/O cost.** Database or heavy-write workloads on a bind mount pay the VM-crossing (VirtioFS) tax; use named volumes for stateful data (Step 4/6).
- **VM memory ceiling.** The VM has a fixed RAM cap (`--memory`); a multi-service stack can OOM if the ceiling is too low — raise it or trim services.
- **Emulated amd64 is slow and occasionally faulty.** QEMU/Rosetta emulation can misbehave on JIT or SIMD-heavy code; pin `linux/arm64` where you can and only emulate when you must reproduce an amd64 issue.
- **`exec format error`.** Running an amd64-only image without emulation configured, or an arm64 image pushed to an amd64 host — the fix is multi-arch images.
- **Forgotten `-v` on teardown.** `compose down` keeps named volumes; stale `pgdata` can carry old state into the next run. Use `down -v` for a clean slate.

## Interview Follow-up Questions

**Why does `host.docker.internal` exist on Mac but `localhost` behaves differently inside a container?**
Inside a container, `localhost` is the container's own loopback, not the host — that's true everywhere. On Mac there's an extra twist: the "host" from the container's view is the Linux VM, not your Mac. `host.docker.internal` is a special DNS name Docker resolves to the Mac itself so containers can reach services running natively on macOS.

**Your CI builds amd64 but you develop on arm64 — what breaks and how does buildx fix it?**
An amd64 image won't run natively on your arm64 Mac (it emulates, or errors with `exec format error` if emulation isn't set up), and vice versa on CI. `docker buildx build --platform linux/amd64,linux/arm64` produces a single **manifest list** containing both variants; each host then pulls the matching architecture automatically.

**Why is Docker on macOS running a Linux VM at all?**
The Docker Engine depends on Linux kernel features — namespaces, cgroups, overlayfs — that macOS's Darwin kernel doesn't provide. So a lightweight Linux VM (via `Virtualization.framework`) runs the real `dockerd`, and the Mac-side CLI talks to it over a socket.

**Why put Postgres data on a named volume rather than a bind mount on Mac?**
A named volume lives natively inside the Linux VM, so fsync-heavy database writes are fast and consistent. A bind mount crosses the VM/host boundary via VirtioFS, which is slow for DB workloads and can cause file-consistency issues. Named volumes also survive `compose down` cleanly.

**What does `condition: service_healthy` buy you over plain `depends_on`?**
Plain `depends_on` only orders startup — `api` starts after `db`'s container starts, which may be before Postgres accepts connections. `service_healthy` makes Compose wait for the DB's healthcheck (`pg_isready`) to pass, so the API doesn't crash-loop against a not-yet-ready database.

**How do you tell whether a container is running natively or emulated?**
Check the architecture reported inside it (`uname -m` → `aarch64` native vs `x86_64` emulated) or `docker image inspect --format '{{.Architecture}}' <img>`. A big performance drop plus `x86_64` on an M-series Mac means you're on the emulated amd64 path.

**colima vs Docker Desktop — when would you pick each?**
colima: free, headless, scriptable, great for CI and cost-sensitive orgs, and it makes the VM explicit. Docker Desktop: GUI, Kubernetes toggle, polished DX, official support — but paid for large employers. Functionally both run the same Linux VM + dockerd underneath.

## Resources

- [colima README](https://github.com/abiosoft/colima) — install, `start` flags (CPU/memory/disk, runtime), and the socket/VM model; the canonical free-setup reference.
- [Docker Desktop for Mac — install and requirements](https://docs.docker.com/desktop/install/mac-install/) — Apple Silicon specifics, VirtioFS, and the licensing terms.
- [Docker buildx — multi-platform builds](https://docs.docker.com/build/building/multi-platform/) — how manifest lists work and how to build+push arm64/amd64 from one command.
- [Docker Desktop networking on Mac](https://docs.docker.com/desktop/networking/) — `host.docker.internal`, published-port forwarding into the VM, and known limitations.
- [Docker docs — Multi-stage builds](https://docs.docker.com/build/building/multi-stage/) — the pattern behind Step 2's small runtime image.
- [Lima (Linux VMs on macOS)](https://github.com/lima-vm/lima) — the VM layer colima is built on; useful when you want to understand or customize the guest.
- [AWS — Building multi-architecture images for Graviton](https://aws.amazon.com/blogs/containers/how-to-build-your-containers-for-arm-and-save-with-graviton-and-spot-instances-with-amazon-ecs/) — why arm64 in production makes multi-arch a real workflow, not a niche.
