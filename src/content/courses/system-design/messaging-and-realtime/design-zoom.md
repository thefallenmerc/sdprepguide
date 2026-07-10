---
title: "Design Zoom"
description: "Multi-party video conferencing: WebRTC building blocks, mesh vs MCU vs SFU, simulcast/SVC, cascaded media edges, and loss recovery under 200 ms."
order: 6
status: complete
chapterType: problem
difficulty: advanced
tags: [webrtc, sfu, udp, simulcast, media-streaming]
companies: [Zoom, Google, Microsoft, Cisco, Amazon]
---

## Problem Statement

Design a video conferencing system — Zoom, Meet, Teams — supporting meetings from 2 to 1,000 participants with real-time audio/video, screen share, and recording.

Say the defining constraint first: this is **not** live streaming. Twitch tolerates 3–30 s of glass-to-glass delay and buffers its way through congestion; a conversation dies past ~200 ms mouth-to-ear (ITU-T G.114 puts degradation onset around 150–200 ms one-way). That budget outlaws the entire streaming toolkit — no HLS/DASH segments, no multi-second buffers, no TCP retransmit stalls. You get roughly: capture+encode ~40 ms, network ~50–100 ms, jitter buffer ~20–60 ms, decode+render ~20 ms. Every design choice below — UDP, tolerating loss instead of retransmitting across the world, per-receiver quality adaptation, joining the nearest media edge — falls out of that budget.

The interviewer is testing whether you know the media plane: WebRTC's building blocks, why SFU beat mesh and MCU, simulcast/SVC, and loss recovery.

## Functional Requirements

- Create/join/leave meetings; authenticated hosts, guest join links, waiting rooms.
- Send/receive audio and video; mute; active-speaker detection; gallery + speaker layouts.
- Screen sharing (content-optimized encoding, not just "another camera").
- Recording to cloud with later playback.
- Out of scope but named: PSTN dial-in, chat, breakout rooms, live-streaming egress to CDN.

## Non-Functional Requirements

- Mouth-to-ear latency < 200 ms within region, < 400 ms worst-case intercontinental.
- Usable audio at 40%+ packet loss (audio outranks video, always); graceful video degradation on constrained uplinks.
- Scale: 10M concurrent meetings, average 5 participants; single meetings to 1,000.
- Media-server failure recovers a meeting in < 5 s (clients re-ICE to a new box).
- Works through NATs and corporate firewalls (TURN/TLS-443 fallback), at real-time cost only when forced.

## Capacity Estimation

**Per-participant bitrates.** Audio (Opus): 40 Kbps. Video per simulcast rendition: 180p ≈ 150 Kbps, 360p ≈ 600 Kbps, 720p ≈ 1.5–2.5 Mbps. A simulcasting client **uplinks all three: ~2.5–3 Mbps**; downlink depends on layout — 1 big + 8 thumbnails ≈ 1.5 M + 8×150 K ≈ **2.7 Mbps down**.

**SFU egress for a 25-person call.** Each participant uplinks ~3 Mbps → SFU ingress = 25 × 3 ≈ **75 Mbps**. Egress: each of 25 receivers gets 24 streams, mostly thumbnails — say 1 high (1.5 M) + 23 low (150 K) + audio ≈ 5 Mbps each → **~125 Mbps egress**, ~200 Mbps total for one meeting. Note the shape: SFU cost is *bandwidth-dominated, CPU-light* (it forwards packets, never decodes). A mesh version of this call would need each *client* to uplink 24 × 1.5 M = 36 Mbps — dead on arrival; that asymmetry is the whole topology argument.

**Fleet for 10M concurrent meetings.** 10M meetings × 5 participants = 50M media legs. Per leg ≈ 1 Mbps up + ~2 Mbps down through the SFU ≈ 3 Mbps switched → aggregate ≈ **150 Tbps**. A media box with a 25 Gbps NIC, provisioned to ~60% (15 Gbps), switches ~5,000 legs ≈ 1,000 small meetings → need ≈ **10,000 media servers** globally, before regional peaks and N+1 headroom. Signaling is trivial next to this: 50M WebSockets ≈ 500 gateway boxes at 100K conns each.

