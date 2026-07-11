---
title: "Design a CDN"
description: "Build the CDN itself: anycast vs DNS routing, PoP cache hierarchies, origin shields, purge propagation, and miss-storm protection."
order: 2
status: complete
chapterType: problem
difficulty: advanced
tags: [cdn, caching, anycast, edge, consistent-hashing]
companies: [Cloudflare, Akamai, Amazon, Netflix, Fastly, Google]
---

## Problem Statement

Design a global content delivery network — the system every other chapter in this course draws as a single box labeled "CDN." Customers point a hostname at you; you serve their HTTP content from hundreds of points of presence (PoPs) worldwide so that a user in Jaipur gets bytes from Jaipur, not Virginia, and the customer's origin sees a trickle of traffic instead of a firehose.

This problem inverts the usual interview framing: instead of *using* caching, routing, and consistent hashing, you're *building* them. Interviewers use it to probe networking depth (BGP anycast, TLS termination), cache theory (hierarchies, hit-ratio math, admission policies), and operational war stories (purge propagation, miss storms, PoP failure).

> **Interview tip:** Structure your answer around the two planes early: a **data plane** (the request path: routing → edge cache → shield → origin) and a **control plane** (configuration, certificates, purge distribution). Most candidates only design the data plane; naming the control plane is a staff-level signal.

## Functional Requirements

- **Cache and serve HTTP(S) content** from edge PoPs, honoring `Cache-Control`, `Vary`, ETags, and conditional requests; configurable TTL overrides and cache-key rules per customer.
- **Route each user to a nearby healthy PoP** and fail over transparently when a PoP dies.
- **Invalidation**: purge by exact URL, by prefix, and by surrogate tag ("purge everything tagged `product-123`"), propagating globally in seconds.
- **Large files**: range requests, chunked caching of multi-GB objects (game updates, video segments — see [Design YouTube](/courses/system-design/media-and-storage/design-youtube/) for the consumer side).
- **TLS at the edge**: terminate customer certificates at every PoP; support signed URLs / token auth for private content.
- **Control plane API**: create a distribution, attach origins, set cache rules, upload certs, issue purges.

Out of scope (state it): edge compute / WAF as full products — but be ready for the deep-dive question.

## Non-Functional Requirements

- **Latency**: cache hit served in < 30 ms end-to-end for the ~90% of the world's population within reach of a PoP; TLS handshake at the edge, never back to origin.
- **Hit ratio**: > 90% edge offload for typical static workloads; origin sees < 5% of requests after shielding.
- **Availability**: no single PoP failure is user-visible; the network survives losing an entire region.
- **Origin protection**: a cache-miss stampede on new content must not translate into an origin stampede (request coalescing is a *requirement*, not an optimization).
- **Purge propagation**: p99 < 5 s to every PoP worldwide.
- **Scale**: 100+ Tbps peak global egress, 300 PoPs, millions of customer hostnames.

## Capacity Estimation

**Global egress → PoP fleet.**

```
Target peak egress: 100 Tbps globally
Traffic is metro-skewed: ~25 large PoPs carry ~60% of traffic
  Large PoP peak: 60 Tbps ÷ 25 ≈ 2.4 Tbps
  Remaining ~275 small/medium PoPs share 40 Tbps ≈ 150 Gbps each

Per-server serving capacity: 2 × 100 GbE NICs, realistically ~120 Gbps
  of TLS+HTTP serving per box (NIC, not CPU, is the limit with kTLS/sendfile)
Large PoP: 2,400 ÷ 120 ≈ 20 serving nodes + spares ≈ 24–32 servers
Small PoP: 2–4 servers  →  fleet ≈ 25×30 + 275×3 ≈ ~1,600 edge servers
```

**Cache sizing — the working-set argument.**

