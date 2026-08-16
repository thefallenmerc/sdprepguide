---
title: "Fan-out Patterns (Push vs Pull)"
description: "One event, many recipients: fan-out on write vs read, hybrid celebrity handling, infrastructure shapes, amplification control, and fan-in."
order: 8
status: complete
chapterType: pattern
difficulty: intermediate
tags: [fan-out, fan-in, push-pull, feeds, scatter-gather, backpressure]
companies: [Twitter, Instagram, LinkedIn, Discord, ShareChat]
---

## What & Why

Fan-out is the problem of delivering **one event to many recipients**: a tweet to ten million followers, a group message to two hundred devices, an order event to six downstream services, a price tick to every open dashboard. It is the multiplication step in a distributed system — the point where one write becomes N units of work — and *where* you pay that multiplication is one of the most consequential choices in system design.

There are exactly two places to pay:

- **Fan-out on write (push):** do the multiplication at publish time. Precompute each recipient's view; reads become a cheap single lookup.
- **Fan-out on read (pull):** store the event once. Each recipient's read does the work of gathering and merging.

Every fan-out design — feeds, notifications, chat, pub-sub — is some placement of work along this axis, and the correct placement depends on three numbers: **recipient count**, **read/write ratio**, and **how personalized each recipient's view is**. Feeds are the canonical arena because their numbers are extreme, but the trade appears anywhere one event has many consumers.

> **Interview tip:** Frame it as "where do we pay the multiplication?" before naming push or pull. Interviewers at staff loops are testing whether you reason from the read/write asymmetry and the follower distribution, not whether you memorized Twitter's answer.

## How It Works

### The fundamental trade, with numbers

Take a feed system: 200M users, average 200 followers, ~5 feed reads per user per day, posts at ~5,000/sec peak.

**Push:** each post triggers `followers` inbox writes. 5,000 posts/sec × 200 avg followers = **1M inbox writes/sec** — a 200× write amplification, absorbed by async workers into something cheap per-write (a Redis list/zset insert). Reads are O(1): fetch your precomputed inbox. Storage: 200M users × 800-entry capped inbox × ~30 bytes/entry ≈ **4.8 TB** of hot inbox data — real but bounded, because inboxes are truncated, not infinite.

Now the tail: one user with **10M followers** posts. That single post is 10M writes. At 100k inserts/sec across your worker fleet, the fan-out takes ~100 seconds — some followers see the post minutes late, and one celebrity's posting spree can starve everyone else's fan-out queue. Push fails precisely on the heavy tail of the follower distribution.

**Pull:** a post is one write to the author's own timeline. A read merges recent posts from all followees: following 200 accounts means ~200 fetches (heavily cache-assisted) plus a k-way merge by timestamp, on every feed load. 200M users × 5 reads/day ≈ 11.6k reads/sec average — each doing 200× the work of a push read. Pull fails on the *other* tail: the user following 5,000 accounts, and read-heavy workloads generally, since feeds are read far more often than any followee posts.

| | Fan-out on write (push) | Fan-out on read (pull) |
|---|---|---|
| Write cost | O(followers) per post | O(1) per post |
| Read cost | O(1) inbox fetch | O(followees) merge |
| Read latency | Lowest, predictable | Higher, tail-sensitive |
| Killed by | Celebrity authors (huge follower counts) | Heavy readers / read-dominated workloads |
| Wasted work | Fanning out to inactive users who never read | Re-merging identical results on every read |
| Freshness | Fan-out lag (seconds–minutes) | Always current at read time |
| Storage | Per-recipient inboxes (duplicated refs) | Single copy per post |

> **Pitfall:** Quoting only *average* fan-out cost. The follower distribution is power-law: the mean is 200 but the max is 100M, and system behavior is dictated by the max. Averages make push look trivially cheap; the p99.99 author is the whole problem.

