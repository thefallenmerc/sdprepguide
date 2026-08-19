---
title: "Merging & Reordering"
description: "Merge Two Sorted Lists up to Merge k Sorted Lists (heap vs divide-and-conquer), Reorder List, Add Two Numbers, and Partition List — the splice-based surgeries where linked lists beat arrays."
order: 3
status: complete
chapterType: concept
difficulty: intermediate
tags: [linked-list, merge, sorting, heap, divide-and-conquer, dummy-node]
companies: [Amazon, Google, Microsoft, Meta, Uber]
---

## What & Why

Merging is the linked list's home-turf advantage. Splicing a node into a growing result is **O(1)** — flip one `next` pointer — where an array would shift elements to make room. So problems that combine or rearrange sorted sequences map naturally onto lists, and interviewers use them to test two things: fluency with the **dummy-node build pattern**, and **decomposition** of composite problems into known primitives (find-middle, reverse, merge).

The recognition trigger: **you are combining sorted lists, interleaving them, or rearranging a list into a new order by relinking existing nodes.** The universal building block is a `dummy` "tail-builder": keep a `tail` pointer, always append to `tail.next`, advance `tail`, and return `dummy.next`.

> **Interview tip:** Every merge/reorder answer starts with `dummy = Node(0); tail = dummy`. Saying "I'll build the result off a dummy node so I never special-case the first append" up front signals you've done this before.

## How It Works

### Merge Two Sorted Lists (LeetCode 21)

Walk both lists, always splicing the smaller head onto the result tail; when one runs out, append the other wholesale.

```
function merge(a, b):
    dummy = Node(0); tail = dummy
    while a and b:
        if a.val <= b.val:
            tail.next = a; a = a.next
        else:
            tail.next = b; b = b.next
        tail = tail.next
    tail.next = a if a else b     # attach the non-empty remainder
    return dummy.next
```

Use `<=` (not `<`) to keep the merge **stable** — equal elements retain their input order, which matters when the follow-up is "make it a stable sort." O(n + m) time, O(1) extra space. The recursive form is elegant but O(n + m) stack.

### Merge k Sorted Lists (LeetCode 23) — three strategies

This problem is famous precisely because it invites a strategy discussion. Let `N` be the total number of nodes across all `k` lists.

```mermaid
flowchart TB
  subgraph Heap["Min-heap of heads"]
    H["pop min, push its next<br/>O(N log k)"]
  end
  subgraph DC["Divide & conquer"]
    P["pair up lists,<br/>merge, halve k each round<br/>O(N log k)"]
  end
```

| Strategy | Time | Space | Notes |
| --- | --- | --- | --- |
| Sequential (merge one at a time) | O(N·k) | O(1) | Each of `k` merges re-walks the growing accumulator |
| Min-heap of the `k` current heads | O(N log k) | O(k) | Pop min, push its successor; heap size ≤ k |
| Pairwise divide & conquer | O(N log k) | O(log k) stack (or O(1) iterative) | Merge lists in pairs, halving count each round |

**Why heap is O(N log k), not O(N·k·log k):** each of the `N` nodes is pushed and popped from the heap exactly once, and each heap operation costs `log(heap size) ≤ log k`. Total heap work is `N · log k`. The `k` in the log — not multiplied out front — is the whole point.

**Why divide & conquer is also O(N log k):** there are `log k` rounds (the number of lists halves each round). In every round, each of the `N` nodes is touched by exactly one merge, so each round is O(N). Total: `N · log k`. Same asymptotics as the heap, different constants.

```
# Heap approach
function mergeK(lists):
    heap = MinHeap()                      # keyed by node.val
    for node in heads(lists): if node: heap.push(node)
    dummy = Node(0); tail = dummy
    while heap not empty:
        node = heap.pop()
        tail.next = node; tail = node
        if node.next: heap.push(node.next)
    return dummy.next

# Divide & conquer
function mergeK(lists):
    if lists empty: return null
    while len(lists) > 1:
        merged = []
        for i in 0..len(lists) step 2:
            b = lists[i+1] if i+1 < len(lists) else null
            merged.append(mergeTwo(lists[i], b))
        lists = merged
    return lists[0]
```

The iterative divide-and-conquer above needs no recursion and no heap library — often the **fastest to code correctly in 15 minutes**, which is why many candidates prefer it over the heap when the language's heap API is clunky (see the deeper treatment in [k-Way Merge](/courses/dsa-daa/heaps-and-greedy/k-way-merge/)).

### Reorder List (LeetCode 143)

Transform `L0 → L1 → … → Ln-1 → Ln` into `L0 → Ln → L1 → Ln-1 → …`. This is the archetypal **composite**: three independent, individually-testable steps.

1. **Find the middle** with fast/slow ([Fast & Slow Pointers](/courses/dsa-daa/linked-lists/fast-and-slow-pointers/)).
2. **Reverse the second half** in place ([Reversal Patterns](/courses/dsa-daa/linked-lists/reversal-patterns/)).
3. **Alternate-merge** the two halves.

```
function reorder(head):
    if not head or not head.next: return
    # 1. middle (first-middle so first half >= second half)
    slow = head; fast = head
    while fast.next and fast.next.next:
        slow = slow.next; fast = fast.next.next
    # 2. reverse second half
    second = reverse(slow.next); slow.next = null
    # 3. weave
    first = head
    while second:
        n1 = first.next; n2 = second.next
        first.next = second; second.next = n1
        first = n1; second = n2
```

Test each step in isolation before weaving — that decomposition discipline is what the problem grades.

### Add Two Numbers (LeetCode 2)

Digits are stored least-significant-first, so you can add left to right with a running `carry` — a **merge-shaped traversal** with arithmetic instead of comparison.

