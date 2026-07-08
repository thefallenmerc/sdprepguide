---
title: "Design Live Comments"
description: "Facebook-Live-style comment firehose: SSE broadcast to 20M viewers, two-level fan-out, comment sampling when nobody can read 10K/s, and celebrity-stream survival."
order: 4
status: complete
chapterType: problem
difficulty: intermediate
tags: [sse, pubsub, fan-out, hot-partition, broadcast]
companies: [Meta, YouTube, Twitch, Hotstar, LinkedIn]
---

## Problem Statement

Design the comment stream for live video — Facebook Live, YouTube Live, Hotstar during an IPL final: viewers watching a broadcast see new comments scroll in within a second or two of being posted.

The shape of this problem is the *inverse* of chat. In [WhatsApp](/courses/system-design/messaging-and-realtime/design-whatsapp/), the hard part is point-to-point routing — millions of small conversations, each message finding one inbox. Here the write path is almost boring (humans type slowly, even 20 M of them), and the read path is a **broadcast**: one stream of comments must reach every current viewer of that video. Multiplication is the enemy — a modest 10 K comments/s becomes 200 *billion* deliveries/s if you naively send everything to a 20 M-viewer audience.

The second defining feature is **skew**. The median live video has ten viewers; one has twenty million. A design sized for the median melts on the outlier, and a design sized for the outlier bankrupts you on the median. And hidden inside the hot case is a product truth that changes the architecture: nobody can read 10 K comments/s, so the system's real job on a hot stream is *choosing which comments to show*, not delivering all of them.

> **Interview tip:** Name the asymmetry in your first minute: "writes are moderate and must be durable; reads are a massive fan-out and may be lossy and sampled." Every later decision — SSE, no per-viewer queues, sampling — falls out of that sentence.

## Functional Requirements

- **Post a comment** on a live video; it appears to the poster instantly (local echo) and to other viewers within ~1–2 s.
- **Receive the stream** — comments render in near-real-time, roughly in order, batched smoothly rather than in bursts.
- **Late join / reconnect** — a joining viewer sees the last ~10–20 comments; a reconnecting viewer resumes without duplicates or a backlog flood.
- **Reactions and viewer count** — hearts and "1.4 M watching," aggregated, not exact.
- **Sampling on hot streams** — when comment rate exceeds readability, show a curated subset; the poster still always sees their own comment.
- **Moderation** — blocklisted content never renders; creators/mods can remove comments and ban users mid-stream.

Out of scope: the video pipeline itself (encoding/CDN), VOD comment *browsing* UX (we cover the replay data path).

## Non-Functional Requirements

- **Latency**: p95 post-to-render under 2 s; the comment stream may lag video by a bounded amount but must never stall the player.
- **Scale**: 100 K concurrent live videos; hot event = **20 M concurrent viewers** on one video with ~10 K comments/s posted.
- **Durability asymmetry**: accepted comments are never lost (they feed VOD replay); *delivery* to any given viewer is best-effort — dropping frames for a slow client is correct behavior.
- **Graceful degradation**: on overload the system sheds delivery volume (heavier sampling), never availability of the video or the write path.
- **Cost**: idle and tiny streams must cost near-zero — no pre-provisioned per-video infrastructure.

## Capacity Estimation

**The naive number (say it, then kill it).**

```
10 K comments/s × 20 M viewers = 2 × 10¹¹ deliveries/s   → non-negotiable "no"
```

**Rate-shape to human readability.** A comment overlay can display ~5–10 comments/s before it's unreadable blur:

```
Sample 10 K/s down to 10/s shown
10 comments/s × 20 M viewers = 200 M comment-deliveries/s — still huge, so batch:
Coalesce into 1 frame per connection per 500 ms (~5 comments/frame)
→ 2 frames/s × 20 M = 40 M frames/s cluster-wide
```

**Gateway tier.**

