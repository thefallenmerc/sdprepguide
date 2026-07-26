---
title: "Design a Stock Exchange"
description: "Matching engine internals: price-time priority order books, the LMAX single-threaded sequencer pattern, event-sourced failover, and market data fan-out."
order: 6
status: complete
chapterType: problem
difficulty: advanced
tags: [matching-engine, low-latency, order-book, determinism, event-sourcing]
companies: [Nasdaq, Goldman Sachs, Jane Street, Coinbase, Zerodha, Robinhood]
---

## Problem Statement

Design the core of an electronic exchange: accept buy and sell orders from thousands of participants, match them against each other by price-time priority, and publish executions and market data — with wire-to-wire latency measured in microseconds.

This problem is a deliberate inversion of most system design interviews. There is no horizontal scaling story for the hot path: matching for a symbol is fundamentally a serialization point, because fairness requires a single total order of events. The interview tests whether you recognize that, and whether you can design for **determinism, single-digit-microsecond latency, and zero data loss** instead of reaching for "add more machines and a load balancer."

## Functional Requirements

1. **Order entry:** place, cancel, and modify orders. Support at minimum:
   - **Limit** — rest in the book at a price or better.
   - **Market** — execute immediately against the best available prices.
   - **IOC (immediate-or-cancel)** — match what you can now, cancel the remainder (never rests).
2. **Matching:** cross orders per symbol by **price-time priority** — best price first; among equal prices, earliest arrival first.
3. **Execution reports:** every participant gets an acknowledgment, fill, partial fill, cancel, or reject for each order, in order.
4. **Market data:** publish a real-time feed of trades and order book changes — **L1** (best bid/offer + last trade) and **L2** (book depth by price level) — to all subscribers.
5. **Pre-trade risk checks:** reject orders that breach per-participant limits (fat-finger price bands, max order size, credit/margin limits) *before* they reach the book.

Out of scope: clearing and settlement mechanics (we design the boundary to them), options/derivatives, auctions (open/close crosses) — mention them, don't design them.

## Non-Functional Requirements

- **Latency:** < 100µs wire-to-wire (order in → ack out) at p99; matching itself in ~1µs. Jitter matters as much as the median — a 5ms GC pause is an outage.
- **Determinism:** given the same input sequence, the engine must produce byte-identical outputs. This is what makes replication and recovery provable rather than hopeful.
- **Durability / zero loss:** an accepted order is never lost, even if the matching host dies the next microsecond.
- **Fairness:** strict processing in arrival order; no participant can observe or influence another's order before the book does.
- **Throughput:** millions of order messages/sec at the open and close bursts.
- **Availability:** failover in < 1s with no lost, duplicated, or reordered executions.

## Capacity Estimation

Work from a Nasdaq-scale day and show the arithmetic:

**Order flow.**
- ~1B order messages/day (new/cancel/modify). Trading day ≈ 6.5h ≈ 23,400s.
- Average rate: 10^9 / 23,400 ≈ **43K msgs/sec average**.
- Open/close bursts run 20–30× average: budget **~1M msgs/sec peak**. This is why you benchmark the burst, not the mean.

**Order book memory.**
- Order entry: ~64B packed struct (order id, participant, price, qty, timestamps, list pointers) → call it 100B with bookkeeping.
- ~10M open (resting) orders across ~10K symbols → 10M × 100B = **~1GB**. The entire market's books fit in RAM on one box — which is exactly why in-memory + event log beats a database.

**Input journal.**
- 10^9 msgs/day × ~50B binary encoding = **~50GB/day** of append-only log. Trivial for sequential writes; NVMe does GB/s.

**Market data fan-out.**
- Peak ~1M book-update events/sec × ~40B ITCH-style binary = **40MB/s ≈ 320Mbps per feed copy**.
- 1,000 direct subscribers via unicast TCP = 320Gbps — infeasible. Via **UDP multicast**, it's one copy on the wire regardless of subscriber count. This single calculation justifies the multicast + snapshot-recovery design.

**Latency budget (100µs wire-to-wire), itemized:**

