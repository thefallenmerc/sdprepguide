---
title: "Greedy Correctness & Exchange Arguments"
description: "How to know a greedy is right: greedy-choice property, exchange arguments, and the counterexample habit that saves interviews."
order: 4
status: complete
chapterType: concept
difficulty: advanced
tags: [greedy, proofs, algorithm-design]
companies: [Google, Meta, Amazon, Stripe, Bloomberg]
---

## What & Why

A greedy algorithm builds a solution one locally-optimal choice at a time and never reconsiders. The loop is usually five lines; the hard part — and the part an interviewer is actually grading — is **proving the locally-optimal choices compose into a globally-optimal answer**. Plenty of plausible greedies are wrong, and they fail silently on the hidden test that isn't in the examples. So the real skill here is not writing the loop, it's *arguing correctness out loud* and *hunting a counterexample before you commit*.

The recognition trigger: you can define a choice that is "obviously best right now" (earliest deadline, largest value-per-weight, closest gas station) and you suspect committing to it never blocks a better overall outcome. Two properties must hold for a greedy to be correct:

| Property | Meaning | How you check it |
|----------|---------|------------------|
| **Greedy-choice property** | Some optimal solution contains the greedy's first choice | Exchange argument: swap it in without loss |
| **Optimal substructure** | After the greedy choice, the rest is the same problem on a smaller input | Recurse on the remainder |

If either fails, greedy is the wrong tool and you fall back to [dynamic programming](/courses/dsa-daa/dynamic-programming/dp-foundations/), which considers combinations of choices instead of committing to one.

> **Interview tip:** Say the two properties by name and give a one-line reason for each. "This has the greedy-choice property because I can exchange any optimal's first pick for mine without increasing cost" is exactly the sentence that moves you from mid-level to senior signal.

## How It Works

### The exchange argument template

An **exchange argument** proves the greedy-choice property by contradiction. The skeleton is fixed — memorize it:

```text
1. Let G be the greedy solution and O be an optimal solution.
2. If O already makes the greedy's first choice, recurse on the remainder.
3. Otherwise, O differs at some first point. Take O's choice there
   and EXCHANGE it for greedy's choice.
4. Show the swap keeps O feasible and no worse (>= as good).
5. Repeat: O can be transformed into G one swap at a time
   without ever losing optimality. Therefore G is optimal.
```

