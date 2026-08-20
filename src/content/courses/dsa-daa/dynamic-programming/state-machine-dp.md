---
title: "State Machine DP (Stock Problems)"
description: "Modeling holdings as states with transitions: the Best Time to Buy and Sell Stock series unified — cooldown, fees, and k transactions."
order: 7
status: complete
chapterType: concept
difficulty: advanced
tags: [dynamic-programming, state-machine, stock-problems]
companies: [Amazon, Google, Meta, Bloomberg, Microsoft]
---

## What & Why

State-machine DP models a problem as a **small automaton**: at each step you occupy one of a handful of named states, and the transitions between them carry the reward or cost. You advance the whole machine one time-step at a time, keeping the best value achievable in each state. The "table" is `dp[time][state]`, and because the number of states is tiny and fixed, you almost always compress `time` away to a few rolling scalars.

The recognition trigger: **the answer at each position depends not just on the position but on a mode you're currently in** — holding vs. not holding a stock, painting a house a particular color, being mid-streak of absences. When the naive framing is "at each step I can do X or Y and my legal moves depend on what I did before," that "what I did before" is a state, and you're looking at state-machine DP.

The famous **Best Time to Buy and Sell Stock** series is really *one* DP viewed six ways. Instead of memorizing six solutions, you draw one state diagram and adjust its nodes and edge weights:

| Variant (LeetCode) | States | Transition tweak |
|--------------------|--------|------------------|
| Stock I (121) | hold / done | single transaction — no re-buy |
| Stock II (122) | hold / cash | unlimited buy↔sell |
| Stock with Cooldown (309) | hold / cash / cooldown | sell → cooldown → cash |
| Stock with Fee (714) | hold / cash | subtract fee on sell (or buy) |
| Stock III / IV (123 / 188) | hold / cash × `k` | extra dimension: transactions left |

Drawing the diagram *before* coding is the senior differentiator here — it converts a bewildering family into pure transition bookkeeping. This chapter builds directly on the compression and initialization discipline of [dp-foundations](/courses/dsa-daa/dynamic-programming/dp-foundations/) and the [one-dimensional-dp](/courses/dsa-daa/dynamic-programming/one-dimensional-dp/) rolling-variable trick.

## How It Works

### The two-state core (Stock II)

With unlimited transactions, every day you are either **holding** a share or in **cash**. Let `hold` = best cash balance while owning a share, `cash` = best balance while owning nothing.

```text
hold = -infinity        # impossible to hold before any day / can't start owning at +0
cash = 0
for price in prices:
    prev_hold = hold
    hold = max(hold, cash - price)          # keep holding, or buy today
    cash = max(cash, prev_hold + price)     # keep cash, or sell today
answer = cash                                # never end holding — selling only adds value
```

**State:** `hold`/`cash` = max profit at end of the day in each mode. **Transitions:** the two `max` lines — the automaton's edges. **Base case:** `cash = 0` (own nothing, no profit), `hold = −∞` (owning before day 0 is impossible, so it must never win a `max`). **Order:** left to right over days, one pass. **Complexity:** **`O(n)` time, `O(1)` space.** The critical detail is using `prev_hold` when updating `cash` so a buy-and-sell can't happen on the same day within one iteration.

### Adding a state: cooldown

Stock with Cooldown inserts a third node: after selling you must idle one day before buying again. So `cash` splits into "just sold today (cooling)" and "resting cash (free to buy)".

```text
hold = -infinity     # holding a share
sold = 0             # just sold today -> next day is cooldown
rest = 0             # in cash and free to buy
for price in prices:
    prev_hold, prev_sold, prev_rest = hold, sold, rest
    hold = max(prev_hold, prev_rest - price)   # buy only from 'rest' (post-cooldown)
    sold = prev_hold + price                    # selling lands you in 'sold'
    rest = max(prev_rest, prev_sold)            # rest, or the day after a sale
answer = max(sold, rest)
```

```mermaid
stateDiagram-v2
    [*] --> rest
    rest --> hold: buy (-price)
    rest --> rest: idle
    hold --> hold: idle
    hold --> sold: sell (+price)
    sold --> rest: cooldown day
```