| Stage | Budget |
| --- | --- |
| NIC → gateway parse (kernel bypass, e.g. Onload/DPDK) | 5µs |
| Pre-trade risk checks (in-memory limit tables) | 5µs |
| Gateway → sequencer network hop (one switch) | 10µs |
| Sequencing + journal replication ack (in-memory replicas) | 25µs |
| Matching (book update, pure CPU) | 1–2µs |
| Execution report + market data publish path | 20µs |
| Headroom for jitter | ~35µs |

The takeaway to say out loud: matching is ~2% of the budget. The network hops and the durability ack dominate — so the architecture minimizes hops and makes durability a replicated in-memory ack, not a disk fsync.

## API Design

**Order entry is a binary protocol over persistent sessions**, modeled on Nasdaq's OUCH (or FIX for slower participants). REST is disqualified: text parsing, per-request connection state, and HTTP semantics cost tens of microseconds each, and you need session-level sequence numbers for exactly-once semantics.

```text
EnterOrder   { seq, clOrdId, symbol, side, type: LIMIT|MARKET|IOC,
               price (int, ticks), qty (int, lots), tif }
CancelOrder  { seq, clOrdId }
ReplaceOrder { seq, origClOrdId, newClOrdId, price, qty }   // loses time priority
-- responses --
Accepted | Rejected { reason } | Executed { execId, price, qty, leavesQty }
             | Canceled | Replaced
```

Notes worth stating: prices are integers in ticks (never floats — floats break determinism and equality), and every session message carries a sequence number so a reconnecting client can request retransmission of missed execution reports.

**Market data** is a separate, ITCH-style feed: incremental events (`AddOrder`, `Execute`, `Cancel`, `Trade`) over UDP multicast, each stamped with a global sequence number, plus a **snapshot service** over TCP. Recovery protocol: detect a gap in sequence numbers → request a book snapshot at sequence N → buffer live events → apply buffered events > N. Never "resend everything to everyone" — one slow consumer must not affect the feed.

## Data Model

The central structure is the **limit order book**, one per symbol, entirely in memory:

- Two sides (bids, asks), each a **sorted collection of price levels** — an intrusive red-black tree or, better, a contiguous array indexed by tick offset from a reference price (O(1) lookup, cache-friendly, exploits the fact that active prices cluster near the touch).
- Each price level holds a **FIFO doubly-linked list of orders** — FIFO *is* time priority.
- A **hash index `orderId → node pointer`** makes cancels O(1); cancels are 30–50% of flow, so this index is not optional.

```mermaid
flowchart TB
  subgraph Book["Limit order book — one symbol"]
    subgraph Asks["Asks (sorted ascending)"]
      A1["100.02 → [o7: 500] → [o9: 200]"]
      A2["100.03 → [o4: 1000]"]
    end
    subgraph Bids["Bids (sorted descending)"]
      B1["100.01 → [o3: 300] → [o8: 700] → [o12: 100]"]
      B2["100.00 → [o5: 2000]"]
    end
    IDX["orderId → node hash index (O(1) cancel)"]
  end
  IN["Incoming BUY LIMIT 100.02 × 600"] -->|"matches o7 (500), then o9 (100 of 200)"| Asks
```

**Matching walkthrough:** an incoming buy limit at 100.02 for 600 crosses the best ask level: fill o7 for 500 (price 100.02, o7's resting price), then o9 for 100, leaving o9 with 100. Aggressor exhausted → done. Resting orders always trade at *their* price — price improvement goes to the aggressor.

**The system of record is not the book — it's the append-only input journal.** Every sequenced input event is logged; the book, positions, and market data are all derived state, rebuildable by replay. This is event sourcing in its purest form (Fowler's "memory image" pattern).

## High-Level Design

```mermaid
flowchart LR
  P1[Participant gateways<br/>OUCH/FIX sessions + risk checks] --> SEQ
  P2[Participant gateways] --> SEQ
  SEQ[Sequencer<br/>assigns global seq no<br/>replicates input journal] --> ME[Matching engine<br/>single thread per symbol shard]
  SEQ -.same sequenced stream.-> ME2[Hot standby engine<br/>replays identically]
  ME --> OUT[Output journal]
  OUT --> ER[Execution report<br/>publishers → participants]
  OUT --> MD[Market data publisher<br/>ITCH multicast L1/L2]
  OUT --> CL[Clearing / settlement<br/>drop copy, async]
  SNAP[Snapshot service] --- MD
```

