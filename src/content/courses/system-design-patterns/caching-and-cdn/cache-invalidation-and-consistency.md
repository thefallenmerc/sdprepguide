---
title: "Cache Invalidation & Consistency"
description: "The famously hard problem: TTLs, explicit invalidation, versioned keys, CDC-driven purge, and the races in between."
order: 3
status: stub
chapterType: pattern
difficulty: advanced
tags: [cache-invalidation, consistency, ttl, cdc, memcache-leases]
companies: [Meta, Cloudflare, Shopify, DoorDash]
---

## What & Why

- Why it's "one of the two hard things": a cache is a denormalized copy with no transactional link to the source
- The consistency spectrum for caches: bounded staleness (TTL) → best-effort invalidation → near-real-time (CDC/lease-based)
- Business framing: which data tolerates 60s staleness (product page) vs none (inventory at checkout)

## How It Works

- TTL design: base TTLs with jitter, soft-TTL/stale-while-revalidate serving patterns
- Explicit invalidation paths: delete-on-write ordering, the read-miss/write interleave race, and Meta's leases as the fix
- Event-driven invalidation: CDC (outbox/binlog) driving purge — decoupling invalidation from the write path

## Variations & Alternatives

- Versioned/immutable keys: never invalidate, change the key (content-hashed assets, per-entity version counters)
- Write-through as invalidation avoidance; short-TTL-only regimes for simplicity
- Purge fan-out at CDN scale: tag-based purge, Cloudflare/Fastly instant-purge architectures

## Where It Shows Up in Interviews

- The standard follow-up after any "add a cache" answer: "how do you keep it correct?"
- Multi-region caches: invalidating across regions with async replication underneath
- Debugging scenario: "users see old prices for hours — walk through the causes"

## Trade-offs & Failure Modes

- The delete-then-read race producing permanently stale entries — exact interleaving narrated
- Invalidation message loss (fire-and-forget purge) — reconciliation and max-TTL backstops
- Thundering re-fetch after mass invalidation (link to stampede chapter)

## Interview Follow-up Questions

- 6-8 pushes: order of DB-write and cache-delete, design invalidation for a product catalog, cross-region purge
- Each with a 1-3 sentence model answer

## Resources

- The Facebook memcache paper's lease section, Meta's cache-consistency (Polaris) post
- Fastly/Cloudflare purge architecture posts and stale-while-revalidate RFC 5861
