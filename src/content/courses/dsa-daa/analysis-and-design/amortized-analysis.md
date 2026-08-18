---
title: "Amortized Analysis"
description: "The aggregate, accounting (banker's), and potential methods, each worked on a canonical example — dynamic-array doubling, stack multipop, and binary-counter increment — plus amortized vs average-case."
order: 3
status: complete
chapterType: concept
difficulty: intermediate
tags: [amortized-analysis, complexity, data-structures, potential-method, dynamic-array]
companies: [Google, Meta, Amazon, Bloomberg, Stripe]
---

## What & Why

Some data structures have operations that are *usually* cheap but *occasionally* expensive. A dynamic array append is O(1) — until it fills up and triggers an O(n) copy into a bigger buffer. If you report the worst single operation, you'd say append is O(n), and you'd conclude that building a list of n elements is O(n²). That conclusion is wrong: building the list is O(n) total. Amortized analysis is the rigorous machinery that proves the honest bound — **O(1) amortized per append** — by averaging cost over the whole *sequence* of operations.

The critical distinction, drilled in [Big-O and Reality](/courses/dsa-daa/analysis-and-design/big-o-and-reality/): amortized is **not** average-case. Average-case averages over a *probability distribution of inputs* and can be defeated by an adversary. Amortized averages over a *sequence of operations on one structure* and is a **worst-case guarantee for that sequence** — no randomness, no distribution, no adversarial escape. When you say "amortized O(1)," you are promising that *any* sequence of m operations costs O(m) total, period.

There are three methods, and they prove the same bounds through different bookkeeping:

| Method | Idea | Best when |
|---|---|---|
| **Aggregate** | Bound total cost of n ops, divide by n | The total has a clean closed form |
| **Accounting (banker's)** | Overcharge cheap ops, bank credit to pay for expensive ones | You can point at *which* cheap op pre-pays *which* expensive one |
| **Potential** | Define Φ(state); amortized cost = actual + ΔΦ | You need a rigorous, composable proof for a complex structure |

## How It Works

### The canonical example: dynamic array doubling

A dynamic array (`std::vector`, Python `list`, Java `ArrayList`, Go slice) starts with a small capacity. On append, if there's room, it writes in O(1). If full, it allocates a buffer of **double** the size, copies all n elements over (O(n)), then writes. Question: what does a sequence of n appends cost?

**Aggregate method.** Starting from capacity 1, the resizes happen at sizes 1, 2, 4, 8, ..., up to n. The copy cost of all resizes is:

```
1 + 2 + 4 + ... + n  <  2n
```

(A geometric series with ratio 2 sums to less than twice its last term.) Add the n cheap O(1) writes, and total cost for n appends is `n + 2n = 3n = O(n)`. Divide by n: **O(1) amortized per append.** The expensive resizes are rare enough — and their sizes grow geometrically — that they sum to linear.

```mermaid
flowchart LR
  subgraph "cost of each append (n=8)"
    A1["1: copy 1"] --> A2["2: copy 2"] --> A3["3: cheap"] --> A4["4: copy 4"]
    A4 --> A5["5-7: cheap"] --> A8["8: copy 8"]
  end
```

**Accounting / banker's method.** Charge **$3** for every append (the amortized cost). One dollar pays for the actual write now. The other two dollars are *banked as credit on that element*: one to pay to move *this* element on the next resize, one to pay to move an *older* element that has already spent its move-credit. When a resize copies n elements, every element being moved has exactly the banked credit to pay for its own move — the bank never goes negative. Since we charged O(1) per operation and the bank stays solvent, amortized cost is O(1). The intuition: **each element pre-pays for its future copy at the moment it's inserted.**

**Potential method.** Define a potential function on the structure's state that measures "stored-up trouble." For the doubling array, let `Φ = 2·(size) − capacity`. Right after a resize, size = capacity/... actually after doubling, size is half of capacity so Φ is small; as the array fills toward capacity, Φ grows, storing energy to pay for the next resize. The amortized cost of an operation is

```
amortized = actual_cost + Φ(after) − Φ(before)
```

For a cheap append: actual = 1, size increases by 1 so ΔΦ = 2, amortized = 3. For a resize append: actual = n+1 (copy n, then write), but capacity doubles so Φ drops by ~n, and ΔΦ cancels the copy cost, leaving amortized ≈ 3. Every append is O(1) amortized. The potential absorbs the spike. The beauty of the potential method: because Φ starts at 0 and stays ≥ 0, the sum of amortized costs *upper-bounds* the sum of actual costs — the proof composes automatically.

> **Interview tip:** All three methods give the *same* bound. Pick the one that's easiest to explain for the problem in front of you. Aggregate for a clean sum, accounting when you can name who pays for what, potential when you need airtight rigor for a subtle structure.

### Stack multipop

A stack supports `push` (O(1)), `pop` (O(1)), and `multipop(k)` which pops min(k, size) elements (O(k) actual). Naively, a sequence of n operations where each multipop is O(n) looks like O(n²). It isn't.

**Aggregate argument:** an element can only be popped *once*, and only after it was pushed. Over n operations there are at most n pushes, so there are at most n pops *total across all multipops combined*. Total pop work ≤ n. So n operations cost O(n) → **O(1) amortized per operation.** This is the exact same argument you'll make live for monotonic stacks (next section).

### Binary counter increment

An n-bit binary counter starts at 0; `increment` flips trailing 1s to 0 and then flips one 0 to 1. A single increment can flip up to n bits (when going from `0111...1` to `1000...0`), so worst-case is O(n). What's the cost of n increments?

**Aggregate:** bit 0 flips every increment (n times), bit 1 flips every 2nd (n/2 times), bit i flips every 2ⁱ-th (n/2ⁱ times). Total flips:

```
n · (1 + 1/2 + 1/4 + ...) < 2n
```

So n increments cost < 2n bit-flips → **O(1) amortized per increment**, even though one increment can be O(n).

**Accounting:** charge $2 to set a bit 1→... actually charge $2 per increment: $1 flips a 0 to 1 (and banks $1 on that bit); when a bit flips back 1→0, its banked $1 pays for it. Each increment sets at most one bit to 1, so charging $2 covers everything; the bank funds all the resets. Amortized O(1).

## Variations & Alternatives

### The distinction interviewers conflate

| Claim | Averages over | Adversary can break it? | Example |
|---|---|---|---|
| **Worst-case** O(f) | nothing — every single op | no | balanced-BST insert O(log n) |
| **Amortized** O(f) | a sequence of ops on the structure | no | dynamic-array append O(1) |
| **Average-case** O(f) | a distribution of inputs | yes (craft bad input) | quicksort O(n log n) |
| **Expected** O(f) | the algorithm's own randomness | no (randomness is yours) | randomized quickselect O(n) |

Amortized and expected are both robust to adversarial input; average-case is not. Mixing these up is one of the fastest ways to look junior.

### Real structures that live on amortized bounds

- **Two-stack queue** ([Implement Queue using Stacks](/courses/dsa-daa/stacks-queues-hashing/monotonic-stack/) family) — each element is moved from the in-stack to the out-stack at most once, so dequeue is O(1) amortized despite an occasional O(n) transfer.
- **Monotonic stack / deque** ([Monotonic Stack](/courses/dsa-daa/stacks-queues-hashing/monotonic-stack/), [Monotonic Deque](/courses/dsa-daa/stacks-queues-hashing/monotonic-deque-and-sliding-window-maximum/)) — the multipop argument: each element is pushed and popped at most once across the whole scan, so the nested while-loop is O(n) total.
- **Union-Find with path compression** ([Union-Find](/courses/dsa-daa/graphs/union-find/)) — with union by rank *and* path compression, m operations cost O(m·α(n)) where α is the inverse Ackermann function (≤ 4 for any practical n). This is one of the deepest amortized results in all of algorithms.
- **Hash table with resizing** — insert is O(1) amortized because rehashing (like array doubling) is geometrically rare; see [Hash Map Patterns](/courses/dsa-daa/stacks-queues-hashing/hash-map-patterns/).
- **Splay trees / Fibonacci heaps** — their entire competitive advantage is stated only in amortized terms.

## Where It Shows Up in Interviews

- **Defending "each element is pushed and popped at most once"** in a monotonic-stack solution like Daily Temperatures or Largest Rectangle in Histogram. The nested `while` inside a `for` *looks* O(n²); the amortized argument proves O(n). Interviewers specifically probe whether you can justify this.
- **Explaining why StringBuilder / list-append / hash-insert are "O(1)"** when they clearly sometimes copy or rehash.
- **Designing an LRU/LFU cache** ([Design LRU and LFU Cache](/courses/dsa-daa/stacks-queues-hashing/design-lru-and-lfu-cache/)) and arguing O(1) operations despite eviction bookkeeping.

> **Deep dive:** The reason growth factor matters. Doubling (2x) gives O(1) amortized append but wastes up to 50% memory. Growing by 1.5x (Facebook's `folly::fbvector`, some Java/.NET tunings) still gives O(1) amortized (geometric series with ratio 1.5 still converges to a constant multiple) but wastes less and — critically — a 1.5x factor lets freed blocks be *reused* by later allocations, reducing fragmentation. Growing by a *constant* (say +100) breaks amortization: resizes happen every 100 appends, each copying O(n), giving Θ(n²) total. The factor must be *multiplicative* for the geometric series to converge.

## Trade-offs & Failure Modes

- **Amortized says nothing about tail latency.** O(1) amortized append still has one operation that stalls for O(n) during a resize. In a request path with a p99 SLO, that single spike is a violation. Real systems that care about latency pre-size buffers, or use *incremental* resizing (copy a few elements per operation, spreading the O(n) across many O(1) ops) to convert the amortized bound into a worst-case one. This is a genuine amortized-vs-latency trade-off, not a technicality.
- **Growth-factor pitfalls.** Too large (2x) wastes memory and can OOM near capacity (you briefly hold both old and new buffers → 3x peak). Too small or additive breaks the amortized guarantee entirely.
- **Amortization doesn't survive certain access patterns.** If an adversary can force you to sit exactly at a resize boundary and repeatedly insert-then-delete across it, some naive implementations thrash. Robust dynamic arrays shrink only at 1/4 full (not 1/2) to leave hysteresis and preserve O(1) amortized under mixed insert/delete.
- **The proof requires the potential to start at zero and stay non-negative.** If you pick a Φ that can go negative, the amortized-bounds-actual-cost argument collapses. A common error is a potential function that doesn't actually dominate the expensive operation's cost.

## Interview Follow-up Questions

- **"Your `while` loop is nested inside a `for` loop — why is the total still O(n)?"**
  Amortized argument: each element is pushed onto the stack once and popped at most once across the entire scan. The inner `while` can only pop elements that some earlier iteration pushed, so the *total* number of pops over all iterations is bounded by n, not n per iteration. Total work is O(n), even though a single iteration's `while` might run many times.

- **"What's the difference between amortized and average-case O(1)?"**
  Average-case averages over a distribution of inputs and can be broken by adversarial input. Amortized averages over a sequence of operations and is a worst-case guarantee for that sequence — no distributional assumption, no adversary escape. Dynamic-array append is amortized O(1); hash lookup is average-case O(1).

- **"Prove dynamic-array append is O(1) amortized."**
  Aggregate: resizes copy 1 + 2 + 4 + ... + n < 2n elements total (geometric series), plus n cheap writes, so n appends cost < 3n = O(n) → O(1) each. Or accounting: charge $3 per append, banking $2 per element to pre-pay its future copies; the bank never goes negative during a resize.

- **"Why double the capacity instead of adding a fixed amount?"**
  Doubling makes resizes geometrically rare, so total copy work is a geometric series bounded by O(n) → O(1) amortized. Adding a constant makes resizes happen every k appends, each copying O(n), giving O(n²) total → O(n) amortized, which is unacceptable. The growth must be multiplicative.

- **"When would amortized O(1) be unacceptable in production?"**
  When tail latency matters more than throughput. A real-time system, a p99-bound request path, or an audio/video pipeline can't tolerate the one O(n) resize spike. Fixes: pre-size the buffer to avoid resizes, or use incremental resizing to spread the copy across many operations for a true worst-case O(1).

- **"How does path compression get union-find to near-constant time?"**
  Union by rank keeps trees shallow (O(log n) depth); path compression flattens the tree during each `find` by re-pointing every node on the path directly to the root. Together, over m operations, the amortized cost is O(α(n)) per operation — inverse Ackermann, which is ≤ 4 for any n that fits in the universe. It's an amortized result: a single `find` can still be O(log n), but the sequence averages to near-constant.

## Resources

- **CLRS, *Introduction to Algorithms*, Ch. 17 (Amortized Analysis)** — the definitive treatment of all three methods, with the dynamic table (array doubling), stack multipop, and binary counter as the worked examples. This chapter *is* the interview material.
- **MIT 6.046 lecture on amortized analysis (video + notes)** — derives the potential method from the accounting method and works the dynamic-table example live; the clearest bridge between the intuition and the formalism.
- **CMU 15-451 / Princeton COS 226 lecture notes on amortized analysis** — concise, exam-oriented notes that drill the three methods on the counter and the array; excellent for review.
- **Tarjan (1985), "Amortized Computational Complexity"** — the paper that formalized the accounting and potential methods; read it for the origin of the potential-function technique and the union-find analysis.
- **folly::fbvector documentation (Facebook/Meta)** — explains why they chose a 1.5x growth factor over 2x for memory reuse and fragmentation; a rare, concrete production write-up of the growth-factor trade-off.
- **CP-Algorithms, "Disjoint Set Union"** — the amortized α(n) analysis of union-find with path compression and union by rank, at contest-implementation depth.
