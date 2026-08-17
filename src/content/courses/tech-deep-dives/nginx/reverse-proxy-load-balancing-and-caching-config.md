---
title: "Reverse Proxy, Load Balancing & Caching Config"
description: "The config-level truth behind the LB box: proxy_pass and forwarded headers, upstream balancing algorithms and health checks, proxy_cache with stale-while-revalidate and request collapsing, TLS termination, gzip, and limit_req rate limiting."
order: 2
status: complete
chapterType: concept
difficulty: intermediate
tags: [nginx, load-balancing, reverse-proxy, caching, rate-limiting, tls]
companies: [Cloudflare, Netflix, Stripe, Shopify, GitHub]
---

## What & Why

Almost every high-level design has an "LB" box and a "cache" box drawn between the client and the services. This chapter is the **config-level truth** behind those boxes when the implementation is Nginx. It's the difference between saying "the load balancer routes to a healthy backend" and being able to show the eight lines of `upstream` and `proxy_pass` that make it happen, name the failure mode of each directive, and explain what the box does the instant a backend dies.

Two claims motivate the whole chapter:

1. **A reverse proxy is a request-level control point.** Once traffic terminates at Nginx, you can balance it, retry it, cache it, rate-limit it, rewrite its headers, terminate its TLS, and observe it — all declaratively. It's the cheapest place in the stack to add resilience and latency wins.
2. **`proxy_cache` turns Nginx into a mini-CDN you already run.** A 1-second microcache on a hot dynamic endpoint can cut origin load by 10–100× — the cheapest latency and capacity win most systems never bother to configure. It's the same idea as a [CDN](/courses/system-design-patterns/caching-and-cdn/cdn-internals/), pulled back to your own edge.

This chapter is the concept-level companion to the [macOS lab](/courses/tech-deep-dives/nginx/nginx-on-macos-as-a-local-load-balancer/), where you'll watch every directive below actually behave. It also sits at [L7](/courses/system-design-patterns/load-balancing-and-traffic/l4-vs-l7-load-balancing/) — Nginx here terminates HTTP and routes per request, versus an L4 balancer that only forwards packets.

> **Interview tip:** Don't just name a balancing algorithm — pair it with the failure it prevents. "least_conn, because these are long-lived WebSocket connections and round-robin would balance *new* connections while real load drifts." Naming the directive *and* its failure mode in one breath is what separates "I've used Nginx" from "I understand Nginx."

## How It Works

### Reverse proxy basics: proxy_pass and the headers that matter

The minimal reverse proxy is one line:

```nginx
location / {
    proxy_pass http://backend;   # 'backend' is an upstream block, below
}
```

But the minimal version is subtly broken in production, because when Nginx opens a *new* connection to the backend, the backend loses all context about the original client. You must forward it explicitly:

```nginx
location / {
    proxy_pass http://backend;

    proxy_set_header Host              $host;               # else backend sees "backend", breaks vhosts
    proxy_set_header X-Real-IP         $remote_addr;        # original client IP
    proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;  # appends to the chain
    proxy_set_header X-Forwarded-Proto $scheme;             # was it https? backend can't tell otherwise

    proxy_connect_timeout 2s;   # give up connecting to a dead backend fast
    proxy_read_timeout    30s;  # max silence while waiting for a response byte
    proxy_send_timeout    30s;  # max silence while sending the request
}
```

| Header | Why it matters | Classic bug if omitted |
|---|---|---|
| `Host` | Backend virtual-host routing, absolute-URL generation | App generates links with the wrong hostname; multi-tenant routing breaks |
| `X-Forwarded-For` | Real client IP for logs, rate limits, geo | Every request looks like it came from the proxy; abuse detection blind |
| `X-Forwarded-Proto` | Backend knows the *external* scheme was HTTPS after TLS termination | App builds `http://` redirect loops behind an HTTPS proxy |
| `Connection: upgrade` + `Upgrade` | WebSocket handshake passes through | WebSockets silently fail to upgrade |

The three timeouts encode three distinct failures: `connect` (backend won't accept a TCP connection — dead or overloaded), `read` (backend accepted but is hung producing a response), `send` (backend won't drain the request body). Getting them *low* matters: a default 60s read timeout means a hung backend ties up a client-facing connection for a full minute before Nginx gives up.