**Recording.** If 5% of meetings record: 500K composite 720p outputs × 2 Mbps = 1 Tbps to storage ≈ 450 GB/s ≈ **~40 PB/day** — recording compute and storage is its own subsystem, not a checkbox.

## API Design

The split to articulate: a **signaling plane** (WebSocket, JSON, negotiates everything) and a **media plane** (SRTP/UDP directly between client and SFU). Media never touches the API tier — an HTTP hop would blow the latency budget and TCP head-of-line blocking would wreck loss behavior.

```
REST (control)
POST /v1/meetings                → {meetingId, joinToken}
POST /v1/meetings/{id}/join     → {sfu: "med-bom-3.example.com", iceServers:[stun/turn], token}
GET  /v1/meetings/{id}/recordings

WebSocket (signaling, per participant)
c→s: {type:"offer", sdp}                  // codecs, simulcast layers
s→c: {type:"answer", sdp}
c↔s: {type:"ice-candidate", candidate}
c→s: {type:"subscribe", tracks:[{peer:"p7", rid:"low"}, …]}   // layout-driven
s→c: {type:"active-speaker", peer:"p3"}
s→c: {type:"peer-joined"|"peer-left"|"mute", …}

Media: SRTP over UDP client ↔ SFU (DTLS handshake first); RTCP for NACK/PLI/REMB.
```

**WebRTC building blocks** — name them precisely: **ICE** gathers candidate address pairs and probes connectivity; **STUN** discovers your public address through NAT ("what's my IP:port from outside?"); **TURN** is the relay of last resort when NAT/firewalls block UDP entirely (media hairpins through it — pure cost, ~10–20% of sessions); **DTLS** does the handshake that keys **SRTP**, the encrypted media transport. Client-to-SFU, ICE is fast because the SFU sits on a public address.

## Data Model

Meeting state is soft and latency-critical → lives **in memory on the SFU**; only control-plane facts are durable.

```
meetings(meeting_id PK, host_id, settings, state, region_home, created_at)
participants(meeting_id, participant_id, user_id?, role, joined_at, left_at)
meeting_assignments(meeting_id → [sfu_node,…], lease, epoch)     // control plane, e.g. etcd
recordings(recording_id, meeting_id, layout, s3_prefix, duration, status)

SFU in-memory (per meeting): participant list, tracks with simulcast layers
available, per-receiver subscriptions {track → layer}, per-link bandwidth
estimates (REMB/transport-cc), active-speaker audio-level ranking.
```

If an SFU dies, its in-memory state is disposable: clients hold the source of truth for their own tracks and re-negotiate against a replacement node — this is why recovery is seconds, not a state-restore problem.

## High-Level Design

Three possible media topologies; the comparison is the heart of the interview.

```mermaid
flowchart TB
  subgraph Mesh["P2P Mesh — n×(n−1) links"]
    A1((A)) --- B1((B))
    A1 --- C1((C))
    B1 --- C1
  end
  subgraph MCU["MCU — decode, mix, re-encode"]
    A2((A)) --> M[MCU compositor]
    B2((B)) --> M
    C2((C)) --> M
    M --> A2
    M --> B2
    M --> C2
  end
  subgraph SFU["SFU — forward packets, no transcode"]
    A3((A)) --> S[SFU router]
    B3((B)) --> S
    C3((C)) --> S
    S -->|B,C streams| A3
    S -->|A,C| B3
    S -->|A,B| C3
  end
```

| | Mesh | MCU | SFU |
|---|---|---|---|
| Client uplink | (n−1) encodes — dies at n≈4–5 | 1 stream | 1 stream (+ simulcast layers) |
| Server cost | none | decode+mix+encode: ~1 core per few streams | packet forwarding: thousands of streams per box |
| Added latency | lowest | +1 full transcode (~100+ ms) | ~ none (per-hop forwarding) |
| Per-receiver adaptation | n/a | one-size-fits-all mix | per-subscriber layer choice |
| E2E encryption possible | yes | no — server must see plaintext | yes (with insertable frames) |
| Used by | 1:1 calls (FaceTime, WhatsApp) | legacy telco bridges, PSTN legs | Zoom, Meet, Teams — the industry answer |