```
Customer catalog (all cacheable bytes across all customers): ~5 PB
Popularity is Zipfian: ~20% of objects serve ~95% of requests
Hot working set ≈ 5 PB × 20% = 1 PB globally, but each PoP only needs
  *its region's* hot set ≈ 50–150 TB

Large PoP cache: 24 servers × 8 × 8 TB NVMe = ~1.5 PB raw → easily holds
  the regional working set plus a deep tail
Small PoP: ~50–100 TB → holds the hot set only; relies on the shield tier
  for the warm tail
RAM tier: 24 × 512 GB ≈ 12 TB per large PoP for the ultra-hot head
  (the top ~0.1% of objects can serve >30% of bytes)
```

**Hit-ratio arithmetic (why hierarchy matters).**

```
Edge hit ratio:    90%  → 10% of requests miss the edge
Shield hit ratio:  70% of those misses  → origin sees 10% × 30% = 3%
Effective origin offload: 97%

Without a shield tier, 300 PoPs each miss independently on the same URL:
one object going cold-to-hot = up to 300 origin fetches instead of ~1.
```

**Purge fan-out.**

```
Purge rate: ~10K purges/s peak (tag purges expand at the edge, not centrally)
Message size ~200 B → 2 MB/s × 300 PoPs = 600 MB/s of control traffic
  — trivial bandwidth; the hard part is ordering and p99 latency, not volume.
```

## API Design

Control plane (customer-facing REST):

```
POST /v1/distributions            → { dist_id, cname_target }
    body: { origins[], default_ttl, cache_key: { headers[], query_mode } }
PUT  /v1/distributions/{id}/rules      // path-pattern → TTL/behavior overrides
POST /v1/distributions/{id}/certs      // or ACME automation
POST /v1/purge
    body: { urls[] } | { prefixes[] } | { surrogate_tags[] }
    → { purge_id }                     // async; status endpoint for completion
GET  /v1/purge/{purge_id}              → { completed_pops, total_pops }
```

Data plane is plain HTTP — the "API" is correct cache semantics:

```
GET /assets/app.js HTTP/2
    ← 200, Cache-Control: public, max-age=86400, Age: 1042, X-Cache: HIT
Conditional revalidation to origin: If-None-Match: "etag" → 304 (cheap)
Range: bytes=0-8388607 → cached as independent ~8 MB chunks
Signed URLs: /video/seg1.ts?exp=1699999999&sig=hmac(path,exp,key)
```

Cache key = `(customer, host, path, normalized query, relevant Vary dims)`. Un-normalized query strings and wide `Vary: Cookie` are the two classic hit-ratio killers — call them out.

## Data Model

The interesting state is per-PoP, not in a central database:

```
edge cache entry
  cache_key_hash | headers | body_chunks[] | ttl | grace_ttl
  | surrogate_tags[] | last_access          // RAM tier → NVMe tier

pop config store (replicated to every PoP, read-only at the edge)
  distribution: dist_id | hostnames[] | origin_set | rules[] | cert_ref
  — versioned snapshots pushed via the control plane; edges never
    query a central DB on the request path

purge log (per PoP)
  monotonic seq_no | purge_op         // edges ack seq_no; lets a
                                      // rejoining PoP replay missed purges
```

Eviction: plain LRU thrashes under scans (one crawler evicts your hot set). Use **S4LRU / segmented LRU** and a **cache admission** filter — only admit an object to NVMe on its *second* request (a tiny "seen-once" bloom filter), which keeps one-hit-wonders (typically 40–60% of unique URLs!) from ever touching disk.

> **Deep dive:** Within a PoP, objects are partitioned across serving nodes by **consistent hashing on the cache key** — each object lives on 1–2 nodes rather than every node, multiplying effective cache capacity by the node count. The L4 load balancer spreads TCP connections evenly; the first edge node that receives a request forwards internally to the object's "owner" node. This is exactly the pattern from [consistent hashing](/courses/system-design-patterns/partitioning-and-replication/consistent-hashing/), applied intra-PoP.

## High-Level Design

```mermaid
flowchart LR
  U[User] -->|anycast IP or geo-DNS| E[Edge PoP<br/>L4 LB → cache nodes]
  E -->|~10% miss| S[Shield PoP<br/>regional origin shield]
  S -->|~3% of total| O[(Customer Origin)]
  CP[Control Plane<br/>config, certs, purges] -.push.-> E
  CP -.push.-> S
  E ---|intra-PoP consistent hash| E2[(RAM → NVMe tiers)]
```

