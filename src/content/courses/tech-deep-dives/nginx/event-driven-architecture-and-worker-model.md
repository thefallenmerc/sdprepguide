---
title: "Event-Driven Architecture & Worker Model"
description: "Master process, worker-per-core event loops, and why Nginx handles 10K connections where threaded servers choke."
order: 1
status: stub
chapterType: concept
difficulty: intermediate
tags: [nginx, event-loop, c10k, architecture]
---

## What & Why

- Nginx is the textbook answer to the C10K problem — its architecture is a reusable interview story about event-driven vs thread-per-connection design.
- The same model (few processes, epoll/kqueue loops, non-blocking I/O) recurs in Redis, Node.js, and Envoy — learn it once, cite it everywhere.

## How It Works

- Process model: master (config parse, binding, worker lifecycle) + worker per core, each running an independent event loop; no threads shared across connections.
- Connection handling: non-blocking sockets multiplexed via epoll/kqueue, state machines per connection instead of stacks per thread; memory cost per idle connection compared to threaded servers.
- Config reload without dropping connections: new workers spawned, old ones drain — the graceful-reload mechanism (`nginx -s reload`).
- Where blocking still lurks: disk I/O, and how thread pools/aio patch it.

## Variations & Alternatives

- Apache's event MPM catching up; Envoy's threading model; HAProxy comparison at L4/L7.
- OpenResty embedding Lua in the event loop.

## Where It Shows Up in Interviews

- "Why is Nginx in front of your app servers?" — the honest per-connection-cost answer plus slow-client buffering.
- The C10K/event-loop discussion as a systems-design warm-up.

## Trade-offs & Failure Modes

- CPU-bound work in the event loop stalls thousands of connections at once; keep workers I/O-bound.
- worker_connections/file-descriptor limits; accept-mutex/`SO_REUSEPORT` thundering-herd tuning.

## Interview Follow-up Questions

- Why does one Nginx worker handle thousands of connections but one blocked syscall hurt them all?
- Walk through what `nginx -s reload` does and why in-flight requests survive.
- When would thread-per-connection actually be the better design?

## Resources

- Curated links: "Inside NGINX" architecture post, C10K paper, aosabook Nginx chapter, epoll explainers.
