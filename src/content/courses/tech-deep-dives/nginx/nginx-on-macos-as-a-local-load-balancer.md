---
title: "Nginx on macOS as a Local Load Balancer"
description: "Brew-install Nginx, run three tiny backends, balance them with health-check failover and a 10-second microcache, then watch round-robin rotation, passive ejection, and cache HIT/MISS/STALE live via curl — before tearing it all down."
order: 3
status: complete
chapterType: hands-on
difficulty: beginner
tags: [nginx, macos, load-balancing, caching, lab, hands-on]
companies: [Cloudflare, Netflix, Stripe, Shopify, DoorDash]
---

## What & Why

You can read every directive in the [reverse proxy & caching config chapter](/courses/tech-deep-dives/nginx/reverse-proxy-load-balancing-and-caching-config/) and still hand-wave in an interview. This lab fixes that. In about 20 minutes on an Apple Silicon Mac you'll stand up a real load balancer in front of three real backends and *watch*, with your own `curl`, the three behaviors interviewers probe:

1. **Round-robin rotation** — requests visibly cycle across backends.
2. **Passive health-check failover** — kill a backend, count exactly how many requests fail before Nginx ejects it, then watch it rejoin.
3. **Microcaching** — an `X-Cache-Status` header flips `MISS → HIT → EXPIRED`, and `proxy_cache_lock` collapses a cold-key dogpile into a single origin fetch.

After this, "what does the LB do when a server dies?" is a *timeline you observed*, not a guess. The finished config is also a reusable template for take-home assignments and local dev.

> **Interview tip:** The strongest version of this story includes a number: "I measured it — with `max_fails=3 fail_timeout=10s`, three requests failed in the window before ejection, then traffic transparently rerouted." Concrete beats confident.

## How It Works

The topology: three identical trivial HTTP servers on ports **9001–9003**, each returning its own identity, all behind one Nginx `upstream` listening on **8080**.

```mermaid
flowchart LR
    Curl["curl (you)"] -->|":8080"| NGINX[Nginx<br/>upstream + proxy_cache]
    NGINX -->|round-robin| B1["backend :9001<br/>id=9001"]
    NGINX -->|round-robin| B2["backend :9002<br/>id=9002"]
    NGINX -->|round-robin| B3["backend :9003<br/>id=9003"]
    NGINX -.->|X-Cache-Status| Cache[("proxy_cache<br/>10s TTL")]
```

Each exercise isolates one behavior: the backend-identity header reveals *rotation*; killing a process reveals *ejection and retry*; the cache-status header reveals *HIT/MISS/EXPIRED* flow. Everything runs unprivileged on high ports, so no `sudo` and nothing collides with system services.

## Mac Setup (Apple Silicon / Homebrew)

