---
title: "DNS & Anycast"
description: "The resolution chain and TTL mechanics, DNS as a blunt load balancer (GeoDNS, weighted, latency-based), and anycast: one IP, many PoPs, BGP picks the site."
order: 3
status: complete
chapterType: pattern
difficulty: intermediate
tags: [dns, anycast, geodns, bgp, ttl, route53, failover]
companies: [Cloudflare, AWS, Akamai, Google, Fastly]
---

## What & Why

Before any load balancer sees a packet, two earlier systems have already decided *which datacenter* the user reaches: **DNS** (a name-to-IP lookup with caching at every layer) and, increasingly, **anycast** (the same IP address announced from dozens of sites, with BGP routing each user to the topologically nearest one).

They solve the same problem — global traffic steering — with opposite mechanisms and opposite failure characteristics:

- **DNS-based steering** is *application-layer and advisory*: the authoritative server hands different answers to different resolvers (by geography, latency, weights, or health), and then *hopes* clients and resolvers re-ask when the TTL expires. It's flexible and cheap, but slow to change and dependent on caches obeying you.
- **Anycast** is *network-layer and immediate*: every PoP announces the same prefix via BGP; the internet's routing system delivers each packet to the nearest announcing site. Steering changes propagate at BGP speed (seconds), and clients can't disobey — they never made a choice.

This is the mechanism underneath Cloudflare's edge, Google Public DNS (8.8.8.8), the DNS root servers, and every serious CDN. In interviews, "how does the user reach the nearest region?" is the standard opener of any [multi-region design](/courses/system-design/staff-level-dimensions/multi-region-active-active/), and the expected answer distinguishes these two layers precisely.

## How It Works

### The resolution path, end to end

```mermaid
sequenceDiagram
  participant S as Stub resolver (OS)
  participant R as Recursive resolver (ISP / 8.8.8.8)
  participant Root as Root servers (anycast)
  participant TLD as .com TLD servers
  participant Auth as Authoritative (Route 53 / NS1)
  S->>R: A? api.example.com
  Note over R: cache miss
  R->>Root: A? api.example.com
  Root-->>R: referral: .com NS
  R->>TLD: A? api.example.com
  TLD-->>R: referral: example.com NS
  R->>Auth: A? api.example.com
  Auth-->>R: 203.0.113.7 (TTL 60)
  R-->>S: 203.0.113.7 (caches for TTL)
  Note over S: browser + OS cache too
```

The client's **stub resolver** asks a **recursive resolver** (ISP, corporate, or 8.8.8.8/1.1.1.1), which walks the delegation chain — **root → TLD → authoritative** — caching each answer for its **TTL**. Subsequent lookups anywhere behind that resolver are served from cache until TTL expiry. NXDOMAIN answers are cached too (**negative caching**, per the SOA record's minimum). Caching is why DNS scales — and why every DNS-based traffic decision is stale by up to one TTL, multiplied by resolvers that round TTLs up, browsers that pin answers, and apps that resolve once at startup.

### DNS as a load balancer

The authoritative server can vary its answer per query. Route 53's policy types are the canonical menu:

- **Weighted:** return A-record sets proportionally (70/30 canary between regions).
- **Geolocation (GeoDNS):** answer based on where the *query* comes from — EU resolvers get the Frankfurt IP.
- **Latency-based:** answer with the region that has historically lowest latency to that resolver's network.
- **Failover / health-checked:** stop returning IPs whose health checks fail.
- Plain **multi-value / round-robin A records:** several IPs, shuffled; clients typically try the first, giving crude spreading and crude client-side failover.

The fundamental bluntness: DNS steers **resolvers, not users**, and only at **lookup time, not per request**. GeoDNS locates the *resolver* — a user in Madrid using 8.8.8.8 might appear to be wherever Google's resolver egress is. **EDNS Client Subnet (ECS)** partially fixes this by forwarding a truncated client subnet to the authoritative server, at some privacy cost, and only when the resolver supports it.

