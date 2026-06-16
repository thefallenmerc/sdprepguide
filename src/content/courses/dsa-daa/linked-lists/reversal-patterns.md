---
title: "Reversal Patterns (k-Group)"
description: "In-place reversal from the three-pointer basic to Reverse Nodes in k-Group — the pointer-surgery drills interviews use to test precision."
order: 2
status: stub
chapterType: concept
difficulty: intermediate
tags: [linked-list, reversal, pointers]
---

## What & Why

- In-place reversal is the purest pointer-manipulation test: no algorithmic insight, maximum precision required
- Sub-range and group reversals (k-group) are where careful decomposition separates seniors from grinders

## How It Works

- Reverse Linked List: prev/curr/next three-pointer loop, plus the recursive version and its stack cost
- Reverse Linked List II (positions m to n): dummy node, anchor before the window, splice after reversing
- Reverse Nodes in k-Group: count k ahead, reverse the group, reconnect — and leaving the tail intact when fewer than k remain

## Variations & Alternatives

- Swap Nodes in Pairs as k=2 with simpler wiring
- Rotate List and Odd Even Linked List as adjacent re-linking (not reversal) patterns

## Where It Shows Up in Interviews

- Reverse Nodes in k-Group as a hard-round favorite — often with "iterative only, O(1) space"
- Add Two Numbers II via reverse-add-reverse when stacks are disallowed

## Trade-offs & Failure Modes

- Losing the rest of the list by overwriting next before saving it — the signature bug
- Dummy/sentinel head usage: eliminates head-mutation special cases; forgetting it multiplies edge cases

## Interview Follow-up Questions

- "Do k-group reversal recursively, then tell me the space cost difference"
- "How do you verify the reconnection logic without running code?" (draw 4 nodes, walk pointers)

## Resources

- Frame-by-frame pointer diagrams for k-group reversal
- Write-ups on the dummy-node idiom across list problems