Homebrew on Apple Silicon installs under `/opt/homebrew` (Intel Macs use `/usr/local` — adjust paths if you're on Intel).

```bash
# 1. Install Nginx
brew install nginx

# 2. Confirm the install and the config path
nginx -v
#  → nginx version: nginx/1.27.x
brew --prefix nginx
#  → /opt/homebrew/opt/nginx

# 3. Note the key paths (Apple Silicon)
#    Main config:  /opt/homebrew/etc/nginx/nginx.conf
#    Default port: 8080 (unprivileged — no sudo needed)
#    Logs:         /opt/homebrew/var/log/nginx/
```

The Homebrew build defaults to serving on **8080**, which is exactly the port this lab uses — convenient and privilege-free. You only need Python 3 for the backends (macOS ships it; `python3 --version` to confirm), so there's nothing else to install. Optionally grab a load generator for the concurrency exercises:

```bash
brew install oha          # modern HTTP load tester; 'hey' or 'wrk' also work
```

We'll keep this lab **self-contained** in a working directory rather than editing the global `nginx.conf`, so cleanup is trivial and your system Nginx config stays pristine.

```bash
mkdir -p ~/nginx-lab && cd ~/nginx-lab
```

> **Pitfall:** If `brew services start nginx` is already running a system Nginx on 8080, this lab's foreground Nginx will fail to bind. Run `brew services stop nginx` first, or check with `lsof -nP -iTCP:8080 -sTCP:LISTEN`.

## Step-by-Step Lab

### Step 1 — Start three identifiable backends

We need three servers that each announce *which one they are*. This one-liner spins up a Python server whose every response includes an `X-Backend` header and body with its port:

```bash
cd ~/nginx-lab
cat > backend.py <<'PY'
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer

PORT = int(sys.argv[1])

class H(BaseHTTPRequestHandler):
    def do_GET(self):
        body = f"Hello from backend {PORT}\n".encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/plain")
        self.send_header("X-Backend", str(PORT))   # identity header
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
    def log_message(self, *a):          # keep the terminal quiet
        pass

HTTPServer(("127.0.0.1", PORT), H).serve_forever()
PY

# Launch all three in the background
for p in 9001 9002 9003; do python3 backend.py $p & done
```

Verify each one directly:

```bash
for p in 9001 9002 9003; do curl -s localhost:$p; done
```
```text
Hello from backend 9001
Hello from backend 9002
Hello from backend 9003
```

### Step 2 — Write the Nginx config

Create a self-contained config in the lab directory. It defines the upstream, the cache zone, and a proxy `location` that exposes both the backend identity and the cache status as response headers.

```bash
cat > ~/nginx-lab/nginx.conf <<'CONF'
worker_processes 1;
error_log /opt/homebrew/var/log/nginx/lab-error.log warn;
pid       /opt/homebrew/var/run/nginx-lab.pid;

events { worker_connections 256; }

http {
    access_log off;

    # --- microcache zone: 10 MB of keys, 100 MB on disk ---
    proxy_cache_path /opt/homebrew/var/run/nginx-lab-cache
                     levels=1:2 keys_zone=lab:10m max_size=100m
                     inactive=60m use_temp_path=off;

    upstream app {
        # round-robin is the default; passive health checks below
        server 127.0.0.1:9001 max_fails=3 fail_timeout=10s;
        server 127.0.0.1:9002 max_fails=3 fail_timeout=10s;
        server 127.0.0.1:9003 max_fails=3 fail_timeout=10s;
    }

    server {
        listen 8080;

        location / {
            proxy_pass http://app;
            proxy_set_header Host $host;
            proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;

            # fast failover so we can see ejection quickly
            proxy_connect_timeout 1s;
            proxy_next_upstream error timeout http_502 http_503;

            # --- caching ---
            proxy_cache        lab;
            proxy_cache_key    "$request_method$host$request_uri";
            proxy_cache_valid  200 10s;          # 10-second microcache
            proxy_cache_lock   on;               # request collapsing

            # surface what happened, for observation
            add_header X-Cache-Status $upstream_cache_status;
            add_header X-Upstream     $upstream_addr;
        }
    }
}
CONF
```

### Step 3 — Validate, then start Nginx

**Always `nginx -t` before running or reloading** — it parses the config and catches typos without touching the running server.

```bash
nginx -t -c ~/nginx-lab/nginx.conf
```
```text
nginx: the configuration file /Users/you/nginx-lab/nginx.conf syntax is ok
nginx: configuration file /Users/you/nginx-lab/nginx.conf test is successful
```

Start it in the foreground in this terminal (Ctrl-C stops it cleanly; open a second terminal for the `curl` commands):

```bash
nginx -c ~/nginx-lab/nginx.conf -g 'daemon off;'
```

### Step 4 — Observe round-robin rotation

In a second terminal, send several requests with a **cache-busting** query string (so caching doesn't hide the rotation yet) and print just the identity header:

```bash
for i in $(seq 1 6); do
  curl -s -D - "http://localhost:8080/?nocache=$i" -o /dev/null | grep -i X-Upstream
done
```
```text
X-Upstream: 127.0.0.1:9001
X-Upstream: 127.0.0.1:9002
X-Upstream: 127.0.0.1:9003
X-Upstream: 127.0.0.1:9001
X-Upstream: 127.0.0.1:9002
X-Upstream: 127.0.0.1:9003
```

There's round-robin: 9001 → 9002 → 9003, repeating. Each unique URL is a cache MISS, so every request reaches a backend.

### Step 5 — Kill a backend and count the failover window

Now stop backend 9002 and hammer the LB, watching what happens to requests that would have gone there:

```bash
# find and kill the 9002 process
kill $(lsof -ti tcp:9002)

# fire 9 cache-busting requests and show status + which backend
for i in $(seq 1 9); do
  curl -s -o /dev/null -w "req $i → HTTP %{http_code}\n" "http://localhost:8080/?x=$i"
done
```
```text
req 1 → HTTP 200
req 2 → HTTP 200
req 3 → HTTP 200
...
```

Because `proxy_next_upstream` includes `error timeout`, most requests that hit the dead 9002 are **transparently retried** on the next backend and still return 200 — the client never sees the failure. Meanwhile Nginx is counting failures against 9002's `max_fails=3` budget. After 3 failures within `fail_timeout=10s`, **9002 is ejected** and rotation continues over just 9001 and 9003:

```bash
for i in $(seq 1 6); do
  curl -s -D - "http://localhost:8080/?y=$i" -o /dev/null | grep -i X-Upstream
done
```
```text
X-Upstream: 127.0.0.1:9001
X-Upstream: 127.0.0.1:9003
X-Upstream: 127.0.0.1:9001
X-Upstream: 127.0.0.1:9003
...
```

Bring 9002 back and, after `fail_timeout` elapses, Nginx probes it again and it rejoins the rotation:

```bash
python3 ~/nginx-lab/backend.py 9002 &
sleep 11                       # wait out fail_timeout
for i in $(seq 1 6); do
  curl -s -D - "http://localhost:8080/?z=$i" -o /dev/null | grep -i X-Upstream
done   # 9002 reappears in the cycle
```

> **Deep dive:** This is *passive* health checking, and you just saw its cost: requests had to actually fail against 9002 before ejection. Active health checks (Nginx Plus) would have polled `/health` and pulled 9002 *before* any user request hit it. Shrink the passive window with lower `proxy_connect_timeout` and `max_fails=1`, at the risk of ejecting on a transient blip. See [load-balancing algorithms & health checks](/courses/system-design-patterns/load-balancing-and-traffic/load-balancing-algorithms-and-health-checks/).

### Step 6 — Watch the cache: MISS → HIT → EXPIRED

Now hit the **same** URL (no cache-buster) repeatedly and watch `X-Cache-Status`:

```bash
for i in 1 2 3; do
  curl -s -D - "http://localhost:8080/product" -o /dev/null | grep -i X-Cache-Status
  sleep 1
done
sleep 10   # let the 10s TTL expire
curl -s -D - "http://localhost:8080/product" -o /dev/null | grep -i X-Cache-Status
```
```text
X-Cache-Status: MISS       # first request → fetched from a backend, stored
X-Cache-Status: HIT        # served from cache, no backend hit
X-Cache-Status: HIT        # still fresh
X-Cache-Status: EXPIRED    # >10s later: TTL lapsed, refetched and re-stored
```

The first request is a `MISS` (populates the cache), the next requests within 10s are `HIT`s served entirely from Nginx without touching a backend, and after the TTL you get `EXPIRED` (a refetch). That's a microcache: for 10 seconds, an unlimited number of requests to `/product` cost the backend exactly **one** fetch.

### Step 7 — Prove request collapsing with a concurrent dogpile

`proxy_cache_lock on` should ensure that when many requests hit a *cold* key simultaneously, only one reaches a backend. First clear the cache so the key is cold, then fire 50 concurrent requests at a fresh URL:

```bash
rm -rf /opt/homebrew/var/run/nginx-lab-cache/*     # cold cache

# 50 concurrent requests to the same cold key
oha -n 50 -c 50 "http://localhost:8080/collapse" >/dev/null

# how many actually reached a backend? check one backend's response count
# (simpler: watch that only ONE MISS occurred by tailing status)
for i in $(seq 1 5); do
  curl -s -D - "http://localhost:8080/collapse" -o /dev/null | grep -i X-Cache-Status
done
```
```text
X-Cache-Status: HIT
X-Cache-Status: HIT
X-Cache-Status: HIT
X-Cache-Status: HIT
X-Cache-Status: HIT
```

With `proxy_cache_lock on`, the 50-way burst produced a single backend fetch (one MISS) and 49 requests waited for that fetch to populate the cache — every follow-up is a HIT. Comment out `proxy_cache_lock on;`, `nginx -t`, reload, and repeat: now the burst produces many simultaneous MISSes stampeding the backends. That contrast *is* the [cache stampede](/courses/system-design-patterns/caching-and-cdn/thundering-herd-and-cache-stampede/) problem and its fix.

### Step 8 — Reload config with zero dropped requests

Start a sustained load in one terminal, edit the config (e.g., add `least_conn;` to the `upstream`), validate, and reload — the graceful-reload machinery keeps every in-flight request alive:

```bash
# terminal A: sustained load
oha -z 15s -c 20 "http://localhost:8080/?live=1" &

# terminal B: edit upstream to least_conn, then:
nginx -t -c ~/nginx-lab/nginx.conf                  # validate FIRST
nginx -s reload -c ~/nginx-lab/nginx.conf           # graceful reload
```

When `oha` finishes, its summary shows **0 errors / 0 dropped** across the reload: old workers finished their in-flight requests while new workers (with the new balancing method) took over new connections. This is the graceful reload from the [worker-model chapter](/courses/tech-deep-dives/nginx/event-driven-architecture-and-worker-model/) — observed, not asserted.

> **Pitfall:** Reloading a *broken* config is safe (Nginx rejects it and keeps the old one running), but skipping `nginx -t` means you only discover the typo when `nginx -s reload` logs an error and nothing changes. Make `nginx -t` reflex before every reload.

### Step 9 — Teardown

Leave nothing running:

```bash
# stop Nginx (Ctrl-C in its foreground terminal, or:)
nginx -s stop -c ~/nginx-lab/nginx.conf

# kill the three backends
for p in 9001 9002 9003; do kill $(lsof -ti tcp:$p) 2>/dev/null; done

# remove lab files and cache
rm -rf ~/nginx-lab /opt/homebrew/var/run/nginx-lab-cache

# (optional) if you ever ran the brew service, stop it too
brew services stop nginx 2>/dev/null

# confirm nothing is left on the lab ports
lsof -nP -iTCP:8080 -iTCP:9001 -iTCP:9002 -iTCP:9003 -sTCP:LISTEN || echo "all clear"
```

## Variations & Alternatives

- **Dockerized backends.** Replace the Python processes with three containers on a Compose network (`image: hashicorp/http-echo` or `traefik/whoami`) and point the upstream at the container names. Closer to production, and the `whoami` image already returns its identity.
- **Node/Go backends.** Swap `backend.py` for a 10-line Express or Go `net/http` server if you'd rather show a specific stack; the Nginx side is unchanged.
- **Swap the proxy.** Rebuild the same lab with **HAProxy** or **Caddy** and compare config ergonomics — Caddy gives you automatic HTTPS in two lines; HAProxy gives you a far richer stats page and active health checks out of the box.
- **Add TLS locally.** `brew install mkcert && mkcert -install && mkcert localhost`, then add `listen 8443 ssl;` with the generated cert to practice TLS termination without a public CA.
- **Try `least_conn` under skew.** Add an artificial `time.sleep()` to one backend and compare request distribution under `oha` load between round-robin and `least_conn` — least_conn visibly steers traffic away from the slow one.

## Where It Shows Up in Interviews

- **"What does the load balancer do when a server dies?"** You now answer with an observed timeline: requests transparently retry via `proxy_next_upstream`, N failures trip `max_fails`, the backend is ejected for `fail_timeout`, and it rejoins after a successful probe — plus the honest caveat that a few requests failed in the passive window.
- **"How would you absorb a traffic spike on a hot endpoint?"** A microcache with request collapsing — and you've *seen* 50 concurrent requests collapse to one backend fetch.
- **"How do you deploy config changes without downtime?"** Graceful reload with zero dropped requests, which you measured with a live load test.

## Trade-offs & Failure Modes

| What you observed | The real-world lesson |
|---|---|
| A few requests hit dead 9002 before ejection | Passive health checks are reactive; there's always a failure window. Active checks or lower `max_fails` shrink it (with false-positive risk). |
| `/product` served stale-ish for up to 10s | Microcache TTL trades freshness for origin protection — fine for "mostly static" data, dangerous for per-user or fast-changing content. |
| Removing `proxy_cache_lock` caused a MISS stampede | Without request collapsing, a cold hot-key dogpiles the origin — the cache stampede. |
| Forgetting `nginx -t` before reload | A bad config is rejected and silently keeps the old one; you think you deployed and didn't. |
| Caching without a user discriminator in the key | If backends returned per-user data, this exact config would serve one user's response to another — never cache authenticated responses this way. |

## Interview Follow-up Questions

**Q: In your lab, how many requests failed between backend death and ejection, and what config shrinks that window?**
With `max_fails=3`, up to three requests had to fail against the dead backend within `fail_timeout` before it was ejected — though `proxy_next_upstream` retried most of them onto healthy backends so the *client* still saw 200s. To shrink the window: lower `max_fails` (even to 1), lower `proxy_connect_timeout` so a dead backend is detected in ~1s not 60s, or move to active health checks that eject *before* any user request lands.

**Q: Why did the second concurrent cold-cache request wait instead of hitting a backend?**
`proxy_cache_lock on` serializes cold-key population: the first request acquires the lock and fetches from the origin; concurrent requests for the same key block (up to `proxy_cache_lock_timeout`) waiting for it to fill the cache, then get served the freshly-cached response. That's why 50 concurrent requests produced one MISS and 49 HITs instead of 50 backend fetches.

**Q: You ran the whole lab on unprivileged port 8080 with no sudo — how does that differ from production on 80/443?**
Binding ports below 1024 needs root, so in production the Nginx *master* starts as root purely to bind 80/443 and read the TLS key, then forks unprivileged workers. Locally on 8080 nothing is privileged, so no `sudo` is needed — but the architecture is identical; only the bind step changes.

**Q: The reload swapped round-robin for `least_conn` mid-load with zero errors. What actually happened to the in-flight requests?**
`nginx -s reload` started new workers with the new config to handle all new connections, then told the old workers to stop accepting and finish their in-flight requests before exiting. No listening socket closed and no active request was cut — old and new workers briefly coexisted, so the load test saw a seamless switch.

**Q: Your cache key is `$request_method$host$request_uri`. What breaks if a backend starts returning per-user content?**
Nothing in the key distinguishes users, so the first user's response for a given URL would be cached and served to *every* subsequent user of that URL — a data leak. You'd either stop caching authenticated responses (`proxy_cache_bypass`/`no_cache` on a session cookie) or add a user identifier to the key. Microcaching is safe only for responses that are the same for all users.

**Q: How would you turn this passive-health-check setup into an active one without Nginx Plus?**
Use an OpenResty build or the `nginx_upstream_check_module` patch, which adds `check interval=... rise=... fall=...` to actively poll a `/health` endpoint on each backend independent of user traffic. Alternatively, put the health logic in a sidecar/service-discovery layer (Consul) that rewrites the upstream list and reloads Nginx when a backend goes unhealthy.

**Q: If you wanted to see round-robin *and* caching at once, why did Step 4 add `?nocache=$i`?**
Because a cacheable response would be served from Nginx's cache on repeat requests, so you'd see the *same* backend (or none) instead of rotation. Unique query strings make each request a distinct cache key → a guaranteed MISS → an actual backend hit, which is what exposes the round-robin cycle. It's the same reason cache-busting query params work in browsers.

## Resources

- [NGINX Beginner's Guide](http://nginx.org/en/docs/beginners_guide.html) — the official first-run walkthrough: config structure, `nginx -t`, `-s reload/stop`, and a basic proxy. Read it alongside this lab.
- [ngx_http_upstream_module](http://nginx.org/en/docs/http/ngx_http_upstream_module.html) — exact semantics of `max_fails`, `fail_timeout`, `backup`, and the balancing directives you toggled in Step 8.
- [A Guide to Caching with NGINX](https://blog.nginx.org/blog/nginx-caching-guide) — the reference behind Steps 6–7: `proxy_cache_valid`, `proxy_cache_lock`, and `$upstream_cache_status` values.
- [Homebrew nginx formula](https://formulae.brew.sh/formula/nginx) — the Apple Silicon install details, default 8080 port, and `brew services` notes used in setup.
- [oha — HTTP load generator](https://github.com/hatoo/oha) — the tool for the concurrency and reload steps; its live TUI makes the dogpile and zero-drop reload easy to see.
- [python.org — http.server](https://docs.python.org/3/library/http.server.html) — the standard-library module behind the three-line backend; handy for any quick local mock.
