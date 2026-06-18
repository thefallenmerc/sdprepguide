---
title: "Capacity Estimation Cheat Sheet"
description: "Back-of-the-envelope math for interviews: powers of 2/10, 2020s latency numbers, QPS and storage formulas, cache and server sizing, and five fully worked examples."
order: 2
status: complete
chapterType: concept
difficulty: beginner
tags: [capacity-estimation, back-of-envelope, latency-numbers]
companies: [Google, Amazon, Meta]
---

## What & Why

Capacity estimation (back-of-the-envelope calculation) is order-of-magnitude arithmetic that answers one question: **how big is this system, and what does that force in the design?** Jeff Dean made it famous at Google, where "can you estimate this in your head" is treated as a core engineering skill — because the answer to "do we need to shard?" or "does this fit in RAM?" is a 30-second multiplication, not an opinion.

In interviews it serves three purposes:

1. **It picks the architecture.** 500 writes/sec means a single primary database and no sharding; 500K writes/sec means partitioning from day one. Skipping the math means guessing.
2. **It's a graded rubric line.** "Quantitative reasoning" appears explicitly on Google/Amazon/Meta rubrics. Candidates who never attach numbers to claims cap out at mid-level regardless of design quality.
3. **It exposes seniority instantly.** Staff-level candidates do this fluently in under 3 minutes with visible rounding; weaker candidates either avoid it or drown in long division.

The target is **the right power of ten, within 2-3×** — never precision. Everything in this chapter exists to make that fast at a whiteboard.

> **Interview tip:** Announce your precision contract up front: "I'll round aggressively — I only need order of magnitude." It licenses every shortcut that follows and signals you know what estimation is for.

## How It Works

### The numbers you memorize

**Powers of 2 ≈ powers of 10.** The single most useful identity: 2^10 = 1,024 ≈ 10^3.

| Power of 2 | Exact-ish | ≈ Power of 10 | Name / bytes |
|---|---|---|---|
| 2^10 | 1,024 | 10^3 | thousand / 1 KB |
| 2^20 | ~1.05M | 10^6 | million / 1 MB |
| 2^30 | ~1.07B | 10^9 | billion / 1 GB |
| 2^40 | ~1.1T | 10^12 | trillion / 1 TB |
| 2^50 | — | 10^15 | quadrillion / 1 PB |

**Common object sizes** (defensible defaults — state them as assumptions):

| Object | Size to assume |
|---|---|
| char / int / long | 1-2 B / 4 B / 8 B |
| UUID / hash ID | 16 B |
| Tweet-length text + metadata | ~1 KB per row |
| URL | ~100 B |
| Compressed photo | 200-500 KB |
| 1 min of 1080p video (compressed) | ~50 MB |
| Web page (HTML+assets) | ~2 MB |

**Time shortcuts:**

- 1 day = 86,400 s ≈ **10^5 s** (the workhorse — off by only ~16%)
- 1 month ≈ **2.5 × 10^6 s**; 1 year ≈ **3 × 10^7 s**
- Handy inversions: **1M requests/day ≈ 12/sec**; 1 QPS ≈ ~100K/day; 100M/day ≈ ~1,200/sec

**Latency numbers (2020s-updated).** The classic 2012 table is stale for SSDs and memory throughput; use these:

