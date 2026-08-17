---
title: "Event-Driven Architecture & Worker Model"
description: "Master/worker processes, the non-blocking epoll/kqueue event loop, shared-listen-socket accept handling, worker_connections sizing, and graceful reloads — why Nginx wins C10K where thread-per-connection chokes."
order: 1
status: complete
chapterType: concept
difficulty: intermediate
tags: [nginx, event-loop, c10k, epoll, kqueue, architecture]
companies: [Cloudflare, Netflix, Dropbox, Airbnb, Stripe]
---

## What & Why

Nginx exists because Apache's model — one thread (or process) per connection — collapses under tens of thousands of concurrent, mostly-idle connections. That's the **C10K problem**: at 10,000 connections, a thread-per-connection server pays for 10,000 thread stacks (each 1–8 MB of address space), 10,000 kernel scheduling entities, and constant context-switch overhead, even though at any instant almost all of those connections are just *waiting* — for a slow mobile client to send the next packet, for a byte from a backend, for a `keep-alive` that may never send another request.

Nginx flips the ratio. Instead of a thread per connection, it runs a **small, fixed number of single-threaded worker processes** — typically one per CPU core — and each worker juggles **thousands of connections** inside one non-blocking event loop. A connection at rest costs a few hundred bytes of heap (a state-machine struct), not a megabyte of stack. There is no per-connection scheduling and essentially no context switching between connections; the worker just asks the kernel "which of my 20,000 sockets are ready?" and services the ready ones.

This is the single most reusable architecture story in systems interviews. The same event-loop-plus-non-blocking-I/O pattern powers **Redis**, **Node.js**, **HAProxy**, **Envoy**, **Netty**, and **lighttpd**. Learn the mechanism once here and you can reason about all of them. The counterpart chapter [Event Loop Architecture](/courses/system-design-patterns/concurrency-patterns/event-loop-architecture/) covers the general pattern; this chapter is the concrete, production-hardened instance.

> **Interview tip:** When you draw an "nginx" or "reverse proxy" box, be ready to say *why* it sits there: "it terminates slow client connections cheaply — a few hundred bytes per idle connection instead of a thread — so the expensive app servers only ever talk to a fast local proxy." That one sentence signals you understand the cost model, not just the topology.

## How It Works

### The process model: master + workers

Start Nginx and you get **one master process** plus **N worker processes**. They have completely different jobs.

| Process | Runs as | Responsibilities |
|---|---|---|
| **Master** | root (usually) | Reads and validates config, binds listening sockets (needs privileged ports 80/443), spawns/monitors workers, handles signals (`reload`, `reopen`, `quit`), orchestrates graceful reload and binary upgrade. Handles **no client traffic**. |
| **Worker** | unprivileged (`nginx`/`www-data`) | Runs one event loop, `accept()`s connections, does all request processing, proxying, caching, TLS. This is where every byte of client data flows. |
| **Cache manager / loader** | unprivileged | Helper processes that trim the on-disk `proxy_cache` to size and warm the in-memory key index at boot. |

The master never touches a client socket, which is what lets it keep a privileged foothold (to bind port 443, read the TLS private key) while the attack-surface workers drop privileges. `worker_processes auto;` sets the worker count to the number of cores — the sweet spot, because each worker is single-threaded and CPU-bound work in it can't be parallelized within the process.

```mermaid
flowchart TD
  M[Master process<br/>root · config · binds :80/:443] -->|fork + signals| W1[Worker 1<br/>event loop · core 0]
  M --> W2[Worker 2<br/>event loop · core 1]
  M --> W3[Worker 3<br/>event loop · core 2]
  M --> W4[Worker 4<br/>event loop · core 3]
  M -.-> CM[Cache manager]
  W1 --- LS[["Shared listen socket(s)<br/>inherited via fork"]]
  W2 --- LS
  W3 --- LS
  W4 --- LS
```

### The event loop: epoll / kqueue and non-blocking I/O