> **Deep dive:** Nginx **buffers** slow clients by default. It reads the full request from a slow client into its own memory/disk before touching the backend, and buffers the backend's response before dribbling it out to a slow client. This decouples backend occupancy from client speed — a backend thread is busy for milliseconds, not for the seconds a mobile client takes to receive a response. Turning buffering *off* (`proxy_buffering off;`) is how you get true streaming/SSE, at the cost of pinning a backend connection to the client's pace.

### Balancing algorithms in the upstream block

The `upstream` block names a pool and picks the algorithm. This is the config behind [load-balancing algorithms & health checks](/courses/system-design-patterns/load-balancing-and-traffic/load-balancing-algorithms-and-health-checks/).

```nginx
upstream backend {
    # least_conn;              # pick the backend with fewest active connections
    # ip_hash;                 # sticky by client IP (consistent-ish routing)
    # hash $request_uri consistent;  # consistent hashing on a key

    server 10.0.0.1:8080 weight=3;      # gets 3× the traffic
    server 10.0.0.2:8080;
    server 10.0.0.3:8080 backup;        # only used when others are down
    server 10.0.0.4:8080 down;          # manually removed

    keepalive 32;   # pool of warm connections to backends — huge latency win
}
```

| Method | How it picks | Best for | Trap |
|---|---|---|---|
| **round-robin** (default) | Next server in rotation, weighted | Stateless HTTP, uniform request cost | Bad for long-lived connections — pins a WebSocket to one server for its whole life, so *connection* balance ≠ *load* balance |
| **least_conn** | Fewest active connections | Uneven/long request durations, WebSockets, streaming | Needs accurate connection counts; a slow-draining backend still looks "busy" |
| **ip_hash** | Hash of client IP → fixed server | Cheap stickiness without cookies | Breaks behind another proxy/CGNAT (all clients share one IP → one server); rebalances badly when the pool size changes |
| **hash … consistent** | Consistent hash of a chosen key | Cache-affinity, sharded backends | Only truly consistent with the `consistent` keyword; without it, adding a server reshuffles almost everything |

The `keepalive` directive is quietly one of the biggest wins: without it, Nginx opens a fresh TCP (and possibly TLS) connection to a backend *per request*, paying a handshake every time. With it, warm connections are reused — set it and add `proxy_http_version 1.1; proxy_set_header Connection "";` so keep-alive actually engages.

### Health checks: passive vs active

**Passive** health checks ship in open-source Nginx and cost nothing: Nginx watches real traffic and ejects a backend that fails.

```nginx
server 10.0.0.1:8080 max_fails=3 fail_timeout=10s;
```

"If 3 requests fail within a 10s window, mark this server down for 10s, then try again." A "fail" is a connection error, timeout, or (optionally) certain HTTP 5xx codes via `proxy_next_upstream`. The catch: passive checks are **reactive** — some real user requests must *fail* before the ejection triggers. There's an unavoidable window where clients hit a dying backend.

**Active** health checks (Nginx **Plus**, or open-source via OpenResty/`nginx_upstream_check_module`) poll a `/health` endpoint on an interval *independent of user traffic*, so a backend is ejected before any user hits it and re-added only after it passes N probes:

```nginx
# Nginx Plus syntax
location / {
    proxy_pass http://backend;
    health_check interval=5s fails=3 passes=2 uri=/health;
}
```

```mermaid
flowchart TD
    R[Request] --> LB{upstream backend}
    LB -->|round-robin / least_conn| S1[server 1<br/>healthy]
    LB --> S2[server 2<br/>max_fails reached<br/>ejected 10s]
    LB --> S3[server 3<br/>healthy]
    S2 -.->|passive: real requests failed first| X[fail_timeout window]
    HC[Active health check<br/>poll /health every 5s] -. proactive .-> S1
    HC -.-> S2
    HC -.-> S3
```

### Caching: proxy_cache, keys, TTL, stale-while-revalidate, request collapsing

Define a cache zone once (at `http` level), then switch it on per `location`:

```nginx
# in http {}
proxy_cache_path /var/cache/nginx levels=1:2 keys_zone=mycache:10m
                 max_size=1g inactive=60m use_temp_path=off;

# in a location {}
location / {
    proxy_pass http://backend;

    proxy_cache            mycache;
    proxy_cache_key        "$scheme$request_method$host$request_uri";  # what counts as "the same" request
    proxy_cache_valid      200 302   10s;    # cache OK responses for 10s
    proxy_cache_valid      404        1m;
    proxy_cache_lock       on;               # request collapsing: 1 backend fetch per key
    proxy_cache_use_stale  error timeout updating http_500 http_502 http_503;
    add_header X-Cache-Status $upstream_cache_status;   # MISS / HIT / EXPIRED / STALE / UPDATING
}
```