**Request routing — the first big decision.** Two mainstream options:

| | Anycast (Cloudflare, Fastly) | DNS-based mapping (Akamai, classic CDNs) |
|---|---|---|
| Mechanism | Same IP announced via BGP from every PoP; internet routing picks "closest" | Resolver gets a PoP-specific IP from an authoritative DNS with a mapping system |
| Granularity | Whatever BGP decides — coarse, occasionally wrong (suboptimal peering) | Per-resolver (or per-client with ECS) — very fine, load-aware |
| Failover | Withdraw the BGP route; converges in seconds, no client change | Bounded by DNS TTL (30–60 s) plus resolvers that ignore TTLs |
| Load control | Hard — you can't steer individual users off a hot PoP easily | Easy — the mapper is a scheduler |
| DDoS posture | Excellent: attack traffic is automatically diluted across all PoPs | Attack concentrates on whatever IPs DNS handed out |
| Long-lived TCP | Risk: a BGP shift mid-connection breaks the flow (rare in practice) | Stable — the client holds one unicast IP |

Modern answer: **anycast for the TLS/TCP edge, plus an internal mapping layer for smarter decisions behind it** — say that sentence and you sound like you've operated one.

**The shield (mid) tier.** Each customer origin is assigned one or two **shield PoPs** near it. Every edge miss goes to the shield, not the origin. This (a) collapses 300 potential origin fetches into one, (b) gives the origin a small, stable set of source IPs, and (c) adds a second, much larger shared cache. Shields pick the shield node per object by consistent hashing too — the same trick at every layer.

**TLS at the edge.** Terminate at the first hop — you cannot get < 30 ms if the handshake crosses an ocean. That means distributing private keys (or better, keyless/remote-signing for paranoid customers) to hundreds of PoPs, session resumption/0-RTT for repeat visitors, and automated ACME issuance in the control plane for millions of hostnames.

**Invalidation** — two philosophies, and you should push customers toward the second:

| | Purge API | Versioned (cache-busting) URLs |
|---|---|---|
| How | Broadcast delete/tombstone to all PoPs | `app.a1b2c3.js` — new content is a new URL |
| Speed | Seconds (p99 target < 5 s) | Instant — old URL is simply never requested |
| Cost | Real distributed-systems work; per-purge fan-out | Free at the CDN; discipline required at build time |
| TTL you can use | Short-ish, or purge-on-deploy | `max-age=31536000, immutable` |
| Fit | HTML, APIs, "oops delete this now", legal takedowns | All fingerprint-able static assets |

Purge implementation: control plane assigns each purge a **sequence number**, fans out through a broadcast tree (control plane → regional brokers → PoPs), and edges apply purges as cheap **tombstones checked at read time** (lazy delete) rather than synchronously scanning disk. A PoP that was offline replays the purge log from its last acked `seq_no` before rejoining — otherwise it serves stale, purged content.

## Deep Dives & Bottlenecks

**Miss storm / thundering herd — request coalescing.** A 2 GB game update goes live; 50M clients request it in the first minute, and it's in zero caches. Naive design: every concurrent request misses and is forwarded — the origin dies instantly. The fix is **request coalescing** (a.k.a. collapsed forwarding) at *every* layer: the first request for a cache key becomes the *leader* and fetches; all concurrent requests for the same key *wait on the leader's response and stream from it as bytes arrive* — not after it completes. Combined with chunked caching (the 2 GB file is thousands of independent ~8 MB range chunks) and the shield tier, the origin sees roughly **one request per chunk, total, globally**.

```mermaid
sequenceDiagram
  participant C1 as Client A
  participant C2 as Clients B..N
  participant E as Edge node
  participant S as Shield
  participant O as Origin
  C1->>E: GET /update.bin (miss)
  C2->>E: GET /update.bin (concurrent)
  Note over E: coalesce: one leader,<br/>N-1 waiters per chunk
  E->>S: GET chunk (miss)
  Note over S: coalesces across all edges
  S->>O: single origin fetch per chunk
  O-->>S: bytes stream
  S-->>E: stream (cached as it flows)
  E-->>C1: stream
  E-->>C2: same stream, tee'd
```

