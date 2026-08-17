---
title: "Docker Networking & Compose"
description: "Bridge, host, none, and overlay drivers; port publishing and NAT; embedded DNS service discovery; volumes vs bind mounts; and multi-service Compose stacks with healthcheck-gated startup."
order: 2
status: complete
chapterType: concept
difficulty: intermediate
tags: [docker, networking, compose, dns, bridge, volumes, nat]
companies: [Docker, Uber, Shopify, GitLab, Stripe, Netflix]
---

## What & Why

Container networking is where local setups actually break, and it's a favorite interview probe because the answer forces you to be precise about *layers*: an application connects to a name, a name resolves via an embedded DNS server, a packet crosses a virtual bridge, and NAT rules rewrite addresses on the way out. Compose then sits on top as the declarative tool that wires several containers into a working stack with one file — the dev-environment workhorse and the mental bridge to Kubernetes manifests.

The payoff is twofold. First, "how do two containers talk to each other?" and "what does `-p 8080:80` actually wire up?" are questions where a vague answer signals you've only ever copy-pasted commands. Second, the bridge-plus-embedded-DNS model you learn here is *exactly* the model behind a [Kubernetes Service and cluster DNS](/courses/tech-deep-dives/docker-and-kubernetes/workloads-and-services/) — learn it once locally, reuse it at cluster scale.

## How It Works

### Network drivers

Docker networking is pluggable via drivers. Four matter:

| Driver | What the container gets | Isolation | Typical use |
|---|---|---|---|
| **bridge** (default) | A veth pair into a virtual L2 switch (`docker0` or a user-defined bridge); private IP; NAT to the outside | Own net namespace | Single-host multi-container apps |
| **host** | The host's network namespace directly — no veth, no NAT | None (shares host ports) | Max throughput, or when you need the host's stack |
| **none** | Only a loopback; no external connectivity | Total | Batch jobs, security sandboxes |
| **overlay** | A VXLAN-tunneled virtual L2 network spanning multiple hosts | Cross-host | Swarm / multi-host service mesh |

The default **bridge** driver creates a Linux bridge and connects each container with a **veth pair** — a virtual Ethernet cable whose two ends are one interface inside the container (`eth0`) and one attached to the bridge on the host:

```mermaid
flowchart LR
  subgraph host["Host / Linux VM"]
    br["Linux bridge (docker0 or user-defined)"]
    subgraph c1["Container A (net ns)"]
      e1["eth0 172.18.0.2"]
    end
    subgraph c2["Container B (net ns)"]
      e2["eth0 172.18.0.3"]
    end
    e1 <-->|veth pair| br
    e2 <-->|veth pair| br
    br -->|MASQUERADE / SNAT| ext["host eth0 → internet"]
  end
```

### Port publishing and NAT

Containers on a bridge get a **private** IP unreachable from outside the host. `-p 8080:80` (or `--publish`) installs a **DNAT** rule in the host's `iptables`/`nftables` `nat` table: traffic arriving on host port 8080 is rewritten to `containerIP:80` and forwarded across the bridge. Outbound traffic gets **SNAT/MASQUERADE** so replies find their way back. So the full path from your laptop's browser to a container is: `localhost:8080` → host listener → DNAT to container IP:80 → veth → bridge → container. Nothing "magically" exposes a port; it's a NAT hop.

> **Interview tip:** State it as "publish is a NAT rule, not a bridge." Two containers on the same user-defined network reach each other on their *container* ports directly (e.g. `db:5432`) with **no `-p` needed** — publishing is only for reaching a container from *outside* the Docker network. Publishing a database port to the host is a common, needless exposure.

### Embedded DNS and service discovery

Docker runs an **embedded DNS server at `127.0.0.11`** inside every container on a **user-defined** network. It resolves container names and network aliases to current container IPs, so `web` can `curl http://api:3000` and it just works — even after `api` restarts with a new IP. This is service discovery for free.

The critical asterisk: **the default `bridge` network has no embedded DNS resolution by name** — containers there can only reach each other by raw IP (or the legacy, deprecated `--link`). The moment you create a network (`docker network create appnet`) or use Compose (which makes one automatically), name resolution works. This is the single most common "why can't my containers talk?" bug.

```bash
docker network create appnet
docker run -d --name db --network appnet postgres:16
docker run --rm --network appnet postgres:16 \
  psql -h db -U postgres -c 'select 1'   # 'db' resolves via 127.0.0.11
```

