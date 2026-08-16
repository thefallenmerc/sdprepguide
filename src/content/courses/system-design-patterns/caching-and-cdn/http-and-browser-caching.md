---
title: "HTTP & Browser Caching"
description: "Cache-Control decoded, ETag/304 validation, the browser cache hierarchy, Vary footguns, and the hashed-asset deploy pattern."
order: 6
status: complete
chapterType: pattern
difficulty: beginner
tags: [http-caching, cache-control, etag, stale-while-revalidate, vary, bfcache, immutable]
companies: [Google, Cloudflare, Vercel, Mozilla]
---

## What & Why

The cheapest cache in any architecture is the one you don't run: the user's browser, plus every shared cache (CDN, corporate proxy) between them and you. A browser-cache hit costs **zero network, zero origin CPU, ~0 ms** — no Redis cluster will ever beat it. And the entire layer is controlled by a handful of response headers you emit once.

HTTP caching has exactly two modes, and keeping them straight organizes everything else:

- **Freshness** — "serve without asking." While a response is fresh (within `max-age`), the cache answers alone; the server is not consulted at all.
- **Validation** — "ask cheaply." When a response is stale, the cache revalidates with a conditional request; if unchanged, the server answers `304 Not Modified` with **no body** — you pay one small round trip instead of a re-download.

Full-stack and frontend-leaning system design interviews probe this because it's high-leverage, universal, and *routinely misconfigured* — and because it contains precision traps (`no-cache` ≠ don't cache) that instantly reveal whether a candidate knows the semantics or just the folklore. This chapter covers the client side; the shared-cache/CDN side is in [CDN Internals](/courses/system-design-patterns/caching-and-cdn/cdn-internals/).

## How It Works

### Cache-Control, directive by directive

| Directive | Actual meaning | Common misreading |
|---|---|---|
| `max-age=N` | Response is fresh for N seconds from when it was generated (minus `Age`) — cache may serve it with no server contact | "Browser will keep it for exactly N seconds" — caches may evict earlier, and may serve *stale* beyond N in some conditions unless `must-revalidate` |
| `s-maxage=N` | Like `max-age` but for **shared** caches only (CDN/proxy); overrides `max-age` there | Assuming it affects browsers — it never does |
| `no-cache` | **May store**, but must revalidate with the server before every use — "always ask first" | "Don't cache" — that's `no-store` |
| `no-store` | Never write this response to any cache, period | Using it "to be safe" everywhere — it forbids even the 304 optimization, forcing full re-downloads |
| `private` | Browser may cache; shared caches must not — for per-user responses | Omitting it on authenticated JSON, letting a CDN cache one user's data for another |
| `public` | Explicitly cacheable by shared caches (mostly needed to override defaults, e.g. responses to authorized requests) | Believing it's required for browser caching — it isn't |
| `must-revalidate` | Once stale, must not be served without successful revalidation (no serve-stale-on-error) | Thinking it means "revalidate every time" — that's `no-cache` |
| `immutable` | Won't change during freshness lifetime — skip revalidation even on user reload | Applying it to URLs whose content can change — users get stuck on old bytes |
| `stale-while-revalidate=N` | Serve the stale copy instantly for up to N seconds while refreshing in the background — latency of a hit, freshness one request behind | — |
| `stale-if-error=N` | Serve the stale copy if the origin errors — availability from your cache layer | — |

> **Pitfall:** The `no-cache` vs `no-store` confusion is the single most common trap in this area, and interviewers use it deliberately. `no-cache` stores freely and revalidates on every use (pairs beautifully with ETags for cheap 304s). `no-store` forbids storage entirely — right for banking pages and PII, wasteful anywhere else.

### Validation: conditional requests and 304

Freshness expiring doesn't mean re-downloading — it means asking cheaply. Two validator pairs:

- **`ETag` / `If-None-Match`** — an opaque version identifier (typically a content hash). Precise; supports "weak" validators (`W/"..."`) for semantically-equivalent content.
- **`Last-Modified` / `If-Modified-Since`** — timestamp-based; 1-second granularity, breaks if content changes twice in a second or mtimes are unreliable. ETag wins when both are present.

