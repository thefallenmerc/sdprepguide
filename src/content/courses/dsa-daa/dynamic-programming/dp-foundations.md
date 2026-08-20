---
title: "DP Foundations (Memo → Tabulation → Space Optimization)"
description: "The senior DP method: define the state, derive the recurrence, then progress memo → tabulation → rolling array — drilled on Climbing Stairs and Coin Change."
order: 1
status: complete
chapterType: concept
difficulty: intermediate
tags: [dynamic-programming, memoization, tabulation, state-design, recurrence]
companies: [Google, Amazon, Microsoft, Meta, Bloomberg]
---

## What & Why

Dynamic programming is not a trick — it is a disciplined answer to one situation: a problem whose optimal solution is built from optimal solutions to smaller versions of the *same* problem, where those smaller versions **recur** so often that a naive recursion re-solves them exponentially many times. Two properties, together, are the entire admission test:

| Property | Question to ask | If it fails |
|----------|-----------------|-------------|
| **Optimal substructure** | Can I build the answer from answers to strictly smaller subproblems? | It's not DP — maybe simulation or search |
| **Overlapping subproblems** | Does the recursion tree revisit the *same* subproblem many times? | Use divide & conquer (memoization buys nothing) |

That second property is the one candidates skip. **Merge sort** has beautiful optimal substructure, yet its two halves never overlap — every subproblem is unique, so there is nothing to cache. That is why merge sort is divide-and-conquer, not DP. **Fibonacci** computed as `fib(n) = fib(n-1) + fib(n-2)` revisits `fib(n-2)` twice, `fib(n-3)` three times, and so on — the overlap is exponential, and caching collapses it to linear. The overlap test is the line between the two paradigms.

> **Interview tip:** Say the two words out loud — "this has optimal substructure and overlapping subproblems, so it's DP." Naming the paradigm before you write code signals you've classified the problem, not pattern-matched a template.

DP also isn't one algorithm — it's a *machine* you re-point at three goals. The state and transitions stay the same; only the **combining operator** changes:

| Flavor | You're computing | Combining operator | Base sentinel |
|--------|------------------|--------------------|---------------|
| **Optimization** | best cost/value | `min` / `max` | `+∞` / `−∞` |
| **Counting** | number of ways | `sum` (`+`) | `0`, with one seed `=1` |
| **Feasibility** | is it reachable? | `OR` | `false`, with one seed `=true` |

Coin Change (fewest coins) is optimization; Coin Change II (number of ways) is counting; Partition Equal Subset Sum is feasibility. Recognizing that these are the *same* DP with a swapped operator is a senior-level unlock.

## How It Works

The whole method is four questions, answered in order. Rush the first and the rest collapse.

### 1. Define the state — the only hard step

The **state** is the minimal set of variables that (a) uniquely names a subproblem and (b) carries *everything you need to make the next decision*. Finding it is the skill; the code is bookkeeping.

The mechanical way to find it: **index on whatever varies across subproblems.** Walk the brute-force recursion in your head and ask "what changes between one recursive call and the next?" Those changing arguments *are* your state dimensions. For Climbing Stairs, only the number of remaining steps changes → state is a single integer. For Coin Change, only the remaining amount changes → again a single integer. For a two-string alignment, two prefix-lengths change → a 2D state.

The test for "is my state complete?": **could two different paths that arrive at the same state ever need different futures?** If yes, your state is under-specified — you're missing a dimension. (Classic trap: in stock problems, "day `i`" is not enough; you also need "do I currently hold a share?" — the holding bit is part of the state.)

> **Pitfall:** An under-specified state is the root cause of *nearly every* stuck DP. If your recurrence "feels impossible to write," you almost always dropped a state dimension — don't add hacks, add the missing variable.

### 2. Derive the recurrence

Once the state is right, the transition writes itself: **enumerate the choices available at this state, recurse into the resulting sub-states, and combine.** For Climbing Stairs, at step `i` your last move was a 1-step or a 2-step, so:

```text
ways(i) = ways(i-1) + ways(i-2)      # counting → sum
```

For Coin Change (min coins to make `amount`), the choice is *which coin you use last*:

```text
minCoins(amt) = 1 + min( minCoins(amt - c) for each coin c ≤ amt )
```

### 3. Nail the base cases

Base cases are the smallest states with no further choices. `ways(0) = 1` (one way to stand still), `ways(1) = 1`. `minCoins(0) = 0`. Get these wrong and the entire table is poisoned from the corner outward.

### 4. Choose the implementation — three stages

Here is the progression interviewers ladder you through. All three compute the identical values; they differ only in *who drives the order*.

**Stage A — Top-down (memoized recursion).** Write the recurrence literally, cache results:

```text
memo = {}
def minCoins(amt):
    if amt == 0: return 0
    if amt < 0:  return ∞
    if amt in memo: return memo[amt]
    best = ∞
    for c in coins:
        best = min(best, 1 + minCoins(amt - c))
    memo[amt] = best
    return best
```

Top-down is the fastest to *derive* — it's just the recurrence plus a dictionary. It also naturally visits only the *reachable* states, which wins when the state space is sparse.

