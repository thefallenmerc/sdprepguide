---
title: "Design Live Streaming (Twitch / Hotstar)"
description: "One-to-millions live video: RTMP/SRT ingest, real-time transcode ladders, HLS vs LL-HLS vs WebRTC, CDN fan-out for 10M-viewer events, and match-start thundering herds."
order: 5
status: complete
chapterType: problem
difficulty: advanced
tags: [live-streaming, hls, transcoding, cdn, low-latency]
companies: [Amazon, Google, Hotstar, Meta, Netflix, Disney]
---

## Problem Statement

Design a live video platform: a broadcaster streams once, and millions watch *live* — with seconds, not minutes, of delay. Two flavors bound the problem: **Twitch** (hundreds of thousands of concurrent small channels, interactivity matters, ~2–5 s latency) and **Hotstar** (a handful of enormous events — a cricket final peaking past 25 M concurrent viewers — where sheer egress and spike survival dominate).

Position it against its neighbors, because interviewers will: **VOD** ([YouTube](/courses/system-design/media-and-storage/design-youtube/)) pre-processes video offline with minutes of pipeline latency and serves immutable files — the hard part is the processing DAG and long-tail storage. **Conferencing** (Zoom) is many-to-many, sub-300 ms, and sacrifices quality and scale for interactivity. Live streaming is the third regime: **one-to-millions, real-time processing, seconds of latency** — you inherit VOD's delivery stack (HTTP segments over CDNs) but must run the entire transcode pipeline in real time, and the audience arrives all at once instead of spread over months.

## Functional Requirements

- Broadcaster ingest over RTMP or SRT with a stream key; stream goes live within seconds.
- Viewer playback with adaptive bitrate on web, mobile, and TVs; auto-recovery from network dips.
- Live DVR: pause, and seek back up to N hours within the live window.
- Concurrent-viewer counts (approximate is fine) surfaced to broadcaster and viewers.
- Chat/live reactions — named as a separate system; see [Design Live Comments](/courses/system-design/messaging-and-realtime/design-live-comments/) for the fan-out design. Here we only reserve capacity and an event bus for it.
- Regional rights enforcement (geo-blocking) for licensed events.

## Non-Functional Requirements

- **Latency tiers**: standard ~10–30 s (HLS), low-latency ~3–5 s (LL-HLS) for interactive streams; be explicit that sub-second is a different protocol family (WebRTC) with different economics.
- **Scale**: 100 K concurrent broadcasters (Twitch mode); 10 M+ concurrent viewers on a single event (Hotstar mode).
- **Broadcaster resilience**: a transcoder or ingest node dying must not end the stream — viewers see at worst a few seconds of stall.
- **Availability over consistency** everywhere except entitlement checks; a slightly stale manifest is fine, an unauthorized free view of a rights-locked match is not.
- Cost-awareness: egress is the dominant cost; the design must keep >95% of bytes served from CDN edge.

## Capacity Estimation