**Why the SFU won:** it moves the O(n²) burden off client uplinks without paying the MCU's transcode CPU and latency, and — critically — it keeps per-receiver flexibility: each subscriber can get a different quality of the same sender. That flexibility is delivered by **simulcast** (sender encodes the same camera at ~3 resolutions; SFU forwards the right one per receiver and per layout — thumbnail gets 180p, spotlight gets 720p) or **SVC** (one scalable bitstream, e.g. VP9/AV1, with layered spatial/temporal enhancement; SFU *drops layers* instead of switching streams — cleaner adaptation, costlier encode). When a receiver's downlink degrades (bandwidth estimation via transport-cc/REMB), the SFU downgrades that receiver's layers alone; nobody else notices.

```mermaid
flowchart LR
  subgraph Region A
    CA[Clients] --> SA[SFU edge A]
  end
  subgraph Region B
    CB[Clients] --> SB[SFU edge B]
  end
  GEO[Geo signaling + meeting directory] --> CA
  GEO --> CB
  SA <-->|one cascaded trunk per meeting| SB
  SA --> REC[Recorder → compositor → S3/CDN]
```

**Global routing:** a participant joins the **nearest media edge** (anycast/geo-DNS + control plane picks the SFU), never the meeting's "home" region. Cross-region meetings use **cascaded SFUs**: each region's participants terminate locally, and regions exchange one trunk per needed stream — Mumbai's 20 participants cost one copy of each subscribed stream across the ocean, not 20, and intra-region latency stays local. This is exactly Zoom's published multi-datacenter design and LiveKit/Meet's mesh-of-SFUs.

**Recording pipeline:** a headless recorder joins as a hidden subscriber, dumps raw RTP (or subscribes like a client), a compositor renders layout + mixes audio into one H.264 file, chunked-uploaded to object storage, then post-processed (transcode ladder, transcription) and served via CDN. Composite on dedicated recorder fleets — never on the SFU, which must stay CPU-light.

> **Interview tip:** Draw the SFU diagram within the first ten minutes and say "mesh dies at ~5 because uplink scales O(n), MCU dies on server CPU and kills E2EE, so SFU + simulcast" — the full topology argument in one breath. The rest of the interview is deep dives from there.

## Deep Dives & Bottlenecks

**Packet loss recovery inside 200 ms.** You cannot "just retransmit" — an intercontinental RTT may burn the whole budget. Layer the defenses: **jitter buffer** (adaptive 20–100 ms reorder window — the direct latency/smoothness dial); **NACK + selective retransmission** only when RTT is small enough to fit the budget; **FEC** (audio: Opus in-band redundancy/RED; video: e.g. flexfec) trading ~10–20% bandwidth for zero-RTT recovery on lossy paths; audio **PLC** hallucinating a lost 20 ms frame. Video has a special failure: frames reference previous frames, so one lost packet can corrupt everything until the next keyframe — the receiver sends **PLI** (Picture Loss Indication) and the *sender* emits a fresh keyframe. The SFU must throttle/aggregate PLIs: one flapping receiver in a 500-person webinar must not force keyframe storms (keyframes are ~10× frame size) on the sender. Late-joiner keyframes come from the same mechanism, or the SFU caches the last keyframe per layer.

**Screen share vs camera encoding.** Same RTP machinery, opposite encoder goals. Camera: motion-smoothness first, 30 fps, softness acceptable. Screen content: text must be pixel-crisp — high resolution and quality, frame rate floor of ~5 fps is fine for slides, big instantaneous bitrate spikes on window switches, and content-mode encoder tuning (or lossless-ish codecs for static regions). Ship screen share as a **separate track** with its own priority: under congestion, degrade camera video first, protect screen share second, audio absolutely last. Simulcast matters less; a low layer of 4K text is unreadable, so prefer "full quality or thumbnail snapshot."

