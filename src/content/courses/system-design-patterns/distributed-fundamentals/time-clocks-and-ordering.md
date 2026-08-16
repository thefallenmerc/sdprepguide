---
title: "Time, Clocks & Ordering"
description: "Why wall clocks lie (NTP drift, smearing, leap seconds), and how Lamport clocks, vector clocks, HLCs, and TrueTime impose order without trusting them."
order: 5
status: complete
chapterType: pattern
difficulty: advanced
tags: [lamport-clocks, vector-clocks, hlc, truetime, ordering, clock-skew, causality]
companies: [Google, Amazon, CockroachDB, MongoDB, Meta]
---

## What & Why

Every machine has a clock, so ordering events by timestamp feels free. It isn't, because **wall clocks lie**:

- **NTP drift and steps.** Quartz oscillators drift ~10–200 ppm (up to seconds per day). NTP corrects this, but over WAN links sync error is commonly tens of milliseconds — and when the offset is large, NTP *steps* the clock, making time jump backward. Google measured unsynchronized clocks drifting apart at up to 200 μs/s.
- **Leap seconds.** UTC occasionally inserts a 61st second. In 2012 a leap second livelocked the Linux kernel's futex code and took down Reddit, Mozilla, and Qantas' booking system; in 2017 a Cloudflare DNS outage came from code computing a *negative* duration when time went backward. Google's answer — **smearing** the extra second across 24 hours — fixes the jump but means smeared and non-smeared fleets disagree by up to 500 ms while it happens.
- **Pauses.** A JVM GC pause, VM migration, or laptop lid-close freezes a process mid-operation. When it wakes, its notion of "now" — and of "my lease is still valid" — may be arbitrarily stale.

So two timestamps from two machines differing by less than your sync error tell you **nothing** about which event came first. Systems that order writes by wall clock (last-write-wins in Cassandra with skewed clients) silently drop data; locks that expire by wall clock get held by two owners at once.

The escape is to change the question. Distributed systems rarely need to know *when* something happened — they need to know whether A happened **before** B, or whether the two are **concurrent**. Lamport's 1978 insight: define *happened-before* (→) by causality, not physics. A → B if they're in the same process in that order, or A is the send of a message B receives, or transitively through a chain. If neither A → B nor B → A, they are concurrent — and no clock can honestly order them. Logical clocks are machinery for tracking → without trusting any oscillator.

## How It Works

### Lamport clocks: a counter that respects causality

Each node keeps one integer `L`:

1. Before any local event: `L = L + 1`.
2. On send: increment, then attach `L` to the message.
3. On receive: `L = max(L_local, L_msg) + 1`.

**Worked example.** Nodes A and B, both starting at 0:

| Step | Event | A's clock | B's clock |
|------|-------|-----------|-----------|
| 1 | A: local write | 1 | 0 |
| 2 | A sends m1 (stamped 2) | 2 | 0 |
| 3 | B: local write (no knowledge of A) | 2 | 1 |
| 4 | B receives m1: max(1, 2) + 1 | 2 | 3 |
| 5 | B replies m2 (stamped 4) | 2 | 4 |
| 6 | A receives m2: max(2, 4) + 1 | 5 | 4 |

Guarantee: **if A → B then L(A) < L(B)**. The converse fails: B's step-3 write (L=1) has a smaller stamp than A's send (L=2), yet they're concurrent — neither knew about the other. Lamport clocks give you a consistent total order (break ties by node ID) but **cannot detect concurrency**. That's still enough for real work: total-order broadcast, and the fencing-token idea in [distributed locks](/courses/system-design-patterns/consensus-and-coordination/distributed-locks-and-fencing-tokens/) is a Lamport-style monotonic counter used to reject stale lock holders.

### Vector clocks: detecting concurrency

Give each of N nodes a vector `V[1..N]`. Node i increments `V[i]` on local events; messages carry the full vector; on receive, take the element-wise max, then increment your own slot.

Comparison rule: `V1 < V2` iff every element of V1 ≤ V2 and at least one is strictly less → the V1 event happened-before. If neither dominates, the events are **concurrent** — and now you can *prove* it.

