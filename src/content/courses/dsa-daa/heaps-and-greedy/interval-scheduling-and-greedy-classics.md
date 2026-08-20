---
title: "Interval Scheduling & Greedy Classics"
description: "Earliest-finish scheduling, Jump Game, Gas Station, Task Scheduler, and Candy — the greedy canon with the arguments that justify each."
order: 4
status: complete
chapterType: concept
difficulty: intermediate
tags: [greedy, scheduling, intervals]
companies: [Google, Amazon, Meta, Microsoft, Bloomberg]
---

## What & Why

A greedy algorithm builds the answer one locally-best choice at a time and never revisits. That is only correct when a local choice provably can't foreclose the global optimum — which is exactly what an **exchange argument** establishes. This chapter is the applied companion to [greedy-correctness-and-exchange-arguments](/courses/dsa-daa/analysis-and-design/greedy-correctness-and-exchange-arguments/): a tour of the greedy problems every interview loop draws from, each paired with a one-line correctness argument you can say out loud before you write a single line.

The recognition trigger is: *"I need to maximize/minimize over a sequence of choices, and there's an obvious ordering that makes the next choice unambiguous."* The complexity win is almost always the same — a greedy sort-and-sweep in O(n log n) (or a single O(n) pass) replaces an exponential search over subsets or a DP table you don't need.

| Problem | Greedy key | Why it's safe | Cost |
|---------|-----------|---------------|------|
| Non-overlapping Intervals | earliest finish time | leaves the most room for the rest | O(n log n) |
| Jump Game | farthest reachable index | reach is monotone, no downside to knowing it | O(n) |
| Gas Station | total-surplus + restart | negative prefixes can't be a valid start | O(n) |
| Task Scheduler | most-frequent-first framing | idle slots fixed by the max-count task | O(n) |
| Candy | two-pass local max | each pass enforces one inequality direction | O(n) |

> **Interview tip:** For any greedy, say the sort key and the invariant *first*, then the one-sentence reason a wrong choice can't beat it. Interviewers grade the justification, not the loop.

## How It Works

### Earliest-finish-time scheduling and its exchange proof

The archetype: given intervals with start/end times, select the maximum number that don't overlap (**Non-overlapping Intervals**, LC 435, asks the dual — the minimum to remove). Sort by **end** time, then greedily take each interval whose start is `>=` the last taken end:

```text
sort intervals by end ascending
last_end = -infinity
count = 0
for (s, e) in intervals:
    if s >= last_end:      # compatible with everything chosen so far
        count += 1
        last_end = e
return count               # removals = n - count
```

**Why earliest-finish-first is optimal (exchange argument).** Let `G = g1, g2, ...` be the greedy selection ordered by finish time, and let `O = o1, o2, ...` be any optimal selection, also ordered by finish time. Claim: for every `k`, `finish(g_k) <= finish(o_k)`. Base case: greedy's first pick has the earliest finish of all intervals, so `finish(g1) <= finish(o1)`. Inductive step: suppose `finish(g_k) <= finish(o_k)`. Then `o_{k+1}` starts at or after `finish(o_k) >= finish(g_k)`, so `o_{k+1}` was compatible with greedy's first `k` picks and was a candidate when greedy chose `g_{k+1}`. Greedy takes the compatible interval with the earliest finish, so `finish(g_{k+1}) <= finish(o_{k+1})`. By induction greedy never "falls behind." If optimal had one more interval `o_{m+1}` than greedy, it would start after `finish(o_m) >= finish(g_m)`, meaning greedy could have taken it too — contradicting that greedy stopped. Hence `|G| = |O|`: greedy is optimal. This "greedy stays ahead" swap is the exact template the module-1 chapter formalizes.

```mermaid
flowchart TD
  A["Sort by finish time"] --> B["last_end = -inf, count = 0"]
  B --> C{"next interval start >= last_end?"}
  C -->|yes| D["take it: count++, last_end = end"]
  C -->|no| E["skip it (would overlap)"]
  D --> C
  E --> C
```

### Reachability greedy: Jump Game