**Hybrid — the real answer.** Push for the ~99.9% of authors below a follower threshold (Twitter's was on the order of tens of thousands); for celebrities, don't fan out at all. A reader's feed = their precomputed inbox **merged at read time** with recent posts from the celebrities they follow — a tiny pull (most users follow a handful of celebrities) bolted onto a cheap push read. Wasted work drops further by skipping fan-out to users inactive for 30+ days and backfilling their feed via pull when they return. Worked capacity math and ranking live in the [news feed chapter](/courses/system-design/social-and-feeds/design-a-news-feed/) — in a pattern discussion, establish the trade and the threshold logic, and defer feed-specific depth there.

### Infrastructure shapes

Fan-out is also a question of *what physical shape* the delivery takes. Three recur:

**Shape 1 — broker topic fan-out (few, durable consumers).** One event, N consumer *groups*, each maintaining its own offset into the same log. The broker doesn't copy the message N times; consumers pull independently. This is the shape for service-to-service fan-out (order-placed → email, analytics, inventory) — recipients number in the tens, each needs durability and replay.

```mermaid
flowchart LR
  P[Producer] --> T[(Kafka topic<br/>order-events)]
  T -->|offset A| S1[Email service]
  T -->|offset B| S2[Analytics]
  T -->|offset C| S3[Inventory]
```

**Shape 2 — per-recipient inboxes/queues (many recipients, personalized views).** Workers materialize an entry per recipient — Redis lists for feeds, a queue per subscription, a mailbox per user. This is push fan-out made physical: expensive at write time, O(1) at read time, and the only shape that supports per-recipient state (read cursors, per-user ranking, retention).

```mermaid
flowchart LR
  E[Post event] --> Q[(Fan-out queue)]
  Q --> W1[Worker]
  Q --> W2[Worker]
  W1 --> I1[(Inbox: user A)]
  W1 --> I2[(Inbox: user B)]
  W2 --> I3[(Inbox: user C)]
  W2 --> IN[(Inbox: user N …)]
  I1 -. O(1) read .-> R[Reader]
```

**Shape 3 — connection-gateway broadcast (massive ephemeral audiences, realtime).** For live delivery — chat, presence, live scores — you don't queue per recipient; you route once to each *gateway* holding relevant connections, and the gateway writes to its local sockets. The fan-out tree has two levels: event → K gateways → M connections each, so the backbone carries K messages, not K×M. Discord delivers a message to a 100k-member server this way: one publish, a handful of gateway nodes, each iterating its local subscriber sockets. Delivery is best-effort to whoever is connected; durability, if needed, comes from a parallel Shape-2 inbox.

```mermaid
flowchart TD
  E[Message event] --> R[Router / pub-sub backbone]
  R --> G1[Gateway 1<br/>40k conns]
  R --> G2[Gateway 2<br/>40k conns]
  R --> G3[Gateway 3<br/>40k conns]
  G1 --> C1((sockets))
  G2 --> C2((sockets))
  G3 --> C3((sockets))
```

Real systems compose shapes: a feed post rides Shape 1 (post-events topic) into Shape 2 (inbox fan-out) while simultaneously hitting Shape 3 to nudge online followers.

### Amplification control

When fan-out feeds a human-facing channel, raw delivery is hostile — 40 events should not be 40 pushes. Three dampers, applied per recipient:

- **Batching:** accumulate for a short window (or size limit), deliver one combined payload. Trades bounded latency for fewer deliveries.
- **Coalescing:** newer events *replace* older undelivered ones for the same key — "7 new messages" supersedes "6 new messages." State per key, not a queue per key.
- **Digest:** scheduled rollup (hourly/daily) for low-urgency classes; the extreme end of batching.

The mechanics — priority classes, per-user rate limits, quiet hours — are detailed in the [notification system chapter](/courses/system-design/messaging-and-realtime/design-a-notification-system/); the pattern-level point is that amplification control is itself a fan-in stage bolted onto the fan-out's output.

### Backpressure and slow-consumer isolation

With many recipients, some are always slow: a dead webhook, a device on 2G, a consumer group mid-deploy. The cardinal rule is that **one slow recipient must not stall the other N−1**, which means per-recipient buffering with per-recipient limits:

- **Shape 1:** slow consumer groups just lag; their cost is retention (disk), not other consumers' latency. The failure mode is falling off the log's retention window.
- **Shape 2:** bound each inbox (cap + truncate oldest); a recipient who never drains loses old entries, not everyone else's throughput. Route persistent failures to a dead-letter path rather than retrying inline.
- **Shape 3:** per-connection send buffers with a hard cap; on overflow, disconnect the client and let it resume via catch-up fetch (Shape 2) on reconnect. Never let one saturated socket block the gateway's event loop.

> **Deep dive:** The unifying principle is *isolation via per-recipient bounded state, with degradation instead of blocking*. Every mature fan-out system converges on it: Kafka via per-group offsets + retention, feed systems via capped inboxes, gateways via drop-and-resync. The design question is never "how do we avoid slow consumers" — it's "what do we sacrifice for them: their latency, their completeness, or their connection?"

## Variations & Alternatives

- **Fan-in — the mirror problem.** Many events → one recipient view: aggregating "1,247 people liked your post" instead of 1,247 notifications, or merging N followee timelines into one feed (pull *is* fan-in at read time). Counters + coalescing replace per-event delivery once volume crosses the annoyance threshold.
- **Scatter-gather.** Request-shaped fan-out: query N shards/services in parallel, gather, merge — search across index partitions, price aggregation across suppliers. Latency is governed by the *slowest* of N (p99 of one shard becomes ~p50 of the gather at N=100), so pair it with **hedged requests** — send a duplicate to another replica after a short delay (e.g., the p95 mark) and take the first answer — and partial-result timeouts ("return 48 of 50 shards").
- **Bounded inbox + backfill:** cap pushed inboxes at a few hundred entries; readers who scroll past the cap fall back to pull. Bounds storage and makes push viable at feed scale.
- **Per-device vs per-conversation fan-out (messaging):** WhatsApp-style groups fan out server-side to each member's device queues at send time (push, small N, capped group size — the cap exists precisely to bound fan-out); channels/communities at larger N switch to conversation-level storage with per-member cursors (pull).
- **Tiered fan-out:** gateway trees (Shape 3) generalize to relay hierarchies — regional relays fan out to edge nodes fan out to connections — turning O(N) single-node work into O(branching factor) per tier.

## Where It Shows Up in Interviews

- **Design Twitter / Instagram / a news feed** — *the* canonical setting; the hybrid celebrity strategy with amplification numbers is the expected staff-level answer.
- **Design WhatsApp / Slack / Discord** — group-message fan-out, per-device queues, gateway broadcast, and why group-size caps exist.
- **Design a notification system** — fan-out composed with batching/coalescing/digest and per-channel rate limits.
- **Design a live-scores / stock-ticker / watch-party system** — pure Shape 3, where the discussion is gateway topology and slow-socket handling.
- **Design search / an aggregator** — scatter-gather with hedging and partial results.
- **Webhook delivery platforms** (Stripe-style) — per-endpoint queues, retry budgets, and slow-endpoint isolation.

## Trade-offs & Failure Modes

- **Write amplification (push):** one celebrity post = millions of writes; fan-out lag becomes user-visible staleness, and a burst of hot authors can back up the fan-out queue for everyone. Mitigate with the hybrid threshold and dedicated queues/worker pools for large fan-outs so whales don't starve minnows.
- **Wasted work (push):** fanning out to users who never return. At 200 avg followers and 20% DAU, ~80% of inbox writes are never read. Skip inactive users; backfill on return.
- **Thundering reads (pull):** a spike (halftime of a big match) multiplies every read by O(followees) simultaneously; hot followee shards melt. Mitigate with short-TTL result caching and per-author recent-post caches.
- **Hybrid merge bugs:** duplicates when an author crosses the celebrity threshold (present in both inbox and pull set) — dedupe by post ID at merge; and threshold *flapping* — add hysteresis.
- **Consistency after unfollow/block:** pushed entries from the unfollowed author linger in the inbox. Options: lazy filter at read (cheap, standard), or eager purge for blocks, where surfacing the content is unacceptable. Say the block case unprompted.
- **Fan-out worker crash mid-fan-out:** 10M-follower delivery half done. Fan-out must be resumable (checkpoint follower-cursor) and idempotent (inbox insert by post ID is a no-op on replay) — at-least-once, deduped, same as every delivery pipeline.
- **Scatter-gather tail collapse:** at high N, someone is always slow; without hedging/partial timeouts, p50 of the aggregate tracks p99.9 of members. Hedge, and cap hedges (~5% extra load) to avoid retry storms.

## Interview Follow-up Questions

**"How do you pick the celebrity threshold?"**
It's where marginal fan-out cost exceeds marginal pull cost, tuned empirically: model fan-out write cost per post against added read-merge cost for that author's followers, and pick the crossover given your worker capacity and read-latency SLO. Cite Twitter's order-of-magnitude (~tens of thousands) and add hysteresis so authors near the line don't flap between modes.

**"A user unfollows someone — what happens to their feed?"**
Pushed entries from that author remain in the inbox; filter them lazily at read time against the current follow set rather than eagerly purging (an O(inbox) write per unfollow). For *blocks*, purge eagerly or hard-filter — showing a blocked user's content is a correctness bug, not a staleness bug.

**"Walk me through the storage math for push inboxes."**
Users × inbox cap × entry size: 200M × 800 entries × ~30 B (post ID + author + timestamp + flags) ≈ 4.8 TB — feasible in a sharded Redis/KV tier. The two levers are the cap (truncate + pull-backfill beyond it) and skipping inactive users, which cuts hot storage roughly by the inactive fraction.

**"Your fan-out queue is 10 minutes behind. What do you do?"**
Triage: is it a whale post or general overload? Isolate large fan-outs onto a separate queue/worker pool so they can't starve normal traffic; scale workers horizontally (fan-out is embarrassingly parallel); and if lag persists, degrade gracefully — flip the largest fan-outs to pull-on-read, prioritizing recency of small fan-outs over completeness of huge ones.

**"How is delivering to 100k online users different from 100k inboxes?"**
Inboxes are durable per-recipient state — write amplification but O(1) reads and offline delivery. Online broadcast routes once per *gateway*, not per user, so the backbone cost is O(gateways); delivery is ephemeral and best-effort. Real chat systems run both: gateway broadcast for the online path, inbox (or per-device queue) as the durable catch-up path on reconnect.

**"In scatter-gather over 100 shards, how do you keep p99 sane?"**
Hedged requests: fire a duplicate to another replica after ~p95 delay, take the first response, cancel the loser — Dean & Barroso's "Tail at Scale" result, large p99 cuts for a few percent extra load. Combine with a gather deadline returning partial results, and rank completeness below latency when the product tolerates it (search does).

**"Same event must reach 6 internal services and 2M end users — one mechanism?"**
No — compose shapes. Services: broker topic with independent consumer groups (durable, replayable, N is tiny). End users: inbox fan-out and/or gateway broadcast downstream of one of those consumers. Forcing 2M users through per-user Kafka topics, or services through user-push infrastructure, fails on partition-count and durability mismatches respectively.

**"How do you avoid sending someone 40 push notifications when 40 events hit them?"**
Coalesce per (user, context) key — later events replace undelivered ones — plus a short batching window and per-user rate limits, with digest rollup for low-urgency classes. This is a fan-in/aggregation stage on the fan-out output; the full policy design is in the notification-system chapter.

## Resources

- [Raffi Krikorian — "Timelines at Scale" (InfoQ/QCon talk)](https://www.infoq.com/presentations/Twitter-Timeline-Scalability/) — the primary source for Twitter's hybrid push/pull timeline, with real fan-out latency and Redis-cluster numbers.
- [DDIA, Chapter 1 & 12 (Kleppmann)](https://dataintensive.net/) — uses the Twitter fan-out example to define the read/write-cost trade precisely; the cleanest formal framing of this whole chapter.
- [Instagram Engineering — feed and infrastructure posts](https://instagram-engineering.com/) — production accounts of feed delivery and ranking at Meta scale, including where precomputation stops and ranking-at-read begins.
- [Discord — "How Discord Handles Push Request Bursts of Over a Million Per Minute"](https://discord.com/blog/how-discord-handles-push-request-bursts-of-over-a-million-per-minute-with-elixirs-genstage) — gateway-shape fan-out with explicit backpressure (GenStage demand), the best public write-up of slow-consumer isolation at the socket tier.
- [Dean & Barroso — "The Tail at Scale" (CACM 2013)](https://research.google/pubs/the-tail-at-scale/) — the scatter-gather tail-latency math and hedged-request technique; short and canonical.
- [ByteByteGo — news feed system chapter](https://bytebytego.com/courses/system-design-interview/design-a-news-feed-system) — a compact interview-formatted rehearsal of the push/pull/hybrid narrative.
- [LinkedIn Engineering — "FollowFeed"](https://www.linkedin.com/blog/engineering/archive/followfeed-linkedin-s-feed-made-faster-and-smarter) — a large-scale *pull-leaning* feed architecture; useful as the counterweight to Twitter's push-leaning story.