### Volumes vs bind mounts

Containers are ephemeral; the writable layer dies with the container. Persistent or shared data needs a mount, and there are two kinds:

| | **Named volume** | **Bind mount** |
|---|---|---|
| Source | Docker-managed storage (`/var/lib/docker/volumes/...`, inside the VM on Mac) | An exact host path you choose |
| Syntax | `-v pgdata:/var/lib/postgresql/data` | `-v $(pwd)/src:/app/src` |
| Lifecycle | Survives `rm`; removed only by `docker volume rm` / `compose down -v` | Tied to the host path; Docker never deletes it |
| Best for | **Database data**, caches — anything Docker should own | **Source code** in dev (live edits), config files |
| macOS perf | Fast (native to the Linux VM) | Slower (crosses the VM boundary via VirtioFS) |

> **Pitfall:** On macOS, putting a Postgres data directory on a **bind mount** couples every fsync to the VM's shared-filesystem layer and tanks write performance (and can corrupt on some setups). Use a **named volume** for database data; reserve bind mounts for source you're actively editing. This exact trade-off comes up in [Docker on Apple Silicon](/courses/tech-deep-dives/docker-and-kubernetes/docker-on-apple-silicon/).

### Compose anatomy

Compose turns a stack into one declarative `compose.yaml`. By default it creates **one user-defined bridge network** for the project, so every service resolves every other by service name, and it manages named volumes for you.

```yaml
services:
  api:
    build: .
    ports:
      - "8080:3000"        # publish to host only for the entry service
    environment:
      DATABASE_URL: "postgres://postgres:secret@db:5432/app"
    depends_on:
      db:
        condition: service_healthy   # wait for the healthcheck, not just "started"
  db:
    image: postgres:16
    environment:
      POSTGRES_PASSWORD: "secret"
    volumes:
      - pgdata:/var/lib/postgresql/data   # named volume: survives 'compose down'
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U postgres"]
      interval: 5s
      timeout: 3s
      retries: 5
volumes:
  pgdata:
```

The subtlety worth memorizing: **`depends_on` alone only controls start *order*, not readiness.** Postgres' container can be "started" while the database is still doing crash recovery and refusing connections. Gate startup with a `healthcheck` plus `condition: service_healthy` so `api` waits until `pg_isready` passes — otherwise the API crash-loops on boot against a DB that isn't listening yet. (Belt-and-suspenders: apps should retry their DB connection anyway.)

## Variations & Alternatives

- **`host.docker.internal` and the Mac reality.** On macOS *every* container runs inside a Linux VM (Docker Desktop or colima), so `host` inside a container is the VM, **not your Mac**. To reach a process on the Mac itself, Docker provides the special DNS name `host.docker.internal`. And `-p 8080:80` publishes to the VM, which Docker Desktop/colima then forwards to `localhost` on the Mac — a second hop most people never notice.
- **Overlay vs a real service mesh.** The `overlay` driver (Swarm) gives multi-host L2 via VXLAN, but production multi-host discovery, retries, mTLS, and traffic-splitting usually move to Kubernetes + a mesh (Istio, Linkerd). Compose/Swarm is the right tool for a laptop or a single small host, not a fleet.
- **Compose vs Kubernetes manifests.** A Compose file is genuinely enough for local dev, CI integration tests, and single-host deployments. You graduate to Kubernetes when you need multi-node scheduling, rolling updates with health gating, autoscaling, and declarative reconciliation — see the [Kubernetes architecture chapter](/courses/tech-deep-dives/docker-and-kubernetes/kubernetes-architecture/).

## Where It Shows Up in Interviews

- **"How do two containers talk to each other?"** — same user-defined network, resolve by service name via embedded DNS at `127.0.0.11`, connect on the container port; no publishing required.
- **"What happens when you publish port 8080?"** — a DNAT rule maps host:8080 → containerIP:80; outbound gets SNAT'd; on Mac there's an extra VM→host forward.
- **Local-dev architecture:** "stand up 5 services on a laptop" — one Compose file, one network, healthcheck-gated `depends_on`, named volumes for stateful services, bind mounts for code.
- **Data durability:** "where does your DB data live and how does it survive a restart?" — named volume, not the container layer, not a bind mount.

## Trade-offs & Failure Modes