**Jump Game** (LC 55): each `nums[i]` is the max jump length from `i`; can you reach the last index? Track the farthest index reachable so far and fail the moment the current index outruns it:

```text
reach = 0
for i in range(n):
    if i > reach: return false     # stranded before this index
    reach = max(reach, i + nums[i])
return true
```

`reach` is monotone non-decreasing and summarizes every choice up to `i`, so there is never a reason to prefer a shorter jump — knowing the farthest reach dominates. **Jump Game II** (LC 45, minimum jumps) is the same idea as an implicit BFS: `[current_end, next_end)` is one "level," and you increment the jump count each time `i` crosses `current_end`. That's O(n) versus an O(n²) DP.

### Gas Station: single-pass feasibility

**Gas Station** (LC 134): tanks around a circle, `gas[i] - cost[i]` is the net at station `i`. Two facts collapse the brute force. First, a full loop is possible **iff** `sum(gas) >= sum(cost)` — total surplus must be non-negative. Second, if the running tank goes negative at station `j` starting from `s`, then **no** station in `[s, j]` can be a valid start: each had an even higher (or equal) prefix demand to clear. So reset the start to `j+1` and zero the running tank:

```text
if sum(gas) < sum(cost): return -1
start, tank = 0, 0
for i in range(n):
    tank += gas[i] - cost[i]
    if tank < 0:
        start = i + 1
        tank = 0
return start
```

One pass, O(n) time, O(1) space, and the answer is unique when total surplus is non-negative.

## Variations & Alternatives

**Task Scheduler** (LC 621): with cooldown `n` between identical tasks, the schedule length is pinned by the most frequent task. If `maxCount` is the top frequency and `k` tasks tie at it, the closed form is `max(len, (maxCount - 1) * (n + 1) + k)` — build `(maxCount-1)` full frames of width `n+1`, then append the `k` tie-tasks. When idle time can't be computed cleanly (variable cooldown, richer constraints), **simulate with a max-heap** by count plus a cooldown queue instead of the formula.

**Candy** (LC 135): each child needs more candy than a lower-rated neighbor. One greedy pass can't satisfy both directions at once, so sweep **left-to-right** (enforce the left inequality) then **right-to-left** taking the max (enforce the right), summing the per-child maxima. Two O(n) passes, O(n) space.

**Sort-then-two-pointer greedies:** **Assign Cookies** (LC 455) and **Boats to Save People** (LC 881) both sort and pair from the ends — the same converging-pointer machinery as [two-pointers](/courses/dsa-daa/arrays-and-strings/two-pointers/), with a greedy match rule.

**Heap-assisted greedy:** **Minimum Number of Refueling Stops** (LC 871) is the standout. Drive as far as fuel allows, pushing every passed station's fuel onto a max-heap *without committing*; when you're stuck, retroactively "buy" the largest skipped tank. Each pop is one refuel — you get the best option in hindsight without backtracking. This is the "regret" pattern that recurs across [top-k-patterns](/courses/dsa-daa/heaps-and-greedy/top-k-patterns/).

For interval *merging/overlap counting* rather than selection, the sort-and-sweep lives in [intervals](/courses/dsa-daa/arrays-and-strings/intervals/); when a greedy proof gets slippery, the safe fallback is DP.

## Where It Shows Up in Interviews

- **Jump Game** (LC 55): running-max reach; the greedy insight *is* the whole problem.
- **Jump Game II** (LC 45): minimum jumps as implicit BFS layering; O(n).
- **Gas Station** (LC 134): total-surplus feasibility plus restart-after-failure in one pass.
- **Non-overlapping Intervals** (LC 435): earliest-finish selection; the exchange-argument poster child.
- **Meeting Rooms II** (LC 253): min rooms = max overlap, via a min-heap of end times or a sorted event sweep.
- **Task Scheduler** (LC 621): frame-filling formula vs heap simulation under cooldown.
- **Partition Labels** (LC 763): greedy over each char's last-occurrence index — extend the current partition to the farthest last-seen, cut when `i` reaches it.
- **Candy** (LC 135): two-pass local-maximum sweep.
- **Minimum Number of Refueling Stops** (LC 871): heap-greedy "take the best skipped option" hybrid.

