---
title: "Paxos Intuition"
description: "Single-decree Paxos as an auction: promise/accept, why proposal numbers make it safe, livelock, Multi-Paxos, and how it compares to Raft."
order: 3
status: complete
chapterType: pattern
difficulty: advanced
tags: [paxos, consensus, multi-paxos, quorum-overlap, chubby, spanner]
companies: [Google, Microsoft, Amazon, Oracle, VMware]
---

## What & Why

Paxos (Lamport, 1998 — circulated since 1989) is the original practical answer to distributed consensus: get a set of unreliable machines to agree on **exactly one value**, and never un-agree, despite crashes, restarts, and arbitrary message delay or loss. Raft has largely won the mindshare war, but Paxos still matters for three reasons:

1. **It's running under systems you'll cite in interviews.** Google's Chubby lock service is Multi-Paxos; Spanner runs Paxos per data shard; Megastore, Azure Storage's replication core, and Oracle's clusterware descend from it. Say "Spanner" and you're implicitly saying "Paxos."
2. **It's the theory interviewers reach for** — at Google especially, "explain Paxos intuitively" is a live staff-level question, and quorum-overlap reasoning underlies *every* consensus protocol, Raft included.
3. **Understanding Paxos makes Raft make sense.** Raft is one disciplined point in the design space Paxos opened; knowing both lets you discuss the space instead of reciting one recipe.

The formal setting: multiple **proposers** may concurrently push different values; a set of **acceptors** (typically 2f+1, tolerating f failures) must converge so only one value is ever **chosen** — meaning accepted by a majority. Lurking behind everything is the **FLP impossibility result**: fully asynchronous deterministic consensus that always terminates cannot exist. Paxos respects FLP honestly — **always safe** (never chooses two values, under any timing), but **live** only when the network behaves for long enough. Safety unconditional, progress conditional: the signature of every real consensus system.

## How It Works

### The auction metaphor: promise, then accept

Think of it as a peculiar auction where the *value* being agreed on matters less than the *orderliness of bidding*. Proposers are bidders; acceptors are the auction house's clerks; every bid carries a globally unique, totally ordered **proposal number** n (in practice: a local counter concatenated with the proposer's ID, so ties are impossible).

**Phase 1 — Prepare / Promise ("may I bid at level n?")**

- A proposer picks a proposal number n higher than any it has used and sends **Prepare(n)** to the acceptors.
- An acceptor that has not already promised a number ≥ n replies with a **Promise**: *"I will never accept any proposal numbered below n. And here is the highest-numbered proposal I have already accepted, if any."* If it has promised something ≥ n, it ignores (or NACKs) the request.

The promise does two jobs at once: it *fences out the past* (lower-numbered proposals are now dead at this acceptor) and it *reports the past* (any value that might already be chosen gets surfaced to the new proposer).

**Phase 2 — Accept / Accepted ("here is my bid")**

- On promises from a **majority**, the proposer sends **Accept(n, v)**. The crucial rule for choosing v: **if any promise reported an already-accepted value, the proposer must adopt the value from the highest-numbered such report — it may only use its own value if all promises came back empty.**
- An acceptor accepts (n, v) unless it has meanwhile promised some number > n. When a majority has accepted (n, v), the value v is **chosen** — permanently, even if no single process realizes it yet. Learning that it's chosen is a separate (easy) dissemination step.

```mermaid
sequenceDiagram
  participant P as Proposer (n=5)
  participant A1 as Acceptor 1
  participant A2 as Acceptor 2
  participant A3 as Acceptor 3
  P->>A1: Prepare(5)
  P->>A2: Prepare(5)
  P->>A3: Prepare(5)
  A1-->>P: Promise(5) — nothing accepted
  A2-->>P: Promise(5) — accepted (3, "B") earlier
  Note over P: majority promised; A2 reported (3,"B")<br/>→ must propose "B", not its own value
  P->>A1: Accept(5, "B")
  P->>A2: Accept(5, "B")
  P->>A3: Accept(5, "B")
  A1-->>P: Accepted
  A2-->>P: Accepted
  Note over A1,A2: majority accepted (5,"B") → "B" is chosen
```

> **Note:** Acceptors persist their promises and accepted proposals to disk before replying. An acceptor that forgets a promise after a crash can accept a stale proposal and break the whole argument — same reason Raft fsyncs `votedFor`.

### Why it's safe: a walked example with competing proposers

The two ingredients of the safety proof, in plain terms:

- **Quorum overlap:** any two majorities of the same acceptor set share at least one acceptor. There is no way to assemble two majorities that are strangers to each other.
- **The adoption rule:** a proposer that completes phase 1 learns about any possibly-chosen value *through that overlap*, and is forced to re-propose it rather than its own.

Walk it with five acceptors (A1–A5) and two competing proposers:

1. Proposer P1 runs Prepare(3), gets promises from {A1, A2, A3}, and gets Accept(3, "X") accepted by {A1, A2, A3}. **"X" is now chosen** — a majority accepted it. Nobody has announced this; P1 might even crash right now.
2. Proposer P2, unaware, runs Prepare(5) and reaches {A3, A4, A5}. A4 and A5 report nothing — but A3 sits in both majorities and reports "I accepted (3, X)."
3. The adoption rule forces P2 to send Accept(5, **"X"**) — its own intended value "Y" is discarded. The chosen value survives; P2's proposal merely re-ratifies it at a higher number.

Now see why the rule can't be relaxed. Suppose P2 ignored A3's report and proposed "Y": {A3, A4, A5} would accept (5, "Y") — A3 may, since 5 exceeds its promise of 3 — and now one majority accepted "X" while another holds "Y". Both look chosen; safety gone. The adoption rule is the entire mechanism preserving the invariant: **once a value is chosen, every higher-numbered proposal reaching phase 2 carries that same value.** Proposal numbers order contending rounds; the overlap acceptor is the witness carrying history forward; the adoption rule forces proposers to honor the witness.

Note the counterintuitive consequence: "winning" Paxos often means successfully proposing *someone else's value*. Consensus is agreement, not authorship.

> **Pitfall:** "The highest proposal number wins" is the most common misstatement of Paxos. Higher numbers win the right to *drive a round*, but the *value* is inherited from the past whenever a possibly-chosen value exists. If you say only the first half in an interview, expect the follow-up that exposes it.

### The livelock problem

Safety holds under any interleaving — but progress doesn't. Two eager proposers can duel forever:

1. P1 completes Prepare(1). P2 issues Prepare(2), invalidating P1's promises before P1's Accept lands.
2. P1's Accept(1, ·) is rejected; P1 retries with Prepare(3), invalidating P2. P2's Accept(2, ·) is rejected; P2 retries with Prepare(4)…

Each proposer perpetually preempts the other's phase 2 — no value is ever accepted by a majority. This is FLP showing up on schedule: you cannot eliminate it deterministically, only make it improbable. The practical fixes are **randomized exponential backoff** after a preemption, or better, **electing a distinguished proposer** so only one node normally proposes — which is exactly where the story goes next. (Compare Raft: randomized election timeouts are the same medicine applied to the same disease at the same spot in the protocol.)

## Variations & Alternatives

### Multi-Paxos: from one decision to a log

Single-decree Paxos chooses *one* value, ever. Real systems need a **sequence** of decisions — a replicated log where slot i holds command i. Naive approach: run independent Paxos per slot — two message rounds (four one-way delays) per command, with livelock risk at every slot.

Multi-Paxos's optimization: let one proposer win phase 1 **once, for all slots** — a distinguished proposer, universally called the **leader**. While unchallenged, every command needs only phase 2: Accept(n, slot=i, v), majority ack, done. One round trip per command, no dueling. If the leader dies, any node runs phase 1 with a higher number and learns the accepted values for in-flight slots — the adoption rule doubling as **new-leader state recovery**.

Squint at the result: a stable leader with an epoch number, streaming values to acceptors, one round per entry, leader change as recovery. **That is Raft's shape.** Raft is Multi-Paxos with hard commitments where Paxos left options open: leadership mandatory rather than an optimization, logs contiguous rather than gap-tolerant, and only up-to-date nodes electable — so a new Raft leader *already has* the history a Multi-Paxos leader must reconstruct slot by slot. The protocols converge because the engineering forces are the same.

| | Multi-Paxos | Raft |
|---|---|---|
| Leader | Optimization; protocol is safe leaderless | Mandatory; core to the design |
| Log structure | Per-slot independence; gaps possible | Strictly contiguous, gap-free |
| Who can lead | Anyone; recovers missing state via phase 1 | Only candidates with up-to-date logs (election restriction) |
| Epoch mechanism | Proposal numbers | Terms |
| Specification | Famously underspecified ("Paxos Made Live" gap) | Complete: paper + thesis + reference impls |
| Flexibility vs guidance | A design space | One well-lit path through it |

