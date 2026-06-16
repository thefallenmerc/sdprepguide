---
title: "Caching Strategies: Aside, Through, Behind, Ahead"
description: "The four canonical cache topologies, their consistency behavior, and how to pick per workload."
order: 1
status: stub
chapterType: pattern
difficulty: intermediate
tags: [cache-aside, write-through, write-behind, read-through, redis]
companies: [Meta, Netflix, Redis, Flipkart]
---

## What & Why

- Where caches sit (client, CDN, gateway, app-tier, database buffer) and what each layer can and cannot absorb
- The four write/read strategies as one 2x2 mental model: who populates (app vs cache) × when writes hit the store (sync vs async)
- The numbers that justify caching: memory vs disk latency, cost per QPS offloaded

## How It Works

- Cache-aside (lazy loading): read-miss → load → set, with the subtle write-path bug (delete vs update, ordering races)
- Read-through / write-through: the cache as the access path — consistency simplified, latency added to writes
- Write-behind (write-back): batching writes for throughput — the durability window laid bare; refresh-ahead for predictable hot keys

## Variations & Alternatives

- Meta's memcache architecture (leases, regional pools) as cache-aside at extreme scale
- Local (in-process) vs distributed cache tiers and the two-level combination
- Negative caching and request coalescing as companions

## Where It Shows Up in Interviews

- Nearly every read-heavy HLD: the expected "we add a cache HERE, populated THIS way" precision
- The follow-up chain: invalidation (next chapters), stampedes, cold starts
- Estimating hit ratios and sizing: working-set math from the latency-numbers chapter

## Trade-offs & Failure Modes

- Cache-aside races producing stale-forever entries (read-miss interleaved with write) — and lease/CAS fixes
- Write-behind losing acknowledged writes on cache-node failure
- Cold-start herd on cache flush/restart; the cache tier becoming a hard dependency (fail-open vs fail-closed)

## Interview Follow-up Questions

- 6-8 pushes: delete-vs-update on write, cache a paginated feed, what breaks when Redis dies, sizing for a 95% hit rate
- Each with a 1-3 sentence model answer

## Resources

- Meta's "Scaling Memcache at Facebook" paper (the interview goldmine), AWS caching whitepaper
- Redis caching-patterns docs and a write-behind war story from a fintech blog