```
SSE connections/box (tuned, mostly-idle sends): ~100 K
20 M viewers ÷ 100 K = 200 gateway boxes (provision ~300 with headroom)
Per box: 100 K conns × 2 frames/s = 200 K sends/s of ~1.5 KB
→ ~300 MB/s ≈ 2.4 Gbps per box — comfortable on a 10 GbE NIC
```

**Two-level fan-out is what makes this feasible.** The dispatcher for the video sends each 500 ms frame **once to each of ~200–300 gateways** (~600 messages/s upstream — trivial); each gateway then replicates to its local viewers from memory. Fan-out cost lives at the edge, where it parallelizes.

**Write path (calm by comparison).**

```
10 K comments/s × ~300 B ≈ 3 MB/s into Kafka — a fraction of one partition set
Storage for a 3-hour event: 10 K/s × 10,800 s × 300 B ≈ 32 GB — laptop-sized
```

**Viewer count.** 20 M viewers heartbeating presence would be its own system; instead each gateway counts its local connections and reports a per-video subtotal every 2 s: 300 boxes × 1 msg = 150 msgs/s per hot video to an aggregator. Display it rounded ("1.4 M") — exactness is unbuyable and unwanted.

## API Design

**Write (plain HTTPS — no persistent connection needed to post):**

```
POST /v1/videos/{video_id}/comments
Body: { "text": "GOAL!!!", "client_id": "uuid-for-dedup" }
→ 202 { "comment_id": "c_9f2", "state": "accepted" }
```

`202`, not `200`: accepted into the pipeline, visibility subject to moderation and sampling. The client renders its own comment immediately from the local echo.

**Read (SSE):**

```
GET /v1/videos/{video_id}/comments/stream
Accept: text/event-stream
Last-Event-ID: 173-8842        ← resume cursor on reconnect

event: comments
id: 173-8843
data: {"batch":[{"id":"c_9f2","user":"amit","text":"GOAL!!!","ts":1765912345}],
       "sampled": true, "viewer_count": 1400000}
```

SSE fits because delivery is strictly one-way: server→viewer. It's plain HTTP — it traverses proxies and corporate middleboxes without an Upgrade handshake, gets HTTP/2 multiplexing and standard LB treatment, and the browser's `EventSource` **auto-reconnects and replays `Last-Event-ID` for free**, which is your entire resume protocol. WebSockets buy bidirectionality we don't need at the cost of stateful upgrade handling everywhere. The one interactive act — posting — is a plain POST.

> **Pitfall:** SSE over HTTP/1.1 hits the browser's ~6-connections-per-host limit, so a second tab can starve the stream. Serve SSE over HTTP/2 (streams are multiplexed) or from a dedicated hostname. Interviewers who know SSE will probe exactly this.

## Data Model

**Durable comment log (Cassandra/DynamoDB-style), keyed for time-range reads:**

```
Partition key: (video_id, bucket)     -- bucket = 10 s time window
Clustering:    ts, comment_id
Columns:       user_id, text, state (visible|removed|shadow), offset_ms
```

Time-bucketing the partition key prevents one hot video from becoming one hot partition, and `offset_ms` (position in the broadcast timeline) is what makes VOD replay possible later.

**Hot tail cache (Redis per video):** last ~100 comments for late-join history — one `LRANGE`, no Cassandra read on the join path.

**Gateway state (memory only):** `video_id → set<connection>` plus per-connection last-sent cursor. Deliberately **no durable per-viewer queue** — 20 M durable queues for lossy delivery is the classic overbuild; the durable log + client cursor already gives replay to anyone who cares.

**Counters:** per-gateway viewer subtotals and reaction counts, merged by a per-video aggregator; reactions are additive and commutative, so lossy sub-second merging is harmless.

## High-Level Design

