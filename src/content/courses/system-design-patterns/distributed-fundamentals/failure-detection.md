---
title: "Failure Detection"
description: "You can't distinguish slow from dead: heartbeats, phi-accrual detectors, leases, and quorum-confirmed failure — and how to tune detection speed against false positives."
order: 6
status: complete
chapterType: pattern
difficulty: intermediate
tags: [heartbeats, phi-accrual, timeouts, leases, membership, swim]
companies: [Amazon, Netflix, DataStax, Uber, HashiCorp]
---

## What & Why

Before a system can fail over, rebalance, elect a new leader, or stop routing traffic to a dead server, it has to answer a question that is formally unanswerable: **is that node dead, or just slow?** In an asynchronous network there is no bound on message delay, so silence is ambiguous — the peer may have crashed, or its GC paused for 20 seconds, or the packet is sitting in a full queue, or a switch is dropping one direction of traffic. Chandra and Toueg formalized this: perfect failure detection is impossible; every real detector is a guess with two error modes.

Both error modes are expensive:

- **False positive** (declaring a live node dead): needless failover, replica rebuilds, lease churn, split-brain risk if the "dead" leader is still serving writes. In a large cluster, correlated false positives during a network blip can trigger a mass-eviction cascade — the rebalancing traffic then causes *more* timeouts, which causes more evictions.
- **False negative** (missing a real death): traffic keeps routing to a corpse; requests burn their full timeout before failing; a dead primary means a write outage until someone notices.

Failure detection is the substrate under half the patterns in this course: [leader election](/courses/system-design-patterns/consensus-and-coordination/leader-election/) needs to know the leader died; [load balancer health checks](/courses/system-design-patterns/load-balancing-and-traffic/load-balancing-algorithms-and-health-checks/) are failure detectors with routing consequences; membership protocols ([gossip](/courses/system-design-patterns/distributed-fundamentals/gossip-protocols/)) exist largely to disseminate detection verdicts. In interviews, "how does the system know a server died?" is the follow-up hiding inside nearly every design with replication.

## How It Works

### Timeouts: the only primitive you get

Every detector reduces to: *I expected evidence of life by time T and didn't get it.* The design space is what evidence, who collects it, and how T is chosen.

**Heartbeat vs ping.** In a **heartbeat (push)** scheme, the monitored node periodically announces "I'm alive"; the monitor alarms when heartbeats stop. In a **ping (pull)** scheme, the monitor actively probes and expects an ack. Push is cheaper (no request leg) but a dead *monitor* learns nothing; pull gives the monitor control of timing and also exercises the request path. Load balancers pull (they need to know the serving path works); cluster peers usually push heartbeats piggybacked on other traffic.

**Choosing the timeout.** With heartbeat interval `i`, network one-way delay `d`, and jitter, the naive rule `timeout = i + 2d + slack` fails in practice because `d` isn't a constant — it's a distribution with a long tail that shifts under load. Set the timeout for calm-weather p99 and the first busy period evicts half your fleet; set it for storm-weather p999 and real failures take 30 s to detect. This tension is why fixed thresholds lose to adaptive ones.

### Phi-accrual: suspicion as a continuous value

The **phi-accrual failure detector** (Hayashibara et al., 2004 — used by Cassandra and Akka) makes two moves:

1. **Learn the distribution.** Keep a sliding window (Cassandra: last ~1000 samples) of heartbeat *inter-arrival times* and fit a distribution to it.
2. **Output suspicion, not a verdict.** Compute `φ(t_now) = -log10( P(heartbeat arrives after t_now | history) )`. If the time since the last heartbeat is ordinary for this link, φ is low; as silence stretches into the improbable tail, φ climbs continuously.

φ has a direct operational reading: **φ = k means roughly a 1-in-10ᵏ chance you're wrong** if you declare failure now, assuming the modeled distribution. φ = 1 → ~10% wrong, φ = 3 → ~0.1%. Applications pick their own threshold on the *same* signal: a load balancer might drain a node at φ = 3, while an expensive replica rebuild waits for φ = 8. Cassandra's default `phi_convict_threshold` is 8, and the standard advice on flaky networks (or cloud VMs with noisy neighbors) is to raise it to 10–12 rather than hunting for a magic fixed timeout.

Why this beats fixed thresholds: the detector **auto-calibrates per link**. A cross-region peer with 80 ms jittery RTTs and a same-rack peer with 0.3 ms RTTs get different effective timeouts from the same code, and when the network degrades globally, inter-arrival windows stretch and the detector relaxes with it instead of mass-convicting.

