---
title: "From Zero to Millions of Users"
description: "The canonical scaling journey: single server to LB, replicas, cache, CDN, sharding, queues, and multi-DC — with what breaks at each stage and what each fix costs."
order: 6
status: complete
chapterType: concept
difficulty: beginner
tags: [scalability, caching, load-balancing, sharding, replication]
companies: [Amazon, Flipkart, Uber, Walmart]
---

## What & Why

Every interviewer carries the same movie in their head: a system that starts as one box and grows, stage by stage, into a multi-datacenter platform. When you say "I'll add a cache here," they're checking whether you're at the right frame of the movie — adding the cache *because reads are the bottleneck*, not because caches appear in every diagram you've seen.

This chapter is that movie, told properly: at each stage, **what breaks first, the fix, and the new problem the fix introduces**. That third beat is the one candidates skip and interviewers listen for. Nothing in scaling is free — a read replica buys read throughput and sells you replication lag; a cache buys latency and sells you invalidation. Knowing the bill for each fix is the difference between reciting the ladder and understanding it.

Two framing ideas before the ladder:

- **Vertical vs horizontal.** Vertical scaling (a bigger box) is the right first move — it's a config change, not an architecture change — but it has a hard ceiling, a single point of failure, and superlinear cost. Horizontal scaling (more boxes) has no ceiling but demands that requests can land anywhere, which is why…
- **Statelessness is the unlock.** The moment your app tier holds no per-user state (sessions externalized to Redis or a signed cookie), any server can serve any request, machines become cattle, and load balancing plus autoscaling become trivial. Almost every stage below exists to push state out of the compute tier and into systems built to hold it.

Use this chapter as the spine: your [capacity estimation](/courses/system-design/interview-foundations/capacity-estimation-cheat-sheet/) numbers tell you which stage to draw, and every problem chapter in this course is a variation on entering the ladder at the right rung.

## How It Works

### Stage 0-1 — One server, then split out the database

Everything on one machine: web server, app, database. It serves a surprising amount of traffic — a tuned single box handles thousands of requests per second.

**What breaks first:** app and DB compete for CPU, RAM, and disk I/O; a heavy query starves request handling; and you can't scale or fail either one independently.

**The fix:** move the database to its own machine. Now each tier scales vertically on its own axis (app wants CPU, DB wants RAM and disk).

**The new problem:** a network hop between app and DB (~0.5–1 ms per query — fine, until an endpoint issues 50 queries), and you now have *two* single points of failure instead of one.

### Stage 2 — Load balancer + stateless app tier

**What breaks first:** one app server maxes CPU at peak, and any deploy or crash is a full outage.

**The fix:** put a load balancer in front of N identical app servers. This only works if servers are stateless — sessions move to Redis or into signed cookies, uploaded files move off local disk. The LB health-checks each server and routes around failures; autoscaling adds servers on a CPU or queue-depth signal.

**The new problem:** the LB is itself a single point of failure (fix: an LB pair with failover, or DNS across two), and the database is now the *only* stateful thing — which means it's next.

> **Pitfall:** Sticky sessions (routing each user to "their" server) feel like a shortcut around statelessness. They break autoscaling (new servers get no traffic), turn one server's death into a mass logout, and make deploys painful. Externalize the session instead — see [sticky sessions and connection draining](/courses/system-design-patterns/load-balancing-and-traffic/sticky-sessions-and-connection-draining/).

```mermaid
flowchart LR
  U[Clients] --> LB[Load balancer]
  LB --> A1[App server 1]
  LB --> A2[App server 2]
  LB --> A3[App server N]
  A1 --> S[(Session store<br/>Redis)]
  A2 --> S
  A3 --> S
  A1 --> DB[(Single database)]
  A2 --> DB
  A3 --> DB
```

### Stage 3 — Read replicas + cache

**What breaks first:** the database. For almost every consumer product, reads break it first — read:write ratios of 10:1 to 100:1 are typical, so the primary drowns in SELECTs long before writes hurt.

**The fix, part 1 — read replicas:** the primary handles writes and streams its log to replicas that serve reads. Read throughput now scales by adding replicas.
**The new problem:** **replication lag.** A user updates their profile, the next page load reads a replica that hasn't caught up, and their edit "disappears." You now need read-your-writes tactics: pin a user to the primary briefly after they write, or route by session. Details in [replication](/courses/system-design-patterns/partitioning-and-replication/replication/) and [consistency models](/courses/system-design-patterns/distributed-fundamentals/consistency-models/).