**Stage B — Bottom-up (tabulation).** Same values, but you fill an array from base cases upward, so no recursion:

```text
dp = [∞] * (amount + 1)
dp[0] = 0
for a in 1..amount:
    for c in coins:
        if c <= a:
            dp[a] = min(dp[a], 1 + dp[a - c])
return dp[amount] if dp[amount] != ∞ else -1
```

> **Deep dive:** Top-down and bottom-up are *the same DAG of subproblems* traversed in opposite directions. Memoized recursion is a lazy depth-first walk of the dependency graph; tabulation is an eager traversal in a valid topological order. That equivalence is why "memoize it, now make it iterative" is a fair follow-up — you're reordering the same computation, not inventing a new one.

The catch that makes tabulation subtle: **you must fill cells in an order where every cell you *read* is already computed.** For Coin Change we go `a = 1, 2, 3, …` because `dp[a]` reads `dp[a-c]` with `a-c < a` — smaller indices, already done. Get the loop direction wrong and you read an uninitialized (or stale) cell and fail silently.

**Stage C — Space optimization (rolling array).** If the transition only reaches back a bounded distance, you don't need the whole table. Climbing Stairs reads only `dp[i-1]` and `dp[i-2]`, so two scalars suffice:

```text
a, b = 1, 1              # ways(i-2), ways(i-1)
for _ in 2..n:
    a, b = b, a + b
return b                 # O(1) space
```

### A worked DP table — Coin Change, coins = {1, 3, 4}, amount = 6

Watch the table fill left to right; each cell is `1 + min` over the reachable predecessors:

```text
amount:   0    1    2    3    4    5    6
dp[]:     0    1    2    1    1    2    2
                              ↑
  dp[4] = 1 + min(dp[3], dp[1], dp[0]) = 1 + min(1, 1, 0) = 1   (use one coin '4')
  dp[6] = 1 + min(dp[5], dp[3], dp[2]) = 1 + min(2, 1, 2) = 2   (coins 3 + 3)
```

Greedy — "always take the biggest coin ≤ remaining" — would pay `4 + 1 + 1 = 3` coins for amount 6 and be **wrong**; the optimal is `3 + 3 = 2` coins. Greedy fails because the biggest-coin choice is not safe under this coin set; DP tries all last-coin choices and keeps the best.

> **Note:** The `∞` sentinel is load-bearing. It marks "this amount is unreachable," and because `1 + ∞` stays effectively `∞`, unreachable states can never masquerade as cheap solutions. In code, use a sentinel like `amount + 1` (guaranteed larger than any real answer) to avoid integer-overflow on `1 + INT_MAX`.

```mermaid
flowchart LR
  A["Brute-force recursion<br/>(correct, exponential)"] --> B["Add memo cache<br/>(top-down, O(states))"]
  B --> C["Tabulate bottom-up<br/>(iterative, no stack)"]
  C --> D["Roll the array<br/>(O(1)/O(width) space)"]
```

## Variations & Alternatives