| Operation | Latency | Remember as |
|---|---|---|
| L1 cache reference | ~1 ns | — |
| Branch mispredict | ~3 ns | — |
| L2 cache reference | ~4 ns | — |
| Mutex lock/unlock | ~20 ns | uncontended locks are cheap |
| Main memory reference | ~100 ns | RAM = 100 ns |
| Compress 1 KB (Snappy/zstd) | ~2 µs | compression is nearly free |
| Send 1 KB over 10 Gbps network | ~1 µs | wire time ≪ RTT |
| Read 1 MB sequentially from RAM | ~20 µs | — |
| NVMe SSD random read (4 KB) | ~20-100 µs | SSD = 100× RAM latency |
| Read 1 MB sequentially from NVMe SSD | ~200-500 µs | SSD streams at GB/s |
| Round trip within same datacenter / AZ | ~500 µs | budget your call chains |
| Round trip cross-AZ, same region | ~1-2 ms | — |
| HDD seek | ~4-10 ms | disk seek = 10 ms, avoid |
| Read 1 MB sequentially from HDD | ~5 ms | — |
| Round trip US East ↔ US West | ~65 ms | cross-region ≈ 60-80 ms |
| Round trip California ↔ Europe ↔ back | ~150 ms | sync cross-region writes kill p99 |

Derived rules worth saying out loud: memory is ~1,000× faster than SSD random reads and ~100,000× faster than a disk seek; a 200 ms p99 budget allows only a handful of serial same-DC hops and roughly **zero** synchronous cross-region hops.

### The estimation pipeline

Every capacity question runs the same pipeline; drill it until it's mechanical:

```mermaid
flowchart TD
  A["Users<br/>(DAU)"] --> B["Actions per user per day"]
  B --> C["Requests/day ÷ 86,400 ≈ ÷10^5<br/>= average QPS"]
  C --> D["× 2-5 peak factor<br/>= peak QPS"]
  D --> E["Read QPS vs Write QPS<br/>(read:write ratio)"]
  E --> F["× object size<br/>= bandwidth (in/out)"]
  E --> G["writes/day × object size<br/>= storage/day → × retention × replication<br/>= total storage"]
  E --> H["hot set (80/20 rule)<br/>= cache memory"]
  D --> I["peak QPS ÷ per-server QPS × headroom<br/>= server count"]
```

**QPS:** `avg QPS = DAU × actions/day ÷ 10^5`. Then apply a **peak factor**: 2× for globally distributed traffic (diurnal cycles overlap), 3-5× for single-region or spiky products (news, food delivery at lunch). Always quote peak, because you provision for peak.

**Storage:** `writes/day × object size × retention days`, then multiply by **3× for replication** and add slack for indexes. Say the replication multiplier explicitly — forgetting it is a classic miss.

**Bandwidth:** `QPS × average object size`, computed separately for ingress (writes/uploads) and egress (reads). Egress usually dominates by the read:write ratio.

**Cache sizing (80/20 rule):** assume 80% of reads hit 20% of the content, and the hot set is recent. A defensible default: cache 20% of the content generated per day (or the last N days) and check whether it fits in a few Redis nodes — it almost always does, which is exactly the point worth saying: *caches are justified by QPS absorbed, not by storage saved.*

**Server count:** assume a stateless API server sustains **~1,000 QPS** for a lightweight request (JSON over HTTP, some cache/DB calls) — less if CPU-heavy. `servers = peak QPS ÷ per-server QPS`, then ~2× for headroom, deploys, and N+1 failure tolerance.

### Rounding tricks for the whiteboard

- **One significant figure, always.** 86,400 → 10^5; 365 days → 400; 2.6M s/month → 2.5M.
- **Separate mantissa from exponent.** Compute 4 × 3 = 12 on one line and 10^8 × 10^2 = 10^10 on another, then recombine: 1.2 × 10^11. This is the single biggest fluency unlock — it turns every calculation into single-digit multiplication plus adding exponents.
- **Round toward stress.** When in doubt, round up sizes and traffic — you're provisioning, and over-estimating by 2× is safe while under-estimating by 10× is a design error.
- **Sanity-check against a known system.** "~50 Tbps egress — plausible, that's YouTube-scale." One comparison catches most order-of-magnitude slips.
- **Carry units.** Write `GB/day`, `req/s` next to every number; unit mismatches (bits vs bytes is the classic — a factor of 8) are the most common whiteboard error. Network numbers are **bits**/sec; storage is **bytes**.