The edge `sold → rest` (never `sold → hold`) is exactly the cooldown constraint. Adding a state was a *local* edit to the diagram — that's the whole point of the framing.

### Adjusting an edge weight: transaction fee

Stock with Transaction Fee is Stock II with `fee` subtracted once per completed trade — charge it on sell: `cash = max(cash, prev_hold + price - fee)`. No new state, just a heavier edge.

### Adding a dimension: `k` transactions

Stock III (`k = 2`) and Stock IV (general `k`) add a "transactions remaining" axis. Track `hold[t]` and `cash[t]` for `t = 0..k`:

```text
for t in 0..k: hold[t] = -infinity; cash[t] = 0
for price in prices:
    for t in k down to 1:
        hold[t] = max(hold[t], cash[t-1] - price)   # buying consumes a transaction slot
        cash[t] = max(cash[t], hold[t] + price)     # selling completes it
answer = cash[k]
```

**Complexity:** `O(n·k)` time, `O(k)` space. Iterating `t` downward (or carefully staging updates) prevents a single day's buy and sell from both counting into the same slot.

## Variations & Alternatives

**Stock I as the degenerate case.** With one allowed transaction, `hold = max(hold, −price)` (you can only ever *buy*, never re-buy from accumulated profit), and it reduces to "min price so far, max profit after." This is [Kadane's algorithm](/courses/dsa-daa/arrays-and-strings/kadane-and-subarray-problems/) in disguise: max profit is the maximum subarray sum of daily price deltas.

**Greedy collapse (Stock II).** When transactions are unlimited and free, the state machine's optimum equals the sum of all positive consecutive deltas `∑ max(0, price[i] − price[i-1])` — every upward move is captured independently. Recognizing when states *collapse* into a greedy is itself a senior signal; contrast with [greedy-correctness](/courses/dsa-daa/analysis-and-design/greedy-correctness-and-exchange-arguments/).

**Beyond stocks.** The same shape appears wherever "state at position `i`" is the driver:

- **Paint House (LC 256) / Paint House II (LC 265):** state = color of the current house; transition forbids matching the previous house's color.
- **Paint Fence (LC 276):** states "same as previous post" vs. "different," with a run-length constraint.
- **Student Attendance Record II (LC 552):** state = `(late-count, trailing-absence-count)`; a genuinely multi-dimensional automaton.

When the "state" is really *which subset* you've used, switch to [bitmask-dp](/courses/dsa-daa/dynamic-programming/bitmask-dp/); when it's a *contiguous range*, that's [interval-dp](/courses/dsa-daa/dynamic-programming/interval-dp/). State-machine DP is specifically for a small, fixed set of modes advanced over a linear axis.

> **Interview tip:** When an interviewer ladders you from Stock II to cooldown to "now generalize to `k`," resist rewriting from scratch. Say "same automaton, I'm adding a node / an edge weight / a dimension" and edit — it demonstrates you see the family, not six memorized snippets.

## Where It Shows Up in Interviews

- **Best Time to Buy and Sell Stock** (LC 121): single-transaction degenerate case; Kadane in disguise; `O(n)`.
- **Best Time to Buy and Sell Stock II** (LC 122): the two-state core; greedy sum-of-positive-deltas alternative.
- **Best Time to Buy and Sell Stock with Cooldown** (LC 309): three-state machine; the `sold → rest` edge.
- **Best Time to Buy and Sell Stock with Transaction Fee** (LC 714): edge-weight tweak on the two-state core.
- **Best Time to Buy and Sell Stock III / IV** (LC 123 / 188): the `k`-transaction dimension; watch the `k ≥ n/2` shortcut.
- **Paint House / Paint House II** (LC 256 / 265): per-position color state machine; II wants `O(nk)` via min/second-min.
- **Student Attendance Record II** (LC 552): a two-axis automaton counted modulo `1e9+7`.
- **House Robber** (LC 198): the minimal two-state (rob/skip) machine — a clean warm-up to the framing.

## Trade-offs & Failure Modes

- **Initializing impossible states to zero instead of `−∞`.** Holding a share "before day 0" is impossible; if `hold` starts at `0` it can leak a phantom free share into the answer. Use `−∞` (or a sentinel below any reachable value) so it never wins a `max`.
- **Same-day buy-and-sell leakage.** Updating `cash` from the *already-updated* `hold` in the same iteration lets a buy and sell collapse into one day. Snapshot the previous values (`prev_hold`) or order the updates deliberately.
- **The `k ≥ n/2` blow-up.** With `n` days you can make at most `n/2` non-overlapping trades, so any `k ≥ n/2` is equivalent to *unlimited* — drop the `k` dimension and run Stock II. Forgetting this makes Stock IV allocate an enormous `k`-sized table and TLE/MLE.
- **Wrong transaction accounting in the `k` loop.** Decide once whether a transaction is "spent" on buy or on sell and iterate `t` consistently; mixing the convention double-counts or loses trades.
- **Over-modeling.** Not every position-dependent problem needs an explicit automaton — if there's a clean greedy (Stock II) or the state has one mode, the machine is overkill. Recognize the collapse.

## Interview Follow-up Questions

**"Draw the state diagram for cooldown before coding — what are the nodes and edges?"**
Three nodes: `hold`, `sold`, `rest`. Edges: `rest → hold` (buy), `hold → hold`/`rest → rest` (idle), `hold → sold` (sell), and crucially `sold → rest` (the forced cooldown day) — never `sold → hold` directly. Buying is only reachable from `rest`.

**"Why does `k ≥ n/2` make the problem equivalent to unlimited transactions?"**
Each transaction needs at least one buy day and one distinct sell day, so at most `⌊n/2⌋` non-overlapping trades exist. Once `k` reaches that bound the cap is never binding, so it's the unlimited case — solve it as Stock II in `O(n)`.

**"Why initialize `hold` to negative infinity?"**
It represents "the best balance while owning a share," and owning before you've bought anything is impossible. `−∞` guarantees the first real `max(hold, cash − price)` is dominated by an actual purchase, not a phantom zero-cost holding.

**"Space-compress the `k`-transaction DP — what's the minimum you need?"**
Two arrays of length `k+1` (`hold[t]`, `cash[t]`), reused across days — `O(k)` space. The day axis rolls away because each day depends only on the previous day's vectors.

**"How is single-transaction Stock I related to Kadane's algorithm?"**
Max profit with one trade equals the maximum-sum subarray of the daily price *differences*: buying at the start of the best rising run and selling at its end. So Stock I is Kadane over the delta array.

**"When do the states collapse into a greedy, and how do you justify it?"**
When transactions are unlimited and frictionless (Stock II), capturing every positive delta `price[i] − price[i-1]` is optimal because any longer up-move decomposes into consecutive positive steps and any down-move is skipped for free — an exchange argument shows no schedule beats the sum of positive deltas.

## Resources

- [LeetCode — "A general pattern for the stock problems" discussion](https://leetcode.com/problems/best-time-to-buy-and-sell-stock-iv/solutions/) — the famous unified write-up covering all six with one framework.
- [Best Time to Buy and Sell Stock with Cooldown editorial](https://leetcode.com/problems/best-time-to-buy-and-sell-stock-with-cooldown/editorial/) — the three-state diagram spelled out.
- [NeetCode — Stock with Cooldown (YouTube)](https://www.youtube.com/watch?v=I7j0F7AHpb8) — draws the automaton first, then codes the transitions.
- [Best Time to Buy and Sell Stock IV editorial](https://leetcode.com/problems/best-time-to-buy-and-sell-stock-iv/editorial/) — the `k`-dimension DP and the `k ≥ n/2` shortcut.
- [Errichto — DP state design (YouTube)](https://www.youtube.com/watch?v=YBSt1jYwVfU) — general lecture on choosing states, of which the stock automaton is a clean instance.
- [Wikipedia — Finite-state machine](https://en.wikipedia.org/wiki/Finite-state_machine) — the formal model these DPs discretize over time.
