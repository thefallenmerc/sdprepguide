---
title: "Interval Scheduling & Greedy Classics"
description: "Earliest-finish scheduling, Jump Game, Gas Station, Task Scheduler, and Candy — the greedy canon with the arguments that justify each."
order: 4
status: stub
chapterType: concept
difficulty: intermediate
tags: [greedy, scheduling, intervals]
---

## What & Why

- A tour of the greedy problems every loop draws from — each with a one-line correctness argument you can say out loud
- The pairing with module 1: this chapter is the applied side of exchange arguments

## How It Works

- Earliest finish time first: Non-overlapping Intervals and Maximum Number of Events — keep the choice that constrains the future least
- Reachability greedy: Jump Game's running max reach; Jump Game II's implicit BFS layers
- Gas Station: restart-after-failure and the total-surplus feasibility argument

## Variations & Alternatives

- Task Scheduler: frame-filling around the most frequent task, formula vs simulation with a heap
- Candy's two-pass sweep; Assign Cookies and Boats to Save People as sort-then-two-pointers greedies
- Heap-assisted greedy: Minimum Number of Refueling Stops (retroactively take the best skipped option)

## Where It Shows Up in Interviews

- Jump Game and Gas Station as frequent mediums where the greedy insight is the entire problem
- Partition Labels — greedy over last-occurrence indexes

## Trade-offs & Failure Modes

- Each classic has a seductive wrong greedy (sort by start, largest jump first) — know the counterexamples
- Simulation timeouts when a closed-form or heap-based greedy was intended (Task Scheduler at scale)

## Interview Follow-up Questions

- "State in one sentence why earliest-finish-first is optimal"
- "Why does a single pass suffice for Gas Station instead of trying every start?"

## Resources

- Curated greedy problem ladders with correctness sketches per problem
- Editorials on Minimum Number of Refueling Stops' heap-greedy hybrid