> **Pitfall:** Coalescing without streaming ("wait until the full object is cached, then serve waiters") adds full-download latency to every waiter and holds N open connections — for a 2 GB file that's a self-inflicted outage. Stream-through with early hand-off is the production answer (Fastly's request collapsing, nginx `proxy_cache_lock` being the primitive version).

**Hot object exceeding one node — intra-PoP replication.** Consistent hashing puts each object on one node; a viral object can exceed that node's 120 Gbps NIC. Detect hotness (requests/s per key over a sliding window) and promote hot keys to a **replicated set**: cache them on *k* nodes (or all nodes' RAM tier) and let the LB spread them. This is the classic "hot key" escape hatch — the same one Meta describes for memcached. The subtlety is demotion: replicate on a hotness threshold with hysteresis, or you'll flap.

**Origin down while TTLs expire.** Serve-stale semantics: `stale-while-revalidate` (serve the stale copy instantly, refresh in the background) and `stale-if-error` (if origin returns 5xx/timeout, keep serving stale up to a grace TTL). A CDN without serve-stale turns every origin brownout into a global outage — for many customers, this feature *is* the availability story.

**Dynamic content acceleration.** For uncacheable API traffic the CDN still wins: TLS/TCP terminate at the edge (1 RTT to user instead of 5+), then ride **pre-warmed, multiplexed connections over the CDN's private backbone** to the PoP nearest the origin — often 30–40% faster than the public internet path (this is Cloudflare Argo / Akamai SureRoute). Mention route selection: the overlay can pick a detour path when a transit link degrades.

**Edge compute.** Once you own compute at 300 PoPs, running customer logic there (request rewriting, auth, A/B, personalization before cache lookup) is a natural product. The design constraint is isolation cost: V8 isolates (Cloudflare Workers) start in <5 ms with MB-scale memory overhead vs containers' 100ms+/GB — which is why nobody runs containers per-request at the edge.

**Config propagation as a bottleneck.** Millions of hostnames × frequent changes: edges consume **versioned config snapshots + deltas** from a push pipeline, and *never* block a request on a central lookup. A bad config pushed everywhere at once is the biggest real-world CDN outage cause (see the resources) — stage rollouts PoP-by-PoP with automatic rollback on error-rate deltas.

## Trade-offs