The critical directives:

- **`proxy_cache_key`** decides what two requests must share to be "the same." The #1 caching bug is a key that's too *broad* — omit `$request_uri`'s query string and `/products?id=1` and `/products?id=2` collide; include a `Set-Cookie`-driven value and you cache per-user. The mirror bug is too *narrow* — including a volatile header means nothing ever hits.
- **TTL** comes from origin `Cache-Control`/`Expires` headers by default; `proxy_cache_valid` overrides or supplies a TTL when the origin sends none. A short microcache (`1s`–`10s`) on dynamic content is the classic trick: even 1 second collapses a thundering herd into one origin fetch per second.
- **`proxy_cache_use_stale updating`** is Nginx's **stale-while-revalidate**: while one request refreshes an expired entry, everyone else is served the slightly-stale copy instead of piling onto the origin. Add `error timeout http_5xx` and a *dead origin* still serves stale content — resilience for free. This directly attacks the [thundering herd / cache stampede](/courses/system-design-patterns/caching-and-cdn/thundering-herd-and-cache-stampede/) problem.
- **`proxy_cache_lock on`** is **request collapsing**: on a cold-key miss, only the *first* request goes to the origin; concurrent requests for the same key wait for it to populate the cache rather than all stampeding the backend. This and `use_stale updating` are the two directives that make a microcache safe.

```mermaid
sequenceDiagram
    participant C1 as Client A
    participant C2 as Client B
    participant N as Nginx (cache_lock on)
    participant O as Origin
    C1->>N: GET /hot  (cold key → MISS)
    C2->>N: GET /hot  (same key, concurrent)
    N->>O: single fetch (C1)
    N-->>C2: wait (cache_lock)
    O-->>N: 200 + body, store
    N-->>C1: 200 (MISS→stored)
    N-->>C2: 200 (HIT, no 2nd origin call)
```

For the browser/HTTP-caching side of this — `Cache-Control`, `ETag`, `Vary`, revalidation — see [HTTP & browser caching](/courses/system-design-patterns/caching-and-cdn/http-and-browser-caching/); Nginx honors those same headers from the origin.

### TLS termination, HTTP/2/3, gzip

Nginx commonly **terminates TLS** at the edge: decrypt once, route plaintext (or re-encrypt) to backends inside the trusted network. This centralizes cert management and offloads crypto from app servers.

```nginx
server {
    listen 443 ssl;
    http2  on;                               # multiplex many requests per connection
    ssl_certificate     /etc/ssl/site.crt;
    ssl_certificate_key /etc/ssl/site.key;
    ssl_protocols TLSv1.2 TLSv1.3;

    gzip on;
    gzip_types text/plain application/json application/javascript text/css;
    gzip_min_length 1024;                    # don't bother compressing tiny bodies
}
```

`gzip` trades CPU for bandwidth — great for text/JSON, pointless (even harmful) on already-compressed images/video, hence `gzip_types`. HTTP/2 multiplexes many requests over one connection (kill head-of-line blocking at the HTTP layer); HTTP/3 (QUIC, `listen 443 quic;`) moves transport to UDP to kill TCP head-of-line blocking too.

### Rate limiting: limit_req

`limit_req` implements a **leaky-bucket** limiter to protect backends from bursts and abuse:

```nginx
# in http {} — 10 requests/sec per client IP, keyed in a 10 MB shared zone
limit_req_zone $binary_remote_addr zone=perip:10m rate=10r/s;

location /api/ {
    limit_req zone=perip burst=20 nodelay;   # allow bursts of 20, don't queue them
    proxy_pass http://backend;
}
```

`rate=10r/s` is the steady drain; `burst=20` is the bucket depth (absorb short spikes); `nodelay` serves burst requests immediately rather than smoothing them out, rejecting only what overflows with a `503`. This is the leaky-bucket algorithm from [rate-limiting algorithms](/courses/system-design-patterns/load-balancing-and-traffic/rate-limiting-algorithms/) in eight lines of config. Sibling directives: `limit_conn` (cap concurrent connections per key) and `limit_req_status 429` (return the more honest 429 instead of 503).

## Variations & Alternatives