```mermaid
sequenceDiagram
    participant B as Browser cache
    participant S as Server

    B->>S: GET /api/products (first request)
    S-->>B: 200 OK + body<br/>ETag: "abc123", Cache-Control: max-age=60
    Note over B: 0–60s: fresh → served locally,<br/>no request sent at all
    Note over B: after 60s: stale → validate
    B->>S: GET /api/products<br/>If-None-Match: "abc123"
    alt unchanged
        S-->>B: 304 Not Modified (no body)
        Note over B: reuse cached body,<br/>freshness reset for 60s
    else changed
        S-->>B: 200 OK + new body, ETag: "def456"
    end
```

A 304 still costs one round trip of latency — validation makes responses *cheap*, not *free*. That's why the modern pattern (below) tries to make assets so immutable that validation itself is skipped.

### Heuristic caching: what happens when you set nothing

If a response has no explicit freshness but *does* have `Last-Modified`, caches are allowed to guess — the common heuristic is **10% of the time since last modification** (a file modified a year ago may be cached ~36 days). This is why teams that "never configured caching" get bug reports about stale content: the absence of headers is not the absence of caching. Emit explicit `Cache-Control` on everything, even if it's `no-store`.

### The browser's cache hierarchy

"The browser cache" is actually several layers, checked roughly in order:

| Layer | Scope & lifetime | Notes |
|---|---|---|
| **Memory cache** | Per-tab/renderer, dies with the tab | Same-navigation reuse (e.g., an image referenced twice); ignores most header nuance |
| **Service worker Cache API** | Per-origin, programmatic, persistent | *Your code* decides — can serve offline, ignore HTTP semantics entirely; the escape hatch when header semantics aren't enough |
| **HTTP disk cache** | Per-profile, persistent, header-governed | The layer this chapter's headers control; partitioned by top-level site in modern browsers (no cross-site cache leaks) |
| **Back/forward cache (bfcache)** | Full page snapshot (DOM + JS heap) for back/forward navigation | Instant restores; blocked by `unload` handlers and `Cache-Control: no-store` on the main document — a real reason to avoid blanket `no-store` |

### The modern deploy pattern: content-hashed assets

Every serious frontend build (Vite, webpack, Next.js) converges on the same two-tier policy:

- **Hashed assets** — `app.3f9c2b.js`, `chunk.9d21aa.css`: `Cache-Control: public, max-age=31536000, immutable`. The URL *is* the version; content change ⇒ new URL. Old versions can never be wrongly served, so a year-long TTL is safe and revalidation is skipped entirely.
- **The HTML entry point** — `/index.html`: `Cache-Control: no-cache` (or `max-age=0, must-revalidate`) + ETag. Every navigation revalidates the tiny HTML (a 304 most of the time); when you deploy, the new HTML references new hashed URLs and the whole app updates atomically.

Cache invalidation — the famous hard problem — is sidestepped rather than solved: **you never invalidate; you change the name.**

### Vary: correctness tool, cache-fragmentation footgun

`Vary: Accept-Encoding` tells caches that the response differs by that request header, so a gzip and a brotli copy are stored separately — necessary and cheap (a few variants). But cardinality is the same trap as CDN cache keys: `Vary: User-Agent` fragments into thousands of variants; `Vary: Cookie` makes every user (indeed, every cookie change) a separate cache entry — effectively disabling shared caching while *appearing* configured. If a response truly depends on the user, mark it `private` instead of varying a shared cache into uselessness.

**CORS interplay:** any endpoint serving multiple origins must send `Vary: Origin` whenever the response includes `Access-Control-Allow-Origin` — otherwise a cache can serve origin A's ACAO header to origin B and break (or, with credentialed responses and misconfiguration, leak) cross-origin access. Preflight responses have their own cache knob: `Access-Control-Max-Age` caches the preflight verdict so you don't pay an OPTIONS round trip per request.

> **Deep dive:** ETags across a load balancer: Apache's default ETag historically included inode numbers, and any per-node ETag generation (or per-node gzip differences) means node A's validator never matches node B's copy — every "revalidation" returns a full 200 and your 304 rate silently drops to ~0. Fix: derive ETags deterministically from content only, identically on every node. Check your 304 ratio; it's the observability signal for validation health.

## Variations & Alternatives

