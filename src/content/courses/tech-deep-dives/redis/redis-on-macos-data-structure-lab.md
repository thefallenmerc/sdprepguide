---
title: "Redis on macOS: Data Structure Lab"
description: "Install Redis with Homebrew on Apple Silicon and drive every core data structure from redis-cli, watching encodings flip and memory grow live with OBJECT ENCODING and MEMORY USAGE."
order: 4
status: complete
chapterType: hands-on
difficulty: beginner
tags: [redis, macos, cli, lab, data-structures, encodings]
companies: [Amazon, Google, Uber, Airbnb, Discord]
---

## What & Why

You can read that a hash "converts from listpack to hashtable past 128 entries" ten times and still fumble it in an interview. Run `OBJECT ENCODING` and watch it flip once, and it's yours forever. This lab turns the encoding trivia from [Redis Internals](/courses/tech-deep-dives/redis/redis-internals/) into things you have observed on your own machine, and gives you concrete numbers ("a 100K-member sorted set cost ~6 MB on my laptop") that make design answers credible.

Every pattern in [Redis Patterns](/courses/tech-deep-dives/redis/redis-patterns/) is built from the structures you exercise here, so this is the foundation lab. It takes about 30 minutes.

## How It Works

Redis picks a physical **encoding** for each value based on its size and contents, and exposes introspection commands that let you see the machine think:

| Command | What it reveals |
| --- | --- |
| `OBJECT ENCODING key` | the physical encoding (listpack, hashtable, intset, skiplist, quicklist, embstr, int) |
| `MEMORY USAGE key` | bytes the key + value occupy, including overhead |
| `TTL key` / `PTTL key` | remaining time-to-live in seconds / milliseconds |
| `DEBUG SLEEP n` | block the single main thread for n seconds (feel single-threading) |
| `SLOWLOG GET` | commands that exceeded the slow threshold |
| `MONITOR` | live stream of every command the server receives |

You'll drive all of them from `redis-cli`. The pattern to watch for throughout the lab is the one-way encoding upgrade every collection undergoes as it grows:

```mermaid
flowchart LR
  A["Small collection<br/>(compact, contiguous)"] -->|cross entry limit<br/>or value-size limit| B["Large collection<br/>(pointer-based)"]
  A -. "listpack / intset" .- A
  B -. "hashtable / skiplist / quicklist" .- B
  B -.->|never converts back| A
```

## Mac Setup (Apple Silicon / Homebrew)

On Apple Silicon, Homebrew lives under `/opt/homebrew` (not `/usr/local`). Install and start Redis:

```bash
brew update
brew install redis
```

Expected (abbreviated):

```
==> Installing redis
🍺  /opt/homebrew/Cellar/redis/7.x.x: 15 files, 2.5MB
```

Start it as a background service, or run it in the foreground in its own terminal tab:

```bash
# Option A: background service (survives terminal close)
brew services start redis

# Option B: foreground with the default config (Ctrl-C to stop)
redis-server /opt/homebrew/etc/redis.conf
```

Verify the server answers:

```bash
redis-cli ping
```

Expected output:

```
PONG
```

Check the version and confirm defaults you'll rely on:

```bash
redis-cli INFO server | grep redis_version
redis-cli CONFIG GET hash-max-listpack-entries
redis-cli CONFIG GET zset-max-listpack-entries
```

Expected (values may vary slightly by version):

```
redis_version:7.4.0
1) "hash-max-listpack-entries"
2) "128"
1) "zset-max-listpack-entries"
2) "128"
```

> **Note:** `brew install redis` gives you an Apple-Silicon-native (arm64) build — no Rosetta needed. Optionally install the GUI with `brew install --cask redisinsight` to poke at the same keys visually while you run the CLI.

## Step-by-Step Lab

Work in one terminal running `redis-cli`; open a second `redis-cli` where noted. Start clean:

```bash
redis-cli FLUSHALL
```

### Step 1 — Strings and the int/embstr/raw encodings

```bash
redis-cli SET counter 100
redis-cli OBJECT ENCODING counter
redis-cli SET name "alice"
redis-cli OBJECT ENCODING name
redis-cli SET bio "this string is definitely longer than forty-four bytes for sure"
redis-cli OBJECT ENCODING bio
```

Expected output:

```
OK
int
OK
embstr
OK
raw
```

You just saw all three string encodings: a small integer is stored as `int`, a short string as `embstr` (single allocation, ≤44 bytes), and a longer one as `raw`.

### Step 2 — A session hash flips listpack → hashtable

```bash
redis-cli HSET session:1 user_id 42 name alice role admin
redis-cli OBJECT ENCODING session:1
```

Expected:

```
(integer) 3
listpack
```

Now push it past the entry threshold and watch the flip:

```bash
redis-cli EVAL "for i=1,200 do redis.call('HSET', KEYS[1], 'field'..i, i) end return 'done'" 1 session:1
redis-cli OBJECT ENCODING session:1
```

Expected:

```
"done"
hashtable
```

The hash crossed `hash-max-listpack-entries` (128) and permanently converted to a `hashtable`. Confirm the memory cost:

```bash
redis-cli MEMORY USAGE session:1
```

Expected (order of magnitude):

```
(integer) 8000
```

### Step 3 — Sets: intset vs listpack vs hashtable

```bash
redis-cli SADD ints 1 2 3 42 100
redis-cli OBJECT ENCODING ints
redis-cli SADD tags redis cache lua
redis-cli OBJECT ENCODING tags
redis-cli SADD ints "not-a-number"
redis-cli OBJECT ENCODING ints
```

Expected:

```
(integer) 5
intset
(integer) 3
listpack
(integer) 1
listpack
```

An all-integer set is a dense `intset`; adding a non-integer forces it to `listpack` (and it would become a `hashtable` past the entry limit).

### Step 4 — A leaderboard with a sorted set, and its memory at scale

```bash
redis-cli ZADD leaderboard 100 alice 250 bob 175 carol
redis-cli ZREVRANGE leaderboard 0 -1 WITHSCORES
redis-cli ZREVRANK leaderboard alice
redis-cli OBJECT ENCODING leaderboard
```

Expected:

```
(integer) 3
1) "bob"
2) "250"
3) "carol"
4) "175"
5) "alice"
6) "100"
(integer) 2
listpack
```

`alice` is rank 2 (0-indexed, highest score first). Now load 100K members and measure:

```bash
redis-cli EVAL "for i=1,100000 do redis.call('ZADD', KEYS[1], i, 'player'..i) end return redis.call('ZCARD', KEYS[1])" 1 big_board
redis-cli OBJECT ENCODING big_board
redis-cli MEMORY USAGE big_board
redis-cli ZREVRANK big_board player50000
```

Expected (approximate):

```
(integer) 100000
skiplist
(integer) 6900000
(integer) 49999
```

The board converted to `skiplist` and cost roughly 6-7 MB for 100K members — and `ZREVRANK` still returned a rank in O(log N) with no scan. That number is your interview ammunition.

### Step 5 — TTL and expiration

```bash
redis-cli SET otp:alice 483920 EX 30
redis-cli TTL otp:alice
redis-cli PTTL otp:alice
redis-cli PERSIST otp:alice
redis-cli TTL otp:alice
```

Expected:

```
OK
(integer) 30
(integer) 29500
(integer) 1
(integer) -1
```

`TTL` of `-1` means "exists, no expiry"; `-2` means "key gone."

### Step 6 — Streams with a consumer group and reclaiming

```bash
redis-cli XADD orders '*' item book qty 2
redis-cli XADD orders '*' item pen qty 5
redis-cli XGROUP CREATE orders workers 0
redis-cli XREADGROUP GROUP workers alice COUNT 1 STREAMS orders '>'
```

Expected (IDs will differ):

```
"1718000000000-0"
"1718000000001-0"
OK
1) 1) "orders"
   2) 1) 1) "1718000000000-0"
         2) 1) "item"
            2) "book"
            3) "qty"
            4) "2"
```

`alice` now holds that entry in the Pending Entries List without acking. Simulate her crashing and have `bob` reclaim idle entries:

```bash
redis-cli XPENDING orders workers
redis-cli XAUTOCLAIM orders workers bob 0 0
```

Expected (abbreviated):

```
1) (integer) 1
2) "1718000000000-0"
3) "1718000000000-0"
...
2) 1) 1) "1718000000000-0"
      2) 1) "item" 2) "book" 3) "qty" 4) "2"
```

`bob` picked up the entry `alice` never acknowledged — at-least-once delivery in action.

### Step 7 — HyperLogLog vs a real set

```bash
redis-cli EVAL "for i=1,100000 do redis.call('PFADD', KEYS[1], 'visitor'..i) end return 'ok'" 1 uniques_hll
redis-cli EVAL "for i=1,100000 do redis.call('SADD', KEYS[1], 'visitor'..i) end return 'ok'" 1 uniques_set
redis-cli PFCOUNT uniques_hll
redis-cli MEMORY USAGE uniques_hll
redis-cli MEMORY USAGE uniques_set
```

Expected (approximate):

```
"ok"
"ok"
(integer) 100310
(integer) 12304
(integer) 6500000
```

The HLL estimated 100K uniques within ~0.3% error using ~12 KB, versus ~6.5 MB for the exact set — a ~500× memory win for an approximate count. (See [HyperLogLog](/courses/system-design-patterns/probabilistic-structures/hyperloglog/).)

### Step 8 — Feel the single thread block

