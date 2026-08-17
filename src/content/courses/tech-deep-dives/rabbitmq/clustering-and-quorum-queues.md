---
title: "Clustering & Quorum Queues"
description: "RabbitMQ clusters, Raft-based quorum queues, streams, and why classic mirrored queues died — high availability for a smart broker."
order: 2
status: complete
chapterType: concept
difficulty: advanced
tags: [rabbitmq, clustering, quorum-queues, raft, high-availability, streams]
companies: [Amazon, Stripe, Cloudflare, Datadog, Bloomberg, Robinhood]
---

## What & Why

Queue availability is where RabbitMQ historically hurt people. A single queue lives on a single node, so "what happens when that node dies?" is the question that has burned every RabbitMQ operator. The answer used to be **classic mirrored queues**, whose replication semantics were subtly broken and could silently lose acknowledged messages. Since RabbitMQ 3.8 the answer is **quorum queues** — a per-queue Raft consensus log that replicates safely by construction and is now the **default and recommended** queue type. (In 4.0 classic mirroring was *removed entirely*.)

This chapter is a genuinely great interview case study, because the mirrored-queue → quorum-queue migration is a real-world story of *fixing replication semantics by adopting a proven consensus algorithm.* If you can explain why majority-ack (Raft) closed a data-loss window that "sync to mirrors" left open, you're demonstrating exactly the distributed-systems reasoning staff interviews probe.

> **Interview tip:** If you learned RabbitMQ before ~2020, unlearn mirrored queues as a *recommendation*. Mention them only as the deprecated predecessor you'd migrate off. Leading with "I'd use quorum queues" signals current knowledge.

## How It Works

### Cluster basics: metadata vs message locality