## Variations & Alternatives

**Up-front vs on-demand estimation.** The default is a 3-minute pass right after requirements: QPS, read:write ratio, storage order-of-magnitude — just enough to shape the design. The alternative style is *lazy estimation*: skip the up-front block and compute numbers at the moment they justify a decision ("before I add a cache, let me check the read QPS"). On-demand reads as more senior when done fluently, because every number is load-bearing; the risk is forgetting entirely. A safe hybrid: 90 seconds up front for QPS and ratio, everything else on demand.

**Company emphasis differs.** Google interviews lean into the math — expect follow-ups like "how many machines is that?" and latency-budget arithmetic. Amazon cares about the cost implication of your numbers ("that's 30 servers — can we do it with 10?"). Meta product-design rounds often want only the headline numbers, and grinding through long arithmetic there *costs* you time credit. Read the room: if the interviewer waves off the math, take the win and move on.

**Precision tiers.** Know which tier the question needs: (1) *pure order of magnitude* — "is this GB, TB, or PB?" — for scoping; (2) *one significant figure* for provisioning decisions (shard counts, cache nodes); (3) *real capacity planning* with measured benchmarks — explicitly out of scope in interviews, and saying so ("in production I'd load-test rather than trust a 1K-QPS-per-server guess") is itself a good signal.

**Estimating unknown quantities.** When you don't know an input (WhatsApp's user count, average video length), bracket it: "somewhere between 1B and 3B users — I'll use 2B." Interviewers accept any assumption stated as an assumption; they only penalize unstated ones.

## Where It Shows Up in Interviews

Capacity math opens nearly every design round and reappears inside deep dives ("would that fit in memory?"). Here are five fully worked examples covering each branch of the pipeline — QPS, storage, bandwidth, connections/memory, and cache.

### 1. URL shortener — QPS and storage (the warm-up)

Assume 100M new short URLs/month, read:write ratio 10:1, 5-year retention.

- Writes: 100M / 2.5×10^6 s ≈ **40 writes/sec**; reads ≈ **400/sec**; peak ~2-5× → ~1-2K reads/sec.
- Storage: 100M/month × ~500 B/row = 50 GB/month → ×12 ×5 = **3 TB over 5 years** (×3 replication ≈ 10 TB).
- Conclusion the math forces: a single replicated Postgres handles this; the design problem is key generation and cache hit rate, not scale.

### 2. Twitter — storage

Assume 200M DAU, 0.5 tweets/user/day → **100M tweets/day**; 10% carry a ~500 KB image; 5-year retention.

- Text+metadata: 100M × 1 KB = **100 GB/day** → × ~2,000 days ≈ **200 TB**.
- Media: 10M × 500 KB = **5 TB/day** → ≈ **10 PB over 5 years**.
- ×3 replication → ~30 PB. Conclusion: metadata fits a partitioned database; media is 50× bigger and belongs in blob storage (S3-style) behind a CDN — the estimate *is* the argument for separating the two.

### 3. YouTube — bandwidth

Assume 5B views/day, average 5 minutes watched per view at ~3 Mbps (720p).

- Bits/day: 5×10^9 views × 300 s × 3×10^6 bps = **4.5 × 10^18 bits/day**.
- Average egress: ÷ 10^5 s ≈ 4.5×10^13 bps = **45 Tbps**; peak ~2× ≈ **~100 Tbps**.
- Cross-check via concurrency: 5B × 300 s = 1.5×10^12 viewer-seconds/day ÷ 10^5 ≈ 15M average concurrent viewers × 3 Mbps ≈ 45 Tbps. Same answer, two routes — do this cross-check out loud.
- Conclusion: no origin datacenter serves 100 Tbps; the number *forces* a CDN/edge-cache architecture with origin only on cache miss.

### 4. WhatsApp — persistent connections and memory

Assume 2B users, ~25% connected concurrently at regional peak → **500M open connections**.

