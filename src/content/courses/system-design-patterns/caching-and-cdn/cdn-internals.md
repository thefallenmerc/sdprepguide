---
title: "CDN Internals"
description: "How content actually reaches the edge: PoPs, anycast, tiered caching, origin shield, and dynamic acceleration."
order: 5
status: stub
chapterType: pattern
difficulty: intermediate
tags: [cdn, edge, anycast, origin-shield, cloudflare]
companies: [Cloudflare, Akamai, Fastly, Netflix]
---

## What & Why

- What a CDN buys: RTT physics (content 20ms from users instead of 200ms), origin offload, and DDoS absorption
- The anatomy: PoPs, edge caches, mid-tier/shield caches, origin — a request's journey diagrammed
- Beyond static files: API acceleration, edge compute, and video delivery (Netflix Open Connect as the extreme case)

## How It Works

- Request routing: anycast (Cloudflare) vs DNS-based mapping (Akamai) — how a user lands on the "nearest" PoP
- Cache hierarchy: edge miss → regional/shield tier → origin, collapse forwarding on the way — hit-ratio math per tier
- Cache-control mechanics at the edge: honoring/overriding origin headers, cache keys (and their cardinality dangers), purge propagation

## Variations & Alternatives

- Origin shield: designating one tier to absorb origin fetches — origin egress economics
- Push (pre-warm) vs pull CDNs; private CDNs and ISP-embedded appliances (Open Connect)
- Edge compute (Workers/Lambda@Edge) shifting logic and personalization to PoPs

## Where It Shows Up in Interviews

- Any design serving static assets, images, or video — the expected first sentence of the serving story
- "How does the CDN know which server is closest?" — anycast vs GeoDNS precision
- Live-streaming and flash-traffic designs: tiered caching as the survival mechanism

## Trade-offs & Failure Modes

- Cache-key cardinality explosions (query strings, cookies) silently zeroing hit ratios
- Purge propagation delay vs versioned URLs; serving stale after origin change
- Anycast failover moving TCP sessions mid-connection; PoP capacity vs long-tail content

## Interview Follow-up Questions

- 5-7 pushes: CDN for personalized content, hit-ratio improvement levers, origin protection during a global cache flush
- Each with a 1-3 sentence model answer

## Resources

- Cloudflare's learning-center CDN/anycast articles, Netflix Open Connect overview
- Fastly's shielding docs and an Akamai mapping-system paper/talk
