---
title: "Reversal Patterns (k-Group)"
description: "In-place linked-list reversal from the three-pointer dance to Reverse Nodes in k-Group and Reverse Sublist — the dummy-node pointer surgery interviews use to test precision under pressure."
order: 2
status: complete
chapterType: concept
difficulty: intermediate
tags: [linked-list, reversal, pointers, dummy-node, k-group]
companies: [Amazon, Microsoft, Facebook, Adobe, Apple]
---

## What & Why

Linked-list reversal is the purest **pointer-manipulation** test in the interview canon. There is almost no algorithmic insight — the whole difficulty is executing several pointer reassignments in the *right order* without losing the rest of the list. That makes it a favorite: it filters for candidates who can draw four nodes, walk pointers by hand, and keep invariants straight while an interviewer watches.

The recognition trigger is blunt: **you need to flip the direction of `next` links for the whole list, a sub-range `[m, n]`, or every consecutive block of `k` nodes.** Every variant reduces to the same three-pointer core plus wiring to reconnect the reversed piece to its neighbors.

Two ideas do all the heavy lifting:

1. **The three-pointer dance** — `prev`, `curr`, `next` — reverses one link per step.
2. **The dummy (sentinel) node** — a fake node before `head` — so that "the reversed piece starts at the head" stops being a special case.

> **Interview tip:** Before writing any reversal, say: "I'll use a dummy node so head mutation isn't a special case, and I'll save `next` before I overwrite it." Stating those two guards up front pre-empts the two bugs the interviewer is watching for.

## How It Works

### Reverse a whole list — the three-pointer dance

You walk the list once, and at each node you point its `next` *backward* to the node you just came from. The only trick is saving the forward link before you clobber it.

```
function reverse(head):
    prev = null
    curr = head
    while curr != null:
        next = curr.next     # 1. save the rest of the list
        curr.next = prev     # 2. reverse this link
        prev = curr          # 3. advance prev
        curr = next          # 4. advance curr
    return prev              # prev is the new head
```

Trace `1 → 2 → 3`:

```
start:            prev=∅  curr=1 → 2 → 3
after node 1:     ∅ ← 1   prev=1  curr=2 → 3
after node 2:  ∅ ← 1 ← 2  prev=2  curr=3
after node 3:  ∅ ← 1 ← 2 ← 3      curr=∅   → return prev=3
```

**Order is everything.** Step 1 (save `next`) must precede step 2 (overwrite `next`), or you lose the tail forever. This single ordering bug — `curr.next = prev` before saving `curr.next` — is the signature mistake of the entire topic.

**Recursive version.** Elegant but costs O(n) stack:

```
function reverse(head):
    if head == null or head.next == null: return head
    newHead = reverse(head.next)
    head.next.next = head    # the node after me should point back to me
    head.next = null
    return newHead
```

The iterative version is O(1) space; the recursive one is O(n) space from the call stack. When an interviewer says "O(1) space" or "no recursion," they are testing whether you know that difference.

### Reverse a sublist — Reverse Linked List II (positions m to n)

The move is to **anchor before the window**, reverse the window with the three-pointer dance, then splice the reversed segment back between its neighbors. The dummy node makes `m = 1` (reversing from the head) ordinary.

```mermaid
flowchart LR
  D[dummy] --> P[prev/anchor] --> A[node m] --> B[..] --> C[node n] --> T[tail rest]
```

```
function reverseBetween(head, m, n):
    dummy = Node(0); dummy.next = head
    prev = dummy
    repeat m-1 times: prev = prev.next   # prev now sits just before node m

    curr = prev.next                     # curr = node m (stays put, becomes segment tail)
    for i in 1..(n-m):                   # head-insertion: pull each next node to the front
        moved = curr.next
        curr.next = moved.next
        moved.next = prev.next
        prev.next = moved
    return dummy.next
```

The "head-insertion" phrasing is worth internalizing: repeatedly detach the node *after* `curr` and splice it right after `prev`. `prev` and `curr` never move, so the reconnection at both ends is automatic — no separate re-linking step to get wrong.

### Reverse Nodes in k-Group (LeetCode 25)

The hard-round favorite. Reverse each consecutive block of `k` nodes; if the final block has fewer than `k`, **leave it as-is**.

Algorithm:

1. From the current group's anchor (`groupPrev`), walk `k` nodes ahead to find `kth`. If you run off the end, there are fewer than `k` nodes left — stop.
2. Reverse the `k` nodes with the three-pointer dance, bounded by the node after `kth`.
3. Reconnect: the old anchor points to `kth` (new group head); the old group head becomes the new anchor for the next group.

```
function reverseKGroup(head, k):
    dummy = Node(0); dummy.next = head
    groupPrev = dummy
    while true:
        kth = groupPrev
        for i in 1..k:                    # find k-th node from groupPrev
            kth = kth.next
            if kth == null: return dummy.next   # < k nodes left: done
        groupNext = kth.next

        # reverse [groupPrev.next .. kth]
        prev = groupNext
        curr = groupPrev.next
        while curr != groupNext:
            next = curr.next
            curr.next = prev
            prev = curr
            curr = next

        tmp = groupPrev.next              # old head is the new tail of this group
        groupPrev.next = kth             # anchor -> new head
        groupPrev = tmp                  # advance anchor to old head
```