- Per idle connection: ~20 KB (kernel socket buffers + heartbeat/session state) → 500M × 20 KB = **10 TB of RAM fleet-wide**.
- Connections per server: 1M is achievable on a tuned box (WhatsApp famously ran 2M+ per server on Erlang/FreeBSD) → **~500 connection-tier servers**, each holding ~20 GB of connection state.
- Conclusion: the chat gateway tier is memory- and fd-bound, not CPU-bound — which is why the design separates lightweight connection servers from stateless messaging logic.

### 5. Twitter feed — cache sizing with the 80/20 rule

From example 2: 100M tweets/day, and assume 200M DAU × 50 tweet-reads/day = 10^10 reads/day ≈ **100K reads/sec average, ~300K peak**.

- Hot set: 20% of the last two days' tweets ≈ 40M tweets × 1 KB = **~40 GB** — two or three Redis nodes (plus replicas).
- Payoff: at 80% hit rate the cache absorbs ~240K peak QPS, leaving ~60K for the database tier — the difference between a modest DB fleet and an enormous one.
- Conclusion to narrate: ~40 GB of RAM is trivial; the cache earns its place by absorbing QPS, and the follow-up risk is hot keys (a viral tweet), not memory.

> **Pitfall:** Doing beautiful math and then never using it. Every estimate must end with a design consequence — "…so a single primary is fine," "…so this forces a CDN." An estimate without a conclusion is wasted interview time.

## Trade-offs & Failure Modes

**Time spent vs signal gained.** Estimation is high-value for the first 3 minutes and negative-value after 6. The failure mode is *arithmetic theater*: grinding through six exact multiplications while the interviewer waits for a design. Round harder, or defer: "call it 10 TB — the exact factor doesn't change the design."

**False precision.** Reporting "437.2 GB/day" from inputs you invented reads as not understanding estimation. Precision must match input quality: one significant figure, stated error bars ("within 2-3×").

**Classic errors to guard against:**

1. **Bits vs bytes** — bandwidth is bits/sec, storage is bytes; the factor of 8 has sunk many YouTube estimates.
2. **Forgetting the peak factor** — provisioning for average QPS under-builds by 2-5×.
3. **Forgetting replication** — quoted storage silently 3× too small.
4. **Averages hiding skew** — 500M connections spread evenly is a different system from one where one shard holds a celebrity; say "assuming uniform distribution, and I'll handle skew in the deep dive."
5. **Stale latency instincts** — treating SSDs like 2005 spinning disks (10 ms) instead of ~100 µs changes whether "read from disk" is acceptable on the hot path by two orders of magnitude.
6. **Estimating what wasn't asked** — computing storage for a rate limiter (an in-memory QPS problem) signals template-following instead of thinking. Estimate the dimension that constrains *this* system.

**When the numbers are wrong.** They will be — inputs are guesses. That's acceptable *if* the design is insensitive to 3× error (good) and you've identified which input the design is most sensitive to ("if media share is 30% instead of 10%, storage triples — that's the assumption to validate"). Naming the sensitive assumption is a staff-level move.

## Interview Follow-up Questions

**Q: "Your estimate assumed 1K QPS per server. Why, and what changes it?"**
It's a defensible default for a lightweight stateless API doing cache/DB lookups; CPU-heavy work (encryption, feed ranking, image resizing) drops it to 100 QPS or less, and a static-content edge server can push 10K+. In production I'd replace the guess with a load test — the point of the number is to get server count to the right order of magnitude.

