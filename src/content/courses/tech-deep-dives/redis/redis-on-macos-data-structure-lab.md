---
title: "Redis on macOS: Data Structure Lab"
description: "Install Redis with Homebrew and drive every core data structure from redis-cli, watching encodings and memory behavior live."
order: 4
status: stub
chapterType: hands-on
difficulty: beginner
tags: [redis, macos, cli, lab, data-structures]
---

## What & Why

- Fluency in redis-cli plus OBJECT/MEMORY introspection turns encoding trivia into things you've actually observed.
- Every pattern chapter builds on the structures exercised here.

## How It Works

- What each structure exercise demonstrates: strings/bitmaps, hashes, lists, sets, sorted sets, streams, HyperLogLog.
- Introspection commands that reveal internals: `OBJECT ENCODING`, `MEMORY USAGE`, `DEBUG SLEEP`, `MONITOR`, `SLOWLOG`.

## Mac Setup (Apple Silicon / Homebrew)

- `brew install redis`, then `brew services start redis` or foreground `redis-server /opt/homebrew/etc/redis.conf`.
- Verify with `redis-cli ping`; optional GUI: RedisInsight (cask) for visual poking.

## Step-by-Step Lab

- Build a session hash and watch `OBJECT ENCODING` flip from listpack to hashtable as fields grow past thresholds.
- Implement a leaderboard with ZADD/ZINCRBY/ZREVRANGE and query a user's rank; measure `MEMORY USAGE` at 1K vs 100K members.
- Create a stream with XADD, consume via XREADGROUP with two consumers, crash one, and reclaim its pending entries with XAUTOCLAIM.
- Count uniques with PFADD/PFCOUNT vs a real set; compare memory and error rate.
- Run `DEBUG SLEEP 2` from a second CLI to feel single-threaded blocking firsthand; inspect SLOWLOG.

## Variations & Alternatives

- Re-run the lab against a `redis:alpine` container under colima to compare setups.
- Try the same exercises on Valkey to confirm compatibility.

## Where It Shows Up in Interviews

- Concrete numbers ("a 100K-member zset cost ~X MB on my machine") make design answers credible.

## Trade-offs & Failure Modes

- brew-service config drift vs container reproducibility; localhost-only binding defaults and protected mode.

## Interview Follow-up Questions

- Which structure would you pick for "show me this user's rank among 10M players," and what's the complexity?
- How did the stream's pending-entries list behave when a consumer died?

## Resources

- Curated links: Redis data-types tutorial, redis-cli tricks posts, RedisInsight docs, memory-optimization guide.
