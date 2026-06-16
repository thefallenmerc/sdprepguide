---
title: "Reverse Proxy, Load Balancing & Caching Config"
description: "upstream blocks, balancing algorithms, health checks, proxy_cache, and the headers that make or break a proxy setup."
order: 2
status: stub
chapterType: concept
difficulty: intermediate
tags: [nginx, load-balancing, reverse-proxy, caching]
---

## What & Why

- Nearly every HLD has an "LB" box; this chapter is the config-level truth behind that box.
- proxy_cache turns Nginx into a mini-CDN layer — the cheapest latency win most systems never configure.

## How It Works

- Reverse proxy basics: `proxy_pass`, the header set that matters (Host, X-Forwarded-For/Proto), buffering slow clients, timeouts (connect/read/send) and their failure meanings.
- Balancing algorithms in `upstream`: round-robin, least_conn, ip_hash/consistent hash, weights; passive health checks (max_fails/fail_timeout) vs active checks (Plus/alternatives).
- Caching: proxy_cache_path zones, cache keys, TTL control via proxy_cache_valid and origin headers, stale-while-revalidate (`proxy_cache_use_stale updating`), request collapsing via proxy_cache_lock.
- TLS termination and HTTP/2/3 at the edge; L4 (stream) vs L7 (http) proxying.

## Variations & Alternatives

- Nginx vs HAProxy vs Envoy vs cloud ALBs — feature and observability trade-offs.
- CDN in front vs Nginx micro-cache for dynamic content.

## Where It Shows Up in Interviews

- "How does your load balancer decide where to send a request, and what happens when a backend dies?"
- Cache-invalidation and thundering-herd follow-ups answered with concrete directives.

## Trade-offs & Failure Modes

- ip_hash breaking behind another proxy layer; sticky sessions vs stateless design.
- Cache serving stale data after deploys; cache-key mistakes leaking per-user responses.
- Retry storms from aggressive proxy_next_upstream amplifying outages.

## Interview Follow-up Questions

- Which balancing algorithm for long-lived WebSocket connections, and why is round-robin wrong?
- How does proxy_cache_lock prevent a dogpile on cache miss?
- A backend times out — trace exactly what Nginx does with the request and the pool.

## Resources

- Curated links: Nginx admin-guide LB/caching chapters, proxy module reference, micro-caching posts, header-forwarding checklists.
