---
title: "State Machine DP (Stock Problems)"
description: "Modeling holdings as states with transitions: the Best Time to Buy and Sell Stock series unified — cooldown, fees, and k transactions."
order: 7
status: stub
chapterType: concept
difficulty: advanced
tags: [dynamic-programming, state-machine, stock-problems]
---

## What & Why

- The six-problem stock series is one DP: a small automaton (holding / not holding / cooling down) advanced across days
- Drawing the state diagram first turns a confusing family into transition bookkeeping

## How It Works

- Two-state core: hold[i] and cash[i] with buy/sell transitions (Best Time to Buy and Sell Stock II)
- Adding states: cooldown inserts a third node (Stock with Cooldown); fees adjust a transition weight (Stock with Transaction Fee)
- Transaction limits: k as an extra dimension (Stock III with k=2, Stock IV general), and space-compressing the day axis

## Variations & Alternatives

- Stock I as the degenerate single-transaction case — Kadane in disguise
- Beyond stocks: Paint House and Paint Fence as per-position state machines; Student Attendance Record II
- Greedy alternatives where states collapse (Stock II's sum-of-positive-deltas)

## Where It Shows Up in Interviews

- Interviewers ladder the series live: solve II, add cooldown, then "generalize to k transactions"
- State-machine framing is the senior differentiator — it answers all variants with one method

## Trade-offs & Failure Modes

- Initialization of impossible states (holding on day -1) needs -infinity, not zero
- Stock IV's k ≥ n/2 special case: unlimited transactions — skip the k dimension or blow up memory

## Interview Follow-up Questions

- "Draw the state diagram for cooldown before coding — what are the nodes and edges?"
- "Why does k ≥ n/2 make the problem equivalent to unlimited transactions?"

## Resources

- The famous unified stock-series write-ups (one framework, six problems)
- State-diagram-first tutorials for automaton DPs
