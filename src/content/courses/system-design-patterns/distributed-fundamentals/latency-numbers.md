---
title: "Latency Numbers Every Engineer Should Know"
description: "The Dean/Norvig table updated for NVMe-era hardware, the ratios worth memorizing, and how to spend the numbers in interviews — budgeting a p99, justifying a cache, killing a chatty design."
order: 3
status: complete
chapterType: pattern
difficulty: beginner
tags: [latency, back-of-envelope, capacity-estimation, performance, tail-latency]
companies: [Google, Amazon, Netflix, Zomato, Stripe]
---

## What & Why

In 2010 Jeff Dean put a slide of ~15 latency figures — "numbers everyone should know" — into a Stanford talk, and it became the closest thing system design has to a times table. The point was never the exact values. The point is that **the hierarchy spans about nine orders of magnitude**, and an engineer who has internalized the ratios can tell a feasible design from an infeasible one in their head, before anyone builds anything.

The 2020s table, from fastest to slowest:

| Operation | Latency (typical, 2020s) | vs L1 |
|---|---|---|
| L1 cache reference | ~1 ns | 1× |
| Branch mispredict | ~3 ns | 3× |
| L2 cache reference | ~4 ns | 4× |
| Mutex lock/unlock (uncontended) | ~17 ns | ~20× |
| Main memory reference | ~100 ns | 100× |
| Compress 1 KB (Snappy/LZ4) | ~2 µs | 2,000× |
| Read 1 MB sequentially from RAM | ~10 µs | — |
| NVMe SSD random read (4 KB) | ~20–100 µs | ~10⁵× |
| Read 1 MB sequentially from NVMe | ~200 µs–1 ms | — |
| Same-AZ network round trip | ~0.2–0.5 ms | ~5×10⁵× |
| Cross-AZ round trip (same region) | ~0.5–2 ms | — |
| HDD seek | ~2–10 ms | ~10⁷× |
| Read 1 MB sequentially from HDD | ~5–20 ms | — |
| Same-continent RTT (e.g. Virginia ↔ Oregon) | ~60–70 ms | — |
| Cross-continent / transoceanic RTT (e.g. US ↔ India) | ~150–250 ms | ~2×10⁸× |
| TLS 1.3 handshake (adds 1 extra RTT over TCP) | +1–2 RTTs | — |

The scale is easier to feel with the classic humanization: if an L1 hit is **1 second**, a memory reference is under **2 minutes**, an NVMe read is around **a day**, a same-AZ round trip is roughly **a week**, and a cross-continent round trip is **six years**.

**The ratios to memorize** (they survive hardware generations even as absolute numbers drift):

- **Memory : NVMe ≈ 1 : 500–1,000** (100 ns vs 50–100 µs)
- **NVMe : HDD seek ≈ 1 : 100** (µs vs ms — SSDs deleted the seek penalty)
- **Same-DC network : memory ≈ 5,000 : 1** — a network hop costs ~milliseconds of "memory time"
- **Cross-continent : same-AZ ≈ 300–500 : 1** — geography is the one number physics won't let engineering fix
- **Sequential : random on any medium ≈ 10–100× cheaper per byte** — the reason LSM-trees, Kafka, and column stores exist

Why interviewers care: every capacity estimate, cache justification, and "should these services call each other synchronously" decision is an application of this table. Saying "we'll add a cache" is a slogan; saying "the DB read is ~2 ms and a Redis hit in the same AZ is ~300 µs, and at 90% hit rate the read path drops from 2 ms to ~0.5 ms average while the DB sheds 90% of its load" is engineering.

> **Interview tip:** Quote ranges and reasoning, not stale exact values. "NVMe random read is on the order of tens of microseconds" is credible; "SSD read is exactly 150 µs" is a 2012 flashcard, and modern NVMe is faster than that.

## How It Works

### Where the numbers come from

You can rebuild most of the table from first principles, which is more durable than memorizing it:

- **Speed of light sets the WAN floor.** Light in fiber travels ~200,000 km/s (refractive index ~1.5). New York → London is ~5,600 km great-circle, so ~28 ms one way, **~56 ms RTT as an absolute physical minimum** — real routes add distance and router hops, landing at 70–90 ms. No architecture change beats physics; the only fix is moving data closer (CDNs, regional replicas).
- **Mechanical motion sets the HDD floor.** A 7,200 rpm platter takes 8.3 ms per rotation → ~4.2 ms average rotational delay, plus head-seek time: hence "a disk seek is milliseconds," a number that hasn't moved in 20 years because physics.
- **Electronics set the SSD floor.** NAND page reads take tens of microseconds; NVMe removed the SATA controller bottleneck (~100 µs of protocol overhead) by speaking PCIe directly. That's why 2012's "SSD random read: 150 µs" is now 20–100 µs.
- **Software overhead is real latency too.** A syscall is ~1–5 µs post-Spectre/Meltdown mitigations; kernel TCP stack traversal, serialization (JSON parse of a 1 MB payload can cost *milliseconds* — more than the network hop that delivered it), and TLS handshakes (one extra RTT in TLS 1.3, two in 1.2) all sit on top of the raw wire numbers.

### Composing numbers: what a "simple" request actually costs

A user request to a typical service, cold connection, same region:

```mermaid
sequenceDiagram
    participant U as User (cross-continent, RTT 150ms)
    participant E as Edge/API (region)
    participant S as Service B (same AZ, RTT 0.5ms)
    participant C as Redis (0.3ms)
    participant D as Postgres (2ms query)
    U->>E: TCP + TLS 1.3 handshake (2 x 150ms = 300ms)
    U->>E: HTTPS request (+150ms RTT)
    E->>C: cache lookup — miss (0.3ms)
    E->>S: internal RPC (0.5ms + 1ms service time)
    E->>D: query (2ms)
    E-->>U: response (in-flight with request RTT)
    Note over U,D: ~455ms total — 99% of it is the WAN, not your backend
```

Two lessons fall out. First, **connection setup dominates cold requests** — which is why connection pooling, keep-alive, and TLS session resumption are the first optimizations that matter, and why a CDN/edge PoP that terminates TLS ~20 ms from the user (instead of 150 ms) transforms perceived latency even for dynamic content. Second, once the connection is warm, **the backend's job is to not multiply its internal hops** — each same-AZ RPC is ~0.5–1 ms, cheap alone, lethal in sequence.

### Latency → throughput: QPS ceilings per node

The table also bounds throughput. A single-threaded worker doing one 2 ms blocking DB call per request caps at 500 req/s — not because of CPU, but because of waiting. **Little's Law** (L = λ × W) converts latency into required concurrency: to sustain λ = 10,000 req/s at W = 50 ms mean latency, you need L = 500 requests in flight — 500 worker threads, or an event loop juggling 500 concurrent I/Os, or ~13 pods at 40 connections each. Run the same law on your DB connection pool before the interviewer does: 10,000 req/s × 2 ms of DB time = 20 busy connections *minimum*, so a 10-connection pool is an outage in the design doc.

Disk numbers bound storage throughput the same way: an HDD at ~5 ms per random I/O is ~200 IOPS; an NVMe drive is 100K–1M IOPS. That single 500–5,000× gap explains why the "random writes are unaffordable, turn them into sequential appends" trick (LSM-trees, WALs, Kafka logs) shaped a whole generation of storage engines.

## Variations & Alternatives

**What changed since the classic 2012 table.** Worth stating explicitly in interviews to show your numbers are current:

| Item | 2012 classic | 2020s | Consequence |
|---|---|---|---|
| SSD random read | 150 µs | 20–100 µs (NVMe) | SSD random I/O is now viable for serving indexes; "disk is slow" needs qualification |
| Disk seek | 10 ms | Same (HDD) — N/A on NVMe | HDDs relegated to cold/sequential (object storage, backups) |
| DC network RTT | 500 µs | 100–500 µs; RDMA ~10 µs | Network hop ≈ NVMe read: disaggregated storage (EBS, Aurora) became sensible |
| 1 Gbps assumption | standard | 10–100 Gbps NICs | Bandwidth rarely the bottleneck in-DC; serialization CPU often is |
| Memory reference | 100 ns | ~100 ns | DRAM latency has barely moved in 20 years — caches and locality matter as much as ever |

The headline shift: **NVMe compressed the memory↔disk gap from ~100,000× (HDD) to ~500×**, while WAN latency didn't move at all. The modern hierarchy's biggest cliff is no longer "did we hit disk?" but "did we cross a region?"

**Percentiles over averages.** The table gives typical values; production gives distributions. At fan-out, tails amplify: if one backend call is slower than 100 ms only 1% of the time, a request that fans out to 100 such backends in parallel waits on the slowest, and P(all fast) = 0.99¹⁰⁰ ≈ 37% — **63% of user requests eat a p99 dependency latency**. This is the central result of Dean & Barroso's "The Tail at Scale," and it's why hedged requests, timeouts-with-fallbacks, and reducing fan-out width are p99 tools, not throughput tools.

**Bandwidth as the other axis.** Latency numbers say when the first byte arrives; large payloads are bandwidth problems: 1 MB over a 10 Gbps NIC is ~1 ms on the wire — comparable to the RTT — so shipping big blobs one hop beats shipping small chattiness many hops.

**Little's Law and queueing** are the companion tools: latency numbers give service time; Little's Law sizes pools; and queueing theory's cliff (wait time explodes as utilization → 1, roughly W ∝ 1/(1−ρ)) explains why you capacity-plan for ~60–70% utilization, not 95%.

## Where It Shows Up in Interviews

**Capacity estimation.** Every back-of-envelope in the [Capacity Estimation Cheat Sheet](/courses/system-design/interview-foundations/capacity-estimation-cheat-sheet/) leans on this table: "300M items × 1 KB = 300 GB — that fits in RAM across a small Redis cluster, so we serve reads at ~300 µs instead of ~2 ms from Postgres" is the canonical justify-the-cache move, and it appears verbatim in [Design a URL Shortener](/courses/system-design/foundational-problems/design-a-url-shortener/) and [Design a Distributed Cache](/courses/system-design/infrastructure-problems/design-a-distributed-cache/).

**Budgeting a p99.** Given a 200 ms p99 SLA: subtract the user's last-mile RTT (~50 ms warm connection), leave ~50 ms headroom for tail effects and queueing, and you have ~100 ms for the backend — roughly 3–5 sequential internal steps at p99, full stop. Stating a budget like this early in an HLD round (see [How to Approach a System Design Interview](/courses/system-design/interview-foundations/how-to-approach-a-system-design-interview/)) frames every later choice.

**Killing a chatty design.** The N+1 pattern dies by arithmetic: "load feed, then fetch 100 items one by one" = 100 × 1 ms sequential same-AZ calls = 100 ms of pure network before any work — batch it into one 2 ms multi-get. Cross-region N+1 is 100 × 70 ms = 7 s: not slow, *broken*.

**The warm-up probe.** "Roughly how long is a memory read vs an SSD read vs a cross-country round trip?" is a real screening question. The expected answer is orders of magnitude with confidence: ~100 ns, tens of µs, tens of ms.

**Multi-region reasoning.** Why is synchronous cross-region replication expensive? Because every write eats a 60–150 ms RTT — the entire interactive latency budget — which is the numeric heart of [Multi-Region Active-Active](/courses/system-design/staff-level-dimensions/multi-region-active-active/) and of the ELC half of [CAP Theorem & PACELC](/courses/system-design-patterns/distributed-fundamentals/cap-theorem-and-pacelc/).

### Worked micro-examples