The crux is step 4: prove the swap is **safe** (still a valid solution) and **non-worsening** (objective doesn't get worse). Everything else is boilerplate.

### Worked sketch: interval scheduling by earliest finish time

**Non-overlapping Intervals** (LC 435) / activity selection: pick the maximum number of mutually non-overlapping intervals. Greedy: sort by **finish time**, repeatedly take the interval that finishes earliest and is compatible with what you've taken.

```text
sort intervals by end ascending
last_end = -infinity
count = 0
for (start, end) in intervals:
    if start >= last_end:      # compatible
        take it; count += 1
        last_end = end
```

**Why earliest-finish is safe (exchange argument).** Let greedy's first pick be interval *g* with the earliest finish time, and suppose an optimal solution *O* picks a different first interval *o*. Since *g* finishes no later than *o* (`g.end <= o.end`), swapping *o* out and *g* in leaves every later interval in *O* still compatible — they started after *o.end ≥ g.end*, so they're still after *g.end*. The swap keeps `|O|` the same and stays feasible. Repeat down the line: *O* becomes greedy without losing intervals. ∎

**Why earliest-start fails.** Sorting by start time can commit you to one long interval that finishes late and blocks several short ones. A single counterexample kills it: `[0,10], [1,2], [3,4]` — earliest-start takes `[0,10]` (count 1); earliest-finish takes `[1,2]` then `[3,4]` (count 2). Sorting by shortest **duration** also fails: `[0,5], [4,6], [5,10]` — shortest picks `[4,6]` and blocks both others.

```mermaid
flowchart TD
  A["Sort by finish time"] --> B["Take earliest-finishing compatible interval"]
  B --> C{"More intervals?"}
  C -->|"start >= last_end"| B
  C -->|"incompatible"| D["skip"]
  D --> C
  C -->|"none left"| E["Return count"]
```

### "Greedy stays ahead" as the alternative proof style

Instead of transforming an optimal into greedy, you show that after each step, greedy's partial solution is at least as good as any other on a well-chosen measure. For interval scheduling: after picking *k* intervals, greedy's k-th interval finishes no later than any other valid schedule's k-th, by induction — so greedy never runs out of room first. Same conclusion, sometimes an easier induction than the swap.

## Variations & Alternatives

**When greedy fails and DP takes over.** Coin change with denominations `{1, 3, 4}` making 6: greedy takes 4+1+1 = 3 coins; optimal is 3+3 = 2 coins. The greedy-choice property fails because taking the largest coin can strand you. This is exactly a [knapsack-family](/courses/dsa-daa/dynamic-programming/knapsack-family/) DP problem. The tell: US/euro coin systems are *canonical* (greedy works); arbitrary systems are not.

**Greedy + sorting vs greedy + heap.** Some greedies commit after a single sort (**Jump Game II**, LC 45: sweep and extend the reachable frontier). Others need a running priority structure — a [heap](/courses/dsa-daa/heaps-and-greedy/top-k-patterns/) — because the "best choice right now" changes as you go (**Task Scheduler** LC 621; **Minimum Cost to Hire K Workers** LC 857, where you sort by wage-ratio and keep a max-heap of quality to evict). If the greedy criterion is static, sort once; if it evolves with state, reach for the heap.

The whole family of provable interval greedies lives in [interval-scheduling-and-greedy-classics](/courses/dsa-daa/heaps-and-greedy/interval-scheduling-and-greedy-classics/).

## Where It Shows Up in Interviews

- **Non-overlapping Intervals** (LC 435): earliest-finish exchange argument; the canonical "prove your greedy" problem.
- **Jump Game** (LC 55) / **Jump Game II** (LC 45): maintain the farthest reachable index; greedy beats DP but the "why" is non-obvious.
- **Gas Station** (LC 134): if total gas ≥ total cost, the unique start is just past the point of minimum running tank — a slick greedy with a real proof obligation.
- **Candy** (LC 135): two passes (left-to-right, right-to-left) each enforce one neighbor constraint greedily; interviewers ask why two passes suffice.
- **Task Scheduler** (LC 621): greedy fill by most-frequent-first, or a closed-form on the idle slots.
- **Minimum Number of Arrows to Burst Balloons** (LC 452): same earliest-finish argument as interval scheduling, phrased as overlap.
- **Partition Labels** (LC 763): extend the current partition to the last occurrence of any char seen — greedy with a look-ahead map.

> **Pitfall:** Gas Station, Candy, and Jump Game are the three where candidates *guess* the greedy correctly but cannot defend it. Interviewers specifically probe these with "convince me this always works." Rehearse the argument, not just the code.

## Trade-offs & Failure Modes

- **Plausible-but-wrong greedies.** The dangerous ones pass every visible example and fail a hidden case. Before committing, spend 30 seconds actively constructing an adversarial input: extreme sizes, ties, a big element that blocks small ones. If you can't break it in a minute, code it — but *say* you tried.
- **Local optimum ≠ global optimum.** The definitional failure: a choice that maximizes the immediate objective can foreclose a better total. Coin change `{1,3,4}` is the pocket example to keep ready.
- **Wrong sort key.** Interval problems are unforgiving: sort by finish, not start, not duration. Using the wrong key produces a solution that looks right and scores wrong.
- **Ties and boundaries.** `start >= last_end` vs `start > last_end` decides whether touching intervals count as overlapping — a one-character bug that flips the answer. Nail the definition first.
- **When greedy is simply the wrong tool.** If the optimal requires weighing combinations (subset-sum feel, dependencies between choices), no single ordering is safe; that's DP or search, and forcing a greedy is a wrong-approach signal.

## Interview Follow-up Questions

**"Give me an input where a different greedy choice here would fail."**
For interval scheduling: `[0,10], [1,2], [3,4]`. Earliest-start (or longest-first) takes `[0,10]` and gets 1 interval; earliest-finish gets `[1,2]` and `[3,4]` for 2. Having a concrete counterexample ready proves you understand *why* the chosen key is the correct one.

**"Why does sorting by end time work but sorting by duration doesn't?"**
Earliest-finish leaves the maximum room for future intervals, and the exchange argument shows swapping it into any optimal is safe. Shortest-duration ignores position: `[0,5], [4,6], [5,10]` — the shortest interval `[4,6]` overlaps both neighbors and blocks a size-2 solution.

**"Prove your greedy is optimal, don't just assert it."**
State the greedy-choice property and run the exchange: assume an optimal differs at the first choice, swap greedy's choice in, show feasibility and objective are preserved, conclude by induction that optimal transforms into greedy without loss. That is the whole proof.

**"How do you decide between greedy and DP on a new problem?"**
Test the greedy-choice property with a quick counterexample hunt. If a single locally-best choice can be exchanged into some optimal without loss, greedy works; if the best answer depends on combinations of choices (coin change `{1,3,4}`), the greedy-choice property fails and you need DP.

**"Your greedy passes the examples — how confident are you, and why?"**
Confidence should come from a proof or a serious counterexample search, not from passing examples. I'd say: "I have an exchange argument for it" or "I tried adversarial inputs — ties, one dominating element — and couldn't break it, so I'll code it and we can stress-test."

**"Candy needs two passes — why isn't one enough?"**
One left-to-right pass only enforces the left-neighbor constraint; a child taller than its right neighbor is unsatisfied. The right-to-left pass fixes those by taking the max of both constraints. Each pass is greedy on one direction; their max satisfies both.

## Resources

- [CLRS Chapter 16 — Greedy Algorithms](https://mitpress.mit.edu/9780262046305/introduction-to-algorithms/) — the definitive treatment of greedy-choice property, optimal substructure, and exchange arguments.
- [Activity Selection / interval scheduling proof (Wikipedia)](https://en.wikipedia.org/wiki/Activity_selection_problem) — the earliest-finish exchange argument written out in full.
- [Non-overlapping Intervals editorial (LeetCode)](https://leetcode.com/problems/non-overlapping-intervals/editorial/) — the canonical greedy with the sort-by-end justification.
- [Jump Game II editorial (LeetCode)](https://leetcode.com/problems/jump-game-ii/editorial/) — greedy frontier argument and why it beats DP.
- [Coin change — when greedy fails (CP-Algorithms)](https://cp-algorithms.com/) — canonical vs non-canonical coin systems and the DP fallback.
- [Errichto — Greedy proofs and exchange arguments (YouTube)](https://www.youtube.com/c/Errichto) — worked competitive-programming examples of proving a greedy correct.