Open a **second** terminal and run:

```bash
redis-cli DEBUG SLEEP 3
```

Immediately, in your **first** terminal, run:

```bash
redis-cli PING
```

The `PING` hangs until the 3-second sleep finishes, then returns `PONG`. You just felt one command block the entire server — the single-threaded model made tangible. Check the slow log:

```bash
redis-cli SLOWLOG GET 1
```

### Teardown

```bash
redis-cli FLUSHALL
brew services stop redis   # if you used Option A
# or Ctrl-C in the redis-server terminal if you used Option B
```

To remove Redis entirely: `brew uninstall redis`.

> **Pitfall:** By default Homebrew Redis binds to `127.0.0.1` with **protected mode on** — good for a laptop. Never `bind 0.0.0.0` with no password on a machine reachable from a network; unauthenticated internet-exposed Redis is one of the most-scanned attack surfaces there is.

## Variations & Alternatives

- **Container instead of Homebrew:** `brew install colima && colima start`, then `docker run --rm -p 6379:6379 redis:7-alpine`. Reproducible and disposable, at the cost of a VM layer on macOS. Re-run every step above against it and the encodings are identical.
- **Valkey:** `brew install valkey` and repeat — the encodings and `OBJECT ENCODING` output match Redis, confirming the fork's compatibility.
- **RedisInsight (GUI):** `brew install --cask redisinsight` to browse the same keys, watch memory graphs, and run the CLI commands in a workbench.

## Where It Shows Up in Interviews

- Concrete numbers you measured ("100K-member zset ≈ 6-7 MB, HLL of 100K uniques ≈ 12 KB") make sizing answers credible instead of hand-wavy.
- "Which structure for showing a user's rank among 10M players?" — you've run `ZREVRANK` and can state O(log N) with confidence.
- Explaining *why* a hash suddenly used more memory in prod: you watched the listpack→hashtable flip yourself.

## Trade-offs & Failure Modes

- **Config drift:** Homebrew's `redis.conf` defaults can differ from your production config, so encodings may flip at different thresholds — always check `CONFIG GET` rather than assuming. Containers pin a known config, trading convenience for reproducibility.
- **`EVAL` bulk-loading** in these steps runs a long script on the main thread — fine for a lab, but a reminder that a big Lua loop blocks the server just like any other command.

## Interview Follow-up Questions

**Q: Which structure for "show me this user's rank among 10M players," and what's the complexity?**
A sorted set. `ZREVRANK` returns the rank in O(log N) using the skip list's span counts — no scan, no re-sort — and `ZSCORE` is O(1) via the parallel hash. You saw this at 100K members in Step 4; it holds at 10M.

**Q: How did the stream's pending list behave when a consumer "died"?**
The entry `alice` read but never `XACK`'d stayed in the group's PEL. `XPENDING` showed it outstanding, and `XAUTOCLAIM` let `bob` take ownership after the idle threshold — demonstrating at-least-once delivery and why consumers must be idempotent.

**Q: You saw a hash jump from ~200 bytes to several KB. What happened and how would you avoid it?**
It crossed `hash-max-listpack-entries` (or a value exceeded `hash-max-listpack-value`) and converted from a compact listpack to a pointer-based hashtable. Avoid surprise by keeping small objects genuinely small, or accept the hashtable cost deliberately for large hashes; store big blobs as their own keys rather than as hash fields.

**Q: Why did `PING` hang during `DEBUG SLEEP`?**
Redis executes commands on a single thread with no preemption, so `DEBUG SLEEP 3` occupied the thread for 3 seconds and every other command — including `PING` — queued behind it. It's the same reason a real O(N) command on a huge key is a whole-instance latency incident.

**Q: When would you use HyperLogLog over a set for counting uniques?**
When you need an approximate cardinality of a very large stream (unique visitors, unique search terms) and can tolerate ~0.8% error — you saw ~12 KB vs ~6.5 MB. Use a real set when you need exact counts or membership tests (`SISMEMBER`), which HLL can't do.

## Resources

- [Redis data types tutorial](https://redis.io/docs/latest/develop/data-types/tutorial/) — the guided tour of every structure you exercised here.
- [`redis-cli` documentation](https://redis.io/docs/latest/develop/tools/cli/) — flags, `--scan`, `--latency`, `--bigkeys`, and pipe mode for bulk loading.
- [Redis memory optimization guide](https://redis.io/docs/latest/operate/oss_and_stack/management/optimization/memory-optimization/) — the encoding thresholds and how to tune them.
- [RedisInsight documentation](https://redis.io/docs/latest/operate/redisinsight/) — installing and using the GUI to visualize the same keys.
- [Homebrew Redis formula](https://formulae.brew.sh/formula/redis) — the source of the Apple-Silicon build you installed.
