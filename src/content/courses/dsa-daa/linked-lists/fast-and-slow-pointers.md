---
title: "Fast & Slow Pointers"
description: "Floyd's tortoise and hare: cycle detection with a proof, the cycle-entry math, middle-of-list, nth-from-end, and the surprise reuse in Find the Duplicate Number."
order: 1
status: complete
chapterType: concept
difficulty: beginner
tags: [linked-list, fast-slow-pointers, cycle-detection, floyd, two-pointers]
companies: [Amazon, Google, Microsoft, Meta, Bloomberg]
---

## What & Why

A whole family of linked-list questions asks a *structural* question — "is there a cycle?", "where is the middle?", "what is the k-th node from the end?" — that looks like it needs two passes or an auxiliary set. Run **two pointers at different speeds** and every one of them collapses to a single pass in **O(1) extra space**.

The mental model: if a slow pointer takes one step per tick and a fast pointer takes two, the gap between them changes by exactly one each tick. That single fact powers everything below — the fast pointer laps the slow one inside a cycle, sits exactly one node ahead when you want the middle, and stays a fixed offset ahead when you want "k-th from the end."

> **Interview tip:** The naive answer to cycle detection is a `HashSet` of visited nodes — O(n) time *and* O(n) space. It is correct and worth stating in one sentence. Then say "but we can do it in O(1) space with Floyd's algorithm" and pivot. Naming the space win unprompted is the senior signal.

The pattern's recognition trigger: **you are walking a linked list (or an implicit "next" function) and need a position defined relative to the structure — a meeting point, a midpoint, or a fixed offset — without extra memory.**

## How It Works

### Cycle detection (Floyd's tortoise and hare)

```mermaid
flowchart LR
  A[1] --> B[2] --> C[3] --> D[4] --> E[5]
  E --> C
```

Move `slow` one node and `fast` two nodes per iteration. If the list ends (`fast` or `fast.next` becomes null), there is no cycle. If there is a cycle, `fast` eventually catches `slow` **from behind** — they meet.

```
function hasCycle(head):
    slow = head
    fast = head
    while fast != null and fast.next != null:
        slow = slow.next
        fast = fast.next.next
        if slow == fast:
            return true
    return false
```

