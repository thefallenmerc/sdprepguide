---
title: "Fan-out Patterns (Push vs Pull)"
description: "Fan-out-on-write vs fan-out-on-read, hybrid celebrity handling, and where feeds get expensive."
order: 8
status: stub
chapterType: pattern
difficulty: intermediate
tags: [fan-out, feeds, push-pull, timeline]
companies: [Twitter, Instagram, ShareChat, LinkedIn]
---

## What & Why

- Push (fan-out-on-write): precompute each follower's feed at post time. Pull (fan-out-on-read): assemble at read time.
- The pattern behind timelines, notification delivery, and group messaging cost models.

## How It Works

- Push mechanics: async workers write post IDs into per-user inbox lists (Redis); read is a cheap list fetch.
- Pull mechanics: read merges recent posts from all followees — write-cheap, read does a k-way merge.
- Hybrid: push for normal users, pull for celebrity authors above a follower threshold (Twitter's approach).

## Variations & Alternatives

- Notification fan-out via pub-sub topics; group chat fan-out per device vs per conversation.
- Bounded inboxes with truncation + on-demand backfill.

## Where It Shows Up in Interviews

- Design Twitter/Instagram feed — the canonical staff-level cost-model discussion.
- Also: WhatsApp group delivery, activity streams, watch-party sync.

## Trade-offs & Failure Modes

- Push: write amplification (1 post × 10M followers), wasted work for inactive users.
- Pull: read latency and hot storage on followee posts; thundering reads at peak.

## Interview Follow-up Questions

- 5-8 pushes: choosing the celebrity threshold, feed consistency after unfollow, dedupe on hybrid merge, storage math for inboxes.

## Resources

- Twitter timeline architecture talks (Raffi Krikorian), Instagram feed engineering posts, ByteByteGo newsfeed chapter, Redis fan-out case studies.