**Q: "You said peak is 2× average. When is that badly wrong?"**
Single-region products (diurnal cycle isn't smoothed by time zones), event-driven traffic (sports, sales, breaking news), and thundering-herd patterns (push notification to all users) can spike 10-100×. For those, provision for the event with autoscaling plus load shedding, not a flat multiple.

**Q: "Does your 30 PB Twitter estimate fit in one database?"**
No single node — at ~10 TB usable per node that's thousands of nodes, so the estimate directly implies partitioning. But the split matters more: the 200 TB metadata tier is database-shaped and shardable by tweet or user ID; the 10 PB media belongs in blob storage where per-node capacity and cost profiles are completely different.

**Q: "How would you estimate the cost of that YouTube bandwidth?"**
At list cloud egress prices (~$0.05/GB) 45 Tbps average would be billions of dollars a month — which is itself the answer: at this scale you don't pay list price, you build a CDN with peering and ISP-embedded edge caches (exactly what Google Global Cache does). The cost estimate justifies the architecture.

**Q: "Why is a synchronous cross-region write a problem if it's 'only' 65 ms?"**
Because it's 65 ms *per round trip* added to every write's critical path, and quorum protocols need at least one; your 200 ms p99 budget also covers queueing, retries, and tail effects, so one guaranteed cross-region hop consumes most of it. That's why multi-region designs use async replication or region-local writes with conflict resolution.

**Q: "Your cache is 40 GB. Why not just cache everything?"**
You nearly can for text — even 200 TB of tweet history doesn't fit in RAM economically, but two days of hot content does, and 80/20 says that captures most reads. The marginal hit rate of caching week-old tweets is tiny while memory cost is linear; the right knob is TTL/eviction tuned to the access-recency curve, not "more cache."

**Q: "500M connections across 500 servers — what happens when one server dies?"**
A million clients reconnect at once, which is a thundering herd on the connection tier and auth path. Mitigations: client-side reconnect jitter with exponential backoff, spreading a server's users across many replacements via consistent hashing, and sizing the fleet for N+k so surviving nodes absorb ~0.2% more load each.

**Q: "Which single number from the latency table changes designs most often?"**
The ~500 µs same-datacenter RTT: it caps how many sequential service calls fit in a latency budget, which is the quantitative argument against deep synchronous microservice chains and for batching, parallel fan-out, and caching. Most "why is p99 bad" stories are just this number multiplied by a call graph.

## Resources

- [Latency Numbers Every Programmer Should Know (jboner gist)](https://gist.github.com/jboner/2841832) — the canonical reference table, descended from Jeff Dean's numbers; skim the comment thread for updated SSD/NVMe figures.
- [Interactive latency numbers by year (Colin Scott)](https://colin-scott.github.io/personal_website/research/interactive_latency.html) — the same table with a year slider; the best way to internalize which numbers changed since 2012 (SSDs, networks) and which didn't (RAM, cross-ocean RTT).
- [Jeff Dean — Designs, Lessons and Advice from Building Large Distributed Systems (LADIS 2009 keynote, PDF)](https://www.cs.cornell.edu/projects/ladis2009/talks/dean-keynote-ladis2009.pdf) — the talk that made back-of-the-envelope math a core interview skill; the worked image-serving estimate is the original template for this chapter.
- [sirupsen/napkin-math (GitHub)](https://github.com/sirupsen/napkin-math) — a maintained catalog of modern throughput/latency/cost baselines with practice problems; the best single resource for keeping your numbers current.
- [System Design Primer — Back-of-the-envelope calculations](https://github.com/donnemartin/system-design-primer#back-of-the-envelope-calculations) — compact section with links to powers-of-two tables and estimation exercises, inside the most-starred prep repo on GitHub.
- [Google Pro Tip: Use Back-of-the-envelope Calculations to Choose the Best Design (High Scalability)](http://highscalability.com/blog/2011/1/26/google-pro-tip-use-back-of-the-envelope-calculations-to-choo.html) — walks through Jeff Dean's estimation example step by step and explains why Google interviews for this skill.
- [ByteByteGo (YouTube)](https://www.youtube.com/@ByteByteGo) — Alex Xu's channel; his back-of-the-envelope and "numbers you should know" videos show the exact whiteboard cadence interviewers expect.
