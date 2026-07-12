---
title: "Design an Image Hosting Service"
description: "Imgur/Flickr-scale image serving: upload pipeline, EXIF stripping, on-the-fly vs pre-computed resizing, content-hash dedup, and Haystack-style small-file storage."
order: 4
status: complete
chapterType: problem
difficulty: intermediate
tags: [object-storage, cdn, image-processing, dedup, haystack]
companies: [Meta, Pinterest, Adobe, Shopify, Flipkart, Imgur]
---

## Problem Statement

Design an Imgur/Flickr-style service: users upload images, get a shareable URL, and the world views them — in the right size and format for every device — with p99 latency under 100 ms globally. It's the media half of Instagram with the social graph removed, which makes it the cleanest interview vehicle for **byte-pipeline reasoning**: validation, transformation DAGs, content-addressed storage, and CDN strategy.

The two shaping facts: the workload is **read-dominated (~1000:1)**, and the corpus is **billions of small immutable files** — which breaks both naive filesystem storage (metadata overhead) and naive caching (you must never invalidate). Video is the same pipeline with 100× the compute and its own chapter: [Design YouTube](/courses/system-design/media-and-storage/design-youtube/).

> **Interview tip:** State the asymmetry in the first minute: "The write path is an async processing pipeline; the read path is a CDN with my origin behind it — the two share nothing but object storage and a metadata table." Then budget ~70% of your time on the read/serving side, because that's where the QPS is.

## Functional Requirements

- **Upload** an image (JPEG/PNG/GIF/WebP/HEIC, up to ~50 MB), receive a stable shareable URL.
- **Serve renditions**: thumbnail, small, medium, large, original — via URL, in the best format the client supports (WebP/AVIF negotiation).
- **Delete** an image; basic metadata (dimensions, format, size, upload time).
- **Safety**: strip EXIF/GPS by default; scan for malware and NSFW/CSAM before public serving.
- Named but out of scope: albums, comments, search, editing.

## Non-Functional Requirements

- **Read-dominated**: ~1000 reads per upload; serve p99 < 100 ms globally (CDN-dominated).
- **Durability**: originals at 11 nines — an upload acknowledged with 200 is never lost (delegate to [object storage](/courses/system-design/media-and-storage/design-object-storage/)).
- **Availability** 99.95% for reads; upload can degrade to "accepted, processing queued."
- **Freshness**: renditions available within seconds typically; a viral image must be servable *immediately* even if processing lags.
- **Cost**: storage and egress dominate; format choice (AVIF vs JPEG) is a line item worth millions at scale.

## Capacity Estimation

**Write path.**

```
Uploads: 10 M/day  →  10M ÷ 86,400 ≈ 116/s avg, ~350/s peak (3×)
Average original (12 MP phone JPEG): ~4 MB
Originals: 10M × 4 MB = 40 TB/day
Renditions: 4 sizes × modern codecs ≈ ~50% of original bytes ≈ +20 TB/day
Total new bytes ≈ 60 TB/day → ~22 PB/yr → 5-year corpus ≈ 110 PB logical
  (× 1.4 erasure-coding overhead ≈ 150 PB raw — see the object storage chapter)
Dedup (content hash) typically removes 10–20% of upload volume for
  meme/reshare-heavy services — real savings, plan for it but don't bank on it.
```

**Read path.**

```
Reads: 10M uploads × 1000 = 10 B image views/day ≈ 116 K QPS avg, ~300 K peak
Average served rendition: ~100 KB (thumbnails dominate request count)
Egress: 10¹⁰ × 100 KB = 1 PB/day ≈ 12 GB/s ≈ ~93 Gbps average
CDN hit ratio 95% (immutable URLs make this easy)
  → origin: 15 K QPS peak, ~5 Gbps — one modest cluster, thanks to the CDN
```

**Processing fleet.**

```
Per image: decode 12 MP + 4 resizes + encodes (JPEG/WebP cheap, AVIF dear)
  ≈ 5 CPU-seconds average across the format mix
10M/day × 5 CPU-s = 50M CPU-s/day ÷ 86,400 ≈ 580 cores average
Peak 3× + backlog headroom → ~2,000 cores in an autoscaled worker pool
```

