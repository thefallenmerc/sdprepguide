---
title: "Design Object Storage (S3)"
description: "Building S3 itself: metadata vs data plane, erasure coding and the 11-nines math, placement, repair, multipart upload, and the prefix problem."
order: 6
status: complete
chapterType: problem
difficulty: advanced
tags: [object-storage, erasure-coding, durability, metadata, consistency]
companies: [Amazon, Google, Microsoft, Cloudflare, Meta]
---

## Problem Statement

Design an S3: a flat namespace of buckets and keys storing immutable blobs from 1 byte to 5 TB, at exabyte total scale, with **eleven nines of durability** and four nines of availability. Every other system in this course — [YouTube's video masters](/courses/system-design/media-and-storage/design-youtube/), Dropbox's blocks, data lakes — assumes this layer exists and never loses a byte.

Interviewers use this problem to separate candidates who can *use* storage from those who understand it: durability arithmetic, erasure coding vs replication, why the metadata service is itself a planet-scale distributed database, and why `LIST` is the hardest API of the four.

> **Interview tip:** Draw the boundary sentence early: "Object storage is **two systems** — a metadata plane that maps `(bucket, key) → chunk locations` and behaves like a distributed database, and a data plane that stores immutable chunks and behaves like a distributed append-only disk. Almost every hard question lives in exactly one of them."

## Functional Requirements

- **PUT / GET / DELETE** objects in buckets; keys up to 1 KB, values 0 B – 5 TB; GET supports range reads.
- **Multipart upload**: initiate → upload parts (parallel, retryable) → complete; abandoned uploads garbage-collected.
- **LIST** objects by prefix with pagination and delimiter (the "directory illusion").
- **Conditional requests & ETags**; pre-signed URLs for direct client access.
- Named extensions (design hooks, not full designs): **versioning**, **lifecycle policies** (tier to cold storage, expire), per-bucket replication.

## Non-Functional Requirements

- **Durability 99.999999999%** (annual expected loss ≤ 1 object per 100 billion object-years) — survives concurrent loss of disks, racks, and an entire AZ.
- **Availability 99.99%** for reads; writes may degrade first.
- **Consistency**: strong read-after-write for new objects *and* overwrites/deletes (post-2020 S3 semantics) — and you should be able to explain what changed.
- **Scale**: hundreds of trillions of objects, exabytes of data, tens of millions of requests/s across the region; single-key hot spots must not take down neighbors.
- **Cost**: storage overhead is a first-class NFR — at exabyte scale, the difference between 3× and 1.4× overhead is billions of dollars.

## Capacity Estimation

**Fleet math.**

```
Target: 1 EB logical in one region
Erasure coded at 1.4× overhead → 1.4 EB raw
20 TB HDDs → 1.4 EB ÷ 20 TB = 70,000 drives
~30 drives/server → ~2,300 storage servers; at 24 racks/AZ zones,
spread across 3 AZs so any AZ holds < half of every stripe's chunks
```

**Metadata scale — the hidden database.**

```
100 trillion objects × ~1 KB metadata (key, size, ETag, chunk map,
  version info, ACL ref, timestamps) = 100 TB … no: 10^14 × 10^3 B = 100 PB
100 PB of *metadata*, needing millisecond lookups at tens of millions
  of QPS → the metadata service alone is a top-10-in-the-world
  distributed database. This is the single most under-appreciated fact
  in the problem.
```

**Request math.**

```
10M GET/s × ~4 KB metadata work + 1M PUT/s
Average object ~1 MB → data-plane read egress ≈ 10M × 1 MB = 10 TB/s
  region-internal; HDD random read ~100 IOPS/drive × 70K drives = 7M IOPS
  → small-object reads must be served with help from SSD/RAM caching of
  hot data and metadata (see hot objects deep dive)
```

**The durability arithmetic — do this on the whiteboard.**

Model: disk annual failure rate (AFR) ≈ 2% (conservative), failures independent (we'll attack that assumption below), distributed repair rewrites a lost 20 TB drive's chunks in **1 hour** (repair reads are spread across thousands of source drives — this is *why* repair is fast; a single-disk rebuild would take a day).

*3-way replication (repair window t = 1 h):*

```
p = P(a given disk dies within 1 h) = 0.02 / 8760 ≈ 2.3 × 10⁻⁶
For one object: first replica loss occurs at rate 3 × 0.02 = 0.06/yr.
Loss requires BOTH other replicas dying inside the repair hour:
P(loss | first failure) = C(2,2) · p² ≈ (2.3×10⁻⁶)² ≈ 5.2 × 10⁻¹²
Annual loss probability ≈ 0.06 × 5.2×10⁻¹² ≈ 3.1 × 10⁻¹³  →  ~12 nines
```

*Reed–Solomon RS(10, 4) — 10 data + 4 parity chunks, any 10 of 14 reconstruct:*

```
Loss requires 5 overlapping failures among a stripe's 14 disks.
First failure: rate 14 × 0.02 = 0.28/yr.
Then 4 more of the remaining 13 within the hour:
C(13,4) · p⁴ = 715 × (2.3×10⁻⁶)⁴ ≈ 2.0 × 10⁻²⁰
Annual loss ≈ 0.28 × 2.0×10⁻²⁰ ≈ 5.6 × 10⁻²¹  →  absurdly many nines
```

> **Deep dive:** The independent-failure model says RS(10,4) gives ~20 nines — so why does everyone claim 11? Because real loss is dominated by **correlated failures** (bad drive batches, rack power events, a firmware bug hitting a model fleet-wide), **latent sector errors** discovered only at repair time, **software bugs**, and **operator error**. 11 nines is the honest number after you assume the model is optimistic and add margin. Saying "the math is sensitive to the repair-time and independence assumptions — halve repair speed and you lose nines linearly per extra required failure" is the staff-level answer.

*Overhead comparison:*

| Scheme | Raw per logical byte | Loss tolerance | Repair cost per lost chunk | Small-read cost |
|---|---|---|---|---|
| 3× replication | 3.0× | 2 copies | Read 1 chunk, write 1 | 1 disk, fast |
| RS(10,4) | 1.4× | 4 chunks | Read 10 chunks, write 1 (10× amplification) | 1 chunk read for aligned reads; k reads for reconstruction |
| Azure LRC(12,2,2) | 1.29× | up to 3 (patterned) | Most repairs read only 6 (local parity) | similar |

## API Design

```
PUT    /{bucket}/{key}            body: bytes
       headers: Content-MD5 / x-amz-checksum-sha256 (end-to-end integrity)
       ← 200 { ETag }             // atomic: readers see old or new, never a mix

GET    /{bucket}/{key}            [Range: bytes=…]  ← 200/206 + ETag
DELETE /{bucket}/{key}            ← 204   // with versioning: writes a delete marker

GET    /{bucket}?list-type=2&prefix=logs/2026/&delimiter=/&max-keys=1000
       ← { contents[], common_prefixes[], next_continuation_token }

POST   /{bucket}/{key}?uploads                    → { upload_id }
PUT    /{bucket}/{key}?uploadId=…&partNumber=7    → { part ETag }   // 5 MB–5 GB, parallel
POST   /{bucket}/{key}?uploadId=…  body: part list → complete: atomic "flip"
DELETE /{bucket}/{key}?uploadId=…                 // abort → GC parts
```

Design notes worth saying aloud: multipart parts are **independently durable immediately** — `complete` is a pure metadata operation stitching part references into one object record, which is why it's atomic and fast even for 5 TB objects. `LIST` is paginated and comparatively expensive because it's a **range scan over the metadata store**, not a point lookup — an ordered index must exist solely to serve it.

## Data Model

```
metadata service (sharded ordered KV — think Bigtable/Spanner-class)
  partition key space: (bucket_id, object_key) — range-partitioned so
    prefix LISTs are contiguous scans; partitions split/merge on load
  object row:
    key | version_id | size | etag | checksum | storage_class
    | stripe_refs[]: (stripe_id, offset, len) | created_at | delete_marker

data plane (chunk/extent servers)
  extent: append-only ~1 GB container file on disk
    [chunk][chunk][chunk]…  each chunk: header(id, len, crc32c) + bytes
  stripe: 14 chunks (RS 10+4) placed on 14 disks across
    ≥ 3 AZs, ≤ 1 chunk per rack (the placement-group rule)
  small objects: many objects packed into one stripe;
  large objects: split into many stripes

background services
  scrubber: continuously re-reads extents, verifies CRCs
  repair: rebuilds stripes below full redundancy, priority-ordered
  gc/compaction: rewrites extents to drop deleted chunks
  rebalancer: moves stripes onto new capacity
```

**Placement groups.** Placement must be *constrained* random: spread each stripe across failure domains (disk → server → rack → AZ), but limit how many distinct stripes any pair of disks co-hosts. Pure random placement means *every* disk shares stripes with *every* other disk — so any 5 simultaneous disk losses anywhere in a 70K-drive fleet almost certainly kill some stripe. Grouping disks into placement/copyset groups bounds which combinations can be fatal, cutting loss probability by orders of magnitude at a small cost in rebalancing flexibility (the copysets idea).

## High-Level Design

```mermaid
flowchart TB
  C[Client / SDK] --> FE[API front end<br/>auth, routing, throttling]
  FE --> MS[(Metadata service<br/>sharded ordered KV)]
  FE --> DP[Chunk storage fleet<br/>extent servers]
  MS -->|chunk locations| FE
  subgraph Background
    SC[Scrubber] --> DP
    RP[Repair service] --> DP
    GC[GC / compaction] --> DP
    RB[Rebalancer] --> DP
  end
  RP --> MS
```

**Write path (PUT):**

```mermaid
sequenceDiagram
  participant C as Client
  participant FE as Front end
  participant DP as Extent servers (14)
  participant MS as Metadata service
  C->>FE: PUT /bucket/key (bytes + checksum)
  FE->>FE: buffer/stream, compute RS(10,4) parity
  FE->>DP: write 14 chunks in parallel (3 AZs)
  DP-->>FE: 14 acks (quorum: all-or-retry-placement)
  FE->>MS: commit object row (key → stripe refs)
  MS-->>FE: committed (this is the durability point)
  FE-->>C: 200 OK + ETag
```

The **metadata commit is the linearization point**: until it lands, the object doesn't exist; after it, every reader must see it. A failed write leaves orphaned chunks — cleaned by GC, never by rolling back synchronously.

**Read path:** metadata lookup → read the 10 data chunks' relevant ranges directly (aligned reads touch *one* chunk; only failures trigger a 10-way reconstruction read). Front ends cache metadata aggressively — which is exactly where the consistency story gets interesting (deep dive below).

**Data integrity, end to end.** Checksums at every boundary: client-supplied SHA-256/MD5 verified on ingest; per-chunk CRC32C stored in extent headers, verified on *every* read; background **scrubbing** re-reads the entire fleet on a cycle (weeks) to catch latent sector errors and bit rot — because an error you discover during repair is a redundancy loss you didn't know you had. Any CRC mismatch → treat chunk as lost → repair from the stripe. Durability math silently assumes scrubbing exists; say so.

## Deep Dives & Bottlenecks

**The repair pipeline is the durability engine.** Detection: extent servers heartbeat; a dead disk declares ~140 GB × stripes worth of chunks "degraded." The repair scheduler prioritizes by **remaining redundancy** (stripes down 3 chunks jump the queue ahead of stripes down 1). Throughput math: losing a 20 TB drive under RS(10,4) requires reading ~10× the lost bytes (200 TB of source reads) — but spread across thousands of drives it's minutes of parallel work; the binding constraint is *cross-AZ network* budget for repair traffic. An AZ failure degrades millions of stripes at once → repair storm: you must throttle repair below the level that starves foreground traffic, which lengthens the repair window, which (per the math above) is exactly when a second failure is most dangerous. This tension — repair speed vs foreground QoS — is a great thing to raise unprompted.

**The prefix / hot-partition problem.** Keys are range-partitioned for LIST. Sequential key names (`logs/2026-08-16-00-00-01…`) all land on the *tail partition* — one metadata shard takes 100% of the write load. Mitigations: automatic partition splitting on sustained load (S3's actual behavior — and why S3 docs historically told you to randomize key prefixes), salting by the client, or hash-partitioning with a separate ordered index for LIST (pay a consistency/coordination tax between the two). A related classic: time-ordered LIST-heavy analytics workloads scanning the same prefix — mitigate with metadata read replicas and prefix-level caching.

> **Pitfall:** "Shard metadata by hash of key" answers the hot-write problem and silently breaks LIST-by-prefix, which now fans out to every shard. If you hash-partition, you must either maintain a second ordered structure or scatter-gather every LIST. Interviewers plant this trap deliberately.

**Small-object overhead.** A 4 KB object with RS(10,4) as its own stripe would need 14 chunks of ~0.4 KB — dominated by per-chunk headers, IOPS, and metadata. Solution: **pack small objects** — many objects share one stripe, appended into extents like records in a log (Haystack-style "needles"; see the [image hosting chapter](/courses/system-design/media-and-storage/design-an-image-hosting-service/) for the serving-side version). Alternatively, replicate small objects 3× and erasure-code only above a size threshold: repair and read amplification make EC a bad deal below ~128 KB. Deletes from packed extents create holes → compaction debt, the LSM story all over again.

**Hot objects.** One key requested 500K times/s (a viral asset, a popular ML dataset shard) concentrates on 1 stripe = 10 disks ≈ 1–2K HDD IOPS. Fixes, in escalation order: front-end/SSD caching of hot chunks, temporary extra replicas of the hot stripe (detect via per-key counters, replicate, route reads round-robin, decay later), and pushing the customer to a CDN. Also cap per-key and per-partition request rates so one hot key degrades itself, not its shard neighbors (S3's per-prefix 5,500 GET/s number is exactly such a cap made public).

**Lifecycle tiering.** Policies run as asynchronous background scans: transition objects to colder classes by *rewriting* them into cold-optimized layouts — wider stripes (e.g., RS(17,3) or higher) on denser, slower media (SMR HDDs, eventually tape) with higher access latency and retrieval fees. The subtle design point: transitions rewrite data but must not change user-visible identity (key, ETag semantics, version). Expiry is a metadata tombstone; space returns only after extent GC — so "delete" and "space freed" are decoupled events, which matters for billing and for incident response ("we deleted it, why is the fleet still full?").

**Versioning + the consistency evolution.** With versioning, PUT never overwrites: each write creates `(key, version_id)`; DELETE writes a delete marker; GET resolves "latest live version." Now the famous change: pre-2020 S3 was **eventually consistent** for overwrites/deletes because front-end metadata caches served stale entries after writes; new-object PUTs were read-after-write consistent (except after a prior GET-404 cached the miss). In **December 2020 S3 became strongly consistent** for all reads, LISTs included — achieved not by slowing reads through a quorum but by making the **metadata cache coherent**: the write path invalidates/updates caches with a protocol (versioned "witness" checks) that lets a read cheaply verify its cached entry is current before serving it, verified with formal methods. The lesson to state: strong consistency was retrofitted **in the metadata plane only** — the immutable data plane never had a consistency problem, because chunks are never modified, only referenced or not.

## Trade-offs

| Decision | Chose | Cost accepted |
|---|---|---|
| Redundancy | RS(10,4) across 3 AZs (large objects), 3× replication (small/hot) | 10× repair read amplification; reconstruction latency on degraded reads |
| Metadata partitioning | Range by (bucket, key) + auto-split | Sequential-key hot partitions; split lag under bursts |
| Write semantics | Durability point = metadata commit; orphans GC'd async | Background GC complexity; transient space amplification |
| Consistency | Strong read-after-write via coherent metadata caches | Cache-coherence protocol complexity; slightly costlier writes |
| LIST | Ordered index as source of truth | LIST scans are expensive; encourage prefix + pagination discipline |
| Tiering | Async rewrite into colder layouts | Retrieval latency/fees; migration bandwidth competes with repair |

## Interview Follow-up Questions

**"Show the arithmetic behind 11 nines — and what is it sensitive to?"**
With RS(10,4), AFR 2%, 1-hour distributed repair: annual per-object loss ≈ 0.28 × C(13,4)·(2.3×10⁻⁶)⁴ ≈ 10⁻²⁰ — far better than 11 nines, so the quoted figure is margin against the model's assumptions. It's most sensitive to repair time (each required overlapping failure multiplies in another factor of p ∝ t), failure independence (correlated batch/rack/AZ failures collapse the exponent), and undetected latent errors — which is why scrubbing and placement groups are part of the durability budget, not optional hygiene.

**"A whole AZ burns down. Walk through it."**
No data loss: every stripe has ≤ 4 (in practice ≤ ~5 of 14, capped below half) chunks per AZ, within RS(10,4) tolerance — reads continue with reconstruction where needed. Then the repair storm: millions of stripes must re-encode into the surviving AZs; repair is throttled to protect foreground traffic and prioritized by remaining redundancy; durability is temporarily degraded fleet-wide until it drains, so you also pause risky operations (rebalances, drive-firmware rollouts) during the window.

**"Why do sequentially named keys create hot spots, and how does the system fix it?"**
The metadata store is range-partitioned so LIST works; monotonically increasing keys always hash— land on the last partition, concentrating writes. The system detects sustained per-partition load and splits partitions (and S3 historically asked customers to add key-prefix entropy while splitting caught up). The structural fix — hash partitioning — sacrifices cheap prefix LISTs, so real systems keep range partitioning plus aggressive auto-splitting.

**"How does multipart upload complete a 5 TB object atomically?"**
Parts are uploaded in parallel as independent durable chunks under an `upload_id`; `CompleteMultipartUpload` is a single metadata transaction that writes the object row referencing the part stripes. Readers either see the previous version or the fully stitched object — never partial data — because visibility is controlled entirely by the metadata commit.

**"Replication vs erasure coding — when would you still choose replication?"**
Small objects (per-chunk overhead and IOPS dominate below ~100 KB), hot objects (replicas add read bandwidth; EC adds none for aligned reads), latency-critical degraded reads (replica failover is one extra read; EC reconstruction is k reads), and cross-region redundancy (you want whole-object copies elsewhere anyway). Cold, large, capacity-bound data is EC's home turf.

**"What happens between a DELETE and the space actually being reclaimed?"**
DELETE commits a tombstone/delete-marker in metadata — the object is immediately unreadable (strongly consistent). Chunks remain in extents until GC/compaction rewrites those extents, which is scheduled by garbage ratio and fleet pressure; billing stops at the metadata event, reclamation follows minutes-to-days later.

**"How do you guarantee a GET never returns corrupt bytes?"**
Layered checksums: per-chunk CRC32C verified on every read (mismatch → reconstruct from stripe and repair), whole-object checksum/ETag verifiable by the client, client-supplied checksum verified at ingest so corruption can't enter silently, and background scrubbing to find rot before a reader does.

**"Where does the metadata service's own durability come from?"**
It's a replicated distributed database in its own right — Paxos/Raft-replicated partitions across AZs with its own snapshots and WAL archived *into the data plane*. Acknowledge the recursion: the blob store's control plane bootstraps from a smaller, boring, extremely hardened storage system, not from itself.

## Resources

- [Building and operating a pretty big storage system called S3 — Andy Warfield](https://www.allthingsdistributed.com/2023/07/building-and-operating-a-pretty-big-storage-system.html) — an S3 VP's candid tour: heat management, the physics of HDD fleets, and why scale changes the failure math; the single best modern read on this problem.
- [AWS re:Invent — Deep dive on Amazon S3 (STG301)](https://www.youtube.com/watch?v=v3HfUNQ0JOE) — official architecture talk covering front ends, the metadata plane, and the strong-consistency change from the team that shipped it.
- [Amazon S3 Update: Strong Read-After-Write Consistency (AWS News Blog, 2020)](https://aws.amazon.com/blogs/aws/amazon-s3-update-strong-read-after-write-consistency/) — the primary source for the consistency-evolution deep dive; read alongside the cache-coherence explanation in Werner Vogels' "Diving Deep on S3 Consistency."
- [Windows Azure Storage: A Highly Available Cloud Storage Service with Strong Consistency (SOSP 2011)](https://sigops.org/s/conferences/sosp/2011/current/2011-Cascais/printable/11-calder.pdf) — the classic published architecture: stream layer vs partition layer is exactly the data/metadata split in this chapter.
- [Erasure Coding in Windows Azure Storage (USENIX ATC 2012)](https://www.usenix.org/system/files/conference/atc12/atc12-final181_0.pdf) — introduces Local Reconstruction Codes; the best paper for understanding repair-cost trade-offs beyond plain Reed–Solomon.
- [f4: Facebook's Warm BLOB Storage System (OSDI 2014)](https://www.usenix.org/system/files/conference/osdi14/osdi14-paper-muralidhar.pdf) — production erasure coding with real overhead numbers (2.8× → 1.4×) and the hot/warm tiering argument.
- [Backblaze: Hard Drive Stats](https://www.backblaze.com/b2/hard-drive-test-data.html) — the only public large-fleet AFR dataset; use it to sanity-check the failure rates your durability math assumes.
- [Copysets: Reducing the Frequency of Data Loss in Cloud Storage (USENIX ATC 2013)](https://www.usenix.org/system/files/conference/atc13/atc13-cidon.pdf) — why random placement maximizes the chance that *some* stripe dies, and the placement-group fix.
