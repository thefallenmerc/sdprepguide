---
title: "Fast & Slow Pointers"
description: "Floyd's tortoise and hare: cycle detection, cycle entry, middle-of-list, and the surprise application to Find the Duplicate Number."
order: 1
status: stub
chapterType: concept
difficulty: beginner
tags: [linked-list, fast-slow-pointers, cycle-detection]
---

## What & Why

- Two pointers at different speeds answer structural questions — cycles, middles, k-th from end — in one pass, O(1) space
- The alternative (hash set of visited nodes) works but concedes O(n) memory; the pattern is the senior answer

## How It Works

- Linked List Cycle: fast moves 2, slow moves 1 — why they must meet inside a cycle
- Linked List Cycle II: the reset-to-head phase and the distance argument for finding the cycle entry
- Middle of the Linked List and Remove Nth Node From End as the offset applications

## Variations & Alternatives

- Find the Duplicate Number: Floyd's on the value-as-pointer function — no list in sight
- Happy Number: cycle detection over an iterated function instead of nodes
- Palindrome Linked List: middle-find + reverse-second-half + compare

## Where It Shows Up in Interviews

- Cycle detection as a warm-up with the entry-point proof as the real question
- Reorder List's first step (find middle) chaining into reversal patterns

## Trade-offs & Failure Modes

- Even vs odd length: which middle does your loop condition land on?
- Null-checking fast and fast.next — the crash every first attempt hits

## Interview Follow-up Questions

- "Prove the pointers meet — why can't fast skip over slow?"
- "Why does resetting one pointer to head find the cycle entrance?"

## Resources

- Visual proofs of Floyd's algorithm phase two
- Editorials mapping Find the Duplicate Number onto cycle detection