**Why must they meet?** Once both pointers are inside the cycle, consider the gap (fast's lead over slow, measured going forward around the loop). Each tick fast gains one step on slow, so the gap shrinks by exactly 1 every iteration. A quantity that decreases by 1 each step and lives in the finite set `0..cycleLength-1` must hit 0 — that is the meeting. Fast can never "jump over" slow, because the gap passes through every integer including 0; it cannot skip from 1 to -1 without being 0 in between.

### Finding the cycle entry (Linked List Cycle II)

This is the part interviewers actually care about. Let:

- `L` = distance from head to the cycle entry,
- `C` = cycle length,
- `k` = distance from the entry to the meeting point (measured forward).

When they meet, slow has traveled `L + k` and fast has traveled `L + k + n·C` for some integer `n` (fast went around `n` extra full loops). Fast moved exactly twice slow's distance:

```
2(L + k) = L + k + n·C
      L + k = n·C
          L = n·C − k
```

So **L equals a whole number of cycle lengths minus k**. Reset one pointer to `head`, keep the other at the meeting point, and advance both **one step at a time**. After `L` steps the head-pointer reaches the entry; the other pointer travels `L = n·C − k` steps from the meeting point, which lands it exactly at the entry too (it completes the remaining `C − k` of its loop and `n−1` extra loops). They meet **at the cycle entry**.

```
function detectCycleStart(head):
    slow = fast = head
    while fast and fast.next:
        slow = slow.next
        fast = fast.next.next
        if slow == fast:            # phase 1: find meeting point
            p = head
            while p != slow:        # phase 2: walk to entry
                p = p.next
                slow = slow.next
            return p
    return null
```

> **Deep dive:** The proof only needs that fast moves at *twice* slow's speed. A 3× fast pointer also detects a cycle but breaks the elegant `L = n·C − k` identity, so the entry-finding trick no longer works with a plain reset. This is why "why speed 2 specifically?" is a favorite probe.

### Middle of the list

Start both at `head`; when `fast` reaches the end, `slow` sits at the middle.

```
slow = fast = head
while fast and fast.next:
    slow = slow.next
    fast = fast.next.next
return slow
```

The subtlety is *which* middle for even length. With this loop condition and both starting at `head`, a 4-node list `[1,2,3,4]` leaves `slow` at node 3 (the **second** middle). If you need the first middle, start `fast = head.next` or use condition `while fast.next and fast.next.next`. State your choice out loud — "I'm returning the second of the two middles" — because Reorder List needs the second and some split problems need the first.

### Nth node from the end

Give `fast` a head start of `n` nodes, then advance both until `fast` falls off the end. `slow` lands `n` from the end. Use a dummy node before `head` so deleting the actual head is not a special case.

```
dummy = Node(0); dummy.next = head
slow = fast = dummy
repeat n times: fast = fast.next
while fast.next:
    slow = slow.next
    fast = fast.next
slow.next = slow.next.next     # slow is the node BEFORE the target
return dummy.next
```

## Variations & Alternatives

The pattern generalizes the moment "next" becomes a *function* rather than a pointer.

- **Find the Duplicate Number (LeetCode 287).** An array of `n+1` integers in `[1,n]` defines a function `x → nums[x]`. Because a value repeats, following `i → nums[i]` from index 0 forms a sequence that must eventually cycle, and the **cycle entry is the duplicate**. Run Floyd's on `nums[i]` as the "next" pointer — O(n) time, O(1) space, and it doesn't mutate the array (unlike the mark-negative trick).
- **Happy Number (LeetCode 202).** Iterate "replace n by the sum of squares of its digits." The sequence either reaches 1 or loops forever; cycle detection over that function decides which.
- **Palindrome Linked List (LeetCode 234).** Find the middle with fast/slow, reverse the second half in place (see [Reversal Patterns](/courses/dsa-daa/linked-lists/reversal-patterns/)), compare the two halves node by node, optionally restore. O(n) time, O(1) space versus the easy O(n)-space "dump values into an array."

| Approach | Time | Space | When to use |
| --- | --- | --- | --- |
| HashSet of visited nodes | O(n) | O(n) | You'll say it, then reject it |
| Floyd fast/slow | O(n) | O(1) | The expected optimal |
| Reverse-half (palindrome) | O(n) | O(1) | Palindrome, if allowed to mutate |
| Array copy (palindrome) | O(n) | O(n) | Cannot mutate / clarity pass |

## Where It Shows Up in Interviews

- **Cycle detection as a warm-up**, with the real question being Cycle II's entry point and the distance proof. Many interviewers grade on whether you can *derive* `L = n·C − k`, not just recite the reset trick.
- **Reorder List (LeetCode 143)** opens with "find the middle," then reverse, then merge — fast/slow is step one of a three-step composite (covered in [Merging & Reordering](/courses/dsa-daa/linked-lists/merging-and-reordering/)).
- **Find the Duplicate Number** as the "make it O(1) space" escalation after a candidate reaches for a hash set or sorting.
- **Middle-of-list and nth-from-end** as 5-minute screens or as sub-steps inside harder problems.

## Trade-offs & Failure Modes

- **Null dereferences.** The universal first-attempt crash is checking `fast.next.next` without first guarding `fast` and `fast.next`. The loop condition **must** be `while fast and fast.next`. Advance fast by two only after both are known non-null.
- **Even vs odd middle.** Decide before you code whether you want the first or second middle, and match the loop condition and pointer initialization to it. Get this wrong and Reorder List splits into unequal halves that mis-merge.
- **Off-by-one on nth-from-end.** The head start is exactly `n`, and you want `slow` to stop at the node *before* the target so you can relink. The dummy node removes the "delete the head" edge case entirely.
- **Assuming a meeting means the head is the entry.** It isn't, unless `L = 0`. You must run phase two.
- **Mutating the input when you shouldn't.** Find-the-Duplicate has an O(1)-space mark-negative variant that corrupts the array; Floyd's does not. Ask whether mutation is allowed.

## Interview Follow-up Questions

**"Prove the two pointers must meet inside a cycle — why can't fast skip over slow?"**
Once both are in the cycle, fast's forward lead over slow decreases by exactly 1 each tick (fast +2, slow +1). That lead is an integer in `[0, C-1]`; decreasing by 1 each step it must pass through 0, and lead 0 is the meeting. It cannot go from 1 to −1 without being 0, so no skipping.

**"Why does resetting one pointer to the head find the cycle entrance?"**
From `2(L+k) = L+k+nC` we get `L = nC − k`. Walking one pointer `L` steps from head and the other `L` steps from the meeting point both land at the entry, because the second pointer completes its remaining `C−k` plus `n−1` full loops.

**"Why fast = 2× and not 3×?"**
Any speed >1 detects a cycle. But the entry-finding identity relies on fast covering exactly twice the distance; at 3× you get `3(L+k) = L+k+nC`, a different relation, and the simple head-reset no longer lands on the entry.

**"How is Find the Duplicate Number a cycle problem when there's no linked list?"**
`i → nums[i]` is an implicit linked list. With values in `[1,n]` and `n+1` slots, some value repeats, meaning two indices point to the same next-node — that convergence creates a cycle whose entry is the duplicate value.

**"Return the middle of an even-length list — which one, and how do you control it?"**
Both-start-at-head with `while fast and fast.next` gives the second middle. To get the first, either start `fast` one node ahead or stop when `fast.next.next` is null. Say which one your caller needs.

**"Do it without a dummy node for Remove Nth From End — what breaks?"**
Deleting the head becomes a special case: after the head start, if `fast` is already null the target *is* the head, so you must handle `return head.next` separately. The dummy folds that into the general path.

## Resources

- [LeetCode 141 Editorial — Linked List Cycle](https://leetcode.com/problems/linked-list-cycle/editorial/) — the canonical Floyd write-up with the HashSet baseline for contrast.
- [LeetCode 142 Editorial — Linked List Cycle II](https://leetcode.com/problems/linked-list-cycle-ii/editorial/) — the entry-point proof laid out with the same `L`, `C`, `k` decomposition.
- [Floyd's Tortoise and Hare — Wikipedia](https://en.wikipedia.org/wiki/Cycle_detection#Floyd's_tortoise_and_hare) — formal treatment plus Brent's algorithm as a faster alternative for function-iteration cycles.
- [Find the Duplicate Number — Keith Schwarz's writeup](https://keithschwarz.com/interesting/code/?dir=find-duplicate) — the classic explanation of why value-as-pointer turns 287 into cycle detection.
- [NeetCode — Linked List Cycle (video)](https://www.youtube.com/watch?v=gBTe7lFR3vc) — a clear whiteboard walkthrough of both phases.