**Metadata.**

```
5-year corpus: ~18 B images × ~500 B (ids, hashes, renditions, flags)
  ≈ 9 TB — fits a sharded relational/KV store; trivially cacheable.
The interesting metadata problem is per-FILE overhead in blob storage,
  not this table — see the Haystack deep dive.
```

## API Design

```
POST /v1/uploads                        → { upload_url, upload_token }
    // pre-signed URL: bytes go straight to object storage,
    // never through the API tier
PUT  {upload_url}   body: bytes         → 200 (durable at this point)
POST /v1/images     { upload_token, title? }
    → { image_id, status: processing, url: "https://i.example.com/a1b2c3" }

GET  /v1/images/{image_id}              → { status, metadata, renditions[] }
DELETE /v1/images/{image_id}            → 202   // async purge, see deep dive

// Serving (CDN-fronted, bypasses API tier entirely):
GET https://i.example.com/{content_hash}_{w}.{ext}
    e.g. /9f3ab2…_320.avif  /9f3ab2…_1280.webp  /9f3ab2…_orig.jpg
    Accept: image/avif,image/webp,*/*   +   Vary: Accept (if negotiating)
```

Two decisions to narrate: **uploads use pre-signed URLs** so application servers never proxy image bytes (same pattern as YouTube), and **serving URLs embed the content hash and rendition**, making every URL immutable → `Cache-Control: public, max-age=31536000, immutable` → the CDN never needs to revalidate.

## Data Model

```
images
  image_id (public, short)  | owner_id | content_hash (sha256)
  | status: processing|live|blocked | title | created_at

blobs                                   // one row per UNIQUE content
  content_hash | size | mime | width | height
  | ref_count  | scan_status: pending|clean|flagged
  | renditions[]: { width, format, bytes, blob_ref }

processing_jobs
  job_id | content_hash | dag_node (validate|strip|resize:320|encode:avif|scan)
  | state | attempt | worker_id | heartbeat_at
```

