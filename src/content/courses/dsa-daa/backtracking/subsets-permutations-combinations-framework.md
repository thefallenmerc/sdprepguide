---
title: "Subsets, Permutations & Combinations Framework"
description: "One choose-explore-unchoose template generating Subsets, Permutations, Combination Sum, and their duplicate-handling variants."
order: 1
status: complete
chapterType: concept
difficulty: intermediate
tags: [backtracking, subsets, permutations, combinations]
companies: [Google, Meta, Amazon, Microsoft, Bloomberg]
---

## What & Why

The recognition trigger is simple: *"enumerate every arrangement / selection that satisfies some rule."* The moment a problem asks for **all** subsets, **all** permutations, **all** combinations summing to a target, or **all** ways to partition a string, you are looking at backtracking. There is no cleverer polynomial algorithm — the answer set is exponential, so any correct solution must at least touch every answer. The entire skill is generating each answer *exactly once*, cheaply, without corrupting shared state.

Every one of these problems is the same three-line skeleton — **choose, explore, unchoose** — wrapped around a single decision that changes per problem: *what choices remain at this level of the tree?* Once you internalize that, "Combination Sum II" stops being a new problem and becomes "Combination Sum plus a duplicate-skip line."

| Shape | Choice set at each level | Order matters? | Reuse an element? | Size |
|-------|--------------------------|----------------|-------------------|------|
| **Subsets** | include or exclude `a[i]` | no | no | 2ⁿ |
| **Combinations** | pick any index `> last` | no | no | C(n,k) |
| **Combination Sum** | pick any index `≥ i` | no | yes (same index) | varies |
| **Permutations** | any *unused* element | yes | no | n! |

> **Interview tip:** Say the shape out loud before you code — "this is subsets, so I'll use a start-index loop and record at every node." Naming it signals pattern fluency and forces you to pick the right choice set before you write the loop bound.

## How It Works

The universal template. `path` is the partial answer being built; `choices(state)` yields the legal moves at this node; recording happens either at every node (subsets) or only at leaves (permutations).

```text
function backtrack(state, path, result):
    if is_solution(state, path):
        result.add(copy(path))        # COPY — see failure modes
        if is_leaf: return
    for choice in choices(state):
        make(choice)      into path and state    # CHOOSE
        backtrack(next_state, path, result)       # EXPLORE
        undo(choice)      from path and state     # UNCHOOSE
```

The `undo` restoring state to exactly what it was before `make` is the load-bearing line. Skip it and every sibling branch inherits the last branch's garbage.

### Subsets — the start-index loop

For **Subsets** (LC 78), the choice at index `start` is "which element do I add next, from `start` onward." Recording at *every* node — not just leaves — collects all 2ⁿ subsets.

```text
function subsets(nums, start, path, result):
    result.add(copy(path))               # every node is a valid subset
    for i in range(start, len(nums)):
        path.append(nums[i])             # choose
        subsets(nums, i + 1, path, res)  # explore: i+1 forbids reuse
        path.pop()                       # unchoose
```

The decision tree for `[1,2,3]` — each node is emitted as a subset:

```mermaid
flowchart TD
  R["[ ]"] --> A["[1]"]
  R --> B["[2]"]
  R --> C["[3]"]
  A --> A1["[1,2]"]
  A --> A2["[1,3]"]
  A1 --> A12["[1,2,3]"]
  B --> B1["[2,3]"]
```

Going *down* means "commit to including this element"; going *right* to a sibling means "skip it and try the next." Because `i` only ever increases, no subset is generated twice. Time is O(n · 2ⁿ) (2ⁿ subsets, O(n) to copy each); recursion depth O(n).

### Permutations — the used[] set

For **Permutations** (LC 46), order matters, so the choice at each level is "any element not yet in `path`." Record only at the leaf (when `path` is full).

```text
function permute(nums, path, used, result):
    if len(path) == len(nums):
        result.add(copy(path)); return
    for i in range(len(nums)):
        if used[i]: continue
        used[i] = true; path.append(nums[i])   # choose
        permute(nums, path, used, result)        # explore
        path.pop(); used[i] = false              # unchoose
```

The in-place **swap** variant avoids the `used` array: swap `nums[start]` with each `nums[i≥start]`, recurse on `start+1`, swap back. It is O(1) space beyond recursion but scrambles element order, which matters if the problem wants lexicographic output. Time is O(n · n!).

### Combination Sum — reuse via same index

**Combination Sum** (LC 39) allows reusing a number, so recurse with the *same* index `i` instead of `i+1`; **Combination Sum II** (LC 40) forbids reuse *and* has duplicate inputs, so sort and skip equal siblings:

```text
sort(nums)
function combo(nums, start, remain, path, result):
    if remain == 0: result.add(copy(path)); return
    for i in range(start, len(nums)):
        if i > start and nums[i] == nums[i-1]: continue  # skip dup at SAME level
        if nums[i] > remain: break                        # sorted → prune rest
        path.append(nums[i])
        combo(nums, i, remain - nums[i], path, result)    # i (reuse) or i+1 (no reuse)
        path.pop()
```

The `break` on `nums[i] > remain` is real pruning: because the array is sorted, once one candidate overshoots the remaining target, every later one does too.

## Variations & Alternatives

**Duplicate handling (Subsets II, LC 90 / Permutations II, LC 47).** Sort first, then at each level skip a value equal to its left sibling: `if i > start and nums[i] == nums[i-1]: continue`. The invariant this preserves: among a run of equal values, you may only start a new branch on the *first* still-available one, which forces duplicates to be consumed left-to-right and kills mirror-image trees. For Permutations II the guard is `if used[i] or (i>0 and nums[i]==nums[i-1] and not used[i-1]): continue`.

