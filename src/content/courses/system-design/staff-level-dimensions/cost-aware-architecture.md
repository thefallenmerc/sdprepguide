---
title: "Cost-Aware Architecture"
description: "Designing with a bill attached: egress and storage economics, serverless break-even math, the cost of nines, CDN offload arithmetic, and FinOps guardrails."
order: 4
status: complete
chapterType: concept
difficulty: advanced
tags: [cost, cloud-economics, capacity-planning, finops, egress]
companies: [Amazon, Netflix, Walmart, Atlassian, Shopify, Dropbox]
---

## What & Why

Mid-level engineers design for correctness and scale. Staff engineers add a dollar column to the capacity math — because at scale, architecture *is* the bill. Interviewers probe this dimension precisely because seniors forget it: "this design costs roughly $40k/month and egress dominates" stands out immediately.

The cloud cost model has three primitives, and their relative prices are wildly unintuitive:

- **Compute:** ~$0.05/vCPU-hour on-demand (an m5.large — 2 vCPU, 8 GB — is ~$0.096/hr ≈ $70/month). Billed for provisioned time, whether used or idle — and industry fleet utilization averages a shameful 10–30%.
- **Storage:** ~$0.023/GB-month (S3 Standard) down to ~$0.001/GB-month (Deep Archive) — a 23x spread for the *same bytes*, priced by access latency.
- **Network egress — the trap:** data *into* the cloud is free; data *out* to the internet is ~$0.09/GB. Moving 1 GB out costs roughly the same as *storing it for four months*. Cross-AZ traffic costs ~$0.01/GB each direction; cross-region ~$0.02/GB. Egress is how cloud providers price in lock-in, and it's the line item that ambushes video, backup, and data-heavy products.

The big levers, ranked by how often they dominate: egress bandwidth, compute utilization (rightsizing + pricing model), storage tiering, managed-service premiums, cross-AZ/region chatter, and — the recurring surprise — observability.

> **Interview tip:** Treat cost as a first-class NFR, stated in the requirements phase: "I'll assume we care about cost efficiency; I'll flag the design forks where the cheap option and the fast option diverge." Sometimes the right design is the cheaper, slightly slower one — saying that out loud is a staff signal. Pair it with the arithmetic habits from [/courses/system-design/interview-foundations/capacity-estimation-cheat-sheet/](/courses/system-design/interview-foundations/capacity-estimation-cheat-sheet/).

## How It Works

### Rules of thumb worth memorizing

| Item | Rough price (AWS-ish, us-east-1) |
|---|---|
| vCPU-hour, on-demand | ~$0.05 |
| vCPU-hour, 3-yr reserved / Savings Plan | ~$0.02–0.03 (40–60% off) |
| vCPU-hour, spot | ~$0.01–0.02 (60–90% off, evictable) |
| S3 Standard | $0.023/GB-month |
| S3 Infrequent Access | $0.0125/GB-month (+ per-GB retrieval fee) |
| S3 Glacier Instant / Flexible | $0.004 / $0.0036/GB-month |
| S3 Glacier Deep Archive | ~$0.001/GB-month (hours to restore) |
| Internet egress | ~$0.09/GB (first tiers) |
| CDN egress (CloudFront, at volume) | ~$0.02–0.085/GB |
| Cross-AZ transfer | $0.01/GB each direction |
| Cross-region transfer | ~$0.02/GB |
| Lambda | $0.20/M requests + $0.0000167 per GB-second |
| CloudWatch log ingestion | $0.50/GB (10–20x S3!) |

Precision doesn't matter; *ratios* do. Egress ≈ 4 months of storage; log ingestion ≈ 20x object storage; spot ≈ 80% off — enough to rank design options in ten seconds of interview time.

### Serverless break-even: Lambda vs EC2, worked

API endpoint: 512 MB Lambda, 100 ms average execution.