```
function addTwo(a, b):
    dummy = Node(0); tail = dummy; carry = 0
    while a or b or carry:
        s = carry + (a.val if a else 0) + (b.val if b else 0)
        carry = s // 10
        tail.next = Node(s % 10); tail = tail.next
        a = a.next if a else null
        b = b.next if b else null
    return dummy.next
```

The loop condition `a or b or carry` handles unequal lengths *and* a final carry (e.g., `5 + 5 = 10`) in one clause. For **Add Two Numbers II** (most-significant-first), either reverse both inputs first or push onto two stacks.

### Partition List (LeetCode 86)

Split around a value `x` into a "less" chain and a "≥" chain using **two dummy heads**, then concatenate. Stable — original relative order preserved.

```
function partition(head, x):
    lessD = Node(0); less = lessD
    geD = Node(0); ge = geD
    while head:
        if head.val < x: less.next = head; less = head
        else: ge.next = head; ge = head
        head = head.next
    ge.next = null              # terminate! or you get a cycle
    less.next = geD.next
    return lessD.next
```

## Variations & Alternatives

- **Sort List (LeetCode 148)** — merge sort on a list: split at the middle, recursively sort halves, merge. O(n log n) time. The naive recursion is O(log n) stack; the **true O(1)-space** answer is bottom-up merge sort with increasing run sizes 1, 2, 4, … — a classic follow-up.
- **Odd Even Linked List (LeetCode 328)** — the same two-chain split pattern as Partition List, but by index parity rather than value.
- **Merge in place vs. copy** — because we splice existing nodes, all of the above are O(1) extra space (excluding output). Reaching for a value array first is a valid clarity pass but concedes the list's advantage.

## Where It Shows Up in Interviews

- **Merge k Sorted Lists** as the canonical heap-vs-divide-and-conquer discussion — expect "which would you code, and why?"
- **Reorder List** as a decomposition test: can you name and sequence the three sub-problems?
- **Add Two Numbers** as an early-round warm-up, with the II variant as the "no extra space / no stack" escalation.
- **Sort List** when the interviewer wants O(n log n) with the O(1)-space bottom-up follow-up.

## Trade-offs & Failure Modes

- **Forgetting to terminate the tail.** In Partition List, Odd Even, and any two-chain split, the final chain's `next` must be set to null. Skip it and you leave a dangling pointer into the other chain — a **phantom node or an infinite cycle**.
- **Heap vs pairwise: same big-O, different risk.** The heap needs a correct comparator on nodes and careful push-of-successor; divide & conquer needs correct pairing and an odd-count guard. Pick the one you can write bug-free under time pressure.
- **Sequential merge is a trap.** Merging one list into an accumulator `k` times is O(N·k) because you re-walk the growing result each time — noticeably worse for large `k`.
- **Reorder List middle choice.** Use the first-middle split so the first half is ≥ the second; otherwise the weave leaves a stray node or mis-terminates.
- **Add Two Numbers carry-out.** A final carry (99 + 1) needs the `or carry` clause; forgetting it drops the leading digit.

> **Deep dive:** Merge k lists is the in-memory shadow of **external merge sort** — the k-way merge that combines sorted runs too large for RAM, used by databases for `ORDER BY` on disk-spilled data. Naming that connection ("this is the k-way merge step of external sort") is a strong HLD-adjacent signal.

## Interview Follow-up Questions

**"Why is Merge k Sorted Lists with a heap O(N log k) and not O(N·k·log k)?"**
Each of the `N` nodes is pushed and popped exactly once, and the heap never exceeds `k` elements, so each operation is `log k`. Total is `N · log k`. There is no extra factor of `k`.

**"Which of the three k-way strategies would you code in 15 minutes, and why?"**
Iterative pairwise divide & conquer — it needs only a two-list merge helper and a halving loop, no heap library or comparator, and it's the least error-prone while matching the heap's O(N log k).

**"Make Sort List use O(1) extra space."**
Switch from top-down recursion (O(log n) stack) to **bottom-up merge sort**: iterate run sizes 1, 2, 4, …, splitting and merging adjacent runs with pointer bookkeeping. No recursion, O(1) space.

**"Add Two Numbers where digits are most-significant-first — no reversing allowed."**
Push both lists onto two stacks, then pop in tandem building the result from the least-significant end with carry, prepending each new digit. That gives MSB-first output without reversing the inputs.

**"Your merge produced a cycle — what happened?"**
Almost always a tail not terminated: after a split-and-concatenate you left the second chain's last node pointing back into the first chain. Set the final `next` to null.

**"Merge Two Sorted Lists — keep it stable, and prove it."**
Use `<=` when choosing from list `a`: on ties, `a`'s node is appended first, preserving input order among equal keys. With strict `<`, ties would take from `b` first and reorder equal elements.

## Resources

- [LeetCode 23 Editorial — Merge k Sorted Lists](https://leetcode.com/problems/merge-k-sorted-lists/editorial/) — all three strategies with the complexity derivations.
- [LeetCode 148 Editorial — Sort List](https://leetcode.com/problems/sort-list/editorial/) — top-down and the O(1)-space bottom-up merge sort side by side.
- [LeetCode 143 Editorial — Reorder List](https://leetcode.com/problems/reorder-list/editorial/) — the three-step decomposition spelled out.
- [NeetCode — Merge K Sorted Lists (video)](https://www.youtube.com/watch?v=q5a5OiGbT6Q) — heap and divide-and-conquer walkthroughs with runtime intuition.
- [External merge sort — Wikipedia](https://en.wikipedia.org/wiki/External_sorting) — where k-way merge shows up in real database query execution.