- **Service-worker-first caching:** the Cache API plus strategies like stale-while-revalidate or offline-first (Workbox implements the standard set) gives programmatic control beyond HTTP semantics — required for offline PWAs, at the cost of owning cache-update bugs yourself (a broken SW can pin users to an old app far worse than any header mistake).
- **Signed/immutable URL pattern beyond assets:** user-uploaded media served from hashed or versioned URLs (`/avatars/u123-v7.jpg`) gets the same never-invalidate property as build assets.
- **API caching with ETags:** GET endpoints that emit content-hash ETags let clients and intermediaries revalidate cheaply — valuable for large, slow-changing resources (config blobs, catalogs). For authenticated APIs use `private` + ETag; GitHub's API is the canonical public example (304s don't even count against rate limits).
- **`stale-while-revalidate` at each tier:** browsers support the directive; CDNs implement serve-stale semantics server-side; and the same idea inside your own Redis tier is the soft-TTL pattern from [Thundering Herd & Cache Stampede](/courses/system-design-patterns/caching-and-cdn/thundering-herd-and-cache-stampede/). One concept, three altitudes.
- **Doing nothing (heuristic caching)** is also an alternative — the one you must actively opt out of.

## Where It Shows Up in Interviews

- **Page-load optimization narratives** in frontend/full-stack loops: "How does the second visit get fast?" wants the two-tier policy (revalidated HTML + immutable hashed assets), not "we cache stuff."
- **The precision traps:** `no-cache` vs `no-store`, `max-age` vs `s-maxage`, "does `public` make browsers cache?" — thirty-second questions that grade exact knowledge.
- **Incident debugging:** "After deploy, some users see a broken app until they hard-refresh — why?" (long-TTL HTML pinning old bundle URLs) — you're expected to both diagnose and prescribe the hashed-asset pattern.
- **API design follow-ups:** when should a JSON GET emit ETags, what changes for authenticated responses (`private`, `Vary: Origin` if CORS), and why `no-store` on an API is usually overkill.
- **Full-stack designs with a CDN:** interviewers check you know which directives the CDN honors (`s-maxage`, surrogate headers) vs which reach the browser — the layering from [CDN Internals](/courses/system-design-patterns/caching-and-cdn/cdn-internals/).

> **Interview tip:** When asked for "the caching strategy," answer as a table by content class — HTML, hashed assets, images/media, authenticated API — each with its `Cache-Control` line and a one-clause reason. It's the fastest way to demonstrate command of the whole surface.

## Trade-offs & Failure Modes

- **Over-caching HTML:** a long-TTL app shell pins references to old hashed bundles; deploys don't take effect until users hard-refresh, and if old bundles were deleted from the server, the app hard-breaks. HTML must be revalidated (`no-cache`) or very-short-TTL.
- **Under-caching assets:** serving bundles with `no-store` (or no headers on a cache-hostile server) forces megabytes of re-download per navigation — the most common "why is repeat-visit slow" answer.
- **Privacy leaks via shared caches:** authenticated responses without `private`/`no-store` can be cached by a CDN or proxy and served to the next user. Any response derived from a session must carry `private` at minimum — this is a security review item, not just performance.
- **`Vary: Cookie` and wide `Vary`:** shared-cache hit ratio quietly collapses to ~0 while the config looks intentional. Same cardinality math as CDN cache keys.
- **ETag pitfalls:** generation cost on large dynamic responses (hashing the body per request), per-node inconsistency behind load balancers, and weak-vs-strong subtleties (strong validators are required for byte-range resumption).
- **Blanket `no-store`:** disables 304 validation *and* bfcache, hurting both bandwidth and back-button UX. Reserve it for genuinely sensitive documents.
- **Heuristic surprise:** header-less responses get cached anyway (≈10% of age), producing "we never told it to cache!" incidents. Explicit headers on every response class is the only stable state.
- **Clock skew:** `Expires` and `If-Modified-Since` are wall-clock-based and break under skew; prefer the relative `max-age` and opaque ETags.

## Interview Follow-up Questions

**Q: Give the exact header set for a SPA — HTML, hashed JS/CSS, and its authenticated JSON API.**
A: HTML: `Cache-Control: no-cache` + ETag (revalidate every navigation, usually a 304). Hashed assets: `Cache-Control: public, max-age=31536000, immutable` (URL is the version; never revalidate). Authenticated API: `Cache-Control: private, no-cache` + ETag — browser may store and revalidate cheaply, shared caches must not touch it.

