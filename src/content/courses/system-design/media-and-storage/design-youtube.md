---
title: "Design YouTube"
description: "Video at planetary scale: resumable uploads, DAG transcoding pipelines, HLS/DASH adaptive streaming, multi-CDN egress, and view-count architecture."
order: 1
status: complete
chapterType: problem
difficulty: advanced
tags: [video, transcoding, cdn, streaming, dag-pipeline]
companies: [Google, Netflix, Meta]
---

## Problem Statement

Design a video-sharing platform at YouTube scale: creators upload roughly 500 hours of video every minute, and viewers watch over a billion hours a day on everything from fiber-connected TVs to 2G phones. The system must ingest arbitrary source formats, transcode them into a ladder of resolutions and codecs, and stream them with startup times under a second — while the storage bill and the egress bill each try to bankrupt you.

The two defining asymmetries: **writes are heavy but rare, reads are light but astronomically frequent** (watch:upload ≈ 1,400:1 by hours), and **a tiny head of videos gets most views while an endless tail gets almost none**. Every major design decision — CDN strategy, storage tiering, encoding effort — falls out of these two facts.

> **Interview tip:** Frame the design as three nearly independent systems joined by metadata: an **upload/processing pipeline** (async, throughput-oriented), a **serving path** (latency-oriented, CDN-dominated), and a **metadata/engagement plane**. Interviewers reward candidates who decouple them explicitly instead of drawing one monolith.

## Functional Requirements

- **Upload**: creators upload videos up to hours long and tens of GB, from unreliable connections — uploads must survive interruption and resume.
- **Process**: transcode every upload into multiple resolutions (240p → 4K) and codecs (H.264, VP9/AV1), generate thumbnails, extract metadata.
- **Watch**: play any video with fast startup, minimal rebuffering, and quality that adapts to the viewer's bandwidth mid-stream.
- **Metadata & engagement**: titles, descriptions, search-indexable metadata, view counts, likes, comments (comments/search designs referenced, not detailed here).
- **Status feedback**: creator sees upload → processing → live states; low resolutions can go live before high ones finish.

Out of scope (state it): recommendations, live streaming, monetization/ads.

## Non-Functional Requirements

- **Durability**: an uploaded master is never lost — 11-nines-style object storage durability.
- **Availability** for playback ≥ 99.95%; upload pipeline can degrade to "queued, processing delayed" without user-facing failure.
- **Playback latency**: startup < 1 s on good networks; rebuffer ratio < 1%.
- **Processing latency**: a typical 10-minute video playable within minutes of upload, not hours.
- **Scale**: 500 hours uploaded/min; > 1 B watch-hours/day; global audience.
- **Cost-awareness** is a first-class NFR: egress bandwidth and cold storage dominate; the design must exploit the popularity skew.

## Capacity Estimation

Show every step; the numbers drive the architecture.

**Ingest storage.**

```
Upload rate: 500 hours/min × 1,440 min/day = 720,000 hours of video/day
Source quality ≈ 1080p at ~10 Mbps ≈ 4.5 GB/hour
Raw masters:   720,000 h/day × 4.5 GB/h ≈ 3.2 PB/day
```

**Transcoded renditions.** The encoding ladder (240p ≈ 0.3, 360p ≈ 0.5, 480p ≈ 1, 720p ≈ 2.5, 1080p ≈ 4.5 Mbps) sums to ~9 Mbps — roughly the source bitrate again:

```
Renditions ≈ another ~3 PB/day
Total new storage ≈ 6–7 PB/day  →  ~2.4 exabytes/year (before replication)
```

That yearly exabyte figure is why cold-tiering the long tail is mandatory, not optional.

**Egress bandwidth.**

```
1 B watch-hours/day at blended ~2 Mbps (device/quality mix):
1 × 10⁹ h × 3,600 s × 2 Mb/s = 7.2 × 10¹² Mb/day ≈ 900 PB/day egress
Average bandwidth: 7.2 × 10¹⁸ bits ÷ 86,400 s ≈ 83 Tbps
Peak ≈ 2× ≈ 170 Tbps
```