```mermaid
sequenceDiagram
    participant A as Node A
    participant B as Node B
    participant C as Node C
    Note over A: a1 write [1,0,0]
    A->>B: m1 carries [1,0,0]
    Note over B: b1 receive [1,1,0]
    Note over C: c1 write [0,0,1]
    B->>C: m2 carries [1,2,0]
    Note over C: c2 receive [1,2,2]
    Note over A,C: a1 [1,0,0] < c2 [1,2,2] → a1 happened-before c2.<br/>c1 [0,0,1] vs b1 [1,1,0] → neither dominates → CONCURRENT.
```

This is exactly how Dynamo-style stores decide whether an incoming write supersedes the stored version (dominates → overwrite) or conflicts with it (concurrent → keep both as **siblings** and let the reader merge, the famous Dynamo shopping-cart example). Riak did this literally; Cassandra chose LWW instead and accepts the data-loss caveat.

**Costs:** the vector grows with the number of writers, so stores prune old entries — and pruning can make truly causal events look concurrent (false conflicts, which is the safe direction). A distinction interviewers rarely expect but that lands well: **version vectors** track one slot per *replica* to compare object versions; **vector clocks** track per-*process* to order events. Same math, different granularity.

### Hybrid logical clocks: the practical winner

Pure logical clocks have a usability problem: their values mean nothing to humans, you can't ask "state as of 5:00 PM," and they drift arbitrarily far from wall time. **Hybrid logical clocks** (Kulkarni et al., 2014) fuse both. An HLC timestamp is `(pt, l, c)` — physical time, a logical component that ratchets to the max seen, and a counter for ties. Update rules guarantee:

- If A → B, then HLC(A) < HLC(B) — full causality, like Lamport.
- HLC stays within the clock-sync error bound of physical time — so timestamps are still human-meaningful and usable for "as-of" snapshot reads.
- Fixed size (64 bits packed), unlike vector clocks.

This is why HLCs won in practice: **CockroachDB** uses them for transaction ordering (with a configured `max-offset`, default 500 ms — a node that detects its clock beyond the bound self-terminates rather than corrupt ordering), and **MongoDB** uses them for causal consistency across sessions. You get causal ordering on commodity hardware, no GPS receivers required.

### Google TrueTime: engineering the uncertainty away

Spanner's TrueTime doesn't return a timestamp; it returns an **interval** `[earliest, latest]` guaranteed to contain true time, backed by GPS and atomic clocks in every datacenter (ε typically 1–7 ms). The trick is **commit-wait**: a transaction takes its commit timestamp `s = TT.now().latest`, then *waits* until `TT.now().earliest > s` before releasing locks and acknowledging. After the wait, every node on Earth agrees that `s` is in the past — so timestamp order matches real-time order (**external consistency**), globally, without any communication between transactions.

> **Deep dive:** Commit-wait converts clock uncertainty into latency: average wait ≈ ε. That's the whole economic argument — Google spent hardware money to make ε small so every transaction pays only ~4 ms. CockroachDB, targeting commodity clouds, inverted the trade: no commit-wait, HLCs plus an uncertainty window per read, at the cost of serializable-but-not-strictly-external consistency and occasional transaction restarts when a read hits the uncertainty window. Explaining *why the two systems chose differently* is a staff-level answer.

### When does ordering actually matter?

Not always — and saying so is a signal. You need explicit ordering machinery when: multiple writers can touch the same key (conflict detection), events flow across services and consumers need causal sanity (a "comment-created" must not surface before its "post-created"), or you're building locks/leases/leader epochs. You *don't* need vector clocks when a single leader already serializes all writes ([replication](/courses/system-design-patterns/partitioning-and-replication/replication/)) or when operations commute ([CRDTs](/courses/system-design-patterns/partitioning-and-replication/conflict-resolution-and-crdts/) sidestep ordering entirely by making merge order-insensitive).

## Variations & Alternatives

| Mechanism | Detects concurrency? | Size | Tied to wall time? | Used by |
|-----------|---------------------|------|--------------------|---------|
| Wall-clock LWW | No — silently loses concurrent writes | 8 B | Yes (dangerously) | Cassandra cells, DynamoDB LWW |
| Lamport clock | No — total order only | 8 B | No | Total-order broadcast, fencing tokens |
| Vector / version vector | **Yes** | O(writers) | No | Riak, Dynamo, Voldemort |
| HLC | No (Lamport-style order + causality) | 8 B | Bounded drift | CockroachDB, MongoDB, YugabyteDB |
| TrueTime + commit-wait | N/A — real-time order | interval | Yes, with bounded ε | Google Spanner |
| Sequencer / epoch numbers | N/A — authority assigns order | 8 B | No | Kafka offsets, Raft terms, [unique-ID generators](/courses/system-design/foundational-problems/design-a-unique-id-generator/) |