**Same template, different choice set.** [Letter Combinations of a Phone Number](/courses/dsa-daa/backtracking/word-search-and-pruning/) (LC 17) makes the choice set the letters mapped to a digit; **Palindrome Partitioning** (LC 131) makes it "every prefix that is a palindrome"; **Generate Parentheses** (LC 22) makes it "add `(` if any remain, add `)` if it keeps the prefix valid." None are new algorithms — only new `choices()` functions.

**Iterative / bitmask subsets.** Subsets can be generated without recursion: for `mask` in `0..2ⁿ`, include `nums[j]` where bit `j` of `mask` is set. This is the natural bridge to [bitmask-dp](/courses/dsa-daa/dynamic-programming/bitmask-dp/), where each subset becomes a DP state rather than an emitted answer.

> **Deep dive:** Choosing recursion vs bitmask is about *what you do with each subset*. If you emit it, recursion reads cleaner; if you memoize over it (assignment, TSP), the integer mask is the state key and the loop form wins.

## Where It Shows Up in Interviews

- **Subsets** (LC 78): the start-index template; record at every node. The "hello world" of backtracking.
- **Subsets II** (LC 90): same, plus sort + same-level duplicate skip.
- **Permutations** (LC 46) / **Permutations II** (LC 47): `used[]` array; II adds the `not used[i-1]` duplicate guard.
- **Combinations** (LC 77): choose k of n; prune when remaining elements can't fill the quota.
- **Combination Sum** (LC 39): reuse allowed → recurse on same index; **Combination Sum II** (LC 40): no reuse + duplicates.
- **Palindrome Partitioning** (LC 131): choice set is palindromic prefixes; pairs well with a precomputed `isPalindrome` table.
- **Generate Parentheses** (LC 22): two counters (`open`, `close`) as the constraint on the choice set.
- **Letter Combinations of a Phone Number** (LC 17): Cartesian product via the same skeleton.

For the constraint-heavy cousins (N-Queens, Sudoku) where most branches die early, see [constraint-problems](/courses/dsa-daa/backtracking/constraint-problems/); for grid backtracking with in-place marking, see [word-search-and-pruning](/courses/dsa-daa/backtracking/word-search-and-pruning/).

## Trade-offs & Failure Modes

- **Not copying at the leaf.** `result.add(path)` stores a *reference* to the mutable `path`; every later `pop`/`push` mutates the already-stored answer, and you finish with N copies of an empty list. Always `add(copy(path))`.
- **Wrong duplicate rule.** Skipping when `nums[i] == nums[i-1]` *unconditionally* (across levels, not just siblings) drops valid answers — `[1,1]` legitimately uses both 1s. The guard must be `i > start`, meaning "only skip the second-and-later equal value at *this* level."
- **Forgetting to sort before a duplicate skip.** The same-level skip only works if equal values are adjacent. No sort → duplicates scattered → the rule silently misses them.
- **Reuse index bug.** Recursing on `i+1` when reuse is allowed (or `i` when it isn't) is a one-character error that changes the entire answer set. State the reuse policy before writing that argument.
- **Treating output size as improvable.** There is no sub-exponential algorithm; padding a memo onto pure enumeration wastes time and memory for no gain.

## Interview Follow-up Questions

**"Why does the duplicate skip require sorting first?"**
The rule "skip a value equal to its left sibling" only sees duplicates that are adjacent in the iteration order. Sorting makes equal values adjacent so a single `nums[i] == nums[i-1]` comparison catches them; without it, equal values sit in arbitrary positions and slip through.

**"What's the time complexity, and why is 'it's the output size' the honest answer?"**
Subsets emit 2ⁿ results, permutations n!, each costing O(n) to materialize — so O(n·2ⁿ) and O(n·n!). You cannot beat producing every required answer, so the runtime is output-bound by definition; the interviewer wants you to recognize that, not invent a fake speedup.

**"Subsets vs combinations — what actually changes in the code?"**
Nothing but where you record and the loop bound. Subsets record at every node; combinations of size k record only when `len(path) == k` and can prune when not enough elements remain (`start + (k - len(path)) <= n`).

**"Give the permutation solution in O(1) extra space beyond recursion."**
Use in-place swapping: for `i` from `start`, swap `nums[start]` and `nums[i]`, recurse on `start+1`, swap back. No `used[]` array — the prefix `[0..start)` *is* the used set — at the cost of losing sorted output order.

**"How do you enforce lexicographic output order?"**
Sort the input first and always iterate the choice set in ascending order; for the swap-based permutation, switch to the `used[]` form because swapping destroys the ordering the sort gave you.

**"When would you generate subsets iteratively instead of recursively?"**
When each subset is a *DP state* rather than a final answer — iterate `mask` over `0..2ⁿ` so the subset is already an integer key you can index a memo table with, which is exactly the setup for bitmask DP.

## Resources

- [LeetCode Explore — Recursion II / Backtracking card](https://leetcode.com/explore/learn/card/recursion-ii/470/divide-and-conquer/) — builds the choose/explore/unchoose skeleton from first principles.
- [Subsets editorial](https://leetcode.com/problems/subsets/editorial/) — contrasts the include/exclude and start-index framings side by side.
- [Combination Sum II editorial](https://leetcode.com/problems/combination-sum-ii/editorial/) — the reference for the sort + same-level skip rule.
- [NeetCode — Backtracking playlist](https://neetcode.io/roadmap) — animated decision trees for Subsets, Permutations, and Combination Sum.
- [USACO Guide — Introduction to Complete Search](https://usaco.guide/bronze/intro-complete-search) — framing enumeration as brute force with pruning, with complexity discipline.