**Why 100 sequential DB calls can't fit a 200 ms SLA.** Each call: ~0.5 ms same-AZ RTT + ~1.5 ms query = ~2 ms. Sequentially: 100 × 2 = **200 ms — the entire budget on the ORM's lazy loading**, before rendering, before the WAN. Fixes, in order of preference: one batched query (~3–5 ms), parallel fan-out (~2 ms + tail risk), or caching the hot aggregate (~0.3 ms).

**Justify a cache with numbers, not vibes.** 50K read QPS against Postgres at ~2 ms/query needs ~100 busy connections and a beefy box at dangerous utilization. A Redis layer at 95% hit rate: 47.5K hits × 0.3 ms + 2.5K misses × 2.3 ms → average read ~0.4 ms and the DB sees 2.5K QPS — a 20× load reduction you can defend line by line.

**Working set fits in RAM?** 100M DAU × 5 KB hot profile = 500 GB. That's ~2–4 cache nodes (or one large box) — trivially RAM-resident, so designing an SSD-tier for it is over-engineering; say so.

> **Pitfall:** Don't budget with averages. If your mean is 40 ms but p99 is 400 ms, a 100-way fan-out makes 400 ms the *common* case. Interviewers who hear you quote only means will push exactly here.

## Trade-offs & Failure Modes

**Tail amplification at fan-out.** As computed above, fan-out width converts rare slowness into common slowness. Mitigations each carry a cost: hedged requests (send a duplicate after the p95 mark) cut tails but add ~5% load; strict timeouts + partial results trade harvest for yield; narrower fan-out trades feature richness for predictability.

**Numbers drift; ratios and reasoning don't.** Hardware generations move absolute values (NVMe halved again with Gen5; RDMA puts DC hops at ~10 µs). If you cite 2012 figures as gospel — "SSD is 150 µs" — a hardware-literate interviewer will notice. Cite the order of magnitude, name the era, and derive from physics when challenged.

**Ignoring serialization and queueing.** Raw I/O numbers omit the two costs that most often dominate in practice: (de)serialization — parsing a 1 MB JSON payload costs milliseconds of CPU, dwarfing the 0.5 ms hop that carried it (hence Protobuf/Avro and pagination) — and queueing delay, which at 90%+ utilization multiplies every number in the table. A "2 ms" DB query is 2 ms *at low load*; at a saturated connection pool it's 2 ms of service plus 50 ms in line.

**Cold vs warm confusion.** TLS/TCP setup makes the first request 2–3 RTTs more expensive than steady state. Designs that create fresh connections per request (no pooling, lambda-per-request antipatterns) pay cold-start tax at p50, not p99.

> **Deep dive:** The latency table is also a *consistency-cost* table. Quorum write same-AZ ≈ 1 ms; cross-region quorum ≈ 100 ms. That's a 100× price difference for the identical guarantee, purely from geography — which is why the real-world resolution of most CAP/PACELC discussions ("do we replicate synchronously?") is decided by this chapter's numbers, not by the theorem.

## Interview Follow-up Questions

**1. "Size the cache for 100M DAU where each user's hot data is 2 KB and 20% of users are active concurrently."**
Working set ≈ 100M × 2 KB = 200 GB total; even caching all of it is ~3 nodes at 64 GB usable each. Quote hit-rate math for the win: at 90% hit rate and 50K QPS, DB load falls to 5K QPS and mean read latency drops from ~2 ms to ~0.5 ms.

**2. "Budget a 300 ms p99 for a feed load with a personalization service, a feed store, and a media CDN."**
Reserve ~100 ms for the user's last mile and TLS-warm RTT, ~50 ms headroom for queueing/tails; that leaves ~150 ms: fetch feed IDs (5 ms cache), hydrate 50 items via one batched multi-get (5–10 ms), personalization rerank (50 ms budget, timeout + fallback to chronological), images lazy-load from CDN outside the critical path.

