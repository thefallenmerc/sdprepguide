---
title: "HTTP & Browser Caching"
description: "Cache-Control, ETags, and validation — the caching layer you get for free if you set the headers right."
order: 6
status: stub
chapterType: pattern
difficulty: beginner
tags: [http-caching, cache-control, etag, stale-while-revalidate, browser]
companies: [Google, Cloudflare, Vercel, MDN]
---

## What & Why

- The cheapest cache: the user's own browser and every shared cache between them and you — controlled entirely by headers
- Freshness vs validation: serve-without-asking (max-age) vs revalidate-cheaply (ETag/304) as the two modes
- Why full-stack interviews probe this: it's high-leverage, universally applicable, and commonly misconfigured

## How It Works

- Cache-Control decoded: max-age, s-maxage, public/private, no-cache vs no-store, must-revalidate, immutable — each with its actual meaning
- Validation flow: ETag/If-None-Match and Last-Modified/If-Modified-Since → 304 Not Modified — a sequence diagram
- Modern extensions: stale-while-revalidate, stale-if-error; the Vary header and its cache-fragmentation cost

## Variations & Alternatives

- The content-hash pattern: immutable hashed assets + short-TTL HTML entry point — how every modern frontend deploys
- Service-worker caches for offline-first control beyond HTTP semantics
- Heuristic caching when no headers are set — why implicit behavior surprises teams

## Where It Shows Up in Interviews

- Frontend/full-stack system design: page-load optimization narratives
- "no-cache doesn't mean don't cache" — a favorite precision trap
- API caching: when GET endpoints should emit ETags and what changes for authenticated responses

## Trade-offs & Failure Modes

- Over-caching HTML (stale app shells pinning old bundles) vs under-caching assets (needless re-downloads)
- Vary: Cookie effectively disabling shared caching; private data leaking via public caches when headers are wrong
- ETag generation cost and load-balancer inconsistencies (per-node ETags defeating validation)

## Interview Follow-up Questions

- 5-7 pushes: header set for SPA assets vs HTML vs JSON API, explain a 304 flow, fix a stale-bundle incident
- Each with a 1-3 sentence model answer

## Resources

- MDN HTTP-caching guide, RFC 9111 (skim structure), web.dev caching best-practices
- Vercel/Cloudflare posts on caching strategies for modern frontends