### Beyond: Flexible Paxos, EPaxos, and lineage

- **Flexible Paxos** (Howard, 2016): the real requirement is only that *phase-1 quorums intersect phase-2 quorums* — not that each intersects itself. So you can commit with a small phase-2 quorum (fast steady-state writes) at the price of a large election quorum. A lovely quorum-math result worth one sentence in an interview.
- **EPaxos** (leaderless): any replica commits non-conflicting commands in one round — better geo-latency, no leader bottleneck, but dependency-graph complexity has kept production adoption thin. Mention-level knowledge is plenty.
- **Lineage:** ZooKeeper's ZAB and Viewstamped Replication are siblings — primary-ordered atomic broadcast with epoch-fenced leader changes. One idea in several dialects.

The understandability debate cuts both ways: Raft won because engineers could implement it from the spec, while the Paxos camp argues the looseness *is* the feature — a framework admitting optimizations (flexible quorums, out-of-order commit) that Raft's rigidity forecloses. The honest synthesis: **learn Paxos for the invariants, build with Raft for the spec.**

## Where It Shows Up in Interviews

- **"Explain Paxos at an intuitive level"** — a real question at Google and other infra-heavy loops. The winning structure: two phases in one sentence each, then the *why* (quorum overlap + value adoption), then a competing-proposer walkthrough. The walkthrough is the differentiator; definitions alone are table stakes.
- **Justifying majorities and 2f+1.** "Why do consensus systems need 2f+1 nodes to tolerate f failures?" Because decisions must come from quorums that (a) exist with f nodes down — so quorum ≤ f+1 alive — and (b) pairwise intersect so no two contradictory decisions form. Majorities of 2f+1 are the smallest quorums satisfying both.
- **Anchoring real systems.** Chubby ([the lock-service lineage](/courses/system-design/infrastructure-problems/design-a-distributed-lock-service/) — a Multi-Paxos state machine holding locks and small files, whose lease + sequencer design is where fencing tokens entered folklore), Spanner (Paxos per shard, ~one leader per split, leaders holding leases that anchor TrueTime-based reads), ZooKeeper (ZAB, same family).
- **The one-minute Paxos-vs-Raft compare** — a favorite senior filter because it tests whether you understand *why* the designs differ, not just that they do.

> **Interview tip:** On name-dropping vs deriving: *derive* the core (quorum overlap, why the adoption rule must exist — that reasoning is the thing being probed), and *name-drop* the periphery (FLP, Flexible Paxos, EPaxos, "Paxos Made Live") in one clause each. Reciting the phase-1/phase-2 message grammar from memory while unable to explain what breaks without the adoption rule is the exact failure mode this question is built to catch.

## Trade-offs & Failure Modes

**Livelock under contention.** Covered above; unmitigated multi-proposer Paxos can stall indefinitely while remaining perfectly safe. Every deployment mitigates via backoff or a distinguished proposer — which means every real deployment has re-invented leader election, with all of [its own failure modes](/courses/system-design-patterns/consensus-and-coordination/leader-election/).

**The specification gap.** "Paxos Made Live" — the Chubby team's war report — is the canonical account: the elegant single-decree core is a small fraction of a production system. Disk corruption (an acceptor that silently loses state becomes a liar), master leases, group membership, snapshots, and state-machine testing all had to be invented on top. That gap is precisely the opening Raft's thesis-plus-reference-implementation approach filled.

**The same physics as Raft.** No consensus protocol escapes the invariant costs: one majority round trip minimum per decision (so cross-region commit latency is bounded below by geography — Spanner's answer is putting a Paxos group's quorum in nearby regions), unavailability the moment a majority is unreachable, and durable fsyncs on the critical path. Choosing Paxos over Raft changes none of this.

**Reads are not free.** A "read" served by any single replica — even yesterday's leader — can be stale. Linearizable reads require either a Paxos round or leader leases (Chubby's master lease, Spanner's leader leases), importing a bounded-clock-error assumption into an otherwise asynchronous-safe protocol. This is the same trade Raft's lease-read option makes.

> **Deep dive:** Spanner's design shows consensus-as-a-building-block at its most refined: Paxos per shard for replication, leader leases for read locality, and TrueTime bounding clock uncertainty so reads can be served at a timestamp without a quorum round. When an interviewer asks "how does Spanner read without consensus per read," the answer is leases + bounded clock error — Paxos machinery plus one carefully purchased synchrony assumption.

## Interview Follow-up Questions