- **Lambda cost/request** = 0.1 s × 0.5 GB × $0.0000167/GB-s + $0.0000002 (request fee) ≈ **$1.03 per million requests**.
- **EC2 alternative:** one m5.large at ~$70/month handles this workload at, say, 400 req/s sustained ⇒ ~1B requests/month ⇒ **$0.07 per million** — ~15x cheaper per request at full utilization.
- **Break-even:** $70 ÷ $1.03/M ≈ 68M requests/month ≈ **~26 req/s sustained**. Below that, Lambda wins (you're paying for idle EC2 otherwise); above it, provisioned compute wins — and the gap widens with scale.

The general law: **serverless is cheap for spiky/idle-heavy load, expensive for sustained load**; provisioned is the reverse. Traffic *shape*, not volume, picks the winner. (Full pattern treatment: [/courses/system-design-patterns/architecture-patterns/serverless-patterns/](/courses/system-design-patterns/architecture-patterns/serverless-patterns/).)

Managed-vs-self-hosted follows the same logic with people-cost added: DynamoDB/MSK/RDS carry a 2–5x infrastructure premium over self-run equivalents, but self-hosting Cassandra or Kafka costs 1–2 loaded engineers (~$300–500k/year) in care and feeding. The premium is a bargain until the infra delta exceeds the headcount — typically only at hundreds of nodes.

### The cost of nines

Each additional nine multiplies cost, because each one buys another layer of redundancy plus the operational machinery to use it. Worked example — a service whose single-instance baseline is $5k/month:

| Target | Architecture required | Rough monthly cost | Downtime/year allowed |
|---|---|---|---|
| 99% | Single instance, restore from backup | $5k | 3.65 days |
| 99.9% | Multiple instances + LB + multi-AZ data | $12–15k (2–3x) | 8.8 hours |
| 99.99% | Full multi-AZ redundancy, auto-failover, mature on-call, chaos testing | $25–30k (5–6x) | 52 minutes |
| 99.999% | Multi-region active-active, global routing, dedicated reliability engineering | $60k+ (12x+), plus headcount | 5.3 minutes |

The staff move is refusing uniform nines: checkout gets 99.99%, the recommendations widget gets 99.9% and degrades gracefully. Error budgets make this negotiation explicit — see [/courses/system-design-patterns/resilience-and-reliability/slis-slos-and-error-budgets/](/courses/system-design-patterns/resilience-and-reliability/slis-slos-and-error-budgets/) — and the top tier's price is detailed in [/courses/system-design/staff-level-dimensions/multi-region-active-active/](/courses/system-design/staff-level-dimensions/multi-region-active-active/). Note multi-AZ alone is a quiet 2x: RDS Multi-AZ doubles the instance bill for a standby that serves nothing, and every byte of synchronous replication rides $0.01/GB cross-AZ links.

### Storage lifecycle math

Data access follows a steep decay curve — most objects are hot for days, then read almost never. Lifecycle policies arbitrage the 23x tier spread:

```mermaid
flowchart LR
  H["Hot: S3 Standard<br/>$0.023/GB-mo<br/>age 0-30d"] -->|lifecycle rule| W["Warm: S3-IA<br/>$0.0125/GB-mo<br/>30-90d"]
  W -->|lifecycle rule| C["Cold: Glacier Instant<br/>$0.004/GB-mo<br/>90d-1y"]
  C -->|lifecycle rule| A["Archive: Deep Archive<br/>$0.001/GB-mo<br/>1y+, 12h restore"]
```

Worked example — 10 PB of media, ages roughly 5% hot / 15% warm / 30% cold / 50% archive:

- All-Standard: 10M GB × $0.023 = **$230k/month**.
- Tiered: (0.5M × $0.023) + (1.5M × $0.0125) + (3M × $0.004) + (5M × $0.001) = $11.5k + $18.75k + $12k + $5k = **$47k/month** — an ~80% cut from a config file.

Caveats that show depth: retrieval fees ($0.01–0.03/GB from IA/Glacier) punish tiering data that's still read; per-object transition fees make tiering millions of tiny objects a loss; and restore latency (hours from Deep Archive) is an availability decision, not just a cost one.

### Caching as cost optimization

Caching is usually sold as latency ([/courses/system-design-patterns/caching-and-cdn/caching-strategies/](/courses/system-design-patterns/caching-and-cdn/caching-strategies/)) — but at scale it's *egress arbitrage*:

Serving 100 TB/month of images from S3: 100,000 GB × $0.09 = **$9,000/month** egress. Put CloudFront in front: S3→CloudFront transfer is free, a 95% hit ratio makes origin traffic negligible, and CDN egress at negotiated volume tiers runs ~$0.02–0.05/GB ⇒ **$2,000–5,000/month** — plus better latency. The CDN pays for itself twice ([/courses/system-design-patterns/caching-and-cdn/cdn-internals/](/courses/system-design-patterns/caching-and-cdn/cdn-internals/)). Same logic one layer down: a Redis cache at $500/month absorbing 80% of reads can defer a $5k/month database scale-up — every cache-hit is a request the expensive tier never sees.

### Autoscaling, rightsizing, and pricing models

Utilization is the compute lever. A fleet provisioned for peak at 3x average burns ~66% of its spend on idle. The playbook, in order of effort-to-payoff:

1. **Rightsize:** kill zombie instances, downsize the 8-vCPU boxes idling at 5% — usually the fastest 20–30% win any org has.
2. **Autoscale to demand shape:** scale on a leading signal (requests-per-target, queue depth) rather than trailing CPU; scale-in aggressiveness is where the savings actually live.
3. **Layer pricing models:** cover the demand *floor* with reserved/Savings Plans (40–60% off), ride the *diurnal hump* on on-demand autoscaling, and run stateless/retryable work (batch, CI, transcode) on spot at 60–90% off with eviction handling.

```mermaid
flowchart TB
  subgraph Demand["Daily demand curve -> pricing layers"]
    B["Baseline floor (always on)<br/>Reserved / Savings Plans: -40-60%"]
    P["Predictable diurnal peak<br/>On-demand + autoscaling"]
    S["Interruptible / batch work<br/>Spot: -60-90%, must tolerate eviction"]
  end
  B --> P --> S
```

### Observability cost blowups

Telemetry pricing is per-GB-ingested and per-time-series, so it scales with *cardinality*, not traffic — and it routinely reaches 10–30% of total infra spend before anyone notices.

- **Logs:** CloudWatch ingestion at $0.50/GB means a debug-level fleet logging 3 TB/day costs ~$45k/month — for logs mostly never read. One engineer flipping a log level can double the bill.
- **Metrics:** vendors charge per custom time series (~$0.05–0.30/series/month). One innocent histogram tagged with `endpoint × status × customer_id` at 1,000 customers × 50 endpoints × 10 statuses = 500k series ⇒ five-to-six figures annually from one line of instrumentation. Unbounded label values (user IDs, request IDs) are the classic detonator.

Fixes: sample verbose logs (keep 100% of errors, 1% of successes), route logs to S3+Athena ($0.023/GB-month vs $0.50/GB ingest) with only recent/error streams in the hot tool, allowlist metric labels, and prefer exemplar-based tracing over logging everything.

> **Pitfall:** Cost problems are invisible in architecture diagrams. The diagram shows "service A → service B"; the bill shows whether that arrow crosses an AZ boundary 4 billion times a day. Always ask of every high-volume arrow: *what does this edge cost per GB, and how many GB?*

## Variations & Alternatives

- **Build vs buy at the extremes:** DynamoDB beats self-run Cassandra until node count makes the premium exceed the headcount you'd spend — then it inverts. Same crossover logic for MSK vs Kafka, ElastiCache vs Redis-on-EC2.
- **Cloud repatriation:** Dropbox's Magic Pocket (exabyte-scale storage moved on-prem, ~$75M saved over two years) and 37signals' cloud exit (~$2M/year saved, ~$10M projected over five) mark the scale threshold where owning hardware wins: stable, predictable, massive workloads. The counter-argument — elasticity, engineering focus — wins everywhere below it.
- **Erasure coding vs replication:** 3x replication costs 3.0x raw storage; Reed-Solomon (e.g. 8+4) gives similar durability at 1.5x — the trick behind every cheap storage tier, at the price of reconstruction CPU/IO on reads ([/courses/system-design/media-and-storage/design-object-storage/](/courses/system-design/media-and-storage/design-object-storage/)).
- **Pre-compute vs on-demand:** fan-out-on-write (feeds) trades storage-and-write cost for read cost; the cheaper side depends on read/write ratio and fan-out skew — a cost argument, not just a latency one ([/courses/system-design-patterns/messaging-and-eda/fan-out-patterns/](/courses/system-design-patterns/messaging-and-eda/fan-out-patterns/)).
- **ARM/Graviton and newer instance families:** ~20–40% better price-performance for a recompile — the boring free lunch.
- **Multi-cloud for price leverage:** mostly a negotiation posture; inter-cloud egress usually costs more than it saves.

## Where It Shows Up in Interviews

- **The direct staff follow-up:** "Roughly what does this cost per month, and what dominates?" Have the shape ready: for a video platform, egress/CDN dominates; for analytics, storage and scan compute; for a chat app, connection fan-out compute.
- **Design forks where cost decides:** hot-store retention windows ("7 days in Redis, 90 in Postgres, forever in S3"), pre-compute vs on-demand, replication factor, multi-region footprint, log verbosity.
- **The CFO question:** "Cut 30% off the bill without hurting p99." Have an *ordered* answer: rightsize/kill zombies → commit discounts on the floor → tier storage + cap log ingestion → CDN/cache offload of egress → renegotiate or re-architect the chatty edges. First three touch no latency path at all.
- **Cost-shaped problems in this course:** [/courses/system-design/media-and-storage/design-youtube/](/courses/system-design/media-and-storage/design-youtube/) (egress + transcode economics), [/courses/system-design/media-and-storage/design-a-cdn/](/courses/system-design/media-and-storage/design-a-cdn/), [/courses/system-design/infrastructure-problems/design-a-metrics-monitoring-system/](/courses/system-design/infrastructure-problems/design-a-metrics-monitoring-system/) (cardinality economics from the vendor's side).

> **Deep dive:** Unit economics beat totals. A bill that doubled while DAU tripled is *good* news. Track cost-per-DAU, cost-per-million-requests, cost-per-GB-served, and alert on the *ratio's* trend, not the invoice. In an interview, closing capacity estimation with "≈ $0.002 per DAU per month, dominated by egress" is a one-sentence staff signal.

## Trade-offs & Failure Modes

- **Over-optimizing into fragility:** running the fleet at 85% utilization with no headroom means the next spike is an outage; spot-heavy fleets can face mass eviction exactly during volatile periods. Savings that spend the error budget aren't savings — buy back headroom for anything on the critical path.
- **Cross-AZ chatter as the silent line item:** a chatty microservice mesh where every hop crosses AZs at $0.01/GB/direction can generate transfer bills rivaling the compute. 50k req/s × 10 internal hops × 2 KB ≈ 1 GB/s ≈ 2.6 PB/month ≈ **$26k+/month** if un-zoned. Fix with topology-aware (zone-affinity) routing — replicas of dependencies in every AZ, calls preferring same-zone targets — while keeping *data* replication cross-AZ for durability.
- **Commitment lock-in:** 3-year reserved capacity for a workload you later re-architect away is money on fire; commit to the floor you're sure of, never the forecast peak.
- **The observability bill compounding silently** (above) — treat telemetry volume as a budgeted resource with an owner.
- **Retrieval-fee ambushes:** tiering to Glacier, then running a compliance scan over it, can cost more in retrieval than a year of Standard storage.
- **Cheap-by-benchmark, expensive-by-workload:** per-request pricing that looks great in a demo ambushes at scale; always price the design at 10x current load before choosing.

**FinOps guardrails to name in a design review:** per-service cost allocation via mandatory tagging; budgets with anomaly alerts (catch the $45k log regression in a day, not at invoice time); a cost line in every design doc's NFR section next to latency and availability; unit-economics dashboards per product surface; and a paved road of pre-blessed instance types/storage classes so the cheap choice is the default choice.

## Interview Follow-up Questions

**"Which single line item dominates a video platform's bill, and what's your best lever?"**
Egress/CDN delivery — at even mid scale it dwarfs compute and storage. Levers in order: negotiated CDN volume pricing or multi-CDN bidding, better codecs (H.265/AV1 cut bitrate 30–50%, trading transcode compute for delivery savings — a great explicit trade-off), and cache-hit-ratio engineering so origin egress stays near zero. Netflix's endgame — Open Connect appliances inside ISPs — shows the logical conclusion: at sufficient scale you build your own CDN.

**"When does running your own Kafka beat MSK/Confluent?"**
Compare the managed premium against loaded headcount. If the premium is ~$15k/month (~$180k/year) and self-hosting needs one loaded engineer (~$350k/year) plus worse incident response, managed wins. It inverts when scale makes the premium exceed a small team (~$1M+/year, typically hundreds of brokers), or when you need OS/network-level tuning the managed service forbids. Show the crossover reasoning, not a dogma.

**"Your logging bill doubled quarter over quarter — diagnose and fix without losing incident debuggability."**
Diagnose: break ingestion down by service and log group; the cause is usually one service's new debug logging, a retry storm, or a high-cardinality field. Fix structurally: error/warn stays fully indexed, info/debug gets sampled (1–10%), everything lands raw in S3 for Athena replay, retention drops to 7–14 days hot. Debuggability is preserved because errors are never sampled and the raw stream is replayable — you lose only the ability to grep four-month-old debug logs nobody read.

**"Cut 30% off the infra bill without hurting p99 — what's your order of operations?"**
(1) Rightsizing and zombie-killing — pure waste, zero risk, usually 15–20% alone. (2) Savings Plans on the measured demand floor — pricing change, no architecture change. (3) Storage lifecycle policies and observability caps. (4) CDN/cache offload of egress. (5) Only then architecture surgery: zone-aware routing, batching chatty calls, serverless-vs-provisioned re-fits. Steps 1–3 don't touch the request path, which is exactly why they go first.

**"How do you present cost in a system design interview without derailing the design?"**
One line at capacity-estimation time ("~$X/month, dominated by Y"), then flag forks where cost changes the answer ("retention window is really a cost knob"). Don't price every box — identify the dominant term and its lever, the way latency budgeting finds the critical path instead of budgeting every hop.

**"Multi-AZ synchronous replication for the database: what does it actually cost, and when would you decline it?"**
Roughly 2x the instance cost (idle standby) plus cross-AZ transfer on every write. Decline it for read-replicas-suffice workloads, rebuildable caches/derived stores, and dev/staging — anywhere RPO of minutes is acceptable and a restore-from-snapshot runbook exists. Keep it non-negotiable for the transactional source of truth.

**"Spot instances for the API tier — yes or no?"**
Mostly no for latency-sensitive serving: correlated evictions (2-minute notice) during capacity crunches hit exactly when you can least afford it. Yes for the stateless *portion above the reserved floor* if you blend (e.g. 70% on-demand/reserved, 30% spot across many instance types to decorrelate evictions) with fast drain + replace. Unreservedly yes for batch, CI, transcoding, and training — anything checkpointable and retryable.

## Resources

- [AWS EC2 On-Demand Pricing](https://aws.amazon.com/ec2/pricing/on-demand/) and [S3 Pricing](https://aws.amazon.com/s3/pricing/) — skim quarterly to keep the rules-of-thumb table calibrated; the ratios matter more than the digits.
- [The Cost of Cloud, a Trillion Dollar Paradox — Andreessen Horowitz](https://a16z.com/the-cost-of-cloud-a-trillion-dollar-paradox/) — the repatriation argument with public-company numbers; the strategic frame for "cloud premium vs scale."
- [Magic Pocket: Scaling and Migrating Exabytes — Dropbox Tech Blog](https://dropbox.tech/infrastructure/magic-pocket-infrastructure) — the canonical repatriation case study: why and how Dropbox moved storage off S3.
- [We stand to save $7m over five years from our cloud exit — 37signals (David Heinemeier Hansson)](https://world.hey.com/dhh/we-stand-to-save-7m-over-five-years-from-our-cloud-exit-53996caa) — the small-company version of the same math, with real invoices.
- [Scaling Up Prime Video and Reducing Costs by 90% — Prime Video Tech](https://www.primevideotech.com/video-streaming/scaling-up-the-prime-video-audio-video-monitoring-service-and-reducing-costs-by-90) — architecture choice (serverless step-functions vs monolith process) as a direct 90% cost lever.
- [FinOps Foundation — FinOps Framework](https://www.finops.org/framework/) — the vocabulary (allocation, unit economics, rate vs usage optimization) that makes cost answers sound organized.
- [AWS Well-Architected: Cost Optimization Pillar](https://docs.aws.amazon.com/wellarchitected/latest/cost-optimization-pillar/welcome.html) — the vendor's own checklist; the section on pricing models (reserved/spot/savings plans) is interview-ready.
- [How Netflix's Open Connect serves video traffic (Netflix Open Connect overview)](https://openconnect.netflix.com/en/) — the endgame of egress economics: at sufficient scale, you become the CDN.