**E2E encryption vs the SFU.** Standard WebRTC is hop-encrypted: DTLS-SRTP terminates *at the SFU*, which sees plaintext media — fine against the network, useless if the operator is in your threat model (Zoom's 2020 "E2E" controversy was exactly this). True E2EE: clients encrypt *frame payloads* with a conference key the server never holds (MLS or Zoom's per-meeting key ladder), while RTP headers stay visible — the SFU can still route, forward simulcast layers, and drop packets without decrypting (WebRTC insertable streams / SFrame). Costs you name: server-side recording, PSTN dial-in, and server transcription all break (each requires a plaintext participant); active-speaker detection must move client-side or use unencrypted audio-level header extensions; key rotation on every join/leave adds signaling churn at 1,000 participants.

> **Deep dive:** Large meetings break the "everyone subscribes to everyone" model — 1,000² is absurd. Real systems forward only what's visible: audio for the top ~3 speakers by measured audio level (SFU ranks energy, switches subscriptions server-side), video only for on-screen tiles (25 visible → 25 subscriptions, paginated), everyone else pauses at zero cost. A 1,000-person "meeting" is a ~25-stream meeting with a large switching audience — which is also exactly the webinar architecture.

> **Pitfall:** Don't say "fall back to TCP if UDP is unreliable." TCP's in-order delivery means one lost packet stalls every packet behind it (head-of-line blocking) and its retransmits are latency-blind — real-time media over TCP/TLS-443 via TURN is a last-resort compatibility path for hostile firewalls, accepted as degraded, never the loss-handling strategy.

**Other bottlenecks worth raising:** SFU failure → control plane detects lease expiry, reassigns meeting, clients re-ICE to the replacement (<5 s, no durable media state lost). Cascade trunk failure → re-route via another region at a latency penalty. Signaling thundering herd when a 10K-person webinar starts → token-bucket admission and staggered join. NIC saturation, not CPU, is the SFU scaling wall — schedule meetings onto boxes by *projected egress*, and keep one meeting's cascade fan-out bounded.

## Trade-offs

- **SFU vs MCU:** chose SFU — no transcode latency/CPU, per-receiver adaptation, E2EE-compatible; accepted cost: downlink scales with visible tiles and clients decode many streams (weak devices get fewer/lower tiles).
- **Simulcast vs SVC:** simulcast is universally supported (H.264) but burns ~40% extra uplink for duplicate encodes; SVC (VP9/AV1) adapts per-packet but costs encoder CPU and codec compatibility. Real systems ship both, negotiated per client.
- **UDP + loss tolerance vs TCP reliability:** reliability is the enemy of latency here; we prefer concealed loss now over perfect frames late, with FEC/NACK spent only where the budget allows.
- **Nearest-edge + cascades vs single home region:** cascades add system complexity and one inter-region hop, but cut intercontinental participant latency by 100+ ms and dedupe cross-ocean bandwidth by the size of each region's audience.
- **Hop-by-hop encryption vs E2EE:** default hop-by-hop keeps recording/dial-in/transcription; E2EE mode trades those features for operator-proof confidentiality — offer it as an explicit meeting mode, exactly as Zoom does.

## Interview Follow-up Questions

**"Why is 500 ms fine for live streaming but fatal here?"** Streaming is one-way — the viewer can't tell they're 10 s behind. Conversation is a control loop: past ~200 ms one-way, turn-taking breaks and people talk over each other. That kills buffering-based delivery (HLS segments alone exceed the budget) and forces UDP with loss concealment.

**"A participant's uplink drops to 300 Kbps — what does everyone else experience?"** Sender-side bandwidth estimation drops the top simulcast layers; the sender keeps audio (40 K) + 180p (150 K). The SFU switches every subscriber of that participant to the low layer — others see one blurry tile; nothing else in the meeting degrades. If it worsens, video off, audio last — audio at 40 Kbps + FEC survives brutal links.

