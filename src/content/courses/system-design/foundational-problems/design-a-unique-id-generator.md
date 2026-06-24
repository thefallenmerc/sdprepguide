---
title: "Design a Unique ID Generator (Snowflake)"
description: "Globally unique, k-sortable 64-bit IDs: Snowflake bit layout, clock-skew handling, and the full menu — UUIDv4/v7, ticket servers, Leaf segments, KGS."
order: 5
status: complete
chapterType: problem
difficulty: intermediate
tags: [id-generation, snowflake, clock-skew, uuidv7, distributed-systems]
companies: [Twitter, Meta, Uber, Flipkart, Stripe]
---

## Problem Statement

Every distributed system needs to name things — tweets, orders, messages, payments — with identifiers that are unique across hundreds of hosts, generated without a round trip to a central authority, and ideally sortable by creation time. A single MySQL `AUTO_INCREMENT` gives you all three properties on one box and none of them once you shard. This problem is the interviewer's favorite lens on distributed-systems fundamentals because the *entire* design fits in 64 bits: you'll do arithmetic on bit budgets, reason about physical clocks misbehaving, and compare five real production architectures (UUID variants, multi-master offsets, Flickr's ticket servers, Twitter's Snowflake, Meituan's Leaf). Unlike most design problems there is a canonical "best answer" (Snowflake-style), so the differentiation is in *why* the alternatives lose and how you handle the failure modes — above all, **clock skew**.

IDs from this service feed nearly every other chapter: the keys in [the URL shortener](/courses/system-design/foundational-problems/design-a-url-shortener/), message IDs in [a distributed message queue](/courses/system-design/infrastructure-problems/design-a-distributed-message-queue/), row keys in [a key-value store](/courses/system-design/foundational-problems/design-a-distributed-key-value-store/).

## Functional Requirements

- Generate **globally unique** IDs — no duplicates, ever, across all hosts, restarts, and clock incidents.
- IDs are **64-bit integers** (fit a `BIGINT`, a CPU register, and an 8-byte index key — clarify with the interviewer whether 128-bit is acceptable; assume no).
- **Roughly time-ordered** (k-sorted): an ID created later is numerically larger, within a small tolerance window; strict global ordering is *not* required.
- Throughput: **10,000+ IDs/sec per node**, tens of millions/sec fleet-wide.
- Optional: extract the creation timestamp back out of an ID (free with Snowflake, valuable for ops and TTL logic).

## Non-Functional Requirements

- **Latency**: generation is sub-millisecond and — the key constraint — involves **no network call on the hot path**. An ID generator that does an RPC per ID caps your entire write path.
- **Availability**: no single point of failure; each node generates independently once bootstrapped.
- **Uniqueness is non-negotiable** — a duplicate ID silently overwrites another user's row. Prefer *failing to generate* over generating a possible duplicate.
- **No security requirement to be unguessable** (call this out: if IDs must be unpredictable — password-reset tokens, invite codes — this whole design is wrong and you want 128-bit random).

## Capacity Estimation

The capacity math here *is* the design: you're budgeting 64 bits.

**Bit budget (classic Snowflake layout):**

- **1 sign bit** — kept 0 so IDs stay positive in signed `BIGINT` columns (Java/SQL have no unsigned 64-bit). 63 usable bits remain.
- **41 bits of timestamp**, in milliseconds since a custom epoch: 2⁴¹ = 2,199,023,255,552 ms ≈ 2.199 × 10¹² / (1000 × 86,400 × 365) ≈ **69.7 years** of runway. (Custom epoch, not Unix epoch — starting at 1970 would burn ~56 of those years before launch.)
- **10 bits of machine ID**: 2¹⁰ = **1,024 concurrent generator nodes** (often split 5 datacenter + 5 worker).
- **12 bits of sequence**: 2¹² = **4,096 IDs per millisecond per node**.

**Throughput ceiling:** 4,096 IDs/ms × 1,000 ms = **4.096 M IDs/sec/node**; × 1,024 nodes ≈ **4.2 B IDs/sec fleet-wide**. Now sanity-check against demand: Twitter-scale writes are ~10 K tweets/sec average, maybe 150 K/sec at a World Cup spike — a single node's ceiling exceeds the entire platform's burst by 27×. The budget is generous; that's the point. The scarce resources are *years* (41 bits) and *nodes* (10 bits), not throughput.

**What re-slicing costs:** every bit moved is a factor of 2. Need 10,000 nodes? 13 machine bits → either sequence drops to 9 bits (512 IDs/ms = 512 K/sec/node, still plenty) or timestamp drops to 40 bits (34 years). Say this trade aloud — it shows you understand the layout is a dial, not scripture.

**Storage/index effect (why time-ordering pays):** a B-tree ingesting *random* 64-bit keys (UUIDv4) touches a random leaf page per insert — at 1 B rows the working set of leaf pages exceeds RAM and every insert risks a disk read plus page split. Time-ordered keys append to the **rightmost leaf**: one hot page path, sequential I/O, ~90%+ less write amplification. This single fact is why UUIDv4 primary keys are a known production incident pattern in MySQL/Postgres at scale.

## API Design

Two deployment shapes, and the choice is an availability decision:

**Library (embedded in each service process)** — the default:

```text
id = snowflake.next_id()             # pure in-process, ~100 ns
ids = snowflake.next_batch(n=500)    # amortize any locking for hot writers
ts  = snowflake.extract_timestamp(id)  # ops/debugging: when was this created?
```

**RPC service (dedicated ID tier)** — when you can't embed (polyglot clients, or machine-ID space is scarce):

```protobuf
service IdGenerator {
  rpc GenerateId(GenerateRequest) returns (GenerateResponse);      // single ID
  rpc GenerateBatch(BatchRequest) returns (BatchResponse);         // n IDs, one RTT
}
```

Trade-off to narrate: the library has zero hot-path network dependency but consumes one machine ID per *process* (1,024 runs out fast across microservices); the RPC tier concentrates machine IDs into a small fleet but puts a network hop and a failure domain in front of every write — mitigated by client-side batch prefetch (grab 1,000 IDs, refill at 20% remaining, exactly the segment-buffer idea Leaf productized).

> **Interview tip:** Interviewers often ask "service or library?" expecting a pick. The strong answer is conditional: library when you control the runtime and have < ~500 generator processes; RPC + batch prefetch when machine IDs are scarce or clients are polyglot.

## Data Model

The generator's hot path is stateless, but three pieces of state exist around it:

- **Machine-ID assignment** — the one hard problem. Options: (a) static config/hostname mapping — simple, rots as fleets autoscale; (b) **ZooKeeper/etcd ephemeral lease** — node acquires a machine ID under `/idgen/machines/` at startup, heartbeats to retain it; standard choice; (c) a DB registration table with `(machine_id, owner, lease_expires_at)` and compare-and-swap claims — same semantics, one less system to run.
- **Last-generated timestamp**, optionally flushed to local disk or ZK periodically: on restart, refuse to generate until `now() > last_flushed_ts`, which closes the "crash + reboot with a slow clock" duplicate window.
- **Per-node runtime state** (in memory only): `last_timestamp`, `sequence`. Nothing else. No per-ID persistence — that's the entire performance story.

```mermaid
flowchart LR
  subgraph node [App / ID node]
    G["Generator<br/>last_ts + sequence (RAM)"]
  end
  G -->|"startup only:<br/>lease machine_id"| ZK[(ZooKeeper / etcd)]
  G -->|"periodic flush:<br/>max timestamp"| ZK
  G -->|"NTP sync (slewed)"| NTP[Time source]
  App[Write path] -->|next_id, ~100 ns| G
```

## High-Level Design

The 64 bits, laid out:

```mermaid
flowchart LR
  A["1 bit<br/>sign = 0"] --- B["41 bits<br/>ms since custom epoch<br/>≈ 69 years"] --- C["10 bits<br/>machine ID<br/>1024 nodes"] --- D["12 bits<br/>sequence<br/>4096 per ms"]
```

Generation algorithm, per call, under a per-node lock (or a CAS loop on a packed atomic):

1. `ts = now_millis()`.
2. If `ts == last_ts`: `sequence++`. If sequence overflows 4,095 → **spin-wait** until the next millisecond (you've hit 4 M/sec on one node; a microsecond stall is the correct response).
3. If `ts > last_ts`: reset `sequence = 0`.
4. If `ts < last_ts`: **clock has moved backwards** → invoke the skew policy (below). Never just proceed.
5. Return `(ts - EPOCH) << 22 | machine_id << 12 | sequence`.

Uniqueness argument, stated crisply: the `(timestamp, machine_id, sequence)` triple can never repeat because machine IDs are exclusively leased, and *within* one machine the `(timestamp, sequence)` pair is monotically increasing under the lock — provided the clock never observably runs backwards, which is exactly what step 4 enforces. The whole correctness proof hangs on the clock policy, which is why interviewers drill it.

**Deployment:** each app node embeds a generator and leases a machine ID at boot; ZooKeeper is on the *startup* path only. ZK down → running nodes keep generating (they hold leases); only *new* nodes block. That's the availability story: the coordination service can be down for an hour and ID generation never blips.

## Deep Dives & Bottlenecks

**1. Clock skew — the make-or-break question.** NTP doesn't only slew clocks gently; a step correction can jump a clock *backwards* by seconds. If the generator naively continues, it re-mints timestamps it already used and duplicates become possible. The policy menu:

- **Refuse**: throw `ClockMovedBackwards`, let the caller retry/fail over to another node. Correct, brutal; right answer for large skews (> a few seconds).
- **Wait it out**: if skew ≤ ~10 ms, spin/sleep until `now() > last_ts`. This is what Twitter's original Snowflake did. Costs availability for milliseconds; costs correctness nothing.
- **Borrow sequence**: keep issuing IDs against the *frozen* `last_ts`, incrementing sequence — you have 4,096 per stuck millisecond before you must block. Smooths small steps invisibly; IDs are momentarily "from the future," which k-sorted consumers tolerate by definition.
- **Prevent**: run NTP in slew-only mode (`ntpd -x` / chrony `maxslewrate`) so the OS clock is never stepped back while the service runs; combine with the flushed-timestamp restart guard for reboots.

Production answer: prevention + borrow for < 10 ms + refuse beyond, with a metric on skew events — the alert matters as much as the algorithm.

> **Pitfall:** "I'll use `System.nanoTime()` since it's monotonic" — monotonic clocks solve *within-process* regression but are meaningless across restarts and machines (they measure uptime, not wall time). You need wall time for the timestamp bits; monotonic time can only *detect* wall-clock regression, not replace it.

**2. Machine-ID collisions and lease races.** Two nodes generating with the same machine ID is the other road to duplicates. Failure sequence: node A holds ID 7, hard-freezes (GC pause, VM migration), its ZK session times out, lease expires, node B claims ID 7, node A thaws and *keeps generating*. Defenses: A must treat session loss as a poison pill — on ZK disconnect beyond session timeout, **stop generating** until the lease is re-confirmed (the same fencing discipline as [a distributed lock service](/courses/system-design/infrastructure-problems/design-a-distributed-lock-service/)); make lease timeout ≫ max GC pause; and detect residual collisions downstream with a cheap invariant check (duplicate-key errors on insert spiking = page a human).

**3. Sequence exhaustion & hot-node skew.** 4,096/ms sounds infinite until a batch job requests IDs in a tight loop on one node. The spin-wait bounds damage to 1 ms stalls, but sustained overflow means the *load balancing* is wrong — spread writers, or hand batch jobs a `next_batch()` API that amortizes across milliseconds. Watch for the subtler skew bug: if low sequence bits feed a `id % N` shard router, bursts that always start at `sequence=0` hash unevenly — shard by a *hash* of the ID, never by its raw low bits.

**4. What k-sorted actually costs consumers.** "Roughly ordered" means: IDs across nodes can interleave within clock-skew tolerance (say ±10 ms). Any consumer using IDs to order a *timeline* must accept that two events 3 ms apart on different nodes may sort reversed. Fine for feeds and pagination cursors; **not fine** as a causality or idempotency-ordering primitive — say this unprompted and you sound staff-level.

## Trade-offs

| Approach | Size | Time-ordered? | Coordination | Throughput ceiling | Failure modes | Used by |
|---|---|---|---|---|---|---|
| **UUIDv4** | 128-bit | No (random) | None, ever | Unbounded | B-tree/index thrash at scale; 36-char strings if stored as text | Everyone's default; fine at small scale |
| **UUIDv7** (RFC 9562) | 128-bit | Yes (ms-prefix, k-sorted) | None | Unbounded | 128 bits still 2× storage/index cost of BIGINT; leaks creation time | New systems post-2024, Postgres 18 `uuidv7()` |
| **DB auto-increment, multi-master offsets** (server i starts at i, step N) | 64-bit | Roughly, until masters drift | Config-time only | One DB write per ID — low thousands/sec | Adding a master requires re-striding everything; drifting masters break ordering badly | Early-2000s MySQL shops |
| **Flickr ticket servers** (`REPLACE INTO` on two odd/even MySQL hosts) | 64-bit | Coarse (odd/even interleave) | Central pair on hot path | ~10–20 K/sec, DB-bound | Ticket DB down = writes down; SPOF-ish despite the pair | Flickr (canonical writeup) |
| **Segment allocation** (Meituan Leaf, DB hands out ranges of 100K; double-buffer prefetch) | 64-bit | Per-segment monotonic, gaps on crash | DB touched once per segment | Very high; DB does ~1 write per 100 K IDs | Crash leaks a segment (gaps — usually fine); strictly sequential → business-volume leakage | Meituan, many Chinese-scale shops |
| **Snowflake** | 64-bit | k-sorted (ms) | Startup-only (machine ID lease) | 4 M/sec/node | Clock skew (handled above); 1,024-node cap | Twitter, Discord, Instagram (DB-side variant), Sony Sonyflake |
| **KGS (pre-generated key pool)** | Any (short strings) | No | Pool DB on refill path | High with batching | Keys are random → for *short human-facing keys*, not internal IDs | URL shorteners, [Pastebin](/courses/system-design/foundational-problems/design-pastebin/) |

The 30-second verdict: UUIDv7 if 128 bits are acceptable and you want zero infrastructure; Snowflake-style when you need 64 bits and high throughput; Leaf-segment when you want DB-only infrastructure (no ZK) and can tolerate gaps; ticket servers and offset auto-increment are history lessons.

> **Deep dive:** Instagram's variant is worth citing by name: they put Snowflake *inside Postgres* — 41 bits of time, 13 bits of logical shard, 10 bits of a per-shard sequence from a plain Postgres sequence, computed in a PL/pgSQL default. No new service, no ZK, IDs minted transactionally with the insert. It's the best answer to "can we do this with zero new infrastructure?"

## Interview Follow-up Questions

**"NTP steps this node's clock back 3 seconds — what does your generator do?"**
3 s exceeds any borrow/wait budget, so the node marks itself unhealthy, stops issuing IDs, and lets the LB route writes to healthy nodes; it resumes once wall time passes its persisted `last_ts`. Meanwhile the fix is preventive: NTP in slew-only mode so steps can't happen while the process lives, and the flushed-timestamp guard covers steps that happen across a restart.

**"Two nodes end up with the same machine ID — detect and contain?"**
Containment: fencing — a node that loses lease confirmation (ZK session expiry, heartbeat gap > timeout) must stop generating immediately, treating "am I still the owner?" as a precondition, not an assumption. Detection: duplicate-primary-key error rates on downstream inserts are a cheap, honest signal; alert on any nonzero rate. The GC-pause zombie is the scenario to name explicitly.

**"Why do time-ordered IDs matter for B-trees and LSMs?"**
B-trees: sequential keys append to the rightmost leaf — hot page stays in cache, splits are rare and predictable; random keys touch a random leaf per insert, and past RAM-sized indexes that's a disk read per write. LSMs absorb random inserts fine but pay at *read/compaction* time: time-clustered keys mean range scans hit few SSTables and compaction has low overlap. Bonus: time-prefixed IDs make "last 7 days" a key-range scan.

**"Strictly monotonic IDs across the fleet — what would it cost?"**
Strict global ordering means every ID passes through one serialization point: a single sequencer (throughput- and availability-capped) or consensus per batch (Raft/Multi-Paxos — adds an RTT, caps you at maybe tens of thousands of sequenced batches/sec). You'd pay latency and a failure domain to get a property most consumers don't need — which is exactly why Snowflake sells k-sorted. If someone truly needs order, give them a per-partition sequence (Kafka offsets) rather than a global one.

**"Client clocks or server clocks — could the *caller* embed its own timestamp?"**
Never trust caller clocks for uniqueness — client skew is unbounded (minutes, sometimes years). Caller time can ride along as a *payload field* for display; the ID's timestamp bits must come from a machine whose clock you operate and monitor.

**"How would you migrate a live system off UUIDv4 primary keys to Snowflake IDs?"**
Dual-write phase: add the new BIGINT column, backfill by generating IDs whose timestamp bits are derived from each row's `created_at` (preserves k-order for history), dual-write both IDs for new rows, migrate foreign keys table-by-table behind a read path that accepts either, then flip the primary index. The backfill trick — synthesizing timestamp bits from existing creation times — is the detail that keeps sort order coherent across the cutover.

**"The interviewer hands you 128 bits — does the design collapse into 'just use UUIDv7'?"**
Mostly yes, and saying so is the right move: v7 gives k-sorted, coordination-free, collision-negligible (74 random bits) IDs with library support everywhere. What you'd still miss vs Snowflake: embedded shard/machine routing bits (some systems route by ID), a guaranteed-no-collision *proof* rather than a probabilistic one, and half the index footprint. For most new systems in 2026, UUIDv7 is the pragmatic default and Snowflake is what you build when 64 bits or embedded routing is a hard requirement.

## Resources

- [Announcing Snowflake — Twitter Engineering (2010)](https://blog.x.com/engineering/en_us/a/2010/announcing-snowflake) — the primary source: the original motivation (moving off a single MySQL for tweet IDs) and the k-sorted design goal in the team's own words.
- [Twitter Snowflake source (archived original)](https://github.com/twitter-archive/snowflake/tree/snowflake-2010) — the actual Scala worker: see `IdWorker.scala` for the clock-regression exception and sequence spin-wait discussed above.
- [Sharding & IDs at Instagram](https://instagram-engineering.com/sharding-ids-at-instagram-1cf5a71e5a5c) — the Postgres-embedded Snowflake variant; the best-written "no new infrastructure" counterpoint to running an ID service.
- [Ticket Servers: Distributed Unique Primary Keys on the Cheap — Flickr Engineering](https://code.flickr.net/2010/02/08/ticket-servers-distributed-unique-primary-keys-on-the-cheap/) — the odd/even `REPLACE INTO` hack, still the clearest example of a centralized-but-simple alternative and its SPOF trade-off.
- [Leaf: Meituan's Distributed ID Generation Service](https://tech.meituan.com/2019/03/07/open-source-project-leaf.html) — segment double-buffering plus their Snowflake mode with clock-skew protection; the most complete production writeup of the segment approach.
- [RFC 9562: UUIDv7](https://www.rfc-editor.org/rfc/rfc9562#name-uuid-version-7) — the spec itself; read §5.7 and §6.2 for the monotonicity/counter guidance that mirrors Snowflake's sequence design.
- [The problem with UUIDs (as MySQL primary keys) — Percona](https://www.percona.com/blog/uuids-are-popular-but-bad-for-performance-lets-discuss/) — benchmark-backed demonstration of the random-key B-tree thrash that motivates time-ordered IDs.
- [Sonyflake](https://github.com/sony/sonyflake) — a production re-slicing of the bit budget (39-bit time at 10 ms units, 16-bit machine, 8-bit sequence): concrete proof the layout is a dial, useful to cite when re-slicing comes up.