The split matters: `images` is the *user-visible* object (many images can point at one blob — that's dedup); `blobs` is the *physical* object keyed by content hash. Ref-counting lives on blobs: user deletes decrement; bytes are reclaimed only at zero. Immutability by construction: a "changed" image is a new hash, a new blob, new URLs.

> **Pitfall:** Deduping across users means a takedown of one user's upload must NOT delete the shared blob other users reference — but a *legal/CSAM* takedown must kill the blob for everyone regardless of ref-count. Model these as different operations (`unlink` vs `block hash`) or you'll fail the takedown follow-up.

## High-Level Design

```mermaid
flowchart LR
  U[Uploader] -->|pre-signed PUT| OS[(Object storage<br/>originals, content-hash keyed)]
  U -->|commit| API[API tier]
  API --> Q[[Job queue]]
  Q --> W[Worker pool<br/>validate, strip EXIF,<br/>resize DAG, scan]
  W --> OS2[(Object storage<br/>renditions)]
  W --> MD[(Metadata DB)]
  V[Viewer] --> CDN[CDN edge<br/>95% hit]
  CDN -->|miss| O[Origin: rendition router]
  O --> OS2
  O -.fallback: resize-on-read.-> OS
```

**Upload → processing pipeline.** After the pre-signed PUT lands, the commit call enqueues a job and returns immediately — the user has a URL while processing runs. Workers execute a small DAG per image:

1. **Validate**: sniff magic bytes (never trust extension/Content-Type), enforce dimension/size caps, and *re-encode* rather than pass through — decoding and re-encoding through a hardened library (with decompression-bomb limits) is the strongest defense against malformed-image exploits (ImageTragick-class bugs).
2. **Strip EXIF** — GPS coordinates in a public image is a privacy incident; keep orientation, drop the rest (optionally preserve a copy of original metadata privately for the owner).
3. **Resize DAG**: decode once → generate 1280 → derive 640/320/160 from the 1280 decode (cheaper than re-decoding the original per size) → encode each size in JPEG + WebP (+ AVIF for the top sizes, where byte savings justify encode cost).
4. **Scan** (malware, NSFW/CSAM hash-matching) — runs in parallel with resizing; publishing gates on it (deep dive below).

Failures retry per-node with idempotent, content-hash-keyed outputs — re-running a node overwrites the same key, so at-least-once execution is safe.

**Serving with format negotiation.** The client says what it can decode via the `Accept` header; either the CDN's edge logic rewrites the URL to the best variant (keeping cache keys explicit: hash × width × format), or origin negotiates with `Vary: Accept`. Explicit URLs + edge rewrite is the cleaner design — `Vary` fragments cache entries by raw header string.

| Format | Bytes vs JPEG | Encode cost | Decode support (2026) | Use |
|---|---|---|---|---|
| JPEG | baseline | 1× | universal | fallback, originals |
| WebP | ~-25–30% | ~2× | ~universal | default rendition |
| AVIF | ~-50% | ~10–20× | all modern browsers | top-traffic sizes |

**Pre-generated variants vs on-the-fly resizing** — the core cost/latency decision:

| | Pre-generate at upload | On-the-fly at request (behind CDN) |
|---|---|---|
| First-view latency | ~0 (already exists) | +100–500 ms on first request per variant |
| Compute cost | Every image × every variant — pay for the ~40% of images *never viewed* | Only variants actually requested |
| Storage cost | All renditions stored forever (~+50%) | Only hot renditions cached; near-zero durable storage |
| Flexibility | New size/format = backfill 18 B images | New size = ship config; old images get it lazily |
| Ops | Simple, static serving | Resizer fleet on the read path; must be protected by coalescing |
| Fits | Head content, known layouts (feed thumbnails) | Long tail, many client form factors, responsive `srcset` |

The senior answer is the **hybrid**: pre-generate the 3–4 sizes that serve 95% of traffic; run an on-the-fly resizer (sourcing from the 1280 rendition, not the original) behind the CDN for the tail — with request coalescing so a viral new size doesn't stampede the resizers (the same collapsed-forwarding logic from the [CDN chapter](/courses/system-design/media-and-storage/design-a-cdn/)).

```mermaid
sequenceDiagram
  participant V as Viewer
  participant CDN as CDN edge
  participant RR as Rendition router (origin)
  participant OS as Object storage
  participant RS as On-the-fly resizer
  V->>CDN: GET /9f3ab2_320.avif (miss)
  CDN->>RR: forward (coalesced per URL)
  RR->>OS: rendition exists?
  alt pre-generated
    OS-->>RR: bytes
  else tail variant
    RR->>RS: resize(9f3ab2, 320, avif) [coalesced]
    RS->>OS: fetch 1280 source → encode
    RS-->>RR: bytes (also written back to OS async)
  end
  RR-->>CDN: 200 + immutable cache headers
  CDN-->>V: bytes (cached ~forever)
```

## Deep Dives & Bottlenecks

**Billions of small files — the Haystack problem.** Store 18 B images as individual files (or even individual small objects) and metadata eats you: a POSIX read costs directory-entry + inode + data seeks (historically ~3 disk ops per read), and inodes/dirents alone add hundreds of bytes × billions of files that no RAM cache can hold. Meta's **Haystack** fix: append small images ("needles") into large ~100 GB log files, and keep an **in-memory index of just (key → file, offset, size) — ~10 bytes per needle**. Arithmetic: 18 B needles × 10 B = **180 GB of RAM fleet-wide** (a few GB per storage node) → every read is *one* seek. Deletes are tombstones; compaction reclaims space offline. Modern translation: this is exactly why object stores **pack small objects into extents** — if you build on S3, the packing happens below your API; if you build your own blob layer, Haystack is the design you're describing.

> **Deep dive:** Follow the lineage in the resources: Haystack (hot, replicated, IOPS-optimized) → f4 (warm, erasure-coded, 1.4× overhead) — images move from Haystack to f4 as their request rate ages. That is the small-file version of lifecycle tiering, and citing it by name is a strong signal.

**Viral image before renditions exist.** An image is uploaded and hits the front page in 10 seconds; the resize DAG hasn't finished. Rules: (1) the original is durable and addressable *at upload-ack time* — serving falls back original → nearest-larger rendition → requested size; (2) the on-the-fly resizer covers the gap with coalescing (first request per variant triggers one resize; thousands wait on it); (3) the job queue supports **priority promotion** — a spike in requests for a pending `content_hash` bumps its job to the front. Never respond 404 for an image whose original exists.

**Processing backlog.** A 20× upload spike (event, migration) turns the queue into hours of lag. Mitigations: autoscale workers on queue depth; split queues by cost class (AVIF encodes go to a separate low-priority queue — WebP renditions ship fast, AVIF trickles in later); shed load by deferring optional DAG nodes. Key property: user-visible availability never depends on the queue — only byte-efficiency does.

**Hotlink abuse.** Other sites embed your URLs; you pay egress for their traffic. Options ladder: `Referer`-based rules at the CDN edge (block/redirect known abusers — crude, spoofable, breaks some legit clients), **signed URLs with expiry** for private/paid content (HMAC of path + expiry, verified at edge — the real fix, at the cost of cacheability discipline: sign the *token*, keep the cache key tokenless), per-referrer rate/byte quotas from edge logs, and the business answer — watermark or serve a redirect page to hotlinkers. Say explicitly: public immutable URLs and strong hotlink control are in tension; pick per product surface.

**NSFW / malware / CSAM scanning.** Three different problems in one pipeline stage: (1) **malware/polyglot files** — killed by strict validation + re-encoding (a re-encoded JPEG can't carry the original's crafted payload); (2) **CSAM** — perceptual-hash matching (PhotoDNA-class) against curated hash lists, mandatory reporting, `block hash` overrides dedup ref-counts; (3) **NSFW classification** — an ML model producing a score → thresholds route to auto-block / human review / allow. Placement decision: **scan before public serving** (publish-gate) for CSAM/malware, but run the slower NSFW model async with retroactive takedown — gating every upload on a GPU model adds seconds of latency and a fleet you'll underutilize. State the compliance asymmetry: false-negative CSAM is catastrophic; false-positive NSFW is a support ticket.

**Deleting from an "immutable" system.** Delete = unlink `image_id` → decrement blob ref-count → if zero (or legal block): delete renditions from object storage **and purge the CDN** by URL/tag. Because URLs are content-hashed and cached "forever," takedown *requires* the CDN purge path to work (p99 seconds — the purge pipeline from the CDN chapter); until purge completes, the edge serves a ghost. For legal takedowns, also add the hash to an upload **blocklist** so the same bytes can't be re-uploaded to resurrect the URL.

## Trade-offs

| Decision | Chose | Cost accepted |
|---|---|---|
| Storage keying | Content-hash dedup with ref-counts | Delete complexity (unlink vs block); shared-blob takedown edge cases |
| Renditions | Hybrid: pre-generate top sizes + on-the-fly tail | Two serving paths; resizer fleet on the (tail) read path |
| Formats | JPEG + WebP default, AVIF for head traffic | ~10–20× encode cost on AVIF; format matrix in cache keys |
| URLs | Immutable, hash-based, cache-forever | Takedowns require reliable CDN purge; no in-place edits |
| Scanning | Publish-gate CSAM/malware; async NSFW | Retroactive NSFW takedowns; ghost-window until purge |
| Blob layer | Packed needles (Haystack-style) / managed object store | Compaction debt from deletes; in-memory index to operate |
| EXIF | Strip by default | Photographers lose metadata — offer opt-in preserve-for-owner |

## Interview Follow-up Questions

**"An image goes viral before renditions finish — what do users see?"**
The full-resolution original (durable since upload-ack) or the nearest larger rendition, while the on-the-fly resizer fills requested sizes with request coalescing — one resize per variant, thousands of waiters — and the queue promotes that image's DAG job. Users see slightly heavier bytes for a minute, never a 404.

**"Walk through a legal takedown, including CDN and dedup copies."**
Mark the blob `blocked` by content hash (overriding ref-counts), delete renditions from object storage, purge every rendition URL from the CDN by surrogate tag (seconds, with completion tracking), and add the hash to the upload blocklist so re-uploads of identical bytes are rejected at commit. Verify with a post-purge edge probe; report completion only after all PoPs ack.

**"When is on-the-fly resizing cheaper than pre-computing? Show reasoning."**
Compare expected compute+storage per image: pre-generation costs (all variants × encode) + (all variants stored × years), paid for 100% of images; on-the-fly costs encode × (variants actually requested) + cache storage, paid only for viewed images. With ~40% of images never viewed and long-tail sizes rarely hit, on-the-fly wins for the tail; for head content each pre-generated variant amortizes over millions of views, so compute rounds to zero per view. Hence the hybrid split at "sizes serving 95% of traffic."

**"Why key blobs by content hash instead of image ID?"**
Free dedup (identical re-uploads collapse to a ref-count bump — instant "upload"), immutability by construction (bytes at a URL can never change → `immutable` caching, no invalidation, trivially safe replication), and end-to-end integrity (the key *is* the checksum). The price is indirection (`images` → `blobs`) and the delete/takedown semantics handled above.

**"Why is storing these as files on a filesystem a problem? You said object storage exists."**
Billions of small files make per-file metadata the bottleneck: inode + dirent per image is hundreds of bytes and extra seeks per read that no cache can absorb at 18 B files. Haystack's answer — pack needles into large append-only files with a 10-byte-per-object RAM index — gets one-seek reads. Managed object stores solve the same problem internally (extent packing), which is why "just use S3" is acceptable *if* you can explain what S3 is doing for you.

**"How does format negotiation interact with CDN caching?"**
Negotiating via `Vary: Accept` fragments cache entries by raw header value and hides variants from cache math. Better: edge logic maps `Accept` → explicit variant URL (hash × width × format) so every cache entry is a distinct immutable URL — full hit ratio, no vary fragmentation, and analytics per format for free.

**"What breaks first at 10× traffic?"**
Reads: nothing interesting — CDN hit ratio holds and origin scales linearly on the 5% miss stream. The real risks are the processing queue at 10× uploads (autoscale + priority tiers), AVIF encode spend (defer/queue-split), and metadata hot rows for viral images (cache `blobs` rows; they're immutable, so cache-forever applies there too).

## Resources

- [Finding a Needle in Haystack: Facebook's Photo Storage (OSDI 2010)](https://www.usenix.org/legacy/event/osdi10/tech/full_papers/Beaver.pdf) — the canonical billions-of-small-files paper: needle format, in-memory index math, and why POSIX metadata was the bottleneck.
- [f4: Facebook's Warm BLOB Storage System (OSDI 2014)](https://www.usenix.org/system/files/conference/osdi14/osdi14-paper-muralidhar.pdf) — the sequel: how photos age out of Haystack into erasure-coded storage at 1.4× overhead; read the pair to nail lifecycle questions.
- [Real-time Resizing of Flickr Images Using GPUs (code.flickr.net)](https://code.flickr.net/2015/06/25/real-time-resizing-of-flickr-images-using-gpus/) — Flickr's production move from pre-generated to on-the-fly renditions, with the storage-savings numbers that motivated it.
- [Announcing Cloudflare Image Resizing (Cloudflare blog)](https://blog.cloudflare.com/announcing-cloudflare-image-resizing-simplifying-optimal-image-delivery/) — the resize-at-edge architecture: where the transform runs relative to the cache and how URLs encode variants.
- [AVIF has landed — Jake Archibald](https://jakearchibald.com/2020/avif-has-landed/) — the best hands-on comparison of AVIF vs WebP vs JPEG byte savings and encode costs, with real images.
- [Image CDNs (web.dev)](https://web.dev/articles/image-cdns) — concise reference for URL-based transformation APIs and format negotiation patterns used by imgix/Cloudinary-class services.
- [ImageTragick (CVE-2016-3714)](https://imagetragick.com/) — why "validate and re-encode through a hardened decoder" is a hard requirement: RCE via crafted images in the world's most popular processing library.
- [Lepton image compression: saving 22% losslessly (Dropbox Tech)](https://dropbox.tech/infrastructure/lepton-image-compression-saving-22-of-image-bandwidth-and-storage-at-dropbox) — what storage-side recompression at petabyte scale looks like when you own the blob layer.
