---
title: "Operating Kafka"
description: "The production layer staff interviews probe: partition sizing math, consumer-lag monitoring, rebalancing storms, hot partitions, rack awareness, tiered storage, broker replacement, and the real incidents that page you at 3am."
order: 6
status: complete
chapterType: concept
difficulty: advanced
tags: [kafka, operations, monitoring, capacity, consumer-lag, rack-awareness]
companies: [LinkedIn, Datadog, Cloudflare, Robinhood, Shopify, Uber]
---

## What & Why

Architecture questions get you through the phone screen; **operations questions decide the staff loop.** "Draw Kafka" is table stakes. "Lag is growing — walk me through your response," "how many partitions for this workload," and "a broker died, now what" are where senior candidates separate. This chapter is the operational vocabulary and the incident playbooks you're expected to reach for fluently.

The mental model: a healthy Kafka cluster is one where **consumers keep up, replicas stay in sync, and no single partition or broker is a hot spot.** Every operational signal below is a proxy for one of those three. If you've internalized the [architecture](/courses/tech-deep-dives/kafka/kafka-architecture-internals/) and [client](/courses/tech-deep-dives/kafka/producers-consumers-and-consumer-groups/) chapters, this is where they cash out under load.

> **Interview tip:** For any "something is wrong" prompt, narrate a *diagnosis path*, not a fix. "First I'd separate producer-side from consumer-side by checking whether lag is growing because ingest spiked or because consumers slowed — those are different graphs and different fixes." Structured triage reads as experience.

## How It Works

### The health signals that matter

| Signal | What it tells you | Alarm when |
|---|---|---|
| **Consumer lag** (`log-end-offset − committed-offset`) | how far behind a group is | growing, not just nonzero |
| **Lag velocity** (d(lag)/dt) | are consumers gaining or losing ground | positive and sustained |
| **Under-replicated partitions (URP)** | replicas not caught up to leader | > 0 for more than a blip |
| **Offline partitions** | partitions with no available leader | any > 0 → data unavailable |
| **ISR shrink/expand rate** | replicas flapping in/out of sync | frequent shrinks = GC/network trouble |
| **Request handler idle ratio** | broker CPU headroom on request threads | trending toward 0 = saturated |
| **Active controller count** | should be exactly 1 across the cluster | ≠ 1 = split/failover in progress |

The single most important number is **consumer lag velocity**. Nonzero lag is fine — a batch pipeline is *supposed* to be behind. What pages you is lag that **grows without bound**, because that means consumption rate < production rate and the gap will never close on its own.

### Partition sizing math

Partition count is the decision you most regret getting wrong, because you can't reduce it and increasing it rehashes keys. Size it from three constraints and take the max:

1. **Throughput.** A single partition sustains some `T_p` MB/s (commonly ~10 MB/s write, bounded by the single leader and consumer). For target throughput `T`:  `partitions ≥ T / T_p`.
   - *Example:* 100 MB/s target ÷ 10 MB/s per partition = **≥ 10 partitions**.
2. **Consumer parallelism.** You need at least as many partitions as the peak consumer count you'll ever want in one group. Want to fan out to 20 workers? `partitions ≥ 20`.
3. **Disk / retention.**  `disk_per_broker ≈ ingest_MB/s × retention_seconds × replication_factor / num_brokers`.
   - *Example:* 100 MB/s × 7 days (604,800 s) × RF 3 = ~181 TB total; over 10 brokers that's ~18 TB per broker. If that's too much, either shorten retention or offload to **tiered storage**.

Take the max of (1) and (2) for partition count; use (3) to size disks/brokers. Add headroom — you'd rather slightly over-partition now than reshard a keyed topic later.

> **Deep dive:** There's an upper bound too. Every partition replica is memory, open file handles, and a metadata entry the controller tracks; on broker failure the controller must elect new leaders for *every* partition that broker led. A broker hosting thousands of leaders creates a leader-election thundering herd during failover. KRaft raised the ceiling to millions cluster-wide, but per-broker partition count still governs failover time — keep it to low thousands per broker.

### Hot partitions

A **hot partition** is skew: one partition gets disproportionate traffic because one key is dominant (a whale tenant, a viral item, a null-key bug). Symptoms: one broker's disk/CPU/network spikes, one consumer's lag grows while its peers idle. Fixes, cheapest first:

- **Better key** — add a dimension so load spreads (e.g. `tenant + bucket` instead of `tenant`).
- **Salting** — for a known hot key, append a random suffix to spread it across N partitions; accept that per-key ordering weakens.
- **Dedicated partitions/topic** — isolate the whale so it can't starve everyone else.

The catch: all of these change the partitioning, so historical per-key ordering breaks and you often need a migration. That's why key design is an up-front decision.

### Rebalancing and reassignment storms

Two distinct "rebalance" concepts get conflated in interviews — keep them separate:

- **Consumer-group rebalance** (client side) — redistributing *partitions to consumers*. Storms come from slow poll loops evicting consumers; the fix is cooperative-sticky + static membership (covered in the [client chapter](/courses/tech-deep-dives/kafka/producers-consumers-and-consumer-groups/)).
- **Partition reassignment** (cluster side) — physically *moving partition replicas between brokers* via `kafka-reassign-partitions`, e.g. when adding a broker or rebalancing skew. This copies partition data over the network and can **saturate disk and network**, starving live traffic. Always throttle it (`--throttle`), and tools like **LinkedIn Cruise Control** automate balanced, throttled moves.

### Rack awareness

`broker.rack` tags each broker with its rack/AZ. The replica placement algorithm then spreads a partition's replicas across racks, so an entire rack (or cloud AZ) can fail without taking all replicas of any partition offline. This is the mitigation for the correlated-failure scenario `acks=all` can't cover on its own — replication only helps if the replicas aren't all in the same failure domain.

### Tiered storage

**Tiered storage** (KIP-405) splits each partition into a local tier (recent segments on broker disk) and a remote tier (older segments in S3/GCS). It changes the operational economics:

- **Retention** becomes near-infinite without giant broker disks.
- **Rebalances get cheaper** — only local-tier data moves between brokers, so adding/replacing a broker shifts far less data.
- **Trade-off:** historical reads hit object storage (higher latency) and you now depend on that store's availability.

```mermaid
flowchart LR
  Ingest[Producers] --> L[Local tier<br/>recent segments]
  L -->|age out| R[(Remote tier<br/>S3 / GCS)]
  C[Consumers - recent] --> L
  H[Consumers - historical replay] --> R
```

## Variations & Alternatives

| Deployment | Takes off your plate | Still yours |
|---|---|---|
| **Self-managed** | nothing | brokers, JVM/GC, disks, upgrades, balancing, **plus** partitions/keys/lag |
| **AWS MSK** | broker provisioning, patching, some balancing | partition design, consumer lag, hot keys |
| **Confluent Cloud** | brokers, scaling, tiered storage, upgrades | partition design, consumer lag, hot keys |

The recurring interview point: **managed Kafka removes the broker toil but not the application-level failure modes.** Partition sizing, key skew, consumer lag, and rebalance behavior are yours no matter who runs the brokers — because they're properties of *your* data and clients, not the infrastructure.

## Where It Shows Up in Interviews

- **"Lag is growing — walk me through it."** The flagship ops question (full playbook below).
- **Capacity math:** "how many partitions for X MB/s with Y consumers and Z-day retention" — do the three-constraint arithmetic out loud.
- **"A broker died."** Leader failover, URP recovery, and how to replace it without dropping below `min.insync.replicas`.
- **"Is this the broker or the consumer?"** Distinguishing an ingest spike from a slow consumer from metrics alone.

## Trade-offs & Failure Modes

- **You can't un-partition.** Over-partitioning wastes resources and slows failover; under-partitioning caps throughput and forces a painful reshard. Bias slightly toward more, within per-broker limits.
- **Adding partitions breaks keyed topics.** `hash(key) % N` changes, so new records for a key land on a different partition than history → ordering discontinuity. Only safe on unkeyed topics or with a planned migration.
- **Reassignment I/O storms.** Unthrottled `kafka-reassign-partitions` can DoS your own cluster; always throttle.
- **Retention misconfiguration fills disks.** A too-long `retention.ms` or a runaway topic silently fills volumes; a full disk takes the broker offline and cascades leader elections. Alert on disk %.
- **Slow-consumer vs. broker-problem ambiguity.** Growing lag with healthy broker metrics (idle ratio fine, no URP) = consumer-side; growing lag with saturated brokers/URP = broker-side. Reading the wrong one wastes an outage.

