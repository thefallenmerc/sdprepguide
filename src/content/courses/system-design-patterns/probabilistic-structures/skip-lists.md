---
title: "Skip Lists"
description: "Probabilistic balanced search: the sorted structure behind Redis ZSETs and MemSQL indexes."
order: 4
status: stub
chapterType: pattern
difficulty: intermediate
tags: [skip-list, sorted-sets, redis, data-structures]
companies: [Redis, SingleStore, LevelDB, Meta]
---

## What & Why

- Sorted linked list with probabilistic express lanes → O(log n) search/insert/delete without rotation logic.
- Why Redis chose it over red-black trees for ZSETs: simpler, range-friendly, and rank queries fall out naturally.

## How It Works

- Tower building via coin flips (p=1/2 or 1/4); search descends levels left-to-right.
- Insert/delete without rebalancing; expected height O(log n).
- Rank/range support: span counters on forward pointers give O(log n) ZRANGEBYSCORE / leaderboard rank.

## Variations & Alternatives

- Deterministic skip lists; concurrent lock-free skip lists (Java ConcurrentSkipListMap) — easier than lock-free trees.
- Alternatives: B-trees (disk), red-black/AVL (memory, worst-case bounds).

## Where It Shows Up in Interviews

- Leaderboard designs ("rank of player X among 100M") — the canonical skip-list answer.
- LLD rounds: implement a sorted map with concurrent access; MemTable internals in LSM discussions.

## Trade-offs & Failure Modes

- Probabilistic worst case (bad flips) vs guaranteed tree bounds; extra pointer memory.
- Cache-unfriendliness vs B-tree nodes for disk-resident data.

## Interview Follow-up Questions

- 5-8 pushes: why Redis avoided RB-trees, implementing rank queries, concurrency approach, expected vs worst-case height.

## Resources

- Pugh's original skip list paper, antirez on ZSET internals, ConcurrentSkipListMap source notes, MIT 6.046 skip list lecture.
