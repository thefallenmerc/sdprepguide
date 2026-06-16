---
title: "DNS & Anycast"
description: "The resolution chain, DNS as a crude load balancer, and how anycast routes users by BGP instead of names."
order: 3
status: stub
chapterType: pattern
difficulty: intermediate
tags: [dns, anycast, geodns, bgp, ttl]
companies: [Cloudflare, AWS, Akamai, Google]
---

## What & Why

- DNS as the first hop of every request: recursive resolvers, the delegation chain, and where caching happens at each step
- DNS as a traffic tool: geo-routing, weighted records, failover — and its fundamental bluntness (TTL obedience is advisory)
- Anycast: one IP announced from many places; BGP picks the topologically nearest — the mechanism under Cloudflare, 8.8.8.8, and root DNS

## How It Works

- Resolution walked end-to-end: stub → recursive → root → TLD → authoritative, with TTL caching and negative caching
- Routing policies at the authoritative layer: latency-based, geo, weighted, health-checked failover (Route 53 policy types)
- Anycast mechanics: identical prefix announcements, BGP path selection, and why stateless (DNS/UDP) fits anycast better than long TCP flows

## Variations & Alternatives

- GeoDNS accuracy problems: resolver location ≠ user location; EDNS Client Subnet as the partial fix
- Anycast for HTTP at scale (Cloudflare's everything-anycast) vs unicast VIPs per region with GeoDNS
- Service discovery contrast: why internal traffic uses registries, not DNS TTL games (next chapter)

## Where It Shows Up in Interviews

- "How does the user reach the nearest datacenter?" in every multi-region design — DNS vs anycast precision expected
- Failover-time math: why DNS failover is minutes (TTL + disobedient resolvers), not seconds
- The classic warm-up: "what happens when you type a URL" — done at senior depth

## Trade-offs & Failure Modes

- Long TTLs pin users to dead endpoints; short TTLs hammer authoritative servers and still get ignored
- Anycast route flaps breaking TCP mid-connection; uneven PoP load from BGP's topology-not-load decisions
- DNS as an outage single point: the Dyn attack and route-leak incidents as case studies

## Interview Follow-up Questions

- 5-7 pushes: design region failover with DNS realities, anycast vs GeoDNS for an API, TTL choice for a failover record
- Each with a 1-3 sentence model answer

## Resources

- Cloudflare's anycast and DNS learning-center articles, Route 53 routing-policy docs
- The Dyn 2016 post-mortems and a BGP-anycast measurement study (skim)