No origin cluster serves 170 Tbps. This single number *forces* a CDN-first serving design where the origin sees only cache misses.

**Read:write ratio.**

```
1,000,000,000 watch-hours ÷ 720,000 upload-hours ≈ 1,400 : 1
```

**Transcode compute.** Rule of thumb: ~1× realtime per core-equivalent per rendition with software H.264/VP9 at these settings; 720,000 h/day × ~5 renditions ≈ 3.6 M compute-hours/day ≈ **150 K cores continuously** — the justification for an elastic worker fleet (and eventually custom silicon: YouTube built the Argos VCU for exactly this).

## API Design

```
POST /v1/videos                     → { video_id, upload_url, upload_id }
    body: { title, description, tags[], visibility }
    // creates metadata shell; returns pre-signed, resumable upload session

PUT  {upload_url}  (chunked)
    headers: Content-Range: bytes 0-8388607/‹total›
    // client uploads 8–16 MB chunks directly to blob storage; retry per chunk

GET  /v1/videos/{id}/upload-status  → { received_bytes }   // resume point
GET  /v1/videos/{id}                → { metadata, status: uploading|processing|live }
GET  /v1/videos/{id}/manifest.m3u8  → HLS master playlist (per-rendition playlists → CDN segment URLs)
POST /v1/videos/{id}/view-beacon    → 204   // playback heartbeat for view counting
```

Two things to call out: uploads go **directly to object storage via pre-signed URLs** — application servers never proxy video bytes — and playback is **plain HTTPS GETs of small files** (manifests + segments), which is what makes CDN caching trivial.

## Data Model

```
videos
  video_id | uploader_id | title | description | status | duration
  master_blob_ref | created_at | visibility

renditions
  video_id | rendition_id | resolution | codec | bitrate
  manifest_ref | segment_prefix | status      // per-rendition go-live

upload_sessions
  upload_id | video_id | chunk_map (bitmap) | expires_at

transcode_jobs
  job_id | video_id | dag_node (split|encode:1080p:vp9|merge|thumbnail) 
  | state | attempt | worker_id | heartbeat_at

video_stats (write-hot, kept separate from videos)
  video_id | view_count | like_count      // updated by batch flusher, not per event
```

Metadata (videos, renditions) is small — a few KB per video, ~10 TB total for billions of videos — and fits a sharded MySQL/Spanner-style store (shard by `video_id`). Video bytes live exclusively in object storage (GCS/S3 equivalent). Keeping `video_stats` in a separate row/table prevents view-count churn from invalidating cached metadata rows.

## High-Level Design

```mermaid
flowchart LR
  C[Creator client] -->|1. create video| API[Upload service]
  API --> MDB[(Metadata DB)]
  C -->|2. chunked PUTs, pre-signed| RAW[(Raw blob store)]
  RAW -->|3. upload complete event| Q[[Job queue]]
  Q --> SCHED[Transcode scheduler]
  SCHED --> W1[Worker pool: split/encode/merge]
  W1 --> ENC[(Encoded segments store)]
  W1 --> MDB
  ENC --> ORIGIN[Origin shield]
  ORIGIN --> CDN[Multi-CDN edge]
  CDN --> V[Viewer player]
  V -->|manifest + segments| CDN
  V -->|view beacons| STATS[Stats pipeline]
  STATS --> MDB
```

**Upload path.** The client creates the video record, then uploads fixed-size chunks (8–16 MB) straight to blob storage with per-chunk checksums and retries; a chunk bitmap in `upload_sessions` makes resume trivial (ask for `upload-status`, send only missing chunks). On final chunk, the store emits an event onto the job queue — the pipeline is event-driven from here, and the creator's HTTP interaction is already over.

**Transcoding as a DAG.** Transcoding one video is a fan-out/fan-in graph, not one job:

```mermaid
flowchart TB
  U[Master upload complete] --> P[Probe & validate]
  P --> S[Split into ~10 s GOP-aligned chunks]
  S --> E1[Encode chunks: H.264 ladder]
  S --> E2[Encode chunks: VP9/AV1 ladder]
  S --> A[Audio encode: AAC/Opus]
  P --> T[Thumbnails + storyboard sprites]
  E1 --> M1[Merge/package + manifests]
  E2 --> M2[Merge/package + manifests]
  A --> M1
  A --> M2
  M1 --> L[Mark renditions live]
  M2 --> L
  T --> L
```

The scheduler walks this DAG: **split** the master into ~10-second, keyframe-aligned chunks; **fan out** chunk-encodes across the worker pool (a 2-hour video becomes ~720 independent chunk jobs, so wall-clock time ≈ one chunk's encode time plus queueing — minutes, not hours); **merge/package** per rendition; publish manifests. Workers are stateless, pull from priority queues, checkpoint per chunk, and heartbeat; a dead worker's chunk is simply re-queued (encodes are idempotent — same input chunk, same settings, same output).

Priorities matter: 360p/H.264 for a new upload from a 10M-subscriber channel outranks AV1 re-encodes of tail videos. Serve "video is live in 360p, HD still processing" rather than blocking on the full ladder — and run expensive AV1 encodes *only* for videos that prove popular, since encode cost is paid once but bandwidth savings scale with views.

**Adaptive bitrate streaming (HLS/DASH).** Each rendition is packaged into ~2–10 s segments plus playlists. The player fetches the master manifest, measures its own throughput, and picks a rendition **per segment** — switching quality mid-stream with no server involvement. The server side is static files; all adaptation intelligence lives in the client. Startup trick: begin at a low rendition for instant first frame, ramp up as the buffer fills.

```
master.m3u8
  #EXT-X-STREAM-INF: BANDWIDTH=1200000, RESOLUTION=640x480   → 480p/prog.m3u8
  #EXT-X-STREAM-INF: BANDWIDTH=2800000, RESOLUTION=1280x720  → 720p/prog.m3u8
480p/prog.m3u8
  #EXTINF:4.0  seg00001.ts
  #EXTINF:4.0  seg00002.ts ...
```

**CDN strategy.** The 170 Tbps peak is served almost entirely from edges. Segments are immutable (content-addressed URLs, `Cache-Control: immutable`) — the ideal cacheable object. Layered caching: edge PoPs → regional **origin shields** that collapse concurrent misses (request coalescing) → blob-store origin. The popularity skew does the rest: a small percent of videos serve the vast majority of watch time, so edge hit rates run very high on trending content. Add **predictive pre-warming** — push a rising video's low/mid renditions to edges in regions where it's trending before the peak, and pre-position new uploads from top creators. Run **multi-CDN** (own edge network — YouTube uses Google Global Cache boxes inside ISPs — plus commercial CDNs) with client-reported QoE steering traffic per region and per ISP.

**View counts.** A billion watch-hours/day means ~10⁵–10⁶ view events/s — never a per-event DB increment. Players send beacons → a log/stream (Kafka-style) → stream aggregator sums per `video_id` over short windows → flusher applies one `UPDATE ... SET view_count = view_count + N` per video per interval, turning millions of increments into thousands. Displayed counts are eventually consistent (hence the famously "frozen" counters on viral videos); the *exact* count is reconciled by batch jobs that also apply anti-spam filtering before counts become "real" for monetization.

> **Pitfall:** Counting a view when the manifest is fetched. Views need playback heartbeats (e.g., N seconds actually watched) or bots and prefetching inflate counts; the fraud-filtering pass is why analytics counts can lag and differ from the watch-page number.

## Deep Dives & Bottlenecks

**Thumbnail generation and serving.** Thumbnails are a sneaky read hotspot: a homepage render fetches ~50 thumbnails, so thumbnail QPS exceeds video QPS by orders of magnitude — but each is a few KB. Generate candidates in the DAG (frame extraction + creator upload), store WebP/AVIF variants at several sizes, and serve through the CDN with long TTLs; storyboard sprite-sheets (the scrub-preview grid) are generated in the same DAG node. This is a classic "many tiny objects" problem: pack them and let edge caches absorb it.

**Deduplication.** Re-uploads are rampant. Exact-duplicate detection (chunk/file hashing at upload) is cheap and saves storage before transcode. Near-duplicate detection needs perceptual fingerprints — sampled-frame perceptual hashes plus audio fingerprints — matched against an index, catching re-encodes, crops, and mirrored uploads. Run it post-upload, pre-publish; flag rather than auto-block, because fair-use and false positives make this a policy pipeline, not just an infra one.

**Copyright / Content ID (overview).** Content ID generalizes near-dup detection: rights holders submit reference files; the system fingerprints every upload (video + audio separately) and scans against the reference index; matches trigger the owner's chosen policy — block, track, or **monetize** (the economically dominant choice). Architecturally it's a massive streaming similarity-search: billions of fingerprints, sublinear index (LSH-style), and asynchronous — a video can go live and be claimed minutes later.

> **Deep dive:** Audio and video fingerprints are matched independently on purpose — a gameplay clip with copyrighted background music must match on audio alone, and a re-scored movie clip on video alone. Partial-segment matches (30 s inside a 3-hour stream) are the hard case and drive the index design.

**Long-tail cold storage.** Views follow a power law, and videos cool with age — but "cold" never means deletable, and any video can resurrect. Tier by access: hot (SSD-backed, CDN-fed) → warm (standard object storage) → cold (archive-class: erasure-coded, high-latency, cheapest media). Keep *low renditions* of everything warm so a cold-tier video still starts playing at 360p instantly while HD segments are recalled; a resurrection (old video goes viral) triggers automatic promotion and even re-encoding with modern codecs. With ~2.4 EB/year accreting, the difference between archive-class and standard storage pricing is nine figures a year — say this out loud in the interview.

**Transcode fleet hot spots.** A single 12-hour 8K upload can't be allowed to starve thousands of normal videos: cap per-video parallelism, run separate queues by job size class, and schedule the batch/re-encode tier on preemptible capacity — encode chunks checkpoint cheaply, so preemption costs one chunk of rework.

## Trade-offs

| Decision | Chosen | Alternative | Why |
|---|---|---|---|
| Upload transport | Chunked/resumable to blob store via pre-signed URLs | Single PUT through app servers | Survives flaky links; app tier never touches video bytes; per-chunk retry |
| Transcode granularity | Chunk-level DAG fan-out | Whole-file per-rendition jobs | Minutes vs hours for long videos; cheap retries; utilizes elastic fleet |
| Streaming | HLS/DASH segments over HTTPS | RTMP/custom streaming servers | Plain cacheable GETs → CDN does the heavy lifting; client-side adaptation |
| Codec strategy | Popularity-gated (AV1 only for hot videos) | Full ladder for everything | Encode cost is per-video, bandwidth savings scale with views |
| View counts | Batched stream aggregation, eventually consistent | Per-view atomic increment | 10⁶ events/s would hot-row the DB; staleness is acceptable |
| Storage | Tiered hot/warm/archive by access | Uniform storage class | ~EB/year growth makes uniform pricing untenable; tail is rarely read |
| CDN | Multi-CDN + ISP-embedded caches + pre-warming | Single commercial CDN | 170 Tbps peak, per-ISP QoE, negotiating leverage, blast-radius isolation |
| Availability model | Progressive go-live (low renditions first) | Publish only when full ladder done | Creator sees value in minutes; HD trails by design |

## Interview Follow-up Questions

**"A creator's upload dies at 80% on hotel Wi-Fi. What happens when they retry?"**
The client asks `upload-status`, gets the chunk bitmap's resume point, and re-sends only missing chunks — each chunk is checksummed and idempotent, so a duplicate chunk PUT is a no-op. Worst case lost work is one chunk (~8–16 MB), not 80% of a 10 GB file.

**"Why 2–10 second segments? Why not 1 s or 60 s?"**
Segment length trades adaptation agility and startup speed (shorter = faster quality switches, smaller first-frame fetch) against overhead (more requests, more manifest entries, worse compression from more frequent keyframes). ~4–6 s is the industry sweet spot for VOD; low-latency live pushes shorter with partial segments.

**"How do you make a just-uploaded video watchable in under 5 minutes?"**
Chunk-level parallel encoding makes wall-clock ≈ one chunk's encode time; priority queues put the 360p/480p H.264 renditions first; renditions go live independently so the manifest initially lists only finished ladders. The expensive VP9/AV1 passes run later at lower priority.

**"A video goes from 100 to 10 M views/hour in one region. Walk through the system's response."**
Edge caches absorb most of it organically (immutable segments, request coalescing at the origin shield prevents a miss storm). Trending detection pre-warms additional PoPs and neighboring regions, stats aggregation windows keep the counter DB write rate flat regardless of view rate, and if the video was on cold tier, promotion to hot storage triggers on the first access spike.

**"How would you count views 'exactly' for payments while showing counts instantly?"**
Two paths off one event log: a low-latency stream aggregation gives the approximate public counter, and a batch pipeline replays the same log with dedup, bot filtering, and watch-time validation to produce the authoritative monetization numbers. Same source of truth, different latency/accuracy points — a lambda-style split.

**"Where's the single most expensive line item, and how do you cut it?"**
Egress bandwidth (~900 PB/day). Cut it with better codecs on popular content (AV1 saves ~30%+ over H.264 — popularity-gated so encode spend targets watch-time), ISP-embedded edge caches that keep traffic off transit, and per-title/per-chunk encoding optimization (Netflix's approach) so easy content isn't over-bitrated.

**"Do you need strong consistency anywhere in this design?"**
Very little: upload-session chunk state (to avoid corrupt assembly) and rendition go-live flags (a manifest must never reference missing segments) want read-after-write within their shard. Everything viewer-facing — counts, metadata edits, even publish propagation — tolerates seconds of eventual consistency.

**"Why not peer-to-peer delivery to cut egress?"**
P2P helps only when many peers watch the same content simultaneously (live events); VOD's long tail has poor peer overlap, mobile viewers can't seed (battery/data), and QoE control disappears. ISP-embedded caches capture most of the same transit savings without the client complexity.

## Resources

- [High Quality Video Encoding at Scale — Netflix Tech Blog](https://netflixtechblog.com/high-quality-video-encoding-at-scale-d159db052746) — the reference description of chunk-parallel encoding pipelines in production; directly mirrors the DAG design above.
- [Per-Title Encode Optimization — Netflix Tech Blog](https://netflixtechblog.com/per-title-encode-optimization-7e99442b62a2) — why a fixed bitrate ladder wastes bandwidth and how per-content ladders are chosen; a great "senior twist" to volunteer.
- [RFC 8216 — HTTP Live Streaming (HLS)](https://datatracker.ietf.org/doc/html/rfc8216) — the actual manifest/segment spec; skim it once so `#EXT-X-STREAM-INF` isn't hand-waving in your interview.
- [YouTube Architecture — High Scalability](http://highscalability.com/youtube-architecture) — the classic early-YouTube scaling writeup (sharding, thumbnails-as-hotspot); dated but the bottleneck lessons still transfer.
- [Design YouTube — ByteByteGo / Alex Xu](https://bytebytego.com/courses/system-design-interview/design-youtube) — a tight interview-format treatment of the same problem, useful for pacing the 45-minute narrative.
- [Reimagining Video Infrastructure to Empower YouTube — YouTube Official Blog](https://blog.youtube/inside-youtube/new-era-video-infrastructure/) — introduces Argos, YouTube's custom transcoding chip, grounding the "150 K cores of encode" math in what Google actually built.
- [How Content ID Works — YouTube Help](https://support.google.com/youtube/answer/2797370) — the authoritative description of reference files, match policies, and claims for the copyright deep dive.
- [HTTP Live Streaming — Apple Developer Documentation](https://developer.apple.com/documentation/http-live-streaming) — practical authoring guidelines (segment durations, ladder recommendations) that put real numbers behind ABR choices.