- **Default-bridge name resolution.** Containers on the default `bridge` can't resolve each other by name — always create a user-defined network (Compose does this for you).
- **`depends_on` without a healthcheck.** Apps start before their databases accept connections and crash-loop; gate with `condition: service_healthy` and add app-side retries.
- **Port conflicts and orphaned networks.** Two stacks publishing 5432 collide on the host; `compose down` leaves nothing, but stale networks from crashed runs accumulate — `docker network prune`.
- **Bind-mount performance on macOS.** Database or heavy-write workloads on a bind mount pay the VirtioFS crossing cost; use named volumes.
- **NAT hairpin / reaching the host.** A container trying to hit a service on the Mac must use `host.docker.internal`, not `localhost` (which is the container itself).
- **Publishing databases.** `-p 5432:5432` needlessly exposes Postgres to anything that can reach the host; keep internal services on the network only.

## Interview Follow-up Questions

**Trace a request from my Mac's browser to a container's port 80.**
Browser hits `localhost:8080` → Docker Desktop/colima forwards it into the Linux VM → the VM's `iptables` DNAT rewrites it to `containerIP:80` → it crosses the veth pair onto the bridge → arrives at the container's `eth0` and the listening process. Replies retrace the path with SNAT.

**Why can `web` resolve `db` in Compose but not on the default bridge?**
Compose creates a **user-defined** network, which enables Docker's embedded DNS server (`127.0.0.11`) that resolves service names to live container IPs. The legacy default `bridge` network has no name-based DNS — only raw IPs or the deprecated `--link`.

**Where would you put Postgres data locally, and why not a bind mount?**
A **named volume**. It's Docker-managed, survives `compose down` (without `-v`), and on macOS lives natively in the Linux VM so fsync-heavy DB writes are fast. A bind mount crosses the VM/host filesystem boundary (VirtioFS), which is slow for DB workloads and can cause consistency issues.

**Difference between host, bridge, and none networking?**
`host` shares the host's network namespace — no isolation, no NAT, container ports *are* host ports (fastest, least isolated). `bridge` gives a private namespaced IP on a virtual switch with NAT for egress and DNAT for published ports (isolated, the default). `none` gives only loopback — no external networking at all.

**What does `depends_on` actually guarantee, and what does it not?**
It guarantees start **order** (and, with `condition: service_healthy`, waits for the dependency's healthcheck to pass). It does **not** by itself guarantee the dependency is *ready* to serve — without a healthcheck, "started" can mean "process launched but not accepting connections." Apps should still retry.

**How does publishing differ between Linux and macOS?**
On Linux, `-p` installs a DNAT rule and the container is reachable at `hostIP:port` directly. On macOS there's an extra layer: containers live in a Linux VM, so Docker publishes to the VM and then a userspace proxy/gvproxy forwards `localhost:port` on the Mac into the VM. Same mental model, one more hop.

**When is a Compose file no longer enough?**
When you need multi-node scheduling, rolling updates with automatic rollback, horizontal autoscaling, self-healing reconciliation, or declarative networking policy across a fleet — that's the jump to Kubernetes. Compose remains ideal for local dev, CI, and single-host deployments.

## Resources

- [Docker networking overview](https://docs.docker.com/network/) — the canonical driver reference (bridge/host/none/overlay/macvlan) and how publishing works.
- [Compose file specification](https://github.com/compose-spec/compose-spec/blob/master/spec.md) — the authoritative schema for services, networks, volumes, `depends_on`, healthchecks, and profiles.
- [Docker docs — Networking with the default bridge vs user-defined networks](https://docs.docker.com/network/network-tutorial-standalone/) — hands-on proof of why DNS works on user-defined networks and not the default bridge.
- [Docker docs — Volumes and bind mounts](https://docs.docker.com/storage/volumes/) — lifecycle, when to use each, and the mount syntax.
- [Julia Evans — "Networking tools for Docker/containers"](https://jvns.ca/blog/2016/12/22/container-networking/) — a clear tour of veth pairs, bridges, and iptables from a debugging perspective.
- [Docker Desktop — Networking features on Mac](https://docs.docker.com/desktop/networking/) — `host.docker.internal`, published-port forwarding, and the VM boundary specifics.
- [compose-spec — `depends_on` and healthchecks](https://docs.docker.com/compose/how-tos/startup-order/) — the official word on why start order isn't readiness and how to gate on health.