```mermaid
flowchart LR
  P[Commenter] -->|POST comment| W[Write API]
  W --> M[Moderation filter<br/>sync fast checks]
  M --> K[(Kafka<br/>partition by video_id)]
  K --> S[(Comment store<br/>+ Redis hot tail)]
  K --> D[Dispatcher for video<br/>sample + batch 500ms]
  D -->|1 frame per gateway| G1[Gateway 1]
  D -->|1 frame per gateway| G2[Gateway 2..300]
  G1 -->|SSE frames| V1[Viewers 1..100K]
  G2 -->|SSE frames| V2[Viewers ...20M]
```

Component roles:

- **Write API + sync moderation**: auth, rate-limit (per-user 1 comment/2 s solves half your firehose at the source), and fast inline checks (blocklist, link spam) in single-digit ms. Then produce to Kafka — the accept is durable from this point.
- **Kafka, partitioned by `video_id`**: the ordered source of truth per video; decouples the calm write path from the violent read path.
- **Dispatcher (per-video consumer)**: the brain. Consumes the video's stream, applies the **sampling policy**, coalesces 500 ms frames, and sends each frame once per subscribed gateway. Small videos share dispatcher shards; a hot video gets a dedicated (eventually partitioned) dispatcher.
- **Gateways**: hold SSE connections, replicate frames locally, track per-video membership, report counter subtotals. This tier is shared with other realtime products — same boxes, different event types.

```mermaid
sequenceDiagram
  participant V as Viewer
  participant G as Gateway
  participant R as Redis hot tail
  participant D as Dispatcher
  V->>G: GET /comments/stream (SSE)
  G->>R: last 20 comments
  R-->>G: history
  G-->>V: history frame + subscribe
  Note over G,D: gateway already in video's gateway set
  D-->>G: frame id 173-8843 (every 500ms)
  G-->>V: event: comments (id 173-8843)
  Note over V: network blip, 30s gap
  V->>G: reconnect, Last-Event-ID: 173-8843
  G-->>V: catch-up: latest ~20 only, "342 skipped"
```

> **Deep dive:** Why per-video *dispatchers* instead of having gateways consume Kafka directly? With 300 gateways each consuming the hot video's partition you get 300 redundant consumers doing identical sampling — and no single point where "what do 20 M people see" policy lives. The dispatcher is that policy point: sampling, ordering, batching decided once, then distributed. It's the same one-to-few-to-many tree LinkedIn describes for live reactions and Twitch uses in its chat edge/backend split.

## Deep Dives & Bottlenecks

**The hot video partitions itself.** One Kafka partition ingesting 10 K/s is fine; one dispatcher *process* sampling and pushing to 300 gateways is fine; but at 50 M viewers or 50 K comments/s, split the *role*: promote the video to N ingest partitions (accepting cross-partition ordering fuzz — invisible under sampling) and a two-tier dispatch tree — root dispatcher → K regional relays → gateways. Detection must be automatic: a video crossing viewer/rate thresholds is promoted live, with the dispatcher handing its Kafka offsets to the new tree. Have this "promotion" story ready — it's the staff-level follow-up.

**Sampling policy — the product-infra boundary.** At 10 K/s in and 10/s out you're discarding 99.9 %, so *which* 0.1 % matters: always the viewer's own comments (injected locally by their gateway — free personalization with zero per-viewer server state); always creator/pinned comments (delivered on a reserved non-sampled lane); then fill remaining slots via cheap heuristics in the dispatcher — commenter reputation, dedup of near-identical spam ("GOAL!!!" × 4,000 → one entry + a counter badge), light diversity sampling. Everything is *stored*, so sampling is a rendering choice, reversible in replay.