Each worker's core is a loop that never blocks on any single connection. The magic is a kernel **readiness API**:

- **Linux:** `epoll` — you register interest in a set of file descriptors once, then `epoll_wait()` returns *only the ones that became ready*. It's O(1) in the number of ready events, not O(n) in the number of watched sockets (unlike the old `select()`/`poll()`, which scan the whole set every call — the actual reason those APIs died at ~1024 FDs).
- **macOS / BSD:** `kqueue` — same idea, same O(ready) property, different syscall. (This matters for the [macOS lab chapter](/courses/tech-deep-dives/nginx/nginx-on-macos-as-a-local-load-balancer/), where your local Nginx uses `kqueue`.)

Every socket is set **non-blocking**: a `read()` with no data returns `EAGAIN` instead of parking the worker. So the loop looks like:

```
loop forever:
    events = epoll_wait(timeout = nearest_timer)   # sleep until something is ready
    for fd in events:
        run that connection's state machine one step   # read, parse, write — never block
    run expired timers (keep-alive expiry, proxy read timeouts)
```

Because a connection can't hold the worker hostage, one worker multiplexes thousands. Each connection is a **finite state machine** — "reading request line → reading headers → proxying to upstream → streaming response → keep-alive idle" — whose state lives in a small heap struct, resumed a slice at a time. Contrast the thread model, where each connection's state is an entire suspended call stack.

| | Thread-per-connection (classic Apache prefork) | Event loop (Nginx) |
|---|---|---|
| Memory per idle connection | 1–8 MB (thread stack) | ~hundreds of bytes (state struct) |
| 10k connections | ~10k threads, GBs of RAM, scheduler thrash | 4 workers, tens of MB |
| Context switches under load | Many (kernel schedules threads) | Almost none (loop stays hot on-core) |
| Blocking a request blocks... | just that thread | **the whole worker** — see failure modes |
| Programming model | simple, linear, blocking calls OK | callback / state-machine, harder |

### The shared listen socket and accept handling

The master binds the listening socket(s) **before** forking, so every worker inherits the *same* listen FD. All N workers can therefore `accept()` new connections from one shared queue. Two problems, two eras of solution:

1. **Thundering herd on accept.** When a connection arrives, the kernel may wake *every* worker blocked in `epoll_wait` on the shared socket; all race to `accept()`, one wins, the rest wake for nothing. Nginx's classic fix is **`accept_mutex`** — workers take turns holding a lock so only one is in the accept path at a time. It trims wasted wakeups but serializes accepts, which can hurt at very high connection rates.
2. **`SO_REUSEPORT` (the modern answer).** Set `reuseport` on the `listen` directive and the kernel gives *each worker its own listen socket and its own accept queue*, then load-balances incoming connections across them by hashing the 4-tuple. No mutex, no herd, and better core locality — at the cost of possible short-term imbalance if connections are long-lived and unevenly sized. This is the same connection-distribution problem discussed for [load-balancing algorithms](/courses/system-design-patterns/load-balancing-and-traffic/load-balancing-algorithms-and-health-checks/), pushed down into the kernel.

```mermaid
sequenceDiagram
    participant K as Kernel (listen queue)
    participant W1 as Worker 1
    participant W2 as Worker 2
    Note over K,W2: Without SO_REUSEPORT — shared queue
    K->>W1: SYN arrives, wake all workers
    K->>W2: (also woken — thundering herd)
    W1->>K: accept() wins
    W2->>W2: accept() → EAGAIN, back to loop (wasted)
    Note over K,W2: With SO_REUSEPORT — per-worker queues
    K->>W1: kernel hashes 4-tuple → queue 1 only
    W1->>K: accept(), no contention
```

### worker_connections and the file-descriptor budget

`worker_connections` caps the connections one worker can hold. The **max concurrent connections** the whole box can serve is roughly:

```
max_clients ≈ worker_processes × worker_connections
```