The last row matters: much of industry sidesteps clocks by funneling writes through an **authority that hands out sequence numbers** — a Kafka partition's offsets, a Raft leader's log indexes, a Snowflake ID service. Epoch/term numbers in [Raft](/courses/system-design-patterns/consensus-and-coordination/raft-in-depth/) and generation numbers in fencing are logical clocks at coarse granularity: they order *leaderships*, not events, which is often all you need.

## Where It Shows Up in Interviews

- **Conflict resolution.** Any multi-leader or Dynamo-style design ([distributed KV store](/courses/system-design/foundational-problems/design-a-distributed-key-value-store/), shopping carts, [collaborative editors](/courses/system-design/messaging-and-realtime/design-a-collaborative-editor/)): the interviewer asks "two users update the same item on different replicas — who wins?" Answer with the vector-clock/sibling model or CRDTs, and name LWW's data-loss caveat.
- **Event ordering across services.** "How do you make sure the notification service doesn't process `order-shipped` before `order-created`?" — causal metadata, per-key partition ordering ([delivery semantics](/courses/system-design-patterns/messaging-and-eda/delivery-semantics-and-ordering/)), or sequencing through one log.
- **The fencing-token follow-up.** Every distributed-lock discussion ends with "the lock holder GC-pauses and its lease expires — now what?" The answer is a monotonically increasing token checked by the storage layer — a Lamport clock in disguise.
- **Chat message ordering.** "[WhatsApp](/courses/system-design/messaging-and-realtime/design-whatsapp/) across regions — how do messages stay in order?" Per-conversation sequencer (order within the conversation is what humans notice) rather than global timestamps.

> **Interview tip:** The single sentence that most reliably lands: *"I won't order cross-node events by wall-clock timestamps because clock skew makes that silently lossy; I'll use [per-partition sequencing / an HLC / version vectors] depending on whether I need total order, causal order, or conflict detection."* It shows you know the failure and can pick the minimal tool.

## Trade-offs & Failure Modes

- **LWW with wall clocks loses writes silently.** A client 30 s behind NTP can have every write it makes "lose" to stale data — no error, no conflict, just gone. This is the canonical Cassandra caveat; DataStax's own docs tell you to use client-side monotonic timestamps per partition if you must LWW.
- **Vector clocks bloat and prune badly.** With many short-lived writers (mobile clients as actors), vectors grow unbounded; Riak prunes at a threshold, which converts some causal pairs into false conflicts and can resurrect siblings. Choosing *replicas* rather than *clients* as actors bounds the vector but attributes concurrent client writes to one replica, again merging real conflicts.
- **HLC guarantees depend on the offset bound.** CockroachDB's correctness assumes clocks stay within `max-offset`. NTP misconfiguration (or a VM pause longer than the bound) violates it; the mitigation — nodes suicide on detected violation — trades availability for correctness and only catches violations it can *detect*.
- **TrueTime needs Google's hardware.** GPS antennas plus atomic-clock "Armageddon masters" per datacenter. AWS's answer (Time Sync Service with microsecond-accurate clocks and, on recent instances, a `ClockErrorBound` API) is closing this gap — worth mentioning as a 2024+ development.
- **Ordering machinery has throughput costs.** A single sequencer is a serialization point; commit-wait adds ε to every write; causal-metadata headers add bytes to every event. If operations commute, skip all of it.

> **Pitfall:** "I'll just use NTP and keep clocks in sync" is the answer interviewers are fishing for you *not* to give. NTP bounds *average* error, not worst-case; it steps clocks backward; and no sync protocol survives a paused process. Correctness arguments must hold under arbitrary skew, or explicitly state and enforce the bound (as CockroachDB does).

## Interview Follow-up Questions

**1. "Two replicas of a cart receive different updates concurrently. How do you detect and resolve it?"**
Version vectors per cart: if an incoming vector dominates the stored one, overwrite; if incomparable, the writes are concurrent — keep both as siblings and merge (union of items, per Dynamo) or surface to the client. LWW here would silently drop one user's item.