**Reconnect and join storms.** Event start (20 M joins in minutes) and a mid-match gateway crash (100 K simultaneous `EventSource` retries) are the same storm. Mitigations: server-directed retry jitter (SSE's `retry:` field), history served from the Redis hot tail instead of the DB, and a hard cap on catch-up — after a gap, send the latest ~20 comments plus a "342 comments skipped" marker, never the backlog. A viewer who missed 30 s of a firehose wants *now*, not a replayed flood.

**Moderation: inline vs async.** Split by latency budget. Inline (blocking accept, <10 ms): regex/blocklists, URL and rate spam — cheap checks whose misses are catastrophic. Async (ML toxicity, image OCR, human review, 100 ms–minutes): runs from the Kafka stream and *retracts* — flips the stored row to `removed` and emits a tombstone event so gateways drop it from un-rendered frames and clients hide it if already shown. The interview trap is proposing full ML scoring inline: you've put a GPU inference call on the accept path of a viral event. Shadow-banning falls out naturally: mark `shadow`, keep echoing to the author's own gateway lane, exclude from sampling.

**Celebrity streams and regional fan-out.** With viewers on five continents, a single-region dispatcher pushes every frame across oceans 300 times. Instead build the tree along the network: origin dispatcher → one relay per region (5 intercontinental sends per frame) → regional gateways → viewers. Comment *ingest* still converges on the origin's Kafka (10 K/s crosses oceans cheaply; 40 M frames/s must not). This is the same topology as the video CDN itself — say that out loud; interviewers reward the symmetry. Regional relays also localize failure: a flaky trans-Pacific link degrades Asia's comment lag, not the stream globally.

**Replay for VOD.** Because every accepted comment persisted with `offset_ms`, VOD replay is a range scan: player at offset 54:10 fetches `(video_id, bucket≈54:10)` forward, and the client re-renders comments on the original timeline. Two subtleties: replay reads must apply *current* moderation state (that `removed` flip must hold retroactively — store state, don't hard-delete into ambiguity), and replay can afford a *better* selection than the live sample since ranking signals (likes, replies) have matured. Live sampling loses nothing permanently — the log is complete.

> **Pitfall:** Slow consumers. One viewer on 2G can't ack 2 frames/s; if the gateway buffers per-connection backlogs it eventually OOMs — one slow client class taking down 100 K neighbors. The rule for lossy streams: never buffer more than ~2 frames per connection; drop oldest and mark the next frame `skipped`. Backpressure on a broadcast means dropping, not queueing.

## Trade-offs

| Decision | Options | Call & why |
|---|---|---|
| Delivery transport | SSE / WebSocket / long-poll | **SSE** — one-way flow, free auto-reconnect + `Last-Event-ID`, plain-HTTP friendliness; WS only if this rides an existing bidirectional gateway; long-poll is 20 M requests × every 2 s of pure overhead |
| Completeness | Deliver every comment vs sample | **Sample on hot streams** — 2 × 10¹¹ deliveries/s is unbuildable *and* unreadable; durable log keeps sampling reversible |
| Ordering | Strict total order vs ~500 ms fuzz | **Fuzzy** — batching frames already reorders within a window; strict ordering would serialize the hot path for an ordering no human can perceive |
| Per-viewer state | Durable queues/cursors vs stateless broadcast + client cursor | **Stateless** — durability for a lossy read path is the classic overbuild; the poster's durability need is met by the log |
| Moderation placement | All inline vs all async | **Split by latency budget** — cheap checks inline, ML/human async with retraction events |
| Viewer count | Exact vs 2 s-lagged aggregate | **Approximate** — additive per-gateway subtotals; exactness at 20 M is cost with no user value |

## Interview Follow-up Questions

**"IPL final, 25 M concurrent — what breaks first, and what's the mitigation?"** First failure is fan-out bandwidth/CPU at the single-region dispatcher-to-gateway hop, closely followed by join storms at match start. Mitigations: regional relay tree so each frame crosses the backbone once per region; frame batching (2/s regardless of comment rate); jittered `retry:` on reconnect; and heavier sampling as pure load-shedding — degrade richness, never availability.

**"Why not have every viewer poll every 2 seconds? Do the math."** 20 M ÷ 2 s = 10 M req/s of TLS + auth + routing overhead to mostly return "nothing new," against ~40 M *tiny* frames/s over already-open SSE streams — and polling adds ~1 s average staleness. Persistent one-way streams are strictly cheaper per delivered byte at this fan-out; polling only wins for small audiences or CDN-cacheable feeds.

**"A viewer disconnects for 30 s — how do they catch up without a duplicate flood?"** `EventSource` reconnects with `Last-Event-ID`. If the gap is small, the gateway resumes from its ring buffer past that ID (no duplicates — IDs are monotonic per stream). If the gap exceeds the buffer, send the latest ~20 comments plus a skipped-count marker. Never replay a firehose backlog.

**"How does the commenter always see their own comment if you're sampling 99.9 % away?"** Local echo in the client for instant paint, plus the gateway injects the author's own accepted comments into their stream outside the sampled lane. No per-viewer server-side personalization needed — the gateway already knows which connections posted what.

**"Comment volume is 100/s — does all this machinery still make sense?"** The architecture stays; the knobs relax. Below readability thresholds the dispatcher passes everything through unsampled, a shared dispatcher shard serves thousands of small videos, and no regional tree spins up. The design must be cheap at the median — per-video cost is a couple of registry entries and a Redis tail.

**"Where can a comment be lost, and which losses are acceptable?"** After Kafka ack: nowhere durable — store and dispatcher both consume the log. Acceptable losses are all read-side: sampled out, frame dropped for a slow consumer, reconnect gap. The one unacceptable window is accepting the POST before the Kafka ack — so don't: return 202 only after produce succeeds.

**"How do removals propagate to 20 M clients who may have already rendered the comment?"** Async moderation emits a tombstone on the same stream; gateways strip the comment from un-sent frames, and clients hide rendered ones on tombstone receipt. Bounded staleness (a toxic comment may be visible for seconds) is the honest answer — sub-second global retraction would mean sync ML on the write path.

**"Reactions run 100× comment volume — same pipeline?"** Same tree, different payload: reactions aggregate into per-interval *counts* at the gateway and merge additively upstream, so volume compresses instead of fanning out — 500 K hearts/s becomes one integer per frame. Never ship individual reaction events to viewers.

## Resources

- [Streaming a Million Likes/Second: Real-Time Interactions on Live Video (InfoQ — Akhilesh Gupta, LinkedIn)](https://www.infoq.com/presentations/linkedin-play-akka-streaming-video/) — the definitive public talk on this exact problem: SSE choice, subscription registries, and the multi-tier fan-out math for live reactions.
- [Under the Hood: Broadcasting Live Video to Millions (Meta Engineering)](https://engineering.fb.com/2015/12/03/ios/under-the-hood-broadcasting-live-video-to-millions/) — Facebook Live's skew problem from the source, including the thundering-herd handling that motivates this chapter's join-storm section.
- [Scaling Hotstar for 25 Million Concurrent Viewers (YouTube — Gaurav Kamboj)](https://www.youtube.com/watch?v=QjvyiyH4rr0) — cricket-scale traffic patterns: why you pre-scale for known events, and how ladders of graceful degradation are planned in advance.
- [WebSockets vs Server-Sent Events (Ably)](https://ably.com/blog/websockets-vs-sse) — a fair engineering comparison of the two transports; internalize it so the SSE-vs-WS discussion takes you ninety confident seconds.
- [Twitch Engineering: An Introduction and Overview](https://blog.twitch.tv/en/2015/12/18/twitch-engineering-an-introduction-and-overview-a23917b71a25/) — Twitch's chat edge/backend split, a production example of the two-level fan-out tree with per-channel pub/sub.
- [Kafka Documentation — Design](https://kafka.apache.org/documentation/#design) — the log-as-decoupling-layer rationale; read it to defend "partition by video_id" and consumer-group dispatch under interviewer pressure.