| Tool | Sweet spot | Trade-off vs Nginx |
|---|---|---|
| **HAProxy** | Pure L4/L7 load balancing, richest health-check + balancing options, best stats page | Not a web/static/cache server; config is its own DSL |
| **Envoy** | Service mesh data plane, dynamic (xDS) config, gRPC-native, deep observability | Heavier, more moving parts; overkill for a static edge proxy |
| **Caddy** | Automatic HTTPS (ACME built in), simplest config | Smaller ecosystem; less tuning surface for extreme scale |
| **Cloud ALB/NLB** | Managed, autoscaling, integrated with cloud IAM/WAF | Less control, per-request cost, vendor lock-in, weaker caching |
| **Nginx + microcache** | Cheap dynamic caching you already run | Manual invalidation; not a global edge network |
| **CDN (Cloudflare/Fastly)** | Global POPs, DDoS scrubbing, edge compute | Cost, cache-invalidation coordination, less origin control |

A common senior answer is "both": a CDN for global static + DDoS, Nginx at the origin for dynamic microcaching, request collapsing, and app-aware routing that the CDN can't do. See [API gateway & reverse proxy](/courses/system-design-patterns/load-balancing-and-traffic/api-gateway-and-reverse-proxy/) for where this proxy grows into a full gateway (auth, quotas, request transformation).

## Where It Shows Up in Interviews

- **"How does your load balancer decide where to send a request, and what happens when a backend dies?"** Name the algorithm and *why* (least_conn for long requests, round-robin for uniform stateless ones), then trace `max_fails`/`fail_timeout` ejection and `proxy_next_upstream` retry — including the honest admission that passive checks let a few requests fail first.
- **"How would you cut origin load / handle a traffic spike on a dynamic endpoint?"** Microcache with `proxy_cache_valid 1s`, `proxy_cache_lock` for request collapsing, `proxy_cache_use_stale updating` for stale-while-revalidate. Quantify: a 1s cache turns 10,000 rps into ~1 origin fetch/sec per key.
- **"Where do you terminate TLS and why?"** At the edge proxy: central cert management, crypto offload, and the ability to inspect/route/cache plaintext internally — with `X-Forwarded-Proto` so the backend still knows the external scheme.
- **"Protect a backend from a bad client."** `limit_req` leaky bucket per `$binary_remote_addr`, `limit_conn` for concurrency, return `429`.

## Trade-offs & Failure Modes

| Failure mode | Cause | Consequence | Fix |
|---|---|---|---|
| **Per-user response leak** | `proxy_cache_key` too broad (missing auth/cookie discriminator) | User A served User B's cached private page | Don't cache authenticated responses, or key on the user; respect `Set-Cookie`/`Cache-Control: private` |
| **Stale after deploy** | Cache TTL outlives a deploy; no invalidation | Users see old content/JS after release | Version asset URLs (cache-bust), `proxy_cache_purge`, or short TTL on volatile paths |
| **ip_hash imbalance** | Clients behind a shared proxy/CGNAT | All share one IP → one backend, hotspot | Use cookie stickiness or stateless design; least_conn |
| **Retry storm** | Aggressive `proxy_next_upstream` retrying on 5xx/timeout | One overloaded backend's failures fan out as retries to the rest → cascading outage | Limit `proxy_next_upstream_tries`/`_timeout`; don't retry non-idempotent requests; add [backpressure/load shedding](/courses/system-design-patterns/load-balancing-and-traffic/backpressure-and-load-shedding/) |
| **Slow-client backend hold** | `proxy_buffering off` or huge `proxy_read_timeout` | Backend connections pinned to slow clients, pool exhaustion | Keep buffering on; tune timeouts down |
| **gzip on binary** | `gzip_types` too broad | CPU burned recompressing images/video, sometimes larger | Restrict to text/JSON; `gzip_min_length` |

> **Pitfall:** `proxy_next_upstream` defaults to retrying on `error timeout`, and it's tempting to add `http_500 http_502 http_503`. But when a backend is failing *because it's overloaded*, retrying its failures onto the remaining healthy backends multiplies load exactly when the system can least afford it — the classic retry storm that turns a partial outage into a total one. Cap retries, prefer idempotent-only retries, and pair with load shedding.

## Interview Follow-up Questions

**Q: Which balancing algorithm for long-lived WebSocket connections, and why is round-robin wrong?**
Use `least_conn`. Round-robin balances *new connections* evenly, but a WebSocket lives for minutes or hours — so a server that happened to receive many long-lived connections early stays overloaded while round-robin keeps handing new (short) requests elsewhere. `least_conn` routes to whoever currently holds the fewest active connections, which tracks real load when durations are wildly uneven.