**Top-down vs bottom-up — pick deliberately.** Memoization wins when the reachable state space is *sparse* (you'd waste time filling a huge table of never-visited cells) or when the transition order is awkward to linearize. Tabulation wins when you want space compression (rolling arrays are natural on a table, painful on a recursion) or need to avoid deep recursion stacks. Many interviewers accept either but then push you from one to the other.

**DP vs greedy.** Greedy commits to a locally optimal choice and never reconsiders; it's correct only when a *matroid/exchange argument* guarantees the local choice is globally safe (Coin Change with canonical currency, activity selection). When you can't prove that, DP's "try all choices, keep the best" is the safe fallback. Coin Change is the canonical cautionary tale of greedy failing where DP succeeds.

**DP vs divide & conquer.** Same optimal-substructure DNA; the fork is overlap. No overlap → D&C (merge sort, quickselect). Overlap → memoize/tabulate.

**Where DP is overkill.** If a problem has a closed form, prefer it: Climbing Stairs is Fibonacci (Binet's formula or fast-doubling), and Unique Paths is the binomial `C(m+n-2, m-1)` — mentioning the closed form after giving the DP shows range.

## Where It Shows Up in Interviews

These are the calibration problems — if you can't do these cold, deeper DP families ([1D DP](/courses/dsa-daa/dynamic-programming/one-dimensional-dp/), [knapsack](/courses/dsa-daa/dynamic-programming/knapsack-family/), [grid DP](/courses/dsa-daa/dynamic-programming/grid-dp/)) will crumble.

- **Climbing Stairs** (LC 70): `ways(i) = ways(i-1) + ways(i-2)`; O(n) time, O(1) space with two variables. The "hello world" of DP.
- **Fibonacci Number** (LC 509): identical recurrence; use it to *demonstrate* the full memo → table → two-variable progression on demand.
- **Min Cost Climbing Stairs** (LC 746): `dp[i] = cost[i] + min(dp[i-1], dp[i-2])`; the optimization sibling of Climbing Stairs (swap `sum` for `min`).
- **Coin Change** (LC 322): min-coins over "which coin last"; O(amount × coins) time, O(amount) space. Greedy fails here — the headline lesson.
- **Unique Paths** (LC 62): 2D grid DP `dp[r][c] = dp[r-1][c] + dp[r][c-1]`; O(mn) or the binomial closed form. Your on-ramp to [grid DP](/courses/dsa-daa/dynamic-programming/grid-dp/).

The signature live sequence is: *"solve it recursively" → "now memoize it" → "make it iterative (tabulate)" → "reduce the space."* Each stage is a checkpoint you can bank — get to a correct memoized solution and you've already passed the core bar.

## Trade-offs & Failure Modes

- **Under-specified state.** The number-one bug. If the recurrence won't close, you dropped a dimension — add the missing variable rather than patching symptoms.
- **Iteration-order bugs in tabulation.** Reading a cell before it's computed. Always verify that every index your transition *reads* is strictly earlier in your fill order (this is what dictates 0/1-knapsack's reverse capacity loop — see [knapsack](/courses/dsa-daa/dynamic-programming/knapsack-family/)).
- **Forgotten or wrong base cases.** The corner poisons the whole table. Enumerate the smallest states explicitly.
- **Integer overflow in counting DPs.** `sum` grows fast; use 64-bit or the required modulus, and never do `1 + INT_MAX` for optimization sentinels — pick a safe large sentinel like `amount + 1`.
- **Pseudo-polynomial complexity.** `O(amount × coins)` is polynomial in the *value* of `amount`, not its bit-length. Fine at interview constraints; say the caveat aloud so nobody thinks you missed it.
- **Recursion depth.** Deep top-down on a long chain can stack-overflow; tabulation sidesteps it.

## Interview Follow-up Questions

**"How do you find the state for a DP you've never seen?"**
Write the brute-force recursion, then look at which arguments change between recursive calls — those are your state dimensions. Confirm completeness by checking that two paths reaching the same state never need different futures.

**"What's the difference between optimal substructure and overlapping subproblems, and why do you need both?"**
Optimal substructure lets you build the answer from sub-answers (needed for any recursive decomposition); overlapping subproblems means those sub-answers repeat, so caching them pays off. Without overlap, DP degenerates to plain divide-and-conquer.

**"Your solution is memoized recursion — convert it to bottom-up and justify the loop order."**
Fill states in a topological order of the dependency DAG so every cell you read is already computed; for Coin Change that's increasing `amount`, because `dp[a]` depends on `dp[a-c]` with `a-c < a`.

**"Why does greedy fail on Coin Change but work for making change with US coins?"**
US denominations are *canonical* — the biggest-coin-first choice is provably safe. Arbitrary coin sets (like {1,3,4}) break that exchange argument, so you must try all last-coin choices, which is exactly what DP does.

**"Your table is O(n) space — can it be O(1), and when is that not worth doing?"**
If the transition only reaches back a bounded window, keep just that window (two scalars for Fibonacci). It's not worth it when you need the full table for path reconstruction, or when the compression obscures the code with no memory pressure to justify it.

**"How do you recover the actual solution, not just its cost?"**
Store a parent/choice pointer per state (which coin/decision was optimal) and walk it back from the final state, or re-derive the choice by checking which predecessor achieved the recorded optimum. Note this forces you to keep the full table, undoing space optimization.

**"Is O(amount × coins) polynomial?"**
It's *pseudo*-polynomial: polynomial in the numeric value of `amount`, exponential in its number of bits. Acceptable at interview constraints, but flag it — the general subset-sum/knapsack framing is NP-hard.

## Resources

- [MIT 6.006 — Dynamic Programming (Lectures 19–22)](https://ocw.mit.edu/courses/6-006-introduction-to-algorithms-spring-2020/) — Erik Demaine's "five easy steps" (subproblems, guess, recurrence, order, solve) is the cleanest state-finding framework taught anywhere.
- [CP-Algorithms — Dynamic Programming intro](https://cp-algorithms.com/dynamic_programming/intro-to-dp.html) — concise reference on subproblem design and transition derivation.
- [Competitive Programmer's Handbook (Laaksonen), Ch. 7 — Dynamic Programming](https://cses.fi/book/book.pdf) — free PDF; the coin-problem walkthrough mirrors this chapter's memo → table progression exactly.
- [NeetCode — Climbing Stairs](https://www.youtube.com/watch?v=Y0lT9Fck7qI) — animates the memo → two-variable compression on the canonical starter.
- [LeetCode Coin Change editorial](https://leetcode.com/problems/coin-change/editorial/) — reference top-down and bottom-up side by side, with the sentinel handling spelled out.
- [Errichto — Introduction to DP (YouTube)](https://www.youtube.com/watch?v=YBSt1jYwVfU) — a strong competitive-programmer's derivation of "what is a state" from first principles.
- [LeetCode Explore — Dynamic Programming card](https://leetcode.com/explore/learn/card/dynamic-programming/) — a structured problem ladder from Climbing Stairs upward for spaced practice.