But every connection is a file descriptor, and a **proxied** request uses *two* (one to the client, one to the upstream) — plus FDs for cache files and logs. So the real client ceiling as a reverse proxy is closer to `worker_processes × worker_connections / 2`, and you must raise the OS `ulimit -n` / `worker_rlimit_nofile` to match, or workers hit `EMFILE` ("too many open files") and silently stop accepting. A common production misconfiguration is a generous `worker_connections 65535;` sitting behind a default `ulimit` of 1024 — the config lies about capacity.

### Graceful reload: changing config with zero dropped connections

`nginx -s reload` (or `SIGHUP` to the master) reconfigures a live server **without dropping a single in-flight request**:

1. Master re-reads and validates the new config. If it's broken, it logs the error and **keeps the old config running** — nothing changes. (This is why `nginx -t` first is habit, but reload is safe even without it.)
2. Master starts **new workers** with the new config. They begin accepting all *new* connections.
3. Master signals **old workers to gracefully shut down**: stop accepting, finish serving their in-flight requests, then exit. Long-lived connections (WebSockets, downloads) can keep an old worker alive; `worker_shutdown_timeout` bounds the wait.

```mermaid
sequenceDiagram
    participant Ops
    participant M as Master
    participant Old as Old workers
    participant New as New workers
    Ops->>M: nginx -s reload (SIGHUP)
    M->>M: parse + validate new config
    alt config invalid
        M-->>Ops: log error, keep OLD config (no change)
    else config valid
        M->>New: spawn with new config
        New->>New: accept NEW connections
        M->>Old: graceful shutdown signal
        Old->>Old: finish in-flight requests, stop accepting
        Old->>M: exit when drained
    end
```

The same choreography underpins **binary upgrades** (`USR2` + `WINCH`): the master execs a new Nginx binary that inherits the listen sockets, runs its own workers alongside the old master's, and you can roll back if the new binary misbehaves — a hot upgrade with no downtime.

> **Deep dive:** Graceful reload is *connection draining* implemented in the server itself. The same primitive appears one layer up in [sticky sessions and connection draining](/courses/system-design-patterns/load-balancing-and-traffic/sticky-sessions-and-connection-draining/) when you remove a backend from a pool: stop new work, let existing work finish, then retire. Recognizing it as the same pattern is a senior-level "connect the dots" moment.

### Where blocking still lurks: disk I/O and thread pools

The event loop's whole premise is that no operation blocks. **Network** I/O is non-blocking on every OS. **Disk** I/O mostly is *not* — `read()` on a file that isn't in page cache can block the worker in the kernel for milliseconds while the disk seeks, and that stall freezes *every other connection on that worker*. Nginx patches this with **`aio threads;`**: offload potentially-blocking file reads (serving large static files, reading big cache objects) to a small **thread pool**, so the event loop hands off the read and keeps servicing other connections. It's a pragmatic hybrid — event loop for the fast path, threads only for the operations that would otherwise block. Note this is *not* thread-per-connection; it's thread-per-*blocking-operation*, a bounded pool.

## Variations & Alternatives

- **Apache MPM event** — Apache's answer to Nginx. It uses a dedicated listener thread with an event loop for keep-alive/idle connections, handing active requests to a worker-thread pool. Better than prefork, but still heavier per connection and its module ecosystem (e.g., classic `mod_php`) often forces the older, blocking worker model.
- **HAProxy** — event-driven like Nginx, laser-focused on L4/L7 load balancing and TCP proxying with best-in-class balancing and health-check features, but not a web/cache/static server. See [L4 vs L7 load balancing](/courses/system-design-patterns/load-balancing-and-traffic/l4-vs-l7-load-balancing/).
- **Envoy** — modern L7 proxy with a *multi-threaded* event-loop model (one event loop per worker thread, connections pinned to a thread) plus xDS dynamic config and deep observability; the data plane of choice for service meshes. Same non-blocking core, richer control plane.
- **Node.js / Redis** — single event loop (Node adds a libuv thread pool for fs/DNS; Redis is famously single-threaded for command execution). Same idea, application layer.
- **OpenResty** — Nginx with LuaJIT embedded *inside the worker event loop*, so you script request handling in Lua without leaving the non-blocking model (`cosockets` yield instead of block). It's how Kong and many API gateways are built on Nginx.
- **io_uring** — the newest Linux async I/O interface (submission/completion ring shared with the kernel) that promises truly async *disk* I/O without a thread pool; Nginx has experimental support. The likely long-term replacement for the `aio threads` workaround.

