---
title: "Design: LRU & LFU Cache"
description: "Composing a hash map with a doubly linked list for O(1) LRU, then the frequency-bucket step up to LFU — the most-asked design-coding question."
order: 4
status: stub
chapterType: concept
difficulty: advanced
tags: [design, lru-cache, lfu-cache, linked-list, hash-map]
---

## What & Why

- LRU Cache is the highest-frequency "design a data structure" interview question — O(1) get and put is the bar
- Tests composition: no single structure suffices; map-for-lookup + list-for-order together do

## How It Works

- Doubly linked list of nodes (most-recent at head) + map from key to node; move-to-front on access, evict from tail
- Sentinel head/tail nodes to eliminate null-pointer edge cases in splicing
- LFU Cache: map of frequency → doubly linked list (frequency buckets), track minFreq, evict LRU within lowest frequency

## Variations & Alternatives

- Language shortcuts (OrderedDict, LinkedHashMap) — when interviewers allow them and why they usually don't
- Real-cache context for follow-ups: TTL entries, approximate LRU (Redis sampling), segmented LRU

## Where It Shows Up in Interviews

- LRU Cache verbatim; LFU Cache as the hard escalation
- Related composition designs: Insert Delete GetRandom O(1), Design Twitter's feed merge, Min Stack's auxiliary state

## Trade-offs & Failure Modes

- put on an existing key must update value and recency — the classic missed case
- LFU tie-breaking (LRU within a frequency) and minFreq maintenance bugs
- Thread-safety follow-up: a global lock vs sharded locks

## Interview Follow-up Questions

- "Why a doubly linked list and not a singly linked one?"
- "Make it thread-safe — where does the single-lock design bottleneck?"
- "How would you add per-entry TTL without a background thread?"

## Resources

- Reference implementations with sentinel-node list surgery explained
- Posts on production cache eviction (Redis approximated LRU, Caffeine's W-TinyLFU)