**Ingest (Twitch mode):** 100 K live channels × 6 Mbps source = **600 Gbps ingest** — trivial next to egress, but it must land on PoPs *near broadcasters* (first-mile loss is the #1 quality killer; hence ingest PoPs + backbone, not raw internet to origin).

**Transcode:** each live channel needs a real-time ladder — say 1080p60 source → {1080p, 720p, 480p, 360p, 160p}. On CPU (x264 fast presets) that's ~2 dedicated servers per channel-ladder; on GPU/ASIC (NVENC-class), ~1 GPU handles a full ladder. 100 K channels ⇒ **~100 K GPU-equivalents if you transcode everyone** — which is why Twitch historically transcoded only partner channels and passed everyone else through source-only. State that policy lever; it's a real cost decision, not trivia.

**Egress (Hotstar mode) — the number that forces the whole architecture:**

- 10 M concurrent viewers × 4 Mbps average rendition = **40 Tbps**.
- One origin, or even one data center, is absurd at 40 Tbps (a big origin NIC farm gives you maybe 1–2 Tbps). A single CDN routinely commits 10–30 Tbps regionally ⇒ **multi-CDN is forced by arithmetic, not preference**.
- Per-CDN split: 3 CDNs at ~13 Tbps each, weighted by region and renegotiated live based on QoS telemetry.

**Origin offload math:** a 4 s segment at 4 Mbps ≈ 2 MB. 10 M viewers each fetch it once = 20 TB of demand per segment interval — but it's the *same* ~5 rendition files. With request coalescing, the origin serves each segment **once per CDN per rendition ≈ 15 fetches (~30 MB) per 4 s**, an offload ratio of ~99.9998%. This asymmetry — millions of identical reads of a file that's seconds old — is the entire reason HTTP segment delivery beats stateful streaming at scale.

**Manifest QPS:** LL-HLS players refresh playlists ~1/s ⇒ 10 M viewers ≈ **10 M RPS of tiny manifest GETs at edge**. Manifests must be edge-generated or micro-cached (0.5–1 s TTL) — an origin-served manifest at this rate is the classic self-inflicted DDoS.

**DVR storage:** 2-hour window × 5 renditions × ~2 Mbps avg ≈ 9 GB per stream — negligible; keep it in origin object storage, no design drama.

## API Design

```
-- Broadcaster
POST /streams                     → { stream_id, stream_key, ingest_urls[] }
     rtmps://ingest-{pop}.example.com/app/{stream_key}
POST /streams/{id}/keys/rotate    → new key (old grace period 60 s)

-- Viewer
GET  /watch/{stream_id}/master.m3u8         → rendition ladder (signed, geo-checked)
GET  /{stream_id}/{rendition}/seg_{n}.m4s   → CDN-served media segment
GET  /streams/{id}/stats                    → { ccu_estimate, started_at, dvr_window }
```

The entitlement check (auth, geo, subscription) happens **once, at manifest issuance**, returning short-lived signed URLs (or a signed cookie/token the CDN validates) — never per-segment against the origin. Segments themselves are anonymous cacheable objects; that separation is what lets the CDN do all the work.

## Data Model

Mostly ephemeral state and immutable media objects — call out that there is no big relational core here:

```
streams(stream_id, channel_id, stream_key_hash, state,      -- key stored hashed
        started_at, ingest_pop, transcoder_assignment)
segments: object store + edge cache                          -- /{stream}/{rendition}/seg_{n}.m4s
manifests: generated per request at edge                     -- window of last K segments (+DVR)
entitlements(user_id, event_id, region, expires_at)          -- read-heavy, cache 60 s
ccu: per-edge HyperLogLog sketches → merged every 2 s        -- approximate by design
vod_archive(stream_id, ...)                                  -- segments promoted to VOD post-stream
```

Segments are **immutable once written** — same property that made [YouTube's](/courses/system-design/media-and-storage/design-youtube/) serving path cache-friendly — so live delivery is "VOD where new files appear every 2–4 seconds and only the newest one is hot."

## High-Level Design

```mermaid
flowchart LR
  B[Broadcaster<br/>OBS / encoder] -->|RTMP/SRT + stream key| IP[Ingest PoP<br/>auth, first-mile]
  IP -->|private backbone| TC[Transcoder pair<br/>primary + hot standby]
  TC -->|renditions 1080p...160p| PK[Packager<br/>HLS/DASH segments + manifests]
  PK --> OR[(Origin object store<br/>+ DVR window)]
  OR --> OS[Origin shield<br/>request coalescing]
  OS --> C1[CDN A]
  OS --> C2[CDN B]
  OS --> C3[CDN C]
  C1 & C2 & C3 --> P[Players<br/>ABR + multi-CDN switching]
  TC -.->|stream events| EB[Event bus → chat, CCU, clips]
```

Walk the pipeline stage by stage:

1. **Ingest PoP**: terminates RTMP/SRT close to the broadcaster, validates the stream key, then ships the contribution feed over private backbone. RTMP (TCP) is the universal default every encoder speaks; SRT (UDP + ARQ/FEC) handles lossy first miles far better and carries its own encryption — offer both, prefer SRT for pro events.
2. **Real-time transcode ladder**: one input → 4–6 renditions, produced continuously with a per-frame deadline. Contrast with the VOD pipeline: YouTube can spend 10× realtime CPU chasing compression on a chunk-parallel DAG; live gets one pass, fast presets, and hardware encoders — you trade ~20–30% bitrate efficiency for meeting the deadline, forever.
3. **Packager**: slices renditions into 2–4 s CMAF segments, writes them to origin storage, maintains playlists. Also emits each segment to the DVR window and, post-stream, promotes the set to VOD.
4. **Origin shield → multi-CDN → player**: shield collapses the three CDNs' fetches; the player runs ABR *and* CDN selection (switch CDNs mid-stream on QoS degradation — the "player as the last load balancer" pattern Hotstar leans on).

**Delivery protocol choice — the table interviewers want:**

| Protocol | Glass-to-glass | How it scales | Cost/viewer | Use when |
|---|---|---|---|---|
| Standard HLS/DASH (4–6 s segments) | ~15–30 s | Plain HTTP caching; every CDN, every device | Lowest | Default; huge events, TVs |
| LL-HLS / LL-DASH (partial segments, blocking playlist reloads) | ~3–5 s | Still HTTP + CDN, needs CDN support for blocking requests | Low, slightly worse cache ratio | Interactive streams, sports where 5 s is enough |
| WebRTC | < 1 s | Stateful per-viewer sessions on media servers; cascaded SFU trees | 10–100× (no commodity CDN caching) | Auctions, watch-parties, betting — small/medium audiences |

The honest summary: **latency is bought by giving up cacheability.** HLS's latency comes from segment duration × player buffer (3 segments × 6 s + encode/CDN ≈ 20 s+); LL-HLS ships sub-second *parts* of the segment as they're encoded and lets players ride ~1–2 s behind the edge; WebRTC abandons HTTP entirely and pays per-viewer server state. A 10 M-viewer match on WebRTC is an SFU fleet the size of a small cloud — say the number and move on.

## Deep Dives & Bottlenecks

**Thundering herd at match start.** Hotstar's signature failure mode: the toss happens, and 5 M users open the app within two minutes. Three distinct herds hit at once — *auth/entitlement* (control plane), *manifest issuance*, and *newest-segment fetches* forwarded by cold CDN edges. Mitigations, in the order to present them: (1) **pre-warm** — pre-provision origin/shield capacity and pre-push the master manifests and init segments to CDN edges before the event; autoscaling reacts in minutes, spikes happen in seconds, so scale on *schedule and traffic-derivative*, not CPU; (2) **request coalescing at the shield** — 10 K concurrent edge misses for `seg_42` become one origin fetch with the rest held on the in-flight request; (3) **protect the control plane** — token buckets, queued login with a client-side jittered retry, and a degrade switch that lets already-authenticated playback continue even if login is shedding load; (4) **graceful ladder degradation** — under CDN stress, cap new joiners at 720p; ~30% egress saved is invisible on phones and buys survival.

```mermaid
sequenceDiagram
  participant P1 as 10K players (same edge)
  participant E as CDN edge
  participant S as Origin shield
  participant O as Origin
  P1->>E: GET seg_42.m4s (all within 200 ms)
  E->>S: single collapsed forward miss
  S->>O: one fetch (others wait on in-flight request)
  O-->>S: 2 MB segment
  S-->>E: cached at shield
  E-->>P1: fan out to all 10K from edge memory
  Note over E,O: offload ≈ 99.99% — herd never reaches origin
```

**Transcoder failover mid-stream.** Transcoders are stateful (encoder context, segment numbering, timestamps), so failover is not "restart the pod." Run **primary + hot-standby pairs** consuming the same contribution feed from the ingest PoP, with the standby encoding continuously but discarding output. On primary death, the packager promotes standby output; because both derive PTS/segment numbers deterministically from the source timestamps (aligned GOP/IDR boundaries), players see monotonic segment sequences and at worst one duplicated/late segment — a 2–4 s stall, not a dead stream. If the *broadcaster's* connection drops instead, keep the session alive for a grace period and slate a "be right back" loop rather than tearing down manifests. The unifying principle: **the manifest timeline must never go backwards** — every component may die, but sequence numbers and timestamps are derived from the source clock, not from any single machine.

**Stream key security.** The stream key is a bearer credential controlling the channel's *content* — leaking it means broadcast hijack. Treat it like a password: store only a hash, show it once, one-click rotation, and validate at the ingest PoP *edge* (against a replicated cache) so a credential-stuffing flood never reaches the control plane. Better: short-lived signed ingest tokens minted per session (RTMPS/SRT-encrypted transport so keys aren't sniffable), IP/ASN pinning for scheduled pro events, and "conflict" rules — a second connection with the same key either bounces or requires a takeover confirmation, which is also your broadcaster-reconnect path after a crash.

> **Pitfall:** Designing per-segment auth against your application servers. It re-serializes the entire CDN fan-out through your control plane — 10 M RPS of auth checks — and dies precisely at match start. Auth once at the manifest, sign URLs with a CDN-verifiable token, keep segments anonymous.

**Regional rights / geo-blocking.** Rights are per-territory (Hotstar holds India; Sky holds the UK), so enforcement is a legal obligation. Enforce at **manifest issuance** using CDN-provided geo-IP plus the signed token (embed allowed-region claims; edges verify without an origin call). Layer defenses: geo-IP at edge, VPN/hosting-ASN detection feeding a risk score, and per-account concurrent-session caps to blunt credential sharing. Accept publicly that determined VPN users get through — the design goal is *commercially credible enforcement*, and saying that shows judgment.

**Latency sync across viewers — the spoiler problem.** Different viewers ride different buffer depths and CDNs, so neighbor A erupts at a goal 8 s before neighbor B sees it — and push notifications ("GOAL!") or the [live chat](/courses/system-design/messaging-and-realtime/design-live-comments/) spoil it worse. Mitigations: (1) narrow the spread — LL-HLS with players *targeting a common live-edge offset* (e.g. everyone holds 4 s behind edge, players speed up/slow down playback ±5% to converge, like Twitch's low-latency catch-up); (2) delay-match the metadata — timestamp score events with the video PTS and have clients gate notifications/chat-overlay on *playback position*, not wall clock; (3) for watch-parties, elect the most-lagged member as the sync point. Full global sync is unachievable over ABR; converging to ±2 s and PTS-gating spoilers is the staff-level answer.

**DVR / seek-back.** Keep every segment of the live session in origin storage and extend the playlist window: live edge stays hot at the CDN, while a 2-hour seek-back is just VOD-style range requests into cold(er) segments — same URLs, same cache. Two subtleties: seeking *back to live* should snap to the ladder's live-edge rendition logic, and the DVR window must respect rights (some leagues forbid >X min rewind — enforce by capping the playlist window, not by trusting clients).

> **Deep dive:** CCU counting at 10 M: exact counts require a global membership set — pointless. Each edge/gateway keeps a HyperLogLog of session IDs seen in the last 30 s, sketches merge centrally every 2 s (union is associative and tiny), and the merged estimate (±~1%) drives both the on-screen counter and multi-CDN traffic shifting.

## Trade-offs

| Decision | Chosen | Alternative | Trade-off |
|---|---|---|---|
| Latency tier | LL-HLS ~4 s default, HLS for mega-events | WebRTC everywhere | Sub-second latency costs 10–100× per viewer and forfeits CDN caching; 4 s satisfies chat-interactivity |
| Segment length | 2 s (LL: 0.5 s parts) | 6 s | Shorter = lower latency but 3× manifest/request overhead and worse cache hit ratio |
| Transcode | Hardware encoders, fast presets, always-on standby | Highest-quality software encode | ~25% worse compression, but deadlines are non-negotiable; VOD re-encode later recovers quality for the archive |
| Transcode policy | Full ladder for big/partner channels only | Ladder for all 100 K channels | Saves ~an order of magnitude of fleet; small channels' viewers just get source rendition |
| Delivery | Multi-CDN + player-side switching | Single CDN contract | Multi-CDN costs integration and per-CDN QoS telemetry, buys survival at 40 Tbps and price leverage |
| Auth | Signed manifest/token, anonymous segments | Per-segment origin auth | Session-level revocation is coarser (token TTL), but the control plane stays off the data path |

## Interview Follow-up Questions

**"Where do standard HLS's ~20 seconds of latency actually come from?"**
Additively: encoder GOP/lookahead (~1–2 s) + packager waiting to complete a 4–6 s segment + CDN propagation (~1 s) + the player buffering 3 full segments before starting (12–18 s). Segment duration × buffer depth dominates — which is why LL-HLS attacks it by shipping sub-second partial segments and letting players hold a 1–2 s buffer.

**"A transcoder dies mid-stream — what does each viewer see?"**
With a hot standby on the same feed and source-derived timestamps: a 2–4 s stall at the live edge as the packager promotes standby segments, then normal playback; DVR viewers see nothing. Without a standby: renditions go stale, players' ABR falls to a surviving rendition or the stream drops — which is the argument for paying for the standby on any stream that matters.

**"How do you prepare for a known 10 M-viewer spike five minutes before a cricket final?"**
Provision for projected peak *ahead of time* (autoscaling is minutes; the spike is seconds), pre-warm CDN edges with manifests/init segments, load-shed at the login layer with jittered retry, enable request coalescing at the shield, and pre-agree per-CDN capacity splits with live QoS-based rebalancing. Rehearse with a game-day load test — Hotstar load-tests to projected peak before every tournament.

**"Why not WebRTC for everything, since latency is better?"**
WebRTC is per-viewer stateful sessions on media servers — no commodity HTTP caching — so 10 M viewers means a cascaded SFU fleet costing 10–100× HTTP delivery, plus weaker TV/device reach and no trivial DVR. It's the right tool below ~10 K viewers or when sub-second is a product requirement (auctions, betting).

**"How does the live stream become a VOD afterwards?"**
The packager already wrote immutable CMAF segments; post-stream, promote them to the VOD catalog, then queue an offline re-encode through the [VOD pipeline](/courses/system-design/media-and-storage/design-youtube/) at slow presets to claw back the ~25% bitrate the real-time encode sacrificed. Highlights/clips are just manifest slices over the same segments.

**"Chat during the match — same system?"**
No — different shape entirely: millions of tiny writes fanned out to millions of readers, latency-tolerant to ~1 s, no CDN help. It shares only the event bus and the PTS-gating for spoilers; the design is in [Design Live Comments](/courses/system-design/messaging-and-realtime/design-live-comments/).

**"One region's CDN is degrading mid-match — walk me through the response."**
Players report QoS beacons (startup time, rebuffer ratio, throughput) per CDN; the steering layer (weighted DNS/manifest-level CDN selection) shifts new sessions away within seconds, while in-player multi-CDN logic retries failing segment fetches against an alternate CDN immediately — sessions self-heal without a control-plane push.

## Resources

- [Scaling hotstar.com for 25 million concurrent viewers — Gaurav Kamboj (talk)](https://www.youtube.com/watch?v=QjvyiyH4rr0) — the definitive war story on match-start herds, pre-warming vs autoscaling, and degradation ladders.
- [Twitch: Live Video Transmuxing/Transcoding — FFmpeg vs TwitchTranscoder (Part I)](https://blog.twitch.tv/en/2017/10/10/live-video-transmuxing-transcoding-f-fmpeg-vs-twitch-transcoder-part-i-489c1c125f28/) — why real-time transcode at 100 K-channel scale forced Twitch off stock FFmpeg; concrete ladder/CPU numbers.
- [Apple WWDC 2019: Introducing Low-Latency HLS](https://developer.apple.com/videos/play/wwdc2019/502/) — partial segments, blocking playlist reloads, and rendition reports from the protocol's authors; the mechanics behind the 3–5 s tier.
- [Mux: Low-Latency HLS guide](https://www.mux.com/blog/low-latency-hls-part-1) — practitioner's view of what LL-HLS costs CDNs and players in practice, beyond the spec.
- [Netflix Tech Blog: Behind the Streams — Live at Netflix](https://netflixtechblog.com/behind-the-streams-live-at-netflix-part-1-d23f917c2f40) — how a VOD giant retrofitted live (Jake Paul fight, NFL games): ingest redundancy, cloud transcode, and multi-CDN steering.
- [SRT Protocol Technical Overview (Haivision whitepaper)](https://www.haivision.com/resources/white-paper/srt-protocol-technical-overview/) — ARQ/FEC over UDP for lossy first miles; the case for SRT over RTMP at contribution.
- [Wowza: Streaming latency and interactivity continuum](https://www.wowza.com/blog/complete-guide-to-live-streaming-latency) — clean comparison of latency tiers across HLS/LL-HLS/WebRTC with the cost/scale axes made explicit.