**"How does a 3-continent meeting avoid hairpinning through one region?"** Cascaded SFUs: each participant joins the nearest edge; edges exchange one trunk copy per subscribed stream. Two Sydney participants talking to each other never leave Sydney; each US stream crosses the Pacific once regardless of Sydney's audience size.

**"Why can't the SFU 'just retransmit' lost packets?"** Retransmission costs ≥1 RTT; intercontinental that's 150–250 ms — the frame is obsolete on arrival. So: NACK-retransmit only on short-RTT hops (SFU can answer from a short packet cache without involving the sender), FEC for zero-RTT recovery on lossy paths, PLC for audio, and PLI/keyframe to resynchronize video after unrecoverable loss.

**"What are STUN and TURN, and when does TURN hurt you?"** STUN reveals your NAT'd public address so ICE can attempt a direct path; TURN relays media when direct UDP is blocked (symmetric NATs, corporate firewalls — worst case TURN/TLS over 443). TURN adds a hop and relay egress cost, and in the TLS case reintroduces TCP head-of-line blocking — you accept degraded quality for reachability on ~10–20% of sessions.

**"Where does active-speaker detection run?"** On the SFU: clients send audio-level RTP header extensions (or the SFU reads them without decoding), the SFU keeps a smoothed per-participant energy ranking with hysteresis and switch-damping to avoid flapping on coughs, broadcasts `active-speaker` over signaling, and re-points the "spotlight" high-quality subscription server-side.

**"How would you add recording to an E2EE meeting?"** You can't record server-side — the SFU has ciphertext. Options: a *participant* records (a client instance holding the meeting key, visible in the roster — honest about trust), or disallow recording in E2EE mode. Naming this contradiction, rather than hand-waving "we encrypt and also record," is the senior answer.

**"One SFU box — what's its realistic capacity, and what limits it?"** Forwarding is cheap per-packet, so the wall is NIC egress and packets-per-second, not codec CPU: a 25 Gbps box provisioned to ~60% switches ~5K participant legs (~1K small meetings). Schedule by projected egress; a single 1,000-person webinar with 25 visible tiles is far lighter than the same headcount in 200 five-person meetings.

## Resources

- [WebRTC for the Curious](https://webrtcforthecurious.com/) — free, vendor-neutral book by WebRTC implementers; the ICE/STUN/TURN/DTLS-SRTP chapters are the best pre-interview grounding available.
- [WebRTC multiparty architectures — BlogGeek.me (Tsahi Levent-Levi)](https://bloggeek.me/webrtc-multiparty-video-alternatives/) — the canonical mesh vs MCU vs SFU explainer from the analyst who has tracked this industry for a decade.
- [Zoom E2E encryption whitepaper (GitHub)](https://github.com/zoom/zoom-e2e-whitepaper) — the real design: per-meeting key ladders, what breaks (recording, dial-in), and the leader-based key distribution; directly answers the E2EE follow-up.
- [How Zoom provides industry-leading video capacity — Zoom blog](https://blog.zoom.us/heres-how-zoom-provides-industry-leading-video-capacity/) — Zoom's own account of its distributed multimedia-router (SFU-style) datacenter architecture and nearest-DC meeting routing.
- [Scaling WebRTC beyond one server — LiveKit blog](https://blog.livekit.io/scaling-webrtc-with-distributed-mesh/) — a production open-source SFU team on cascaded/mesh SFU topology; maps one-to-one to the cascade section above.
- [Grid view scalability: simulcast in Jitsi Meet — Jitsi blog](https://jitsi.org/blog/) — practical simulcast + last-N (forward only visible/active participants) engineering from a long-running open-source SFU.
- [webrtcHacks](https://webrtchacks.com/) — reverse-engineering write-ups of Zoom, Meet, and Teams media internals (e.g., Zoom's pre-WebRTC transport analyses); great for concrete "what production actually does" details.
- [WebRTC chapter — High Performance Browser Networking (Ilya Grigorik)](https://hpbn.co/webrtc/) — free O'Reilly chapter; the clearest treatment of why UDP + SRTP and how ICE negotiation actually sequences.