## Where It Shows Up in Interviews

- **"Why is there an Nginx/reverse proxy in front of your app servers?"** The honest answer is the cost model: it absorbs thousands of slow, idle, or malicious client connections cheaply, buffers slow requests and responses so your expensive app threads aren't tied up feeding a client on a 3G link, terminates TLS, and only ever hands your backend fast, complete, local requests.
- **The C10K warm-up.** "How would you build a server that handles 100k concurrent connections?" leads straight to event loops, epoll/kqueue, non-blocking I/O, and why threads don't scale — this chapter *is* the answer.
- **"How do you deploy a config/cert change with zero downtime?"** Graceful reload: new workers up, old workers drain. Bonus points for mentioning the master keeps the old config if the new one fails to parse.
- **Comparing to Node/Redis/Envoy.** Interviewers love when you generalize: "same event-loop pattern as Redis and Node — and the same gotcha: never do CPU-heavy or blocking work on the loop."

## Trade-offs & Failure Modes

| Failure mode | Cause | Symptom | Mitigation |
|---|---|---|---|
| **Worker-wide stall** | A blocking or CPU-heavy operation in the loop (regex catastrophe, synchronous disk read, a bad Lua/module handler) | *Every* connection on that worker freezes at once — p99 spikes across the board | Keep workers I/O-bound; `aio threads` for disk; bound regex; offload compute |
| **`EMFILE` — no more FDs** | `worker_connections`/proxy load exceeds `ulimit -n` | Nginx stops accepting; `worker_rlimit_nofile` / accept errors in log | Raise `worker_rlimit_nofile` and OS limits above `2 × worker_connections` |
| **Accept imbalance** | `SO_REUSEPORT` with long-lived, uneven connections; or `accept_mutex` serializing at high rate | One worker hot, others idle; or accept throughput capped | Tune `accept_mutex` off with reuseport for short requests; measure per-worker load |
| **Reload never completes** | Long-lived connections (WebSocket/streaming) keep old workers alive indefinitely | Old workers linger after reload, double memory | Set `worker_shutdown_timeout`; expect draining time for streaming apps |
| **Thundering herd** (legacy) | Many workers woken per accept without reuseport | Wasted CPU on failed `accept()` at high connection rates | `SO_REUSEPORT` (`reuseport`) or `accept_mutex on` |

> **Pitfall:** "Nginx is fast" is not a license to run CPU work in it. A single expensive synchronous operation — an unbounded regex, a large `gzip` at max level on every request, a blocking third-party module — doesn't slow *one* request, it slows *thousands*, because they all share the worker. The event-loop model trades isolation for efficiency: one bad actor on the loop hurts everyone on that worker.

## Interview Follow-up Questions

**Q: Why can one Nginx worker serve thousands of connections, yet one blocked syscall hurts them all?**
Because the worker is a single thread running one event loop over all its connections. Non-blocking I/O lets it interleave thousands of them — it only ever touches sockets the kernel reports as ready. But that same single thread means any operation that *does* block (a synchronous disk read, heavy CPU, a bad module) stops the loop, and every other connection waits until it returns. Efficiency and shared-fate are two sides of the same coin.