**3. "Why is synchronous cross-region replication slow, exactly?"**
Every committed write waits at least one inter-region RTT (60–150 ms) for the remote ack — a 100–300× multiple over a same-AZ quorum (~1 ms) — and physics (speed of light in fiber) sets the floor, so no software optimization removes it; you can only go async or move the quorum's majority closer.

**4. "A service's mean latency is 20 ms but p99 is 900 ms. Where do you look?"**
In order: queueing at high utilization (check pool/thread saturation), GC or compaction pauses, cold caches/cold connections on some path, a slow dependency hit under fan-out, and retries stacking on timeouts. The mean/p99 gap of 45× screams intermittent stall, not uniformly slow code.

**5. "Sequential vs random I/O — why does it still matter on SSDs?"**
The gap shrank but persists (~5–10× per byte, plus write-amplification effects in the FTL), and it's still enormous on the HDDs behind object stores. More importantly the *pattern* matters up the stack: sequential access is prefetchable and batchable at every layer — page cache, NIC, B-tree vs LSM — so log-structured designs still win for write-heavy loads.

**6. "How many QPS can one node do if each request needs 3 ms of downstream I/O and 1 ms CPU?"**
CPU bounds it at ~1,000 req/s/core × cores; with non-blocking I/O the 3 ms wait costs concurrency, not throughput — Little's Law: at 8K req/s × 4 ms = 32 in-flight requests, trivially manageable. With a blocking thread-per-request model, 200 threads → ~50K req/s theoretical but context-switch overhead intervenes; the honest answer names the concurrency model before the number.

**7. "User in Mumbai, service in Virginia — what's your floor and what do you do about it?"**
Great-circle ~13,000 km → ~130 ms RTT physical floor, ~180–250 ms real. Warm connections make it 1 RTT per request; a CDN edge fixes static assets; for dynamic latency you must move compute/data to an Indian region — and then the replication-consistency question from CAP/PACELC immediately opens.

## Resources

- [Jeff Dean — "Designs, Lessons and Advice from Building Large Distributed Systems" (LADIS 2009 keynote slides)](https://static.googleusercontent.com/media/research.google.com/en//people/jeff/stanford-295-talk.pdf) — the origin of the table, with the surrounding design lessons that give the numbers their point.
- [Colin Scott — "Latency Numbers Every Programmer Should Know" (interactive visualization)](https://colin-scott.github.io/personal_website/research/interactive_latency.html) — the classic slider that projects the numbers across years; excellent for building the "ratios stay, absolutes drift" intuition.
- [Dean & Barroso — "The Tail at Scale" (CACM 2013)](https://research.google/pubs/the-tail-at-scale/) — the definitive paper on why p99 dominates at fan-out and the toolbox (hedging, micro-partitions) for taming it.
- [Brendan Gregg — *Systems Performance* (2nd ed.) latency chapters](https://www.brendangregg.com/systems-performance-2nd-edition-book.html) — modern measured numbers for CPU, memory, NVMe, and syscalls, plus the methodology to measure your own instead of trusting slides.
- [Cloudping.co — Inter-region AWS latency matrix](https://www.cloudping.co/grid) — live RTTs between every AWS region pair; the fastest way to get real cross-region numbers for a design doc or interview prep.
- [sirupsen — "Napkin Math" repository and talks](https://github.com/sirupsen/napkin-math) — a maintained modern latency/throughput table with practice problems; the closest thing to a workout program for this chapter's skill.
- [Marc Brooker — "Surprising Scalability of Little's Law" (blog)](https://brooker.co.za/blog/2018/06/20/littles-law.html) — an AWS engineer showing how L = λW sizes fleets, pools, and queues; the companion tool for turning latencies into capacities.
- [High Scalability — "Numbers Everyone Should Know" (annotated)](http://highscalability.com/numbers-everyone-should-know) — the numbers with worked commentary on design consequences (why batch, why compress, why cache), useful as a second pass after memorizing ratios.