**2. "Why does Spanner deliberately wait before committing?"**
Commit-wait: the transaction waits out its TrueTime uncertainty (ε) so its timestamp is guaranteed in the past everywhere before locks release. That buys external consistency — timestamp order equals real-time order — with zero cross-transaction communication, at the price of ~ε extra write latency.

**3. "How would you order chat messages in a multi-region messenger?"**
Don't seek global order — order per conversation, the unit users perceive. Home each conversation on one region/partition whose log assigns sequence numbers; clients render by sequence, not receive-time. Cross-conversation ordering is neither achievable cheaply nor observable by users.

**4. "What can a Lamport clock never tell you, and what fixes it?"**
Whether two events are concurrent: L(A) < L(B) is implied by A → B but doesn't imply it. Vector clocks fix this — mutual non-dominance is a proof of concurrency — at O(actors) size per timestamp.

**5. "Your lock service gives 10 s leases. A client GC-pauses for 15 s and then writes. Prevent the corruption."**
The client's own clock can't save it — it was paused. The storage layer must check a fencing token: the lock service issues a monotonically increasing epoch with each grant, and storage rejects writes bearing a token lower than the highest seen. Correctness moves from timing to a logical counter.

**6. "Why did CockroachDB pick HLCs over TrueTime-style commit-wait?"**
It runs on commodity clouds without GPS/atomic hardware, so ε would be tens of milliseconds — commit-wait that long on every write is unacceptable. HLCs give causal ordering with no wait; the cost is a weaker global guarantee (no strict external consistency) and read restarts when a transaction hits the uncertainty window.

**7. "When is last-write-wins actually fine?"**
When one of: a single writer per key exists (skew can't create races), the data is idempotently re-derivable (caches, metrics), or the business genuinely accepts losing one of two same-instant updates (a user toggling their own avatar). State the acceptance explicitly — LWW as an *informed* choice is fine; as a default, it's a bug.

**8. "How do you take a consistent 'as of 5 PM' snapshot with logical clocks?"**
Pure Lamport/vector clocks can't — their values don't map to wall time. That's precisely the HLC selling point: causality-safe timestamps within bounded distance of physical time, so `AS OF SYSTEM TIME` reads (CockroachDB) pick an HLC value near the requested wall time and get a causally consistent cut.

## Resources

- [Time, Clocks, and the Ordering of Events in a Distributed System — Leslie Lamport (1978)](https://lamport.azurewebsites.net/pubs/time-clocks.pdf) — the most influential paper in distributed systems; short, readable, and the origin of happened-before and logical clocks.
- [Designing Data-Intensive Applications, Ch. 8 "The Trouble with Distributed Systems" — Kleppmann](https://dataintensive.net/) — the best practitioner treatment of clock skew, process pauses, and why timing assumptions fail; read alongside Ch. 5's version-vector discussion.
- [Logical Physical Clocks (the HLC paper) — Kulkarni, Demirbas et al. (2014)](https://cse.buffalo.edu/tech-reports/2014-04.pdf) — the algorithm CockroachDB and MongoDB actually run; §1–3 give the update rules and bounded-drift proof.
- [Spanner: Google's Globally-Distributed Database (OSDI 2012)](https://research.google/pubs/spanner-googles-globally-distributed-database-2/) — TrueTime and commit-wait from the source; §3 is the part to read.
- [Living Without Atomic Clocks — CockroachDB blog](https://www.cockroachlabs.com/blog/living-without-atomic-clocks/) — the clearest explanation of the HLC-vs-TrueTime trade-off, written by the people who had to make it.
- [How and why the leap second affected Cloudflare DNS](https://blog.cloudflare.com/how-and-why-the-leap-second-affected-cloudflare-dns/) — a real outage from time going backward; perfect incident story for interviews.
- [Why Logical Clocks are Easy — Baquero & Preguiça (ACM Queue, 2016)](https://queue.acm.org/detail.cfm?id=2917756) — crisp visual treatment of causal histories, vector clocks vs version vectors; fixes the most common confusions.
- [Detecting Causal Relationships in Distributed Computations — Schwarz & Mattern](https://www.vs.inf.ethz.ch/publ/papers/holygrail.pdf) — the deeper survey if you want the theory behind vector-clock optimality.
