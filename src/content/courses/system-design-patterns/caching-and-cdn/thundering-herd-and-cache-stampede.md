---
title: "Thundering Herd & Cache Stampede"
description: "When one expired key takes down the database: locks, coalescing, probabilistic early expiry, and stale serving."
order: 4
status: stub
chapterType: pattern
difficulty: advanced
tags: [cache-stampede, thundering-herd, request-coalescing, hot-keys]
companies: [Meta, DoorDash, Cloudflare, Discord]
---

## What & Why

- The anatomy: a hot key expires, 10K concurrent misses all recompute against the origin — self-inflicted DDoS
- Variants of the same shape: cold-start herds (cache restart), mass expiry (deploy-time TTL alignment), and the OS-level thundering herd (accept queues)
- Why interviewers love it: it separates candidates who've operated caches from those who've drawn them

## How It Works

- Per-key mutex/single-flight: one loader recomputes, others wait or receive stale — implementation with Redis SET NX or in-process singleflight
- Request coalescing at each tier (app singleflight, CDN collapse forwarding) — deduplicating in flight
- Probabilistic early expiration (XFetch): recompute before expiry with probability scaled by recompute cost — the elegant math sketched

## Variations & Alternatives

- Stale-while-revalidate: serve the old value, refresh in background — trading staleness for stability
- External recomputation: a refresher pipeline owns hot keys; requests never recompute
- Jittered TTLs to de-synchronize mass expiry; cache warming before traffic shifts

## Where It Shows Up in Interviews

- The follow-up after caching anything hot: "the key for the homepage expires at peak — what happens?"
- Flash-sale and ticket-drop designs where herd protection is the design
- Incident-review framing: recognizing stampede signatures in a described outage

## Trade-offs & Failure Modes

- Lock-based protection adds a serialization point: lock-holder death, wait timeouts, queue buildup
- Stale serving requires product sign-off on staleness bounds
- Coalescing hides origin load until the cache tier itself fails — capacity planning must assume cold cache

## Interview Follow-up Questions

- 5-7 pushes: design herd protection for a celebrity profile, singleflight failure handling, cold-start a cache safely after a deploy
- Each with a 1-3 sentence model answer

## Resources

- The XFetch paper ("Optimal Probabilistic Cache Stampede Prevention"), Cloudflare's collapse-forwarding docs
- DoorDash and Discord engineering posts on hot-key/stampede incidents; Go singleflight docs