**Q: Walk through exactly what `nginx -s reload` does and why in-flight requests survive.**
The master re-reads and validates the config; if invalid, it keeps running the old one untouched. If valid, it spawns new workers with the new config that immediately handle all new connections, then tells the old workers to stop accepting and finish their in-flight requests before exiting. No listening socket is ever closed and no active request is cut — new and old workers briefly coexist, sharing the inherited listen sockets.

**Q: When would thread-per-connection actually be the better design?**
When connections are few and each request is CPU-heavy or must call blocking libraries — e.g., a low-concurrency internal service doing heavy synchronous computation, or code built on blocking drivers with no async equivalent. Threads give you preemptive isolation (one slow request can't freeze others) and a far simpler linear programming model. The event loop wins on *many mostly-idle I/O-bound* connections; threads win on *few CPU-bound* ones.

**Q: How do you size `worker_connections`, and what breaks if you get it wrong?**
Start from target concurrency: `worker_processes × worker_connections` is the upper bound, but as a reverse proxy each request uses ~2 FDs, so halve it. Critically, raise `worker_rlimit_nofile` and the OS `ulimit -n` above that number — otherwise workers hit `EMFILE` and stop accepting while the config claims huge capacity. Too low and you reject connections under load; too high without FD limits raised and you get silent accept failures.

**Q: What is `accept_mutex` and does `SO_REUSEPORT` replace it?**
`accept_mutex` serializes which worker is allowed into the accept path, avoiding the thundering herd where every worker wakes for one new connection. `SO_REUSEPORT` (the `reuseport` listen flag) supersedes it by giving each worker its own kernel accept queue with in-kernel load balancing — no mutex, no herd, better core locality. Reuseport is generally preferred for high connection-rate, short-request workloads; watch for imbalance with long-lived connections.

**Q: Nginx is event-driven, so how does it serve a 2 GB file off disk without blocking the loop?**
Network sends are non-blocking, but the disk `read()` can block if the file isn't in page cache. `aio threads;` offloads those reads to a bounded thread pool so the event loop hands off the blocking read and keeps servicing other connections; `sendfile` further lets the kernel splice file→socket without copying through user space. On modern Linux, `io_uring` can do this async without a thread pool at all.

**Q: The master runs as root but workers don't — why, and what's the security benefit?**
The master needs root only to bind privileged ports (80/443) and read the TLS private key at startup; it never processes client traffic. Workers, which touch every hostile byte from the internet, run unprivileged (`nginx`/`www-data`). So a worker compromise via some parsing bug doesn't hand the attacker root — the privileged process has almost no attack surface exposed to clients.

## Resources

- [Inside NGINX: How We Designed for Performance & Scale](https://blog.nginx.org/blog/inside-nginx-how-we-designed-for-performance-scale) — the canonical NGINX blog post on the master/worker/event-loop architecture. Start here.
- [Thread Pools in NGINX Boost Performance 9x!](https://blog.nginx.org/blog/thread-pool-boost-performance-9x) — how `aio threads` rescues the event loop from blocking disk I/O, with benchmarks; the definitive read on the blocking-I/O problem.
- [The C10K Problem — Dan Kegel](http://www.kegel.com/c10k.html) — the foundational essay that framed the whole event-driven vs threaded debate; dated but still the best statement of *why* this architecture exists.
- [The Architecture of Open Source Applications: nginx (Andrew Alexeev)](https://aosabook.org/en/v2/nginx.html) — a chapter-length, code-level walk through Nginx internals by a core contributor.
- [Socket Sharding in NGINX with SO_REUSEPORT](https://blog.nginx.org/blog/socket-sharding-nginx-release-1-9-1) — the official explanation and benchmarks for `reuseport` vs `accept_mutex`.
- [Controlling NGINX Processes at Runtime](http://nginx.org/en/docs/control.html) — the primary reference for reload, graceful shutdown, and live binary upgrade signals.
- [epoll(7) — Linux man page](https://man7.org/linux/man-pages/man7/epoll.7.html) — the readiness API itself; read the "Level-triggered vs edge-triggered" section to understand how Nginx drives it.
