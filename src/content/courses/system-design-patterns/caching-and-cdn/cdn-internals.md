---
title: "CDN Internals"
description: "How CDNs actually work and how to use one well: request flow, cache-key design, invalidation, signed URLs, edge compute, and hit-ratio debugging."
order: 5
status: complete
chapterType: pattern
difficulty: intermediate
tags: [cdn, edge, origin-shield, cache-key, surrogate-keys, signed-urls, edge-compute]
companies: [Cloudflare, Akamai, Fastly, Netflix, AWS]
---

## What & Why

A CDN is a globally distributed cache plus a smart network between your users and your origin. It buys you three things:

1. **Latency physics.** Content served from a PoP (point of presence) 20 ms from the user instead of an origin 200 ms away. You cannot out-engineer the speed of light; you can only move the bytes closer.
2. **Origin offload.** A 95%+ hit ratio means your origin serves 1/20th of the traffic — often the difference between "three app servers" and "an entire serving fleet."
3. **Absorption.** DDoS traffic, flash crowds, and TLS handshake load terminate at the edge, on someone else's massively over-provisioned capacity.

This chapter is the **pattern treatment**: how a CDN works internally and — more importantly for interviews — how to *use* one well: cache keys, headers, invalidation, private content, and observability. If the interviewer asks you to *build* a CDN (routing, PoP design, capacity), that's the problem chapter: [Design a CDN](/courses/system-design/media-and-storage/design-a-cdn/). The two are complementary; this one makes you dangerous as a CDN customer, which is what 95% of designs need.

In interviews, "we'll put static assets behind a CDN" is a sentence everyone says. The differentiation is in the next sentences: what's in your cache key, how you invalidate, and what your hit ratio actually is.

## How It Works

### Request flow: eyeball to origin

```mermaid
flowchart LR
  U[User / eyeball] -->|1. DNS resolves to nearby PoP<br/>anycast or GeoDNS| E[Edge PoP cache]
  E -->|2. edge MISS| S[Shield / regional tier]
  S -->|3. shield MISS<br/>coalesced fetch| O[(Origin)]
  O --> S --> E --> U
  E -.->|"HIT: served in ~20ms,<br/>origin never touched"| U
```