### Anycast mechanics

Unicast: one IP ↔ one location. **Anycast: one IP prefix announced via BGP from many locations simultaneously.** Each router on the internet picks its best path to that prefix (shortest AS-path, local preference, etc.), so packets from each user flow to *some* nearby PoP — different users, different PoPs, same destination IP. Key properties:

- Site selection is **topological, not geographic or load-aware**: BGP counts AS hops, not kilometers or CPU. Operators tune it by selectively withdrawing/prepending announcements per PoP.
- **Failover is routing-speed:** withdraw the announcement (or let the PoP's router die) and BGP reconverges in seconds; users flow to the next-nearest PoP with no client cooperation and no TTL to wait out.
- Capacity is *absorptive*: a volumetric DDoS is automatically sharded across every PoP announcing the prefix — each site defends only its slice. This is core to how Cloudflare/Akamai survive multi-Tbps attacks.

**Anycast + UDP DNS is a perfect match:** each query is a single stateless packet, so it doesn't matter if two consecutive queries land at different PoPs. That's why the root servers and all public resolvers are anycast — "13 root servers" are 13 addresses backed by 1500+ sites.

**Anycast + TCP/HTTP works too**, which surprises people: a route change mid-connection would send packets to a different PoP that has no TCP state, resetting the connection. In practice, internet routes are stable on the timescale of most HTTP connections (flaps affect a small fraction of long-lived flows), and CDNs mitigate the rest — Cloudflare runs its entire HTTP edge on anycast, and techniques range from keeping connections short to sharing/forwarding connection state between PoPs.

## Variations & Alternatives

| Dimension | DNS-based steering | Anycast | Both together (standard CDN stack) |
|---|---|---|---|
| Steering signal | Authoritative answer per resolver | BGP best-path per network | DNS picks the *address set*; anycast picks the *site* |
| Granularity | Per resolver, per TTL window | Per packet/flow | Coarse policy in DNS, fine placement in BGP |
| Failover speed | Minutes (TTL + disobedient caches) | Seconds (BGP reconvergence) | Seconds for PoP loss; DNS only for policy shifts |
| Load awareness | Yes (weights, health checks) | No (topology only; tuned manually) | DNS layer adds the load/health awareness BGP lacks |
| Accuracy of "nearest" | Resolver location ≈ user (ECS helps) | True network proximity | Best of both |
| Client disobedience | Real problem (pinned answers, ignored TTLs) | Irrelevant — clients never chose | Mitigated |
| Ops complexity | Low (records + health checks) | High (BGP, PoPs, peering) | High — you're running a CDN |

How the big players compose them: **Cloudflare/Fastly/Google** — one anycast IP set for nearly everything; DNS is mostly a constant answer and BGP does the work. **Akamai** — historically DNS-heavy: very short TTLs (20–60 s) steer users among thousands of unicast/regional clusters, with mapping intelligence in the resolver path. **Typical enterprise multi-region app** — GeoDNS or latency-based Route 53 records in front of per-region load balancers: DNS-layer steering only, accepting minutes-scale failover. The trade-offs echo [CDN internals](/courses/system-design-patterns/caching-and-cdn/cdn-internals/) and [Design a CDN](/courses/system-design/media-and-storage/design-a-cdn/).

For *internal* service-to-service traffic, none of this applies — TTL games are far too blunt for pods that churn by the second, which is why internal traffic uses registries and xDS-style push instead; see [Service Discovery](/courses/system-design-patterns/load-balancing-and-traffic/service-discovery/).

## Where It Shows Up in Interviews

- **"How does a user reach the nearest region?"** — the standard opener in any global design. Strong answers name both mechanisms and pick one with justification, e.g., "GeoDNS with health-checked failover is enough here; anycast HTTP only if we're building edge infrastructure ourselves." This slots directly into [multi-region active-active](/courses/system-design/staff-level-dimensions/multi-region-active-active/) discussions.
- **Failover-time math:** interviewers love "region A dies — how long until users are in region B?" With DNS: detection time + TTL (60 s) + the long tail of resolvers/apps that ignore TTL — realistically minutes, with a stubborn few percent for hours. With anycast: BGP withdrawal, seconds. Saying "DNS failover is minutes, not seconds, and here's why" is a senior signal.
- **"What happens when you type a URL"** — at senior level, the DNS half should include the stub/recursive split, the delegation walk, negative caching, and the fact that the authoritative answer may itself be a traffic-engineering decision.
- **DDoS discussion:** anycast as the absorption mechanism; the [zero-to-millions](/courses/system-design/interview-foundations/from-zero-to-millions/) narrative reaches this once a CDN enters the picture.

> **Interview tip:** Quote a concrete TTL policy: "60 s TTL on the failover record — low enough for minutes-scale failover, high enough that the authoritative fleet isn't taking every user's query. And I still assume a tail of clients will ignore it, so the dead region's IPs must fail fast, not hang." That last clause — designing for TTL disobedience — is what interviewers rarely hear.

## Trade-offs & Failure Modes

- **The TTL dilemma:** long TTLs (hours) pin users to dead endpoints during failover; short TTLs (30–60 s) multiply query load on authoritative servers and *still* don't guarantee obedience — some resolvers enforce TTL floors, browsers pin, JVMs famously cached forever by default (`networkaddress.cache.ttl`). Every DNS failover plan must assume a disobedient tail.
- **GeoDNS misclassification:** resolver location ≠ user location (public resolvers, corporate VPNs), so a slice of users lands in the wrong continent; ECS narrows the error only when supported end-to-end.
- **Anycast is load-blind:** BGP sends traffic where topology says, not where capacity is — a well-peered PoP can drown while others idle. Operators constantly tune announcements (prepending, selective withdrawal, communities) to shape load; this is manual traffic engineering, not autoscaling.
- **Route flaps break TCP:** a mid-connection path change lands packets at a PoP with no connection state → RST. Rare for short HTTP exchanges, more visible for long-lived WebSockets/gRPC streams over anycast.
- **DNS as a shared single point of failure:** the 2016 **Dyn attack** (Mirai botnet DDoS on a major managed-DNS provider) took Twitter, GitHub, Spotify and others offline simultaneously — their infrastructure was fine, but nobody could resolve their names. Lesson: multi-provider authoritative DNS (two independent NS sets) is the standard mitigation. BGP itself adds risk: route leaks and hijacks can redirect anycast traffic (mitigated by RPKI, imperfectly).
- **Health-checked DNS failover can flap:** aggressive checks + short TTLs oscillate users between regions, breaking sessions each swing — apply the same hysteresis thinking as in [health checks](/courses/system-design-patterns/load-balancing-and-traffic/load-balancing-algorithms-and-health-checks/).

> **Pitfall:** Treating DNS round-robin as a load balancer. It gives no health awareness (dead IPs keep being handed out until you change the zone), no even spreading (one big ISP resolver's cache can pin millions of users to one IP for a full TTL), and no request-level control. It's a distribution hint, not a balancer — put a real [L4/L7 tier](/courses/system-design-patterns/load-balancing-and-traffic/l4-vs-l7-load-balancing/) behind whatever DNS hands out.

## Interview Follow-up Questions

**Q: Design region failover for a two-region API using DNS. What's your realistic RTO?**
A: Route 53 failover records with 60 s TTL and health checks probing each region's LB from multiple locations. Realistic RTO = detection (~30–90 s of failed checks) + TTL (60 s) + disobedient-resolver tail — so I'd promise "a few minutes for ~95% of traffic" and ensure the dead region's IPs refuse connections fast so pinned clients fail over at the app layer rather than hanging.

**Q: Anycast vs GeoDNS for a global API — how do you choose?**
A: GeoDNS if I'm deploying on standard cloud regions: simple, load-aware via health checks, good enough when failover in minutes is acceptable. Anycast if I need second-scale failover, DDoS absorption, or true nearest-network routing — practically, that means fronting with a provider (Cloudflare, Global Accelerator) rather than running my own BGP. AWS Global Accelerator is literally "anycast in front of your regional endpoints" for teams that want both.

**Q: Why does anycast work for HTTP even though TCP is stateful?**
A: A connection breaks only if the client's BGP path to the prefix changes mid-connection, and internet routes are stable over the seconds a typical HTTP exchange lasts — flaps affect a small fraction of flows. CDNs accept the rare RST, keep edge connections short, and some forward stray packets or share state between PoPs; long-lived streams are the main casualty.

**Q: How does the authoritative server know where the user is, given queries come from resolvers?**
A: It doesn't — it sees the resolver's IP, which is why GeoDNS mislocates users on public resolvers or VPNs. EDNS Client Subnet forwards a truncated client prefix (e.g., /24) to the authoritative server, restoring accuracy when the resolver participates — Google Public DNS does, many don't, and it leaks some privacy.

**Q: What TTL would you set on a record used for weighted canary shifting, and what's the cost?**
A: 30–60 s, so weight changes take effect within about a minute. Cost: authoritative QPS rises roughly inversely with TTL (every cache re-asks each minute), and the shift is still statistical — resolvers that just cached the old answer keep sending traffic to the old side for a TTL, so I'd never use DNS weights for precise percentage cuts; that precision lives at the L7 tier.

**Q: Your monitoring shows one anycast PoP at 95% CPU while neighbors idle at 20%. Why, and what do you do?**
A: BGP routes by topology, not load — some large eyeball network's best path lands disproportionate traffic there. Remediation is traffic engineering: AS-path prepend or withdraw specific announcements at the hot PoP so those networks' next-best path shifts to a neighbor, or renegotiate peering. There's no autoscaler; this is why anycast operators have routing teams.

**Q: The Dyn attack took down companies whose own infrastructure was healthy. What's the architectural lesson?**
A: Authoritative DNS is a hard dependency ahead of all your redundancy, so it needs the same redundancy thinking: two independent DNS providers with synchronized zones (both in NS records), long-enough TTLs that caches ride out short provider outages, and — ironically — the providers themselves surviving via massive anycast. Also test that your secondary provider actually serves when the primary is down, not just that it's configured.

## Resources

- [Cloudflare Learning Center: What is Anycast?](https://www.cloudflare.com/learning/cdn/glossary/anycast-network/) — crisp explanation of BGP-based site selection and DDoS absorption from the company that runs everything on it.
- [Cloudflare blog: A Brief Anycast Primer](https://blog.cloudflare.com/a-brief-anycast-primer/) and [Load Balancing without Load Balancers](https://blog.cloudflare.com/cloudflares-architecture-eliminating-single-p/) — why HTTP-over-anycast works in practice and how the edge is built around it.
- [AWS Route 53 routing policy documentation](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/routing-policy.html) — the concrete menu (weighted, latency, geolocation, failover) you should be able to cite in cloud-flavored interviews.
- [Amazon Builders' Library: Using load shedding to avoid overload](https://aws.amazon.com/builders-library/using-load-shedding-to-avoid-overload/) — includes the DNS/edge perspective on why failover must assume slow, partial traffic shifts.
- [Dyn 2016 DDoS retrospective (Wikipedia overview + linked post-mortems)](https://en.wikipedia.org/wiki/DDoS_attacks_on_Dyn) — the canonical case study for DNS as a single point of failure and the multi-provider lesson.
- [RFC 7871: Client Subnet in DNS Queries (EDNS Client Subnet)](https://datatracker.ietf.org/doc/html/rfc7871) — the actual mechanism and its privacy trade-offs; skim §1–2.
- [APNIC blog: How anycast works / anycast measurement studies](https://blog.apnic.net/2021/03/16/best-practices-in-dns-anycast-service-provision-architecture/) — operator-level view of PoP selection, catchment imbalance, and tuning announcements.