| Decision | Chose | Cost accepted |
|---|---|---|
| Routing | Anycast edge | Coarse steering; rare mid-flow BGP shifts; need capacity headroom everywhere |
| Hierarchy | 2-tier (edge + shield) | Extra hop on misses (+10–30 ms miss latency) for 10× origin offload |
| Intra-PoP | Consistent hash, 1 copy/object | Hot-key handling needed; node loss = partial cache loss (acceptable — it's a cache) |
| Invalidation | Tags + tombstone purge, push customers to versioned URLs | Purge is eventually consistent (seconds); tag index costs RAM at the edge |
| TTLs | Long TTL + serve-stale + purge-on-change | Complexity in purge pipeline vs short-TTL simplicity |
| Admission | Second-hit admission to SSD | First-time objects pay double miss; protects NVMe endurance and hit ratio |

## Interview Follow-up Questions

**"A 2 GB game update goes live to 50M players — walk through the first 60 seconds."**
Chunked range caching splits it into ~8 MB pieces; request coalescing at edge and shield means the origin serves each chunk approximately once globally (~250 fetches total, streamed through to millions of waiters); hot-chunk replication spreads NIC load across nodes within each PoP. The origin sees a few Gbps for one minute, not 50M × 2 GB.

**"How does your CDN decide which PoP a user in Jaipur hits?"**
With anycast, BGP routing delivers them to the topologically nearest announced PoP — usually Jaipur/Delhi, but it follows peering, not geography, so a misconfigured transit provider can send them to Singapore. That's why big CDNs layer a mapping/steering system on top (traffic engineering via selective route announcements, or DNS-based steering for specific customers) and continuously measure real user RTT per network prefix to detect bad mappings.

**"Origin is down but edge TTLs are expiring — what do users see?"**
With `stale-if-error` and a grace window, users keep getting the last good copy while background revalidation fails fast with negative-caching of the failure (don't hammer a dying origin). Uncached URLs fail — so availability during origin outages is exactly your hit ratio; another argument for long TTLs plus purge.

**"Purge reached 299 of 300 PoPs. What now?"**
Purges are sequence-numbered per distribution; the lagging PoP is detected by its acked seq_no falling behind. Remediation ladder: retry via a different broker, mark the PoP as serving-suspect for that customer (route its traffic to a neighbor PoP), and block the PoP from rejoining until it replays the purge log. The API reports completion honestly (`299/300`) — lying about purge completion is how legal-takedown incidents happen.

**"Why consistent hashing inside the PoP instead of caching everything on every node?"**
Replicating the cache N ways divides effective capacity by N: 24 nodes × 12 TB NVMe caching identical content = 12 TB of unique content instead of ~288 TB. Hashing gives you the full aggregate as unique cache, which directly buys hit ratio on the long tail; you selectively replicate only the hot head.

**"How do you protect a customer's origin from your own CDN during a regional cache wipe (cold start)?"**
Rate-limit origin concurrency per customer at the shield (a semaphore per origin), warm the new/wiped PoP by peer-filling from a neighboring PoP instead of the origin, and ramp traffic into the PoP gradually via steering rather than flipping 100% of a metro at once.

**"Where does TLS private key security fit when keys live in 300 cities?"**
Options ladder: keys in HSM-backed local vaults per PoP (standard), or **keyless TLS** — the edge performs the handshake but forwards the single private-key operation to a customer-controlled key server — trading ~1 RTT of handshake latency for keys never leaving the customer (Cloudflare Keyless SSL is the reference design).

**"How would you measure and improve hit ratio for one large customer?"**
Split the misses: uncacheable (headers), one-hit wonders, capacity evictions, and TTL expiries — each has a different fix (cache-key normalization, admission policy, more NVMe / better tiering, longer TTL + purge). Showing you'd *decompose* the miss stream instead of "add more cache" is the senior answer.

## Resources

- [The Akamai Network: A Platform for High-Performance Internet Applications](https://www.akamai.com/site/en/documents/research-paper/the-akamai-network-a-platform-for-high-performance-internet-applications.pdf) — the canonical CDN systems paper: DNS mapping, overlay routing, and cache hierarchy from the company that invented the category.
- [Cloudflare: A Brief Primer on Anycast](https://blog.cloudflare.com/a-brief-anycast-primer/) — short, precise explanation of how one IP is served from everywhere and why it absorbs DDoS.
- [Cloudflare: Unimog, Cloudflare's edge load balancer](https://blog.cloudflare.com/unimog-cloudflares-edge-load-balancer/) — how traffic entering a PoP is spread across machines without breaking connections; the intra-PoP half of this chapter, from production.
- [Fastly: Request collapsing docs](https://developer.fastly.com/learning/concepts/request-collapsing/) — the exact semantics of coalescing (leader/waiter, streaming miss) that answer the miss-storm question.
- [Netflix Open Connect Overview](https://openconnect.netflix.com/Open-Connect-Overview.pdf) — the appliance-inside-ISP model: what a single-tenant CDN optimizes differently (proactive nightly fill vs pull-through caching).
- [Karger et al., Consistent Hashing and Random Trees (1997)](https://www.cs.princeton.edu/courses/archive/fall09/cos518/papers/chash.pdf) — the paper that introduced consistent hashing *specifically for web caching* — this exact problem; skim §4.
- [Facebook/Meta: Scaling Memcache at Facebook (NSDI 2013)](https://www.usenix.org/system/files/conference/nsdi13/nsdi13-final170_update.pdf) — leases and hot-key handling; the same coalescing/hot-object patterns in a different costume.
- [Cloudflare: Keyless SSL — the nitty gritty technical details](https://blog.cloudflare.com/keyless-ssl-the-nitty-gritty-technical-details/) — how TLS termination at the edge works when the customer refuses to hand over private keys.