**Q: Precisely — what's the difference between `no-cache` and `no-store`?**
A: `no-cache` allows storing but requires revalidation with the server before each reuse — the cached body is served only after a 304. `no-store` prohibits writing the response to cache at all, sacrificing 304s and bfcache; it's for sensitive content, not a general "disable caching" knob.

**Q: Walk me through what the browser sends on the second request for a stale resource and the two possible outcomes.**
A: It sends a conditional GET with `If-None-Match: <etag>` (and/or `If-Modified-Since`). Server: validator matches → `304 Not Modified`, empty body, browser reuses its copy and resets freshness; validator differs → full `200` with new body and new ETag.

**Q: Users report a broken app right after your deploy; a hard refresh fixes it. Diagnose and fix permanently.**
A: The HTML was cached with a real `max-age`, so stale HTML kept referencing old hashed bundle URLs (some possibly deleted) — mixed old/new versions. Fix: HTML to `no-cache` + ETag so every navigation revalidates, keep hashed assets `immutable`, and retain old bundles for a deploy overlap window.

**Q: Why is `Vary: Cookie` on a cached page almost always wrong, and what do you do instead?**
A: Nearly every user (and every cookie mutation — analytics IDs included) creates a distinct variant, so the shared cache stores everything and hits nothing. If content is truly per-user, mark it `private`; if only a fragment is personal, cache the shell publicly and personalize client-side or at the edge.

**Q: When do ETags stop working behind a load balancer, and how would you notice?**
A: When nodes generate validators from node-local state (inodes, mtimes, per-node compression), node B never matches node A's ETag and every revalidation returns a full 200. You notice via a near-zero 304 ratio in logs; fix by deriving ETags purely from content, identically across nodes.

**Q: What does `stale-while-revalidate` buy over plain `max-age`, and where does the same idea reappear server-side?**
A: After expiry it serves the stale copy instantly while refreshing in the background — users always get cache-hit latency and freshness lags by at most one request, instead of someone eating the refresh latency at expiry. The same pattern is CDN serve-stale config and the soft-TTL/background-refresh defense in your own cache tier.

**Q: You set no caching headers at all. What actually happens?**
A: With a `Last-Modified` present, caches apply heuristic freshness — commonly 10% of the resource's age — so old files may be served stale for days without any instruction from you. The lesson: emit explicit `Cache-Control` on every response class, because default ≠ uncached.

## Resources

- [MDN: HTTP caching](https://developer.mozilla.org/en-US/docs/Web/HTTP/Caching) — the single best conceptual reference: freshness vs validation, heuristic caching, and `Vary`, with exact semantics.
- [RFC 9111 — HTTP Caching](https://www.rfc-editor.org/rfc/rfc9111.html) — the normative spec; skim §3 (storing), §4 (constructing responses from caches), and §5.2 (Cache-Control) to be able to settle any directive argument from the source.
- [web.dev: Love your cache / HTTP cache guide](https://web.dev/articles/http-cache) — Google's practical decision tree ending in exactly the hashed-assets + revalidated-HTML policy; the fastest read to internalize the modern default.
- [Jake Archibald: Caching best practices & max-age gotchas](https://jakearchibald.com/2016/caching-best-practices/) — the canonical essay on why "max-age on mutable content" causes mixed-version deploy bugs; the stale-bundle interview question, in blog form.
- [web.dev: Back/forward cache](https://web.dev/articles/bfcache) — what bfcache snapshots, what blocks it (`unload`, `no-store`), and why it matters for perceived performance.
- [MDN: Vary header](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Vary) — short, precise treatment of variant selection and the fragmentation trade-off, including the CORS `Vary: Origin` requirement.
- [GitHub REST API: conditional requests](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api#use-conditional-requests-if-appropriate) — a production API using ETags/304s at scale (304s don't count against rate limits) — the concrete example to cite for API-side validation.
- [Chrome for Developers: bfcache & HTTP cache partitioning notes](https://developer.chrome.com/blog/http-cache-partitioning) — why the disk cache is partitioned by top-level site and what that changed about cross-site caching assumptions.