**Q: How does `proxy_cache_lock` prevent a dogpile on a cache miss?**
On a cold key, without the lock every concurrent request sees a MISS and stampedes the origin simultaneously. `proxy_cache_lock on` lets only the first request go to the origin; the rest wait (up to `proxy_cache_lock_timeout`) for it to populate the cache, then are served the fresh entry. One origin fetch instead of N — request collapsing.

**Q: A backend times out — trace exactly what Nginx does with the request and the pool.**
The request exceeds `proxy_read_timeout`, so Nginx closes that upstream connection and counts a failure against the backend's `max_fails` budget. If `proxy_next_upstream` includes `timeout` (it does by default) and the request is safe to retry, Nginx picks the next server in the upstream and re-sends, up to `proxy_next_upstream_tries`. If `max_fails` is reached within `fail_timeout`, the backend is ejected for `fail_timeout` seconds before being probed again.

**Q: You deployed new frontend assets but users still see the old ones. Why, and how do you prevent it?**
Nginx (or the browser/CDN) is serving cached copies whose TTL hasn't expired. Prevent it by *content-hashing asset filenames* (`app.9f3a2.js`) so a new deploy produces new URLs that can't hit old cache entries — the industry-standard cache-busting approach. For HTML/API paths, use short TTLs and `proxy_cache_purge` on deploy. Long `Cache-Control: immutable` is then safe *because* the URL changes.

**Q: Where does `X-Forwarded-Proto` matter, and what breaks without it?**
When Nginx terminates TLS and proxies plaintext HTTP to the backend, the backend sees an `http://` request and can't tell the client actually used HTTPS. Without `X-Forwarded-Proto: https`, the app may build `http://` redirects or set insecure cookies — and if it "upgrades" the user to HTTPS you get an infinite redirect loop. The header tells the backend the *external* scheme so it behaves correctly behind the terminator.

**Q: Contrast passive and active health checks — when does passive bite you?**
Passive checks (`max_fails`/`fail_timeout`, free in open-source Nginx) only learn a backend is bad *after real user requests fail* against it, so there's always a window where clients hit a dying server before ejection. Active checks (Nginx Plus / OpenResty modules) poll a `/health` endpoint on a timer independent of user traffic, ejecting a backend before any user is affected and re-adding it only after it passes probes. Passive bites you during the ejection window and when traffic is too low to trip `max_fails` promptly.

**Q: Design a rate limit that allows short bursts but caps sustained abuse.**
`limit_req_zone $binary_remote_addr zone=z:10m rate=10r/s;` sets the steady drain to 10/s per IP; `limit_req zone=z burst=20 nodelay;` gives a 20-request bucket that absorbs a spike immediately (`nodelay`) and rejects only overflow with a `429`. Steady state is capped at 10/s, but a legitimate burst up to 20 sails through — the leaky-bucket shape.

## Resources

- [NGINX Reverse Proxy — Admin Guide](http://nginx.org/en/docs/http/ngx_http_proxy_module.html) — the authoritative `proxy_*` directive reference; keep it open while tuning timeouts, buffering, and `proxy_next_upstream`.
- [NGINX HTTP Load Balancing Guide](https://docs.nginx.com/nginx/admin-guide/load-balancer/http-load-balancer/) — official walkthrough of `upstream`, balancing methods, weights, and health checks with runnable snippets.
- [A Guide to Caching with NGINX and NGINX Plus](https://blog.nginx.org/blog/nginx-caching-guide) — the definitive `proxy_cache` explainer, including microcaching, `cache_lock`, and `use_stale`.
- [Benefits of Microcaching with NGINX](https://blog.nginx.org/blog/benefits-of-microcaching-nginx) — makes the quantitative case for 1-second caches on dynamic content; the interview-ready numbers.
- [Rate Limiting with NGINX](https://blog.nginx.org/blog/rate-limiting-nginx) — the clearest explanation of `limit_req`, `burst`, and `nodelay` as a leaky bucket, with diagrams.
- [ngx_http_upstream_module reference](http://nginx.org/en/docs/http/ngx_http_upstream_module.html) — precise semantics of `max_fails`, `fail_timeout`, `backup`, `keepalive`, and the balancing directives.
- [NGINX SSL Termination Guide](https://docs.nginx.com/nginx/admin-guide/security-controls/terminating-ssl-http/) — TLS termination config, protocol/cipher selection, and OCSP stapling done right.