**Q: Why does Paxos need two phases — why can't acceptors just take the first value they hear?**
A: First-write-wins deadlocks: three acceptors accepting three different first values yields no majority for anything, and no safe way to retry (re-proposing might contradict a majority that did form). Phase 1 exists to let a proposer *learn about and inherit* any possibly-chosen value before proposing, and to fence out older proposals so the inherited picture can't be invalidated mid-flight.

**Q: What exactly does majority overlap buy?**
A: Continuity of memory. Any two majorities share an acceptor, so a value chosen by one majority has a living witness inside every future phase-1 majority; the adoption rule then forces the new proposer to carry that value forward. Overlap turns "some nodes remember" into "every future decision must consult someone who remembers."

**Q: Can a chosen value ever be lost or changed?**
A: Not through the protocol — chosen means a majority accepted it, and every higher-numbered round inherits it via overlap plus adoption. It can be lost by breaking the assumptions: majority simultaneous permanent state loss, or an acceptor that forgets promises after a crash (why acceptor state is fsynced). "Safe under asynchrony, given durable acceptor state" is the precise claim.

**Q: Paxos vs Raft in one minute?**
A: Same guarantees, same quorum math, same costs; different packaging. Paxos is a minimal single-decision kernel that leaves log management, leadership, and recovery as engineering exercises; Raft mandates a leader, a contiguous log, and an election restriction so a new leader already holds all committed history, and ships as a complete spec. Multi-Paxos in steady state is essentially Raft; choose Raft to build, know Paxos to reason.

**Q: Proposal numbers must be unique across proposers — how, without coordination?**
A: Structure them as (round counter, proposer ID) — compare counters first, IDs as tie-break. Uniqueness is free from the ID; monotonicity survives crashes because each proposer persists its counter (or conservatively jumps ahead) before reuse.

**Q: What does a proposer do when phase 1 returns *multiple* previously-accepted values?**
A: Adopt the value with the highest proposal number among the reports — that's the only candidate that could belong to the most recent possibly-chosen round; older reports are from rounds that were superseded before choosing or whose value the newer round already inherited. Adopting anything else risks re-proposing a dead value over a chosen one.

**Q: Where does FLP fit — doesn't it prove Paxos impossible?**
A: FLP says no deterministic protocol guarantees *termination* under full asynchrony; it says nothing against safety. Paxos accepts the verdict: unconditionally safe, live only when timing stabilizes enough for one proposer to finish (randomized backoff or a stable leader makes that overwhelmingly likely in practice). The one-liner: FLP forbids guaranteed liveness, so Paxos guarantees safety and buys liveness probabilistically.

## Resources

- [Paxos Made Simple — Leslie Lamport (2001)](https://lamport.azurewebsites.net/pubs/paxos-simple.pdf) — the plain-English derivation; the protocol falls out of the safety requirement in a few pages, and reading the derivation (not just the rules) is what makes it stick.
- [Paxos Made Live — Chandra, Griesemer, Redstone (Google, 2007)](https://research.google/pubs/paxos-made-live-an-engineering-perspective/) — Chubby's engineering confession: disk corruption, master leases, testing — the definitive account of the algorithm-to-system gap.
- [The Chubby Lock Service — Mike Burrows (2006)](https://research.google/pubs/the-chubby-lock-service-for-loosely-coupled-distributed-systems/) — Paxos consumed as a product: coarse-grained locks, sessions, and sequencers (fencing tokens); pairs directly with the [distributed lock service design problem](/courses/system-design/infrastructure-problems/design-a-distributed-lock-service/).
- [Paxos vs Raft: Have We Reached Consensus on Distributed Consensus? — Howard & Mortier (2020)](https://arxiv.org/abs/2004.05074) — puts both in one notation and shows the differences are smaller than folklore claims; the best single source for the comparison question.
- [Flexible Paxos — Howard, Malkhi, Spiegelman (2016)](https://arxiv.org/abs/1608.06696) — the quorum-intersection generalization; short, elegant, and a strong "I understand the quorum math" signal.
- [Spanner: Google's Globally-Distributed Database (2012)](https://research.google/pubs/spanner-googles-globally-distributed-database-2/) — Paxos-per-shard plus leader leases plus TrueTime; the canonical example of consensus as one layer of a larger consistency story.
- [Paxos Agreement — Computerphile (video)](https://www.youtube.com/watch?v=s8JqcZtvnsM) — a worked visual walkthrough of competing proposers; useful to check your intuition after reading, not as a substitute for the paper.
