---
title: "Nginx on macOS as a Local Load Balancer"
description: "Brew-install Nginx, balance three local app instances, then add health-check failover and response caching — and watch each behavior live."
order: 3
status: stub
chapterType: hands-on
difficulty: beginner
tags: [nginx, macos, load-balancing, lab]
---

## What & Why

- Watching requests fan out, fail over, and hit cache locally makes every "the LB handles it" interview claim concrete.
- The finished config is a reusable template for real projects and take-home assignments.

## How It Works

- Lab topology: three copies of a trivial HTTP app (ports 9001-9003, each reporting its identity) behind one Nginx upstream on 8080.
- What each exercise reveals: rotation order, passive failure ejection, cache HIT/MISS/STALE flow via response headers.

## Mac Setup (Apple Silicon / Homebrew)

- `brew install nginx` — config at `/opt/homebrew/etc/nginx/nginx.conf`, serves on 8080 unprivileged; `brew services start nginx` or foreground `nginx -g 'daemon off;'`.
- Three app instances via a one-file server (Python/Node/Go) started on three ports; `brew install oha` for load generation.
- `nginx -t` before every reload as habit.

## Step-by-Step Lab

- Define the upstream and proxy_pass; curl in a loop and observe round-robin rotation via the instance-id response header.
- Add weights and least_conn; slow one backend artificially and compare distribution under load with oha.
- Kill one backend: watch max_fails/fail_timeout eject it and requests transparently retry via proxy_next_upstream; bring it back and watch reinstatement.
- Enable proxy_cache with a 10s TTL and an X-Cache-Status header; demonstrate MISS → HIT → STALE-updating under load, then add proxy_cache_lock and re-test a cold-key dogpile.
- Reload config mid-load-test and verify zero dropped requests.

## Variations & Alternatives

- Same lab against Dockerized backends on a compose network; or swap Nginx for HAProxy/Caddy and compare config ergonomics.
- Add TLS with a local mkcert certificate.

## Where It Shows Up in Interviews

- You can answer "what does the LB do when a server dies?" with observed timeline detail, not hand-waving.

## Trade-offs & Failure Modes

- Passive health checks let some requests fail before ejection — seen firsthand in this lab.
- Cache TTL vs freshness on a "dynamic" endpoint; forgetting `nginx -t` and reloading a broken config.

## Interview Follow-up Questions

- How many requests failed between backend death and ejection, and what config shrinks that window?
- Why did the second concurrent cold-cache request wait instead of hitting the backend?

## Resources

- Curated links: Nginx beginner's guide, upstream module docs, brew nginx notes, oha/hey load-testing usage.