**The fix, part 2 — cache:** put Redis or Memcached between app and DB, cache-aside pattern: read cache, on miss read DB and populate. With a 90%+ hit rate, database read load drops an order of magnitude and hot reads go from ~5 ms to ~0.5 ms.
**The new problem:** **invalidation and cold starts.** Stale entries after writes (choose TTLs by staleness tolerance, or invalidate on write), and the classic cold-cache failure: a restart or mass eviction sends the full read load at a database that has long since stopped being able to handle it — the [thundering herd](/courses/system-design-patterns/caching-and-cdn/thundering-herd-and-cache-stampede/). Strategy options in [caching strategies](/courses/system-design-patterns/caching-and-cdn/caching-strategies/).

### Stage 4 — CDN + object storage

**What breaks first:** static and media traffic. Images, video, JS bundles dominate bandwidth (a page's HTML is 50 KB; its images are 2 MB), and users far from your datacenter eat 100–300 ms of RTT per asset.

**The fix:** move blobs out of the database and app servers into object storage (S3-style — see [design object storage](/courses/system-design/media-and-storage/design-object-storage/)), and serve them through a CDN that caches at edge locations near users. Your origin now serves only dynamic requests; the CDN absorbs the bandwidth. How edges, origin shield, and cache keys actually work: [design a CDN](/courses/system-design/media-and-storage/design-a-cdn/) and [CDN internals](/courses/system-design-patterns/caching-and-cdn/cdn-internals/).

**The new problem:** cache invalidation at the edge (solved in practice by versioned/immutable URLs — `app.3f9a2c.js` — rather than purges), CDN cost at scale, and origin protection when a popular uncached object suddenly expires everywhere at once.

### Stage 5 — Sharding (partition the writes)

**What breaks first:** the write path and the data volume. Replicas multiplied *reads*, but every write still lands on one primary, and the dataset must fit one machine's disk and RAM. A single beefy Postgres comfortably sustains roughly 5–20K writes/sec and a few TB — beyond that, one box can't hold the system.

**The fix:** split data across shards by a partition key (usually `user_id` or the entity's natural key). Each shard is its own primary + replicas; both writes and storage now scale horizontally.

**The new problem — the biggest bill on the ladder:**

- **Cross-shard queries and transactions** stop being free: no joins across shards, fan-out queries for anything not keyed by the shard key, and distributed transactions if one action touches two shards.
- **Hot shards:** a celebrity user or a skewed key melts one partition while others idle — see [rebalancing and hot partitions](/courses/system-design-patterns/partitioning-and-replication/rebalancing-and-hot-partitions/).
- **Resharding:** growing from 8 to 16 shards with naive `hash(key) mod N` moves nearly every row; [consistent hashing](/courses/system-design-patterns/partitioning-and-replication/consistent-hashing/) exists to make this survivable.

Choosing the key and scheme is its own topic: [sharding strategies](/courses/system-design-patterns/partitioning-and-replication/sharding-strategies/). This stage is also where many teams reach for a natively partitioned store instead of sharding SQL by hand — the design space of [a distributed key-value store](/courses/system-design/foundational-problems/design-a-distributed-key-value-store/).

> **Interview tip:** Say the trigger, not just the stage: "At 500 GB and 3K writes/sec this still fits one primary — I won't shard yet, I'll note it as the 10x follow-up." Premature sharding is a named anti-pattern; interviewers reward candidates who *decline* stages they don't need.

### Stage 6 — Queues and async workers

**What breaks first:** slow work on the request path. Sending an email, transcoding a video, fanning a post out to followers — done synchronously, these turn a 50 ms request into a 5 s request and couple your uptime to every downstream dependency.

**The fix:** put a message queue (Kafka, SQS, RabbitMQ) between the request path and the slow work. The API validates, enqueues, and returns in milliseconds; worker pools consume at their own pace and scale independently. The queue also **absorbs spikes**: a 10x traffic burst becomes queue depth instead of an outage — this buffering is the backbone of flash-sale designs like [the flash sale system](/courses/system-design/infrastructure-problems/design-a-flash-sale-system/) and the write path of [design a distributed message queue](/courses/system-design/infrastructure-problems/design-a-distributed-message-queue/).

**The new problem:** eventual consistency becomes user-visible ("your video is processing"), workers crash mid-task so delivery is at-least-once and every consumer must be [idempotent](/courses/system-design-patterns/consensus-and-coordination/idempotency/), poison messages need [dead-letter queues](/courses/system-design-patterns/messaging-and-eda/dead-letter-queues-and-poison-pills/), and an unbounded backlog is just an outage in slow motion — you still need [backpressure and load shedding](/courses/system-design-patterns/load-balancing-and-traffic/backpressure-and-load-shedding/). This is also the stage where an API gateway with [rate limiting](/courses/system-design/foundational-problems/design-a-rate-limiter/) belongs at the front door, so abusive clients turn into 429s instead of queue depth.

```mermaid
flowchart LR
  U[Clients] --> CDN[CDN edge]
  CDN --> LB[Load balancer]
  LB --> GW[API gateway<br/>+ rate limiter]
  GW --> A[Stateless app tier<br/>autoscaled]
  A --> C[(Cache<br/>Redis cluster)]
  A --> Q[[Message queue]]
  Q --> W[Worker pool]
  A --> SH1[(Shard 1<br/>primary + replicas)]
  A --> SH2[(Shard 2<br/>primary + replicas)]
  W --> SH1
  W --> SH2
  A --> OS[(Object storage)]
  CDN -. cache miss .-> OS
```

### Stage 7 — Multi-datacenter

**What breaks first:** geography and blast radius. Users on the other side of the planet pay ~150–250 ms RTT on *every dynamic request* (the CDN only fixed static), and a single-region outage — the region, not your code — takes you down entirely.

**The fix:** run in multiple regions with geo-DNS or anycast routing users to the nearest one. The stateless tier replicates trivially; the entire difficulty is the data. Three postures, in increasing order of pain: active-passive (one write region, warm standby, failover in minutes), active-active with regional homing (users' data lives in their region), and true active-active multi-master (writes anywhere).

**The new problem:** physics. Cross-region replication is 50–150 ms, so you choose between synchronous replication (every write pays the RTT) and async (a region loss loses the last seconds of writes — a real RPO). Multi-master adds write conflicts needing [conflict resolution / CRDTs](/courses/system-design-patterns/partitioning-and-replication/conflict-resolution-and-crdts/), and the whole stage is [CAP/PACELC](/courses/system-design-patterns/distributed-fundamentals/cap-theorem-and-pacelc/) made concrete. Failover itself becomes a designed artifact — see [disaster recovery](/courses/system-design-patterns/resilience-and-reliability/disaster-recovery/).

### The ladder at a glance

| Stage | What breaks first | The fix | The new problem |
|---|---|---|---|
| 1 | App and DB contend on one box | Separate DB machine | Network hop; two SPOFs |
| 2 | One app server; deploys = downtime | LB + stateless app tier | LB SPOF; DB is next bottleneck |
| 3 | DB read throughput | Read replicas + cache | Replication lag; invalidation; cold cache |
| 4 | Bandwidth + global latency (static) | CDN + object storage | Edge invalidation; origin protection; cost |
| 5 | Write throughput + data volume | Sharding | Cross-shard queries; hot shards; resharding |
| 6 | Slow/spiky work on request path | Queues + async workers | At-least-once, idempotency, backlog management |
| 7 | Geography + regional blast radius | Multi-DC | Replication physics; conflicts; failover complexity |

> **Deep dive:** Notice the pattern across stages 3–7: every fix works by **adding a copy of data closer to where it's needed** (replica, cache entry, edge object, regional dataset) — and every new problem is some form of **keeping the copies in agreement**. "Scaling is caching; the price is coherence" summarizes the whole ladder, and most of the [system design patterns course](/courses/system-design-patterns/distributed-fundamentals/consistency-models/) is the study of that price.

## Variations & Alternatives

**Read-heavy vs write-heavy paths diverge at stage 3.** The ladder above is the read-heavy (consumer product) ordering. A write-heavy system — metrics ingestion, chat, an [ad-click aggregator](/courses/system-design/commerce-and-transactions/design-an-ad-click-aggregator/) — hits the write wall long before the read wall, so it takes stages 5 and 6 (partitioning + queues) *before* replicas and cache, often with an LSM-based store built for ingest ([B-trees vs LSM trees](/courses/system-design-patterns/storage-engines/b-trees-vs-lsm-trees/)).

**Managed shortcuts compress stages, not concepts.** DynamoDB is stage 5 rented by the hour; Aurora bundles stage 3; SQS is stage 6; S3 + CloudFront is stage 4. In interviews it's fine to draw managed boxes — but you're still accountable for the same new problems (Dynamo has hot partitions; Aurora replicas still lag). "DynamoDB, so partitioning is handled" without mentioning partition-key design is a stage-skip an interviewer will catch.

**Some systems are born at stage N.** A chat system like [WhatsApp](/courses/system-design/messaging-and-realtime/design-whatsapp/) is born sharded and queued — there is no meaningful single-server version. Conversely, an internal tool with 10K users may live its whole life at stage 2, and Stack Overflow famously served most of the public internet's programming questions from a handful of beefy servers (see Resources) — proof that declining rungs is a legitimate architecture.

**Scale-up as a strategy, not a phase.** Modern hardware moved the goalposts: a 96-core, 1 TB RAM box with NVMe runs vertical scaling much further up the ladder than folk wisdom assumes. The honest trade-off is ceiling-and-blast-radius vs operational simplicity — worth saying out loud before drawing twenty microservices.

## Where It Shows Up in Interviews

- **It's the implicit backbone of every "design X" answer.** After requirements and capacity math, your high-level diagram is you choosing an entry rung. Interviewers watch the *order*: cache before replicas is fine; sharding before anyone measured the write rate is a flag.
- **"Your traffic just 10x'd — what breaks first?"** is this chapter as a follow-up. The strong answer names the current bottleneck from your own capacity numbers, states the next rung, and states its new problem — the three-beat structure, on demand.
- **Capacity estimation maps to a rung.** 500 QPS reads → stage 2–3. 100M photos of 2 MB → stage 4 immediately. 50K writes/sec → stage 5 from day one. Practicing that mapping is the fastest interview speed-up this course offers; drill it with the [capacity estimation cheat sheet](/courses/system-design/interview-foundations/capacity-estimation-cheat-sheet/).
- **Follow-up mining.** Nearly every deep-dive question is a "new problem" cell from the table: replication lag, cache stampede, hot shard, queue backlog, failover. If you know the table, you can predict the interviewer's next question before they ask it — and volunteering the new problem yourself is exactly the behavior [communicating trade-offs](/courses/system-design/interview-foundations/communicating-trade-offs/) trains.

> **Interview tip:** Don't narrate all eight stages in an interview — that's a lecture, not a design. Use capacity numbers to *enter* the ladder at the right rung ("100:1 reads at 20K QPS — I'm starting with an LB, replicas, and a cache already drawn") and climb only when a requirement forces it.

## Trade-offs & Failure Modes

- **Premature sharding.** The most expensive mistake on the ladder: you pay cross-shard queries, resharding risk, and operational burden *now* for write volume that may never come — and unlike a cache, sharding is nearly impossible to back out. Default answer: vertical scale + replicas + cache until write throughput or data volume genuinely forces the split.
- **Cache-first thinking that hides a broken data model.** A 95% hit rate can mask an unindexed query or a pathological schema for years — until an invalidation storm or a cold restart sends true load at the DB and it collapses in minutes. The cache should be an optimization on a queryable model, not life support for an unqueryable one.
- **Replication lag as a correctness bug.** Adding replicas silently downgrades reads from strongly consistent to eventually consistent. Every "user writes then immediately reads" flow (post → refresh, pay → check balance) must be audited for read-your-writes, or the bug reports write themselves.
- **Statelessness theater.** The tier is "stateless" except for an in-memory cache here, a local file upload there, a WebSocket registry on each box. Then autoscaling and rolling deploys corrupt exactly those exceptions. Real state needs a named home (Redis, object storage, a presence service) — hidden state is the failure mode.
- **Queues as an infinite buffer.** A queue converts overload into latency, and unbounded latency is still failure — a 4-hour email backlog means password resets arrive in 4 hours. Queues need depth alarms, consumer autoscaling, and a shedding policy for when the backlog is unwinnable.
- **Multi-DC as a checkbox.** "We'll deploy in two regions" without deciding the write topology and the RPO is the hand-wave interviewers punish hardest at senior levels; the moment you say multi-DC, the next sentence must be about the data.

## Interview Follow-up Questions

**"At which stage does this system stop fitting on one Postgres box, and how do you know?"**
Bound it with numbers: one well-tuned primary sustains roughly 5–20K writes/sec and stays operable to a few TB. Compute this system's write rate and 3-year data volume from the capacity estimate; if you're 10x under both, say "it fits — sharding is a starred follow-up, not a day-one cost."

**"What's your cache invalidation strategy, and what happens on a cold restart?"**
Cache-aside with TTLs sized to staleness tolerance, plus explicit delete-on-write for the few keys where staleness is user-visible. For cold restart: request coalescing (one flight per missed key), warming the hot keyset before taking traffic, and rate-limiting DB concurrency so a stampede degrades latency instead of killing the primary.

**"How does the picture change when you go from one region to two?"**
Stateless tier: just deploy it twice behind geo-DNS. Data: choose a posture — active-passive (simplest, minutes of failover, async lag = RPO) vs regional homing (each user's writes stay local) vs multi-master (needs conflict resolution). Say which you'd pick for this system and what the cross-region RTT (~70–150 ms) forbids doing synchronously.

**"Why a message queue here instead of just calling the downstream service?"**
Because the downstream is slow, spiky, or allowed to fail independently: the queue decouples availability (API stays up while workers are down), absorbs bursts as depth instead of errors, and lets consumers scale on backlog. The price — at-least-once delivery and idempotent consumers — is worth stating unprompted.

**"Your load balancer is now the single point of failure. Now what?"**
An LB pair with failover (VRRP/keepalived or a cloud NLB that is itself replicated), plus DNS-level spread across two LB endpoints. Then note the regress honestly: you never eliminate SPOFs, you push them into infrastructure with better availability math than your own servers.

**"Traffic is 10x tomorrow morning. Walk the ladder — what breaks in what order?"**
Order of collapse for a typical stage-3 system: DB primary saturates first (cache absorbs reads, so writes and misses kill it), then cache eviction churn drops hit rate and accelerates it, then app autoscaling hits connection-pool limits against the DB. So the 10x plan is: protect the DB (rate limit at the gateway, shed non-critical writes to a queue) before adding app servers — adding app servers alone just DDoSes your own database.

**"When would you deliberately skip the cache stage?"**
When reads are non-repeating (uniform random access over a huge keyspace — hit rate stays low), when staleness is intolerable and invalidation would be per-write anyway (an order's payment state), or when the store is already fast enough (all-in-memory KV). A cache with a 20% hit rate is complexity with no return.

## Resources

- [Scale From Zero to Millions of Users — ByteByteGo (Alex Xu)](https://bytebytego.com/courses/system-design-interview/scale-from-zero-to-millions-of-users) — the canonical chapter-length treatment of this ladder; skim it after this chapter to see the same stages drawn with slightly different emphasis.
- [The System Design Primer — donnemartin (GitHub)](https://github.com/donnemartin/system-design-primer) — the reference map for every component the ladder introduces, each with its own trade-off list; use it as the index you return to.
- [Latency Numbers Every Programmer Should Know — Jeff Dean's numbers (gist)](https://gist.github.com/jboner/2841832) — the physical constants behind every stage transition (RAM vs disk vs cross-DC RTT); memorize the orders of magnitude, not the digits.
- [Stack Overflow: The Architecture (2016) — Nick Craver](https://nickcraver.com/blog/2016/02/17/stack-overflow-the-architecture-2016-edition/) — the best-documented counterexample: enormous traffic on a small scale-up architecture; ammunition for "I'm declining this rung."
- [What Powers Instagram — Instagram Engineering](https://instagram-engineering.com/what-powers-instagram-hundreds-of-instances-dozens-of-technologies-adf2e22da2ad) — a real early-stage walk up this exact ladder (LB, Django app tier, replicas, Redis, sharded Postgres) written while it was happening.
- [Avoiding Insurmountable Queue Backlogs — Amazon Builders' Library](https://aws.amazon.com/builders-library/avoiding-insurmountable-queue-backlogs/) — the stage-6 "new problem" in production depth: why unbounded queues fail and how AWS bounds them.
- [E-Commerce at Scale: Inside Shopify's Tech Stack — Shopify Engineering](https://shopify.engineering/e-commerce-at-scale-inside-shopifys-tech-stack) — a modern stage-5/6 architecture (pod-sharded MySQL, queues everywhere) that maps cleanly onto the ladder's upper rungs.
- [High Scalability — Real-Life Architectures](http://highscalability.com/blog/category/example) — an archive of "how X scaled" write-ups; reading three or four makes the what-breaks-first pattern feel inevitable rather than memorized.