A RabbitMQ **cluster** is a set of nodes that share **metadata** — exchange definitions, bindings, users, vhosts, policies — so a client can connect to any node and see the same topology. Historically metadata replicated via Mnesia (Erlang's built-in DB); RabbitMQ 4.x replaces it with **Khepri**, a Raft-based metadata store, so even the schema is now consensus-backed.

The crucial subtlety: **metadata is cluster-wide, but a queue's messages are not.** A classic queue's contents live entirely on one **home node**. Publish to any node and the broker internally forwards the message to wherever the queue lives; consume from any node and it's routed back. So a cluster gives you *one logical broker* and connection load-balancing — but a classic queue is still a single point of failure for its own data. Replication is what quorum queues and streams add on top.

```mermaid
flowchart TB
  subgraph cluster["RabbitMQ cluster (shared metadata via Khepri/Raft)"]
    N1["Node 1<br/>queue-A leader"]
    N2["Node 2<br/>queue-A follower"]
    N3["Node 3<br/>queue-A follower"]
  end
  N1 <-->|Raft replication| N2
  N1 <-->|Raft replication| N3
  N2 <--> N3
  P[Producer] -->|connects to any node| N2
  N2 -.->|forwarded to leader| N1
```

### Quorum queues: Raft per queue

A quorum queue runs an independent **Raft consensus group** per queue. One replica is the **leader**; the rest are **followers**. Every publish and every ack is a Raft log entry:

1. Producer publishes; the message goes to the leader.
2. The leader appends it to its Raft log and replicates to followers.
3. Once a **majority** of replicas have persisted the entry, it's *committed*.
4. Only then does the broker send the **publisher confirm** back.

Because a confirmed message is on a majority of disks, losing a *minority* of nodes loses nothing — the next leader is guaranteed to have every committed message. That's the property mirrored queues lacked.

Poison-message handling is built in: quorum queues track a **delivery-count** header per message, so you can dead-letter after N redeliveries (`x-delivery-limit`) without a hand-rolled counter — the classic-queue pain of poison messages cycling forever is gone.

**Sizing:** run **3 or 5 replicas, never 2 or 4.** Majority of 3 is 2 (tolerates 1 failure); majority of 5 is 3 (tolerates 2). An even count buys you nothing — 4 replicas still only tolerate 1 failure but cost more — and 2 replicas need *both* alive to form a majority, which is *worse* availability than 1.

| Replicas | Majority | Failures tolerated |
|---|---|---|
| 1 | 1 | 0 (no HA) |
| 3 | 2 | 1 |
| 5 | 3 | 2 |

### Why classic mirroring failed

Classic mirrored queues replicated a queue to mirror nodes, but the replication was **not** a consensus log. Three concrete failure modes:

- **Unsynchronised mirrors.** A newly added or restarted mirror started *empty* and had to bulk-sync from the master. Until sync finished it held no data, and during sync the queue was blocked. Operators often set `ha-sync-mode: manual`, leaving mirrors chronically out of date.
- **Promotion data loss.** If the master died, an *unsynchronised* mirror could be promoted to master — silently discarding all messages the old master had that the mirror hadn't received yet, **including acknowledged ones.** This is the data-loss window quorum queues close.
- **Throughput collapse during resync.** Syncing a long queue moved the entire backlog between nodes while blocking the queue, so recovery could take the queue offline for minutes.

Quorum queues fix all three: replicas are kept in lock-step by Raft (no "unsynchronised" state that loses committed data), a new leader always has every committed entry (safe promotion), and there's no stop-the-world bulk resync.

### Network partition handling

When a cluster splits (a partition, or "split-brain"), nodes on each side can't reach a majority. RabbitMQ's `cluster_partition_handling` setting decides the posture:

- **`pause_minority`** (the sane default): nodes that find themselves in the *minority* side pause themselves — refuse clients — until they can rejoin the majority. This preserves consistency (CP): only the majority side keeps serving. Requires **3+ nodes** to be meaningful.
- **`autoheal`**: let both sides run, then on reconnect pick a winner and restart the losers — favours availability, risks losing the losers' messages.
- **`ignore`**: do nothing; you get true split-brain. Almost never correct.

Quorum queues have their *own* Raft-level partition safety independent of this setting — a partitioned minority simply can't elect a leader or commit, so it can't accept writes it might lose. `pause_minority` is still the right cluster-wide default to stop classic queues and management operations from diverging.

> **Deep dive:** This makes a quorum queue a **CP** system in CAP terms: on a majority-losing partition it chooses **consistency over availability** — the queue *halts* rather than risk a fork. Kafka's ISR (in-sync replica) model makes a similar bet with `min.insync.replicas`. The design consequence: you must budget for the queue being *unavailable* (not just slow) when a majority is lost. Say this out loud in an HA discussion.

### Streams: the replicated log inside RabbitMQ

**Streams** (RabbitMQ 3.9+) are a separate primitive: an append-only, replicated (also Raft-based) log with **offset tracking and replay** — Kafka-like semantics inside RabbitMQ. Where a quorum queue *deletes* a message on ack and wants to stay short, a stream *retains* messages (by size/time) and lets many consumers read the same data at different offsets, repeatedly. Use a quorum queue for work/task distribution; use a stream when you need retention, replay, or high fan-out throughput. This is the [queues-vs-streams](/courses/system-design-patterns/messaging-and-eda/queues-vs-streams/) distinction, realised as two queue types in one broker.

## Variations & Alternatives

- **Federation & Shovel** connect *separate* brokers across a WAN (different clusters, different data centres) by forwarding messages, rather than clustering them. Clustering assumes a low-latency LAN — never stretch a cluster across regions; use federation/shovel for geo. See [multi-region patterns](/courses/system-design-patterns/messaging-and-eda/publish-subscribe/) for the fan-out framing.
- **Managed RabbitMQ** — CloudAMQP, Amazon MQ. They run the cluster, patching, and node replacement; you still own the *design* decisions: queue type, replica count, partition posture, and consumer idempotency. Managed doesn't make a 2-replica quorum queue correct.

## Where It Shows Up in Interviews

- **"How do you make the queue survive a broker failure?"** — quorum queues, 3 replicas, majority-ack; and crucially, what a *majority loss* means (the queue halts). Naming the halt is what separates a strong answer from "just add replicas."
- **"Compare Raft-per-queue with Kafka's ISR replication."** Both replicate a log and confirm on a quorum; Kafka has one big partitioned log per topic with configurable `min.insync.replicas`, RabbitMQ has an independent Raft group per queue. Kafka scales one topic across many partitions/brokers; RabbitMQ's per-queue Raft is simpler but every queue carries its own consensus overhead.

## Trade-offs & Failure Modes

| Decision | Cost | Why |
|---|---|---|
| Quorum vs classic queue | ~2–3× the memory & lower peak throughput | Every message is a replicated, fsync'd Raft entry |
| 3 vs 5 replicas | 5 tolerates 2 failures but adds write latency & memory | More followers = larger majority to wait for |
| Long queues on quorum | Memory pressure, slow recovery | Quorum queues want to stay *short*; use a **stream** for retention |
| `pause_minority` | Minority side goes unavailable | The price of consistency during a partition |
| Losing the majority | Queue **halts** (no reads or writes) | CP behaviour — availability math the design must absorb |

> **Pitfall:** Treating a quorum queue as a durable log you can let grow to millions of messages. Raft holds state in memory for in-flight entries and recovery replays the log; a huge quorum queue causes memory alarms and slow leader elections. The rule is "quorum queues stay short-lived and short." If you need to *retain* data, that's a stream, not a deep queue.

## Interview Follow-up Questions

**Q: A 3-node cluster loses one node — what still works? Loses two?**
Lose one: the quorum queue's remaining two replicas form a majority (2 of 3), elect a leader if needed, and keep serving with zero data loss. Lose two: no majority is possible, so the quorum queue **halts** — it accepts neither publishes nor consumes until a node returns. Metadata (via Khepri) behaves the same way. That's the CP trade: consistency preserved, availability sacrificed on majority loss.

**Q: Why did majority-ack fix the exact loss window mirrored queues had?**
Mirrored queues confirmed a message once the *master* had it, then replicated asynchronously; a mirror could be promoted without having received recent (even acked) messages, losing them. Quorum queues confirm only *after a majority has persisted* the entry, and Raft guarantees any new leader is elected from replicas containing all committed entries. So a confirmed message is provably on the next leader — the promotion-loss window is closed by construction.

**Q: When would you pick a RabbitMQ stream over a quorum queue?**
When you need **retention and replay** (a late-joining consumer must read history), **many independent consumers** reading the same data, or **very high throughput** with large fan-out — anything log-shaped. A quorum queue deletes on ack and distributes work among competing consumers; it can't replay. If the question is "task distribution with retries," it's a quorum queue; if it's "event log multiple teams replay," it's a stream (or Kafka).

**Q: Why 3 or 5 replicas and never 2 or 4?**
Fault tolerance is `floor((N-1)/2)`. N=3 and N=4 both tolerate 1 failure, so 4 just costs more for the same safety; N=5 tolerates 2. N=2 needs *both* nodes for a majority, so a single failure halts the queue — strictly worse availability than a single node while costing double. Odd counts maximise tolerance per node.

**Q: What is `pause_minority` and why is it the default for 3+ nodes?**
On a network partition, nodes that can't see a majority pause themselves (stop serving clients) rather than continue independently and diverge. This prevents split-brain where two sides both accept writes and later conflict. It needs 3+ nodes so exactly one side can hold a majority; with 2 nodes a partition pauses *both*, which is why 2-node clusters are an anti-pattern.

**Q: How does Khepri change the picture versus Mnesia?**
Mnesia (the old metadata store) had weak partition recovery — split-brain on metadata could require manually picking a winning node and losing the other's changes. Khepri puts metadata in a Raft log too, so schema/topology changes get the same majority-commit consistency as quorum-queue messages, and partition recovery is principled rather than manual. It's the "consensus everywhere" direction of RabbitMQ 4.x.

**Q: Your quorum queue is throwing memory alarms under load. Diagnose it.**
Most likely the queue is growing because consumers can't keep up, and Raft keeps in-flight/unconsumed state resident. Fixes: add/scale consumers, bound the queue length with a DLX overflow, verify prefetch isn't starving distribution, and confirm you're not using the queue for *retention* (that's a stream's job). If it's genuinely a high-throughput retained log, migrate to a stream.

## Resources

- [Quorum Queues](https://www.rabbitmq.com/docs/quorum-queues) — the authoritative reference: Raft mechanics, `x-delivery-limit`, replica sizing, and when *not* to use them.
- [Jack Vanlightly — "Quorum Queues: Making RabbitMQ More Reliable"](https://jack-vanlightly.com/blog/2018/9/25/how-quorum-queues-work) and his broader RabbitMQ reliability series — the deepest public writing on why the replication semantics changed.
- [Khepri: RabbitMQ's new metadata store](https://www.rabbitmq.com/blog/2024/07/23/rabbitmq-4.0-release-candidate) — the 4.0 release notes covering Khepri and the removal of classic mirroring.
- [Streams overview](https://www.rabbitmq.com/docs/streams) — when to reach for the log-shaped primitive instead of a queue.
- [Clustering & Network Partitions](https://www.rabbitmq.com/docs/partitions) — `pause_minority` vs `autoheal` vs `ignore`, with the reasoning behind each.
- [Migrate to Quorum Queues](https://www.rabbitmq.com/docs/migrate-mcq-to-qq) — the official mirrored-to-quorum migration guide; useful for "how would you roll this out?" follow-ups.
- [CloudAMQP — RabbitMQ High Availability](https://www.cloudamqp.com/blog/reasons-you-should-switch-to-quorum-queues.html) — a practitioner's take on the switch and its operational cost.