Doing this **iteratively in O(1) space** is the explicit ask; a recursive version is cleaner to write but costs O(n/k) stack, which many interviewers reject.

### The dummy-node idiom, stated once

Any list operation that might change the head — reversing from position 1, deleting the head, inserting before the head, merging — becomes uniform if you allocate `dummy` with `dummy.next = head` and return `dummy.next`. The head is now "just another node" reachable through `dummy`, so there are zero head special cases. Reach for it reflexively.

## Variations & Alternatives

- **Swap Nodes in Pairs (LeetCode 24)** is `reverseKGroup` with `k = 2` and simpler wiring; a good sanity check that your k-group logic is right.
- **Rotate List (LeetCode 61)** and **Odd Even Linked List (LeetCode 328)** are *re-linking*, not reversal — you splice existing nodes into a new arrangement without flipping any `next` direction. Don't over-apply the reversal template.
- **Reverse using a stack** trades O(1) space for O(n) space but can read more clearly under time pressure. Offer it only if asked to relax the space bound.
- **Add Two Numbers II (LeetCode 445)** stores digits most-significant-first. Either reverse both lists, add with carry, reverse the result — or use two stacks. If stacks are disallowed, reverse-add-reverse is the fallback.

## Where It Shows Up in Interviews

- **Reverse Nodes in k-Group** as a hard-round staple, almost always with "iterative only, O(1) space."
- **Reverse Linked List II** as the medium that separates people who truly understand the splice from those who only memorized full-list reversal.
- **Palindrome Linked List** and **Reorder List** use in-place reversal of the second half as a sub-step (see [Fast & Slow Pointers](/courses/dsa-daa/linked-lists/fast-and-slow-pointers/) and [Merging & Reordering](/courses/dsa-daa/linked-lists/merging-and-reordering/)).
- **Add Two Numbers II** when the interviewer bans stacks to force pointer work.

## Trade-offs & Failure Modes

- **Overwriting `next` before saving it.** The single most common bug in the topic. Always `next = curr.next` first.
- **Skipping the dummy node.** Reversing from position 1, or deleting the head, then explodes into special-case branches you'll get subtly wrong. The sentinel eliminates them.
- **Not terminating the reversed segment.** After reversing a sublist or a k-group, the new tail must point to the correct continuation (`groupNext` / the node after the window). Forget it and you get a truncated list or a cycle.
- **k-group with a short final block.** Reversing the last `< k` nodes is wrong — you must detect the short tail *before* reversing and leave it untouched.
- **Recursive when O(1) space was required.** The recursion is fine mathematically but violates the space constraint; know which the interviewer asked for.

> **Pitfall:** After `reverseKGroup`, verify the seam between groups by hand on a 4-node, k=2 example. The bug that survives testing is usually the reconnection where `groupPrev` should advance to the *old* group head, not the new one.

## Interview Follow-up Questions

**"Reverse a list recursively, then tell me the space-cost difference versus iterative."**
Recursive reverse is O(n) time but O(n) space from the call stack (one frame per node); iterative is O(n) time, O(1) space. Prefer iterative whenever space is constrained.

**"How do you verify the reconnection logic without running code?"**
Draw four nodes, label pointers, and single-step the loop, writing the arrow directions after each iteration. Reversal bugs are always visible in a 4-node trace; if the arrows form a valid list at every step, the code is right.

**"In Reverse Nodes in k-Group, how do you leave the last partial group in original order?"**
Before reversing a group, walk `k` nodes from the anchor. If you hit null first, there are fewer than `k` nodes remaining, so return immediately without reversing that block.

**"Why a dummy node? Show me a case that breaks without it."**
Reverse Linked List II with `m = 1`: the segment includes the original head, so after reversing, the head changes and you'd need a special branch to return the new head. With a dummy, `prev` sits on the dummy and the splice is uniform.

**"Reverse only if the list has at least k nodes total, else return it unchanged — one pass constraint?"**
You can't know the length without looking ahead, but you *can* look ahead `k` nodes lazily per group, which is what the k-group loop already does; the partial tail is simply left in place. There's no need for a separate length pass.

**"Swap Nodes in Pairs — do it without reversing values, only pointers."**
It's k-group with `k = 2`: for each pair, detach the second node and splice it before the first, then advance the anchor two nodes. Pointer surgery only, values never touched.

## Resources

- [LeetCode 206 Editorial — Reverse Linked List](https://leetcode.com/problems/reverse-linked-list/editorial/) — iterative and recursive side by side with the space-cost comparison.
- [LeetCode 25 Editorial — Reverse Nodes in k-Group](https://leetcode.com/problems/reverse-nodes-in-k-group/editorial/) — the canonical iterative O(1)-space treatment.
- [LeetCode 92 Editorial — Reverse Linked List II](https://leetcode.com/problems/reverse-linked-list-ii/editorial/) — the head-insertion splice explained with diagrams.
- [NeetCode — Reverse Nodes in k-Group (video)](https://www.youtube.com/watch?v=1UOPsfP85V4) — a slow, pointer-by-pointer whiteboard walkthrough of the seam logic.
- [Sentinel/dummy node pattern — Basecs "Linked Lists" primer](https://medium.com/basecs/whats-a-linked-list-anyway-part-1-d8b7e6508b9d) — why sentinels collapse edge cases across list problems.