1. **Getting to the edge.** The user resolves your hostname (a CNAME to the CDN) and lands on a nearby PoP. Two mechanisms: **anycast** (Cloudflare — every PoP advertises the same IP; BGP routes each user to the topologically nearest one) or **DNS-based mapping** (Akamai — the resolver's location picks which PoP IP the DNS answer contains). Anycast is simple and DDoS-friendly but routes by BGP topology, not measured latency; DNS mapping can use real-time measurements but is fooled by centralized resolvers (mitigated by EDNS Client Subnet).
2. **Edge lookup.** The PoP computes the **cache key** for the request and checks its store. Hit → serve. Miss → go up the hierarchy.
3. **Shield / tiered cache.** Instead of every one of 300 PoPs independently hitting your origin, misses funnel through a designated **origin shield** (Fastly's term) or **tiered cache** (Cloudflare). One shield hit fills many edges; combined with **request collapsing** (concurrent misses for one key → one origin fetch), a global flash crowd becomes a handful of origin requests.
4. **Origin fetch.** The shield fetches from your origin — often over a pre-warmed, optimized backbone connection rather than the public internet.

### Cache-key design — where hit ratios go to die

The cache key is the tuple that decides whether two requests are "the same object." Default: scheme + host + path, plus whatever you add. Every component you add **multiplies cardinality and divides your hit ratio**:

- **Query strings:** `/logo.png?utm_source=twitter&fbclid=...` — marketing parameters create one cache entry per campaign click. Fix: strip or allowlist query params in the key. Sort them too, so `?a=1&b=2` and `?b=2&a=1` don't double-cache.
- **Cookies:** forwarding cookies to origin (or worse, keying on them) makes every user a distinct cache entry — hit ratio effectively 0%. Strip cookies on cacheable paths.
- **Headers:** keying on `User-Agent` fragments the cache into thousands of variants. If you need device splits, normalize to a tiny enum (`mobile|desktop`) *before* keying.

> **Pitfall:** The classic silent failure: hit ratio is 40% instead of 95%, nobody notices because "the CDN is on," and the origin quietly carries 15× the load it should. The cause is almost always cache-key cardinality — unstripped query strings or a `Vary`/cookie leak. Hit-ratio monitoring per path is the detector.

### Who controls freshness: Cache-Control vs Surrogate-Control

You often want browsers and the CDN to cache **differently** — e.g. CDN caches HTML for 5 minutes (you can purge it), browsers don't (you can't purge browsers). The header split:

| Header | Obeyed by | Use |
|---|---|---|
| `Cache-Control: max-age` | Browsers *and* shared caches | Baseline freshness for everyone |
| `Cache-Control: s-maxage` | Shared caches (CDN) only, overrides `max-age` there | Longer CDN TTL than browser TTL |
| `Surrogate-Control` (Fastly) / CDN-specific settings (e.g. Cloudflare Edge Cache TTL) | CDN only; stripped before the response goes downstream | CDN instructions invisible to browsers |
| `stale-while-revalidate`, `stale-if-error` | Caches that support them | Serve stale during refresh / origin outage |

A common production recipe for HTML: `Cache-Control: no-cache` toward browsers, `Surrogate-Control: max-age=300` (or `s-maxage=300`) toward the CDN — long CDN cache you can purge instantly, zero browser staleness risk.

### Invalidation: three ways out of a stale cache

| Mechanism | Speed | Granularity | Cost / complexity | Best for |
|---|---|---|---|---|
| **Versioned URLs** (`app.3f9c2b.js`) | Instant (new URL = new object) | Per asset | Build-time plumbing; old versions linger harmlessly | Static assets — the modern default |
| **Purge API** (single URL) | Seconds (Fastly ~150 ms; others seconds–minutes) | Exact URL | Must know every URL variant; propagation is eventually consistent | One-off corrections |
| **Surrogate keys / cache tags** | Seconds | Semantic groups ("everything about product 123") | Origin must emit `Surrogate-Key: product-123` on each response; CDN indexes them | APIs & HTML where one DB change touches many URLs |
| **Purge everything** | Seconds to trigger — then your origin meets a fully cold cache | Whole zone | Trivial to run, dangerous to survive | Almost never; break-glass only |

Surrogate keys are the senior move to name: tag every response with the entity IDs it renders; on write, purge the tag and every dependent URL — list pages, detail pages, API responses — vanishes atomically. This connects directly to [Cache Invalidation & Consistency](/courses/system-design-patterns/caching-and-cdn/cache-invalidation-and-consistency/).

### Dynamic (uncacheable) traffic still gets faster

A common misconception: CDNs only help cacheable content. Even for a fully personalized API, routing through the CDN buys:

- **TCP/TLS termination at the edge:** the 2–3 round trips of handshake happen over a 20 ms path instead of 200 ms; the edge holds warm, long-lived connections to origin (fewer handshakes, larger congestion windows already opened).
- **Route optimization:** edge→origin travels the provider's private backbone (Cloudflare Argo, Akamai SureRoute) instead of congested public transit.
- **Connection reuse and coalescing** at the edge multiplexes thousands of client connections onto few origin connections.

Net effect: 30–50% latency reduction on dynamic requests with zero caching.

### Private content: signed URLs and signed cookies

For paid video, private downloads, or user uploads, the CDN must serve only authorized users without calling your auth service per request. The pattern: your app **signs** a grant with a shared/private key; the edge **verifies** the signature cryptographically — no origin round trip.

- **Signed URLs:** expiry + optional IP/path constraints embedded in the URL and signed (CloudFront signed URLs, GCS/S3 presigned URLs). Best for granting access to individual objects.
- **Signed cookies:** one signed grant covering a path prefix — right for HLS/DASH video where one "play" spawns thousands of segment requests you can't individually sign.

Keep expiry short (minutes), and remember the cache key must **exclude** the signature or every user's URL becomes a distinct cache entry.

### Edge compute

Workers (Cloudflare), Lambda@Edge / CloudFront Functions (AWS), and Fastly Compute run code at the PoP, typically in V8 isolates or WASM with sub-millisecond cold starts. Interview-relevant uses: rewriting/normalizing cache keys, JWT verification at the edge, A/B bucketing without cache fragmentation (assign bucket in a cookie, key on the tiny bucket enum), geo-personalization, and assembling cached fragments around per-user data.

### Observability

Every serious CDN stamps a cache-status header — `CF-Cache-Status`, `X-Cache: Hit from cloudfront`, Fastly's `X-Served-By`/`X-Cache` — with values like `HIT`, `MISS`, `EXPIRED`, `STALE`, `BYPASS`, `DYNAMIC`. Debugging workflow: curl the URL twice; if the second isn't a `HIT`, inspect response `Cache-Control`, cookie/`Vary` behavior, and cache-key config. Watch two ratios: **edge hit ratio** (user experience) and **origin offload** (requests that never reached origin — the shield's contribution). Track them **per path**, not globally: a 90% aggregate can hide a 0% API path.

> **Interview tip:** "How would you debug a low CDN hit ratio?" is a favorite practical probe. Answer as a funnel: is the response cacheable at all (Cache-Control/no-store/Set-Cookie)? → is the TTL long enough to be reused? → is the cache key fragmenting (query strings, cookies, Vary)? → is traffic too long-tail for the eviction window? That ordering shows operating experience.

## Variations & Alternatives

- **Pull vs push:** Pull (dominant) populates on first miss — zero deploy coordination, but first-request latency and origin exposure on cold keys. Push pre-places content (video platforms pre-positioning a release before launch) — predictable, but you manage placement and capacity.
- **Origin shield on/off:** shielding adds one hop on misses but collapses origin load and slashes egress cost — origin egress economics usually decide it. For S3-style origins billed per request+GB, a shield pays for itself quickly.
- **Private CDNs / ISP-embedded appliances:** Netflix Open Connect places its own caching appliances inside ISP networks and steers clients to them — the logical extreme where the "edge" sits within the last mile. The pattern: when one content type dominates your bytes, owning the cache tier beats renting it.
- **Multi-CDN:** route across two+ providers via DNS or RUM-based steering for resilience and price leverage — at the cost of maintaining feature parity (invalidation, signing, edge code) across providers, which in practice constrains you to the lowest common denominator.
- **Do-it-yourself tier:** a regional Varnish/NGINX layer in front of origin gives you shield-like collapse without a vendor — common as a *complement* (CDN → your cache layer → app), rarely a full replacement given PoP-footprint economics.

## Where It Shows Up in Interviews

- **The serving sentence of nearly every design:** images, video segments, JS/CSS bundles, static HTML. Expected fluency: what headers you set, what your cache key is, hit-ratio expectations (95%+ for static), and how invalidation works on deploy.
- **"A user in Australia complains your US-hosted app is slow"** — the classic latency-physics prompt: CDN for assets, edge TLS termination + route optimization for the API, and honest accounting of what still needs an origin round trip.
- **Flash-crowd and live-streaming designs:** tiered caching + request collapsing is the survival mechanism when 10M viewers request the same manifest and segments; pair it with the herd defenses from [Thundering Herd & Cache Stampede](/courses/system-design-patterns/caching-and-cdn/thundering-herd-and-cache-stampede/).
- **Private-content follow-up:** "How does the CDN serve paid videos only to subscribers?" → signed URLs/cookies with edge verification, not per-request auth callbacks.
- **Personalization trap:** "The page shows the user's name — can you still use the CDN?" → yes: cache the shell, fetch personal data client-side or stitch it with edge compute; never key the whole page on the session cookie.

## Trade-offs & Failure Modes

- **Cache-key cardinality explosions** are the CDN failure mode: query-string junk, cookie forwarding, or wide `Vary` headers silently zeroing hit ratios while dashboards stay green. Detector: per-path hit-ratio monitoring; fix: key normalization.
- **Purge propagation vs versioned URLs:** purges are eventually consistent across hundreds of PoPs (and browsers never see them at all). Deploys that change `app.js` in place will strand users on mixed versions — content hashing exists precisely to sidestep purge semantics.
- **Serving stale after origin change:** long TTLs without a purge/tag strategy mean your "quick fix" stays invisible for hours. Decide invalidation strategy *before* choosing TTLs, not after the incident.
- **Cold-cache exposure:** shields and collapsing hide true demand from your origin. A config error that busts caching (or a zone-wide purge) delivers the full herd to an origin sized for 5% of it — capacity-plan for cold cache, rate-limit at the edge as a backstop.
- **Anycast rerouting:** a BGP shift mid-connection lands packets on a different PoP that has no TCP state, resetting connections. Providers mitigate with tunneling/state-sharing; long-lived connections (websockets, gRPC streams) through anycast edges need reconnect logic regardless.
- **Negative caching:** caching a transient 500/404 for even 30 s turns a one-second origin blip into a 30-second global outage for that URL. Configure error-TTLs deliberately, and prefer `stale-if-error` (serve the last good copy during origin failures) so origin incidents degrade to staleness instead of errors.
- **Vendor lock-in at the edge:** VCL, Workers code, and surrogate-key schemes don't port. The more edge logic you write, the more your CDN is an application platform you can't leave cheaply.

> **Deep dive:** Shield-tier hit math: with 300 edge PoPs at 90% edge hit ratio and no shield, origin sees 300 independent miss streams — ~10% of global traffic. Add a shield with its own 90% hit ratio over that funneled miss stream and origin load drops to ~1% of global traffic — a 10× origin reduction from one extra tier. That multiplication argument is worth writing on the whiteboard.

## Interview Follow-up Questions

**Q: Your CDN hit ratio for image assets is 45%. Walk me through the diagnosis.**
A: Funnel: confirm responses are cacheable (no `Set-Cookie`/`no-store`, sane `Cache-Control`); check TTLs aren't seconds-short; then inspect the cache key for fragmentation — unstripped query params (utm junk), cookie keying, or a broad `Vary`. If the key is clean, check whether the catalog is so long-tail that objects are evicted before reuse — that's a shield/tiered-cache problem, not a header problem.

**Q: How do you CDN-cache a page that greets the user by name?**
A: Split the cacheable shell from the personal fragment: cache the HTML shell publicly and hydrate user data via a client-side API call, or stitch it at the edge with edge compute reading a session token. Never `Vary: Cookie` the whole page — that's one cache entry per user, i.e., no cache.

**Q: You deployed new JS but some users run the old app for hours. What went wrong and what's the fix?**
A: The bundle was served at a fixed URL (`/app.js`) with a long browser `max-age` — purging the CDN can't reach browser caches. Fix: content-hashed filenames with `immutable`, referenced by an HTML entry point that browsers revalidate (`no-cache`), so a deploy is just new URLs going live atomically.

**Q: Origin is down for 10 minutes. What does the CDN serve?**
A: With `stale-if-error` (or Fastly/Cloudflare serve-stale settings) the edge serves the last good cached copy past its TTL, so cacheable content rides out the outage as staleness; uncacheable/dynamic paths still fail and need graceful degradation in the app. This is one of the strongest availability arguments for maximizing the cacheable surface.

**Q: Anycast vs DNS-based routing — why did Cloudflare and Akamai choose differently?**
A: Anycast (Cloudflare): one IP everywhere, BGP picks the PoP — operationally simple, absorbs DDoS by spreading it across all PoPs, but routes by topology not latency. DNS mapping (Akamai): the mapping system picks a PoP per resolver using measurements — finer control and better for their enormous heterogeneous footprint, but dependent on resolver locality (ECS helps) and slower to react via DNS TTLs.

**Q: A product's price changes and it appears on 200 cached pages (listings, search, recommendations). Invalidate it.**
A: Surrogate keys: every response that renders product 123 is tagged `product-123` at origin; the price-change event issues one tag purge and all 200 URLs invalidate together in seconds. URL-by-URL purging can't even enumerate the affected pages; short TTLs alone leave a staleness window and raise origin load.

**Q: When would you *not* put a CDN in front of a service?**
A: Almost never for public traffic — even uncacheable APIs gain TLS-at-edge, route optimization, and DDoS absorption. Genuine exceptions: intra-datacenter/service-to-service traffic, strict data-residency regimes where edge termination in some jurisdictions is disallowed, and ultra-low-latency paths where the extra hop through a PoP exceeds direct-path latency (e.g., single-region trading APIs).

## Resources

- [How does a CDN work? — Cloudflare Learning Center](https://www.cloudflare.com/learning/cdn/what-is-a-cdn/) — the clearest zero-to-competent explanation of PoPs, caching, and anycast; also read the sibling article on anycast routing.
- [Fastly: Shielding documentation](https://www.fastly.com/documentation/guides/concepts/shielding/) — concrete origin-shield mechanics (designated shield PoP, request collapsing) from the vendor that popularized the term.
- [Netflix Open Connect overview](https://openconnect.netflix.com/en/) — the ISP-embedded private-CDN extreme; skim the appliance and peering docs to be able to cite it precisely.
- [The Akamai Network: A Platform for High-Performance Internet Applications (SIGOPS 2010)](https://groups.cs.umass.edu/ramesh/wp-content/uploads/sites/3/2019/03/The_akamai_network_-_a_platform_for_high-performance_internet_applications.pdf) — the canonical paper on DNS-based mapping and overlay routing; dated but still the best written description of a global CDN's architecture.
- [MDN: HTTP caching](https://developer.mozilla.org/en-US/docs/Web/HTTP/Caching) — precise semantics for `s-maxage`, `Vary`, and validation that CDN behavior is built on; pairs with the [HTTP & Browser Caching](/courses/system-design-patterns/caching-and-cdn/http-and-browser-caching/) chapter.
- [Amazon CloudFront: Serving private content with signed URLs and signed cookies](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/PrivateContent.html) — the reference implementation for the private-content pattern, including when to choose URLs vs cookies.
- [Cloudflare Workers: How Workers works](https://developers.cloudflare.com/workers/reference/how-workers-works/) — V8-isolate edge compute model; grounds the "what would you actually run at the edge" discussion.