> **Pitfall:** Reaching for "add more partitions" as the reflex fix for lag. On a keyed topic it rehashes keys and doesn't help already-assigned partitions; if consumers are CPU-bound the real fix is faster processing or more consumers up to the existing partition count. Diagnose before you reshape.

## Interview Follow-up Questions

**Q: Consumer lag doubles every 10 minutes — what are the first three graphs you look at?**
(1) Lag velocity per partition — is it uniform or one hot partition? (2) Producer ingest rate — did input spike, or did consumers slow? (3) Consumer-side health — processing latency, `max.poll.interval` evictions/rebalances, and downstream sink latency. That triad separates ingest spike vs. hot partition vs. slow/thrashing consumers, each with a different fix.

**Q: Why isn't increasing partition count a quick fix for a keyed topic?**
Partition assignment is `hash(key) % N`; changing N remaps keys, so a key's new records diverge from its historical partition, breaking per-key ordering. It also doesn't relieve the *existing* partitions that are already hot. You'd need a migration (new topic, re-key, dual-read) rather than a live bump.

**Q: How do you replace a failed broker without dropping below min ISR?**
Bring up a replacement with the same broker ID (or reassign its partitions to healthy brokers), let it re-replicate from leaders, and confirm URP returns to 0 before touching anything else. With RF=3 and `min.insync.replicas=2`, one dead broker still leaves 2 in ISR so writes continue — but you avoid restarting a *second* broker until the first has fully caught up, or you'd drop to 1 and reject writes.

**Q: How do you tell a slow consumer from a broker problem using metrics alone?**
Slow consumer: lag grows but broker request-handler idle ratio is healthy, no under-replicated partitions, and consumer processing latency / rebalance rate is elevated. Broker problem: lag grows alongside saturated brokers (idle ratio → 0, rising request latency, URP > 0, ISR shrinks). The broker metrics being healthy is what points you at the consumer.

**Q: What does rack awareness buy you, and why isn't `acks=all` enough alone?**
`acks=all` guarantees replicas *have* the data, but if all replicas sit in one rack/AZ, a single power or network failure takes them all down together. `broker.rack` forces replica placement across failure domains so no single rack loss takes every replica of a partition offline.

**Q: When does tiered storage help, and what does it cost?**
It helps when you need long/infinite retention without huge broker disks, and it makes rebalances cheaper because only local-tier data moves. The cost is higher latency for historical reads (object-store round-trips) and a new availability dependency on S3/GCS.

**Q: Your cluster shows a persistent nonzero under-replicated-partition count — what's happening?**
A follower can't keep up with its leader: often a slow/overloaded broker, disk saturation, network issues, or long GC pauses causing the replica to fall out of the ISR. Chase the specific broker(s) hosting the URPs and check disk I/O, network, and GC — sustained URP is a durability risk because you're running with fewer effective in-sync replicas than configured.

## Resources

- [Confluent: Monitoring Kafka](https://docs.confluent.io/platform/current/kafka/monitoring.html) — the authoritative list of JMX metrics (URP, ISR, request handler idle ratio) and what each means.
- [LinkedIn Cruise Control](https://github.com/linkedin/cruise-control) — the standard for automated, throttled cluster rebalancing; understand what it does and why hand-running reassignments is risky.
- [Burrow (LinkedIn) — consumer lag monitoring](https://github.com/linkedin/Burrow) — lag evaluation by *velocity/status* rather than a static threshold, which is the correct way to alert on lag.
- [Datadog: Monitoring Kafka performance metrics](https://www.datadoghq.com/blog/monitoring-kafka-performance-metrics/) — practical, dashboard-oriented guide mapping symptoms to metrics.
- [KIP-405: Tiered Storage](https://cwiki.apache.org/confluence/display/KAFKA/KIP-405%3A+Kafka+Tiered+Storage) — retention economics and cheaper rebalances.
- [Kafka docs: Operations](https://kafka.apache.org/documentation/#operations) — official guidance on reassignment, rack awareness, and adding/removing brokers.