The flow, narrated:

1. **Gateways** terminate participant sessions, validate messages, and run pre-trade risk checks. They are stateless with respect to the book, so they scale horizontally.
2. The **sequencer** is the heart: it merges all gateway streams into **one totally ordered stream**, stamps each event with a monotonically increasing sequence number, and replicates the journal to 2+ peers before acking. Once sequenced, an order's fate is decided — everything after is deterministic computation.
3. The **matching engine** is a single thread per symbol shard consuming the sequenced stream via a **ring buffer (LMAX Disruptor pattern)**: preallocated slots, producers and consumers coordinate through sequence counters with memory barriers instead of locks, no allocation on the hot path, and batching falls out naturally (a consumer that falls behind catches up in one sweep).
4. Outputs (fills, acks, book deltas) go to an **output journal**, from which execution-report publishers, market data, and clearing all fan out — each downstream consumer at its own pace, none of them able to stall matching.
5. **Hot standbys** consume the *same* sequenced input stream and, because the engine is deterministic, hold byte-identical state at every sequence number. Failover is "promote a replica," not "restore a backup."

Symbols shard across engine instances (AAPL and TSLA on different threads/hosts is fine — orders never cross symbols), but one symbol lives on exactly one thread.

> **Interview tip:** Name the inversion explicitly: "The sequencer is a deliberate single point of ordering — I'm choosing serialization for fairness and determinism, and making it fast and replicated instead of trying to shard it away." Saying this early shows you understand the domain instead of pattern-matching to a web-scale template.

## Deep Dives & Bottlenecks

### Why single-threaded matching beats locks

The naive design — book behind a mutex, or lock-free concurrent structures — loses on every axis:

- **Contention:** at 1M msgs/sec on one symbol, threads serialize on the lock anyway; you pay context switches and cache-line ping-pong for zero parallelism.
- **Determinism:** lock acquisition order is nondeterministic, so replicas diverge and replay is meaningless.
- **Mechanical sympathy:** one pinned thread keeps the book hot in L1/L2 cache; LMAX demonstrated 6M TPS on a single thread with p50 latencies well under matching budgets, precisely because the hot path never leaves cache and never allocates.

The Disruptor ring buffer completes the story: bounded, preallocated, single-writer-per-slot, sequence-counter handoff. Backpressure is explicit (the ring is full → stop accepting at the gateway) rather than an unbounded queue silently accumulating latency.

### Determinism is a discipline, not a flag

For replicas to be byte-identical, the engine must banish every source of nondeterminism:

- **No wall-clock reads** in logic. Time is an *input*: the sequencer stamps each event with a timestamp, and timers (e.g., "expire this order at 16:00") fire as sequenced tick events in the stream.
- **No iteration over unordered hash maps** when order affects output — Java's `HashMap` iteration order varies by seed/capacity; use ordered structures or iterate by explicit keys.
- No random numbers, no reading config mid-day, no floating point (rounding mode/FMA differences across builds), no dependence on thread scheduling.

> **Pitfall:** Hidden nondeterminism is the classic production incident: a "harmless" log line that reads `System.currentTimeMillis()` into a decision, or a map iteration feeding self-trade prevention. The replica diverges silently and you discover it during failover — the worst possible moment. Exchanges run continuous state-hash comparison (checksum of book state per N events) between primary and standbys to catch divergence within seconds.

### Failover without losing an order

The invariant chain: gateway acks a client **only after** the sequencer has replicated the input event to a quorum of journals. So:

1. Primary engine dies at sequence N.
2. Standby is at N-k (it consumes the same stream, typically µs behind). It replays journal entries to N — deterministically producing the *same* fills the primary produced.
3. Cluster fences the old primary (leader lease/epoch number so a zombie can't publish), promotes the standby, and downstream consumers dedupe by output sequence number — re-published outputs for already-seen sequences are dropped.
4. Gateways reconcile sessions: clients request retransmit from their last-seen execution-report sequence.

No order is lost (it's in the replicated journal or was never acked) and none is double-matched (matching is a deterministic function of the journal; outputs are idempotent by sequence number). Recovery after a full restart is journal replay — 1B events at ~10M events/sec replay ≈ 100s, shortened by starting from a periodic state snapshot.

```mermaid
sequenceDiagram
  participant C as Client
  participant G as Gateway
  participant S as Sequencer (replicated)
  participant M1 as Engine primary
  participant M2 as Engine standby
  C->>G: EnterOrder
  G->>S: order event
  S->>S: assign seq=N, replicate journal (quorum)
  S-->>G: sequenced ack
  G-->>C: Accepted
  S->>M1: event N
  S->>M2: event N (same stream)
  Note over M1: crashes after matching N
  M2->>M2: replay to N — identical fills (determinism)
  M2->>C: execution reports (deduped by output seq)
```

### Fairness: price-time priority and its discontents

Price-time priority is enforced by construction (FIFO queues), but *arrival* fairness is physical: co-located participants with faster paths win races to the gateway. Design responses interviewers like to hear:

- **Equalized cabling** in the co-location hall (same fiber length to every rack — exchanges literally coil the slack).
- **Speed bumps** (IEX's 350µs coil for all inbound orders) to blunt pure latency arbitrage.
- **Frequent batch auctions** as the academic alternative: match in discrete 1ms crosses so intra-batch arrival order doesn't matter — trades continuous immediacy for race-elimination.
- Modify-loses-priority: a replace that changes price or increases quantity goes to the back of the queue; otherwise participants would "queue-camp" and mutate.

### Clearing and settlement stay out of the hot path

Matching says *what traded*; clearing (novation via a central counterparty, netting, margin) and settlement (T+1 delivery-versus-payment) say *who owes what*. They consume the output journal asynchronously — a drop-copy feed. The boundary is a one-way, replayable stream: clearing can be minutes behind with zero effect on matching latency. Never let an interviewer catch you putting a settlement database write in the matching path.

> **Deep dive:** Risk checks are the subtle latency/correctness trade. Per-order checks (price bands, max size) run at the gateway from locally cached limits — 5µs, no coordination. But *credit* limits are aggregate across gateways; exact enforcement would need a shared counter (a serialization point before the sequencer!). Real designs partition credit into per-gateway allocations rebalanced asynchronously, accepting bounded overshoot in exchange for keeping the hot path coordination-free.

## Trade-offs

| Decision | Chosen | Rejected | Why |
| --- | --- | --- | --- |
| Matching concurrency | Single thread per symbol | Locked/lock-free shared book | Determinism + cache locality beat contended parallelism; symbol sharding gives all the scale needed |
| System of record | Replicated in-memory input journal | RDBMS on hot path | Disk/DB in the path costs ms; journal replication acks in µs with the same durability guarantee |
| Durability ack point | After quorum journal replication, before matching | After disk fsync / after matching | µs-scale ack; a fill is provable from the journal, so matching needn't complete before ack |
| Market data transport | UDP multicast + gap/snapshot recovery | Per-subscriber TCP | 320Mbps × N subscribers is untenable; multicast is O(1) on the wire; slow consumers recover via snapshot without stalling the feed |
| Slow consumers | Conflation (coalesce to latest book state) on retail/L1 feeds | Unbounded buffering | Buffering delays *everyone* eventually; conflation degrades one consumer's granularity, not the market's latency |
| Fairness mechanism | Strict FIFO price-time (+ optional speed bump) | Pro-rata / batch auctions | FIFO rewards displayed liquidity and is auditable; note pro-rata is standard in some futures markets |
| Order/price types | Integer ticks and lots | Floating point | Floats break cross-platform determinism and equality comparisons |

## Interview Follow-up Questions

**1. "The matching engine host dies mid-session — prove no order is lost or double-matched."**
An order is acked only after quorum journal replication, so every acked order survives in ≥2 journals. Matching is a deterministic function of that journal, so the promoted standby replays to the failure point and computes the identical fills; downstream consumers dedupe outputs by sequence number, and fencing (epoch/lease) stops the old primary from publishing. Lost ⇒ contradiction with the ack rule; doubled ⇒ contradiction with output-seq dedup.

**2. "Why not scale matching for one hot symbol across 10 machines?"**
Matching requires a total order of events against one mutable book — any split requires either cross-machine coordination per order (slower than one thread) or relaxing price-time fairness (a regulatory non-starter). One modern core does millions of matches/sec; the bottleneck is sequencing and I/O, not CPU. Scale across symbols, never within one.

**3. "A market data subscriber sees sequence 1000 then 1005 — what's the recovery protocol?"**
Gap detected → buffer live multicast from 1005 onward, request either retransmission of 1001–1004 from a TCP retransmit service, or (if the gap is large) a book snapshot stamped "as of seq N," then apply buffered events with seq > N. The publisher never slows the multicast feed for one consumer.

**4. "Where does the clock come from if the engine can't read wall time?"**
The sequencer stamps every event with a timestamp at sequencing (from PTP-synchronized hardware clocks, for regulatory audit like CAT/MiFID II). Engine logic that needs time uses the stamp of the event being processed; scheduled actions become injected timer events in the sequenced stream. Time is data, not a syscall.

**5. "How do you handle a participant flooding the exchange with orders?"**
Per-session rate limits and order-to-trade ratio limits at the gateway (reject before sequencing), plus ring-buffer backpressure: the sequencer's input is bounded, so overload surfaces as fast rejects at the edge, not queueing delay for everyone. Risk/limit breaches also trip a session kill switch.

**6. "What happens to a market order when the book's far side is empty or thin?"**
Protection bands: a market order executes only within a band around the reference price (e.g., ±5%); the unfilled remainder cancels rather than walking the book to absurd prices. This is also your circuit-breaker story — volatility halts are sequenced control events, so all replicas halt at the same sequence number.

**7. "Cancels are 40% of your flow — what does that change?"**
The `orderId → node` hash index makes cancel O(1) (unlink from the level's FIFO list); without it every cancel is a level scan. It also motivates self-match prevention and modify-loses-priority rules being computed on the same single thread — they touch the same structures.

**8. "How would a crypto exchange design differ?"**
Same matching core, but: 24/7 (no end-of-day replay window — snapshots must be online), settlement is internal ledger movement (so matching and settlement are closer, tempting but dangerous to couple), retail-heavy WebSocket fan-out replaces multicast (no shared L2 network with customers), and latency targets relax to ms — which permits, e.g., journal writes to cloud storage.

## Resources

- [The LMAX Architecture — Martin Fowler](https://martinfowler.com/articles/lmax.html) — the canonical writeup of single-threaded business logic + ring buffers + event sourcing; most interview answers to this problem are footnotes to it.
- [LMAX Disruptor technical paper](https://lmax-exchange.github.io/disruptor/disruptor.html) — the mechanics: cache lines, false sharing, memory barriers, and why queues destroy latency.
- [How to Build an Exchange — Jane Street tech talk (Brian Nigito)](https://www.janestreet.com/tech-talks/building-an-exchange/) — an hour on sequencers, determinism, and state-machine replication from people who run this in production; the single best video for this chapter.
- [How to Build a Fast Limit Order Book — WK Selph](https://gist.github.com/halfelf/db1ae032dc34278968f8bf31ee999a25) — the classic post on the price-levels + FIFO + hash-index data structure and its complexity targets.
- [Nasdaq TotalView-ITCH 5.0 specification (PDF)](https://www.nasdaqtrader.com/content/technicalsupport/specifications/dataproducts/NQTVITCHSpecification.pdf) — read a real market data protocol: binary layout, sequence numbers, and the event vocabulary the feed diagram above abstracts.
- [Memory Image — Martin Fowler](https://martinfowler.com/bliki/MemoryImage.html) — the "journal is the database, RAM is the working state" pattern, generalized beyond exchanges.
- [Mechanical Sympathy — Martin Thompson's blog](https://mechanical-sympathy.blogspot.com/) — the low-latency mindset (cache behavior, allocation, jitter) behind every number in the latency budget table.