## Trade-offs & Failure Modes

- **The seductive wrong greedy.** For interval selection, sorting by **start** (or by shortest duration, or fewest conflicts) all have clean counterexamples — a long early-starting interval blocks two short later ones. Only earliest **finish** survives. For Jump Game II, "always take the largest single jump" fails; you must maximize *reach over the whole current window*.
- **Gas Station over-testing.** Trying every start is O(n²) and TLEs at scale; the restart argument is the point. Also handle the exact-tie `sum(gas) == sum(cost)` (feasible) correctly.
- **Task Scheduler simulation timeouts.** A naive minute-by-minute simulation over huge inputs is slow; use the formula or a heap. Watch the `k` tie-count term — dropping it undercounts when several tasks share the max frequency.
- **Candy single-pass bug.** One direction alone violates the other neighbor; you need both sweeps and a `max`, not a sum of independent passes.
- **When greedy is simply wrong.** 0/1 Knapsack, coin change with arbitrary denominations, and longest-increasing-subsequence have no valid exchange argument — reach for [dp-foundations](/courses/dsa-daa/dynamic-programming/dp-foundations/). If you can't state why a swap can't hurt, you don't have a greedy.

> **Pitfall:** "It passes the examples" is not a correctness proof. Interviewers will hand you the counterexample for the wrong greedy. Lead with the exchange argument so you never propose the sort-by-start trap in the first place.

## Interview Follow-up Questions

**"State in one sentence why earliest-finish-first is optimal."**
Choosing the interval that finishes earliest leaves the maximum remaining time for everything else, and an exchange argument shows greedy's k-th finish is never later than any optimal solution's k-th finish — so greedy is always at least as far ahead and can fit at least as many.

**"Why does a single pass suffice for Gas Station instead of trying every start?"**
If the tank goes negative somewhere in `[s, j]`, every station in that range had an equal-or-larger cumulative deficit to overcome, so none can start a valid loop — you can jump the start straight to `j+1` and never re-examine the skipped range.

**"Prove the sort-by-start greedy for interval selection is wrong."**
Counterexample: `[0,10], [1,2], [3,4]`. Sort-by-start takes `[0,10]` and blocks both short intervals (answer 1); earliest-finish takes `[1,2]` and `[3,4]` (answer 2).

**"Task Scheduler — derive the length formula."**
The most frequent task appears `maxCount` times, forcing `maxCount-1` gaps of width `n+1`; that's `(maxCount-1)*(n+1)`, plus one slot for each of the `k` tasks tied at the max. If real tasks already exceed that skeleton, the answer is just the total task count — hence the `max`.

**"Jump Game II in O(n) — what is the BFS analogy?"**
Treat indices reachable within `j` jumps as BFS level `j`. You expand the current level's farthest reach; when the scan index passes the level's right edge, you've spent one more jump and the frontier becomes the new level.

**"When would you abandon greedy for DP here?"**
The moment I can't produce an exchange argument — e.g., if jumps had costs varying by landing index, the "farthest reach" invariant breaks and I'd switch to a DP over `min cost to reach i`.

## Resources

- [Greedy Algorithms — LeetCode Explore card](https://leetcode.com/explore/learn/card/greedy/) — problem ladder with the recognition triggers for each greedy shape.
- [Interval Scheduling Maximization (Wikipedia)](https://en.wikipedia.org/wiki/Interval_scheduling) — the earliest-finish algorithm and its optimality proof in formal notation.
- [Non-overlapping Intervals editorial](https://leetcode.com/problems/non-overlapping-intervals/editorial/) — the earliest-finish selection written as a removal-minimization.
- [Gas Station editorial](https://leetcode.com/problems/gas-station/editorial/) — the total-surplus and restart arguments spelled out.
- [Minimum Number of Refueling Stops — NeetCode](https://www.youtube.com/watch?v=8mgt7Rz9dOI) — animates the max-heap "retroactive refuel" regret pattern.
- [Jump Game II — NeetCode](https://www.youtube.com/watch?v=dJ7sWiOoK7g) — the implicit-BFS layering view of the minimum-jumps greedy.