> **Deep dive:** The original paper models inter-arrivals as normal; Cassandra's implementation ended up effectively exponential, and Akka lets you configure min-std-deviation to stop a *too-regular* history from making the detector hair-triggered. The modeling detail matters less than the architecture: separate *estimation* (accrue suspicion) from *decision* (application-chosen threshold). That separation is the interview-quotable idea.

### Leases: liveness with a safety contract

Heartbeats tell an observer about liveness; **leases** turn liveness into an enforceable contract. A node acquires a time-bounded grant ("you hold this lock / own this shard / are a live member for 10 s") and must renew before expiry. Miss the renewal and the grant lapses — the *system* now treats you as dead by construction, whatever your actual state.

This is how ZooKeeper sessions (ephemeral nodes vanish when the session lapses), etcd leases, and Kubernetes node leases (kubelet renews every 10 s; controller marks the node NotReady after 40 s) work. The crucial subtlety: a lease holder that GC-pauses past expiry may *wake up still believing it holds the lease*. Safety therefore can't rest on the holder's clock — downstream systems must reject stale holders via **fencing tokens** ([distributed locks & fencing](/courses/system-design-patterns/consensus-and-coordination/distributed-locks-and-fencing-tokens/)).

### Quorum-confirmed failure: don't trust one observer

One monitor's timeout is one vantage point — maybe the *monitor's* uplink is bad. Mature systems require corroboration before acting:

- **Indirect probing (SWIM).** When node A's direct ping to B times out, A doesn't convict. It asks k random peers to ping B on its behalf (`ping-req`). Only if B is unreachable from *multiple* network paths does A mark it **suspected** — this filters out A-specific path failures for free.
- **Suspicion before conviction.** SWIM (and Serf's Lifeguard refinements) broadcasts "suspect B" and gives B a grace window; if B sees the accusation gossiped back, it refutes with an incremented incarnation number and cancels the verdict. Refutation catches the "alive but momentarily slow" cases that timeouts alone convict.
- **Quorum decisions.** In Raft, one follower's timeout only matters if it wins an election — i.e., a *majority* agrees the leader is unreachable. Sentinel-style systems (Redis) distinguish one observer's *subjective down* from quorum-agreed *objective down* before failover. The general rule: **detection can be local, but consequences (failover, eviction) should require quorum**, or a partitioned minority will shoot healthy nodes.

```mermaid
sequenceDiagram
    participant A as Node A (prober)
    participant K as Peers (k=2)
    participant B as Node B (suspect)
    A->>B: ping
    Note over A,B: timeout — no ack
    A->>K: ping-req(B)
    K->>B: indirect ping
    alt B reachable via a peer
        B-->>K: ack
        K-->>A: ack — B is alive (A's path was the problem)
    else no path reaches B
        A->>A: mark B SUSPECTED, gossip suspicion
        Note over B: grace window — B can refute<br/>with a higher incarnation number
        Note over A: no refutation → confirm DEAD, disseminate
    end
```

### Integration with membership: SWIM in one paragraph

A failure detector's verdict is only useful if the cluster *shares* it. SWIM's contribution was splitting the problem: (1) a **detection** component — each round, every node pings one random peer, escalating to k indirect probes on timeout, which gives constant per-node load regardless of cluster size and O(N) total detection work spread evenly; and (2) a **dissemination** component — membership updates (alive/suspect/dead) piggyback on the ping traffic itself, spreading epidemically in O(log N) rounds. Suspicion + incarnation-number refutation was the third piece. This design runs in production as HashiCorp's Serf/Consul (with Lifeguard extensions that slow a node's *own* probe timing when it's overloaded, cutting false positives ~50×) — full mechanics in the [gossip protocols chapter](/courses/system-design-patterns/distributed-fundamentals/gossip-protocols/).

### Deep health vs liveness

Transport-level liveness ("TCP connects, process answers") and application health ("can actually serve a real request — dependencies up, disk not full, not deadlocked") are different questions. LBs need both, carefully: shallow checks miss the process that accepts connections but can't serve; naive deep checks that include *shared dependencies* fail everywhere at once when the dependency blips, and the LB delists the entire fleet. AWS's rule: deep checks should measure *this host's* ability to serve, and when *all* hosts fail checks simultaneously, **fail open** and route anyway — total-failure of checks is more likely a check bug than a fleet death.

## Variations & Alternatives

| Scheme | Who decides | Adaptivity | Typical detection time | Used by |
|--------|------------|------------|------------------------|---------|
| Fixed-timeout heartbeat | Single monitor | None | timeout + interval | Simple LB checks, cron watchdogs |
| Phi-accrual | Single monitor, per-link model | Learns inter-arrival distribution | Continuous φ; app-chosen | Cassandra, Akka |
| SWIM (+ Lifeguard) | Peer + k indirect probes + refutation | Multi-path corroboration | ~1–3 protocol periods | Consul/Serf, memberlist |
| Lease-based | Central store's clock | None (but authoritative) | lease TTL | ZooKeeper, etcd, Kubernetes nodes |
| Quorum vote | Majority | Composes with any local detector | local detection + election | Raft, Redis Sentinel |
| External/centralized checker | Dedicated health service | Varies | check interval × threshold | K8s liveness/readiness probes, Route 53 health checks |

Trade-off axes: **centralized checkers** are simple and give one consistent view, but scale as O(N) on the checker and are a SPOF/partition victim; **decentralized (gossip/SWIM)** spreads load and survives partitions, but yields eventually-consistent membership views — two nodes can briefly disagree about who's alive. **Leases** uniquely convert detection into a safety property (expiry is enforced), which is why coordination systems build on them rather than on raw heartbeats.

## Where It Shows Up in Interviews

- **The universal follow-up.** Any design with replicas or an LB: "how do you know a server died?" A layered answer wins: LB health checks for routing (seconds), peer heartbeats/gossip for membership, lease expiry for authoritative roles — different consumers, different speed/accuracy points.
- **Health checks without flapping.** "Design LB health checks" probes whether you know about thresholds (fail after 3 consecutive misses, restore after 2 successes — hysteresis), shallow vs deep checks, and fail-open on fleet-wide check failure.
- **Failover timelines.** "Your DB primary dies — how long is the write outage?" Decompose it: detection (often the *dominant* term — e.g., 10 s of missed heartbeats) + election/promotion (~1–2 s) + client rediscovery (DNS TTL or topology push). Interviewers love candidates who point out that tuning detection, not election, is where the budget goes.
- **The GC-pause trap.** "The leader pauses 30 s and comes back — walk me through it." Tests whether you know detection is a guess: cluster elected a new leader; old leader must discover its deposition (epoch check) and its writes must be fenced.

> **Interview tip:** Always state detection time as a *chosen trade-off*, with numbers: "heartbeat every 1 s, suspect after ~5 s missed, confirm via quorum — so ~5–8 s to failover; I'd rather eat 8 s of unavailability than risk split-brain from a hair-trigger detector." Naming both error modes and picking a side is the senior move.

## Trade-offs & Failure Modes

- **Speed vs accuracy is the fundamental dial.** Formally: completeness (dead nodes eventually detected) is cheap; *accuracy* (live nodes not accused) is what you pay for with time. Every threshold choice picks a point on the ROC curve; there is no setting that is both fast and never wrong on an asynchronous network.
- **Flapping.** A node hovering near the threshold (long GC cycles, saturated NIC) oscillates dead/alive; each transition triggers work (rebalance, connection resets), which adds load, which causes more flapping. Defenses: hysteresis (different up/down thresholds), suspicion grace periods, and dampening (exponentially increasing quarantine for repeat flappers — BGP's route-flap dampening is the classic).
- **Correlated false positives → eviction cascades.** A ToR switch brownout makes 40 nodes miss heartbeats at once; the cluster tries to re-replicate 40 nodes' data simultaneously; the replication traffic saturates the recovering network. Defenses: rate-limit evictions per unit time (Cassandra won't mark down more than a bounded set; Kubernetes' node eviction rate limits, which go further and *stop* evicting when >55% of a zone looks unhealthy — at that point, distrust the detector, not the fleet).
- **Asymmetric and gray failures.** A node that can send but not receive (or vice versa) passes push-heartbeat checks while failing all real work; a node at 99% packet loss is "alive" to a lenient detector and useless to clients. Defenses: probe the *serving* path (pull checks that exercise a real request), bidirectional confirmation, and client-side outlier detection (Envoy ejects endpoints whose *observed error rate* spikes — the client's experience is itself a failure detector).
- **The detector's own resources.** Health checking N nodes from M monitors is N×M traffic; deep checks that run real queries add load precisely when the system is stressed. SWIM's constant-per-node probe budget is the scalable answer.

> **Pitfall:** Acting on detection without fencing. Detection says "probably dead"; if you promote a new primary on "probably," the old one may still be serving stale writes. Any failover consequence must be paired with an epoch/fencing mechanism so a wrongly-convicted node is *made* harmless, not assumed harmless.

## Interview Follow-up Questions

**1. "Pick heartbeat and timeout values for a 50-node cluster spanning 3 AZs."**
Heartbeat ~1 s (negligible bandwidth). Cross-AZ RTT ~1–2 ms but with multi-second tail under load, so fixed timeout ≥5 s or, better, phi-accrual so each link self-calibrates. Convict only after indirect confirmation from peers in another AZ, and rate-limit evictions so an AZ-level blip can't trigger a mass rebalance.

**2. "Why does phi-accrual beat a fixed timeout?"**
It learns each link's actual inter-arrival distribution, so the effective threshold adapts per peer and per network condition; and it outputs continuous suspicion, letting cheap actions (stop routing) trigger at low φ while expensive ones (rebuild replicas) wait for high φ. A fixed timeout is one point forced on every link and every consumer.

**3. "The leader GC-pauses for 30 s. Walk through what happens and what must be true for safety."**
Followers time out, elect a new leader with a higher term. The old leader wakes convinced it leads; safety requires every request path to check terms — replicas reject old-term appends, and external writes carry fencing tokens the storage layer validates. Liveness came from the detector; safety must come from epochs, never from the paused node's clock.

**4. "How do you build LB health checks that don't flap or blackhole the fleet?"**
Consecutive-failure threshold (e.g., 3 misses to delist, 2 passes to relist) for hysteresis; check the real serving path, but scope deep checks to host-local health so a shared-dependency blip doesn't fail every host; and fail open if all targets fail checks simultaneously — that pattern means the check is broken, not the fleet.

**5. "One node reports another dead. Should the cluster act?"**
No — one observer can't distinguish 'B is dead' from 'my path to B is dead.' Require corroboration: SWIM-style indirect probes through k peers, a suspicion window in which B can refute, and quorum agreement before any consequence like eviction or failover.

**6. "Where does detection time fit in an RTO budget, and how do you shrink it?"**
It's usually the dominant term: e.g., 10 s detection + 2 s election + 3 s client rediscovery ≈ 15 s RTO, two-thirds of it detection. Shrink it with faster heartbeats plus quorum confirmation (spend network, keep accuracy), not just a lower threshold (which spends accuracy) — and quote the false-positive cost of going faster.

**7. "What's a gray failure and why do heartbeat detectors miss it?"**
A node degraded but not dead — 30% packet loss, one bad disk, responding to pings but timing out on real queries. Heartbeats measure the heartbeat path, not the service. Catch it differentially: client-observed error rates (outlier ejection), per-request SLO monitoring, and deep checks that exercise real work.

## Resources

- [The φ Accrual Failure Detector — Hayashibara et al. (2004)](https://www.researchgate.net/publication/29682135_The_ph_accrual_failure_detector) — the paper behind Cassandra's and Akka's detectors; §3's estimation/decision separation is the key idea.
- [SWIM: Scalable Weakly-consistent Infection-style Process Group Membership Protocol — Das, Gupta, Motivala (2002)](https://www.cs.cornell.edu/projects/Quicksilver/public_pdfs/SWIM.pdf) — indirect probing, suspicion, and constant-load detection; short and very readable.
- [Lifeguard: Local Health Awareness for More Accurate Failure Detection — HashiCorp Research](https://arxiv.org/abs/1707.00788) — how Consul/Serf cut SWIM's false positives ~50× by making nodes distrust *themselves* when overloaded.
- [AWS Builders' Library: Implementing health checks](https://aws.amazon.com/builders-library/implementing-health-checks/) — the definitive practitioner guide to shallow vs deep checks and fail-open behavior; source of several war stories in this chapter.
- [Unreliable Failure Detectors for Reliable Distributed Systems — Chandra & Toueg (1996)](https://www.cs.utexas.edu/~lorenzo/corsi/cs380d/papers/p225-chandra.pdf) — the theory of completeness vs accuracy and the ◇W hierarchy; read the intro for intuition, skip the proofs.
- [Cassandra documentation: Failure detection and gossip](https://cassandra.apache.org/doc/latest/cassandra/architecture/dynamo.html) — phi-accrual and `phi_convict_threshold` in a production system you can name in interviews.
- [Gray Failure: The Achilles' Heel of Cloud-Scale Systems — Huang et al. (Microsoft, HotOS 2017)](https://www.microsoft.com/en-us/research/wp-content/uploads/2017/06/paper-1.pdf) — why "alive to the detector, dead to clients" is the hardest failure class; short position paper.
- [Kleppmann — Designing Data-Intensive Applications, Ch. 8](https://dataintensive.net/) — process pauses, unbounded delays, and why timeouts are the only option; pairs with the [time & clocks chapter](/courses/system-design-patterns/distributed-fundamentals/time-clocks-and-ordering/).
