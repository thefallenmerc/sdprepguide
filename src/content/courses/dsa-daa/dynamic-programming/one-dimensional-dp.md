---
title: "1D DP (House Robber Family)"
description: "Linear-scan DP with a take/skip decision per index: House Robber and its circular variant, Decode Ways, Word Break, and Delete and Earn — compressed to O(1) space."
order: 2
status: complete
chapterType: concept
difficulty: intermediate
tags: [dynamic-programming, 1d-dp, house-robber, word-break, decode-ways]
companies: [Amazon, Google, Microsoft, Adobe, Uber]
---

## What & Why

One-dimensional DP is the most common DP shape in interviews: you walk a single index `i` from left to right, and at each position you make a **constant-size decision** using a **constant number of earlier answers**. That gives O(n) time, and because each state looks back only a fixed distance, you can almost always compress the table down to O(1) space with a couple of rolling variables.

The whole family is a reskin of one question asked at every index: *do I take the thing at `i` (and pay the cost of what taking it forbids), or skip it (and inherit the best answer so far)?* House Robber is the archetype; Decode Ways, Word Break, and Delete and Earn are the same skeleton with a different decision menu.

The skill that actually separates candidates is **defining the state in one English sentence before writing any recurrence** — see [dp-foundations](/courses/dsa-daa/dynamic-programming/dp-foundations/) for the general method. In 1D DP the state is almost always one of two conventions, and mixing them is the classic bug:

| Convention | Meaning of `dp[i]` | Base case lives at |
|------------|--------------------|--------------------|
| **Prefix** | best answer for the first `i` elements (`nums[0..i-1]`) | `dp[0]` = empty-prefix answer |
| **Index** | best answer *ending at or considering* index `i` | `dp[0]` = answer for `nums[0]` |

> **Interview tip:** Say your convention out loud: *"`dp[i]` is the max loot considering houses `0..i`."* It costs one sentence and it eliminates half of all off-by-one errors before they happen.

## How It Works

### House Robber (LC 198) — the template

You cannot rob two adjacent houses. Maximize total loot.

**State:** `dp[i]` = max money robbing among houses `nums[0..i]`. At house `i` you either **skip** it (inherit `dp[i-1]`) or **rob** it (take `nums[i]` plus the best from two houses back, `dp[i-2]`, since `i-1` is now forbidden):

```text
dp[i] = max(dp[i-1],  dp[i-2] + nums[i])
        └ skip i ┘    └──── rob i ─────┘
base: dp[0] = nums[0];  dp[1] = max(nums[0], nums[1])
```

```mermaid
flowchart LR
  A["house i"] -->|"skip"| B["dp[i-1]"]
  A -->|"rob"| C["dp[i-2] + nums[i]"]
  B --> D["dp[i] = max(...)"]
  C --> D
```

**Memo → table → two variables.** The top-down memo caches `f(i)` keyed by index. The bottom-up table fills `dp[0..n-1]` left to right. But `dp[i]` only ever reads `dp[i-1]` and `dp[i-2]`, so keep just those two:

```text
prev2 = 0            # dp[i-2], "best up to two houses back"
prev1 = 0            # dp[i-1]
for x in nums:
    cur   = max(prev1, prev2 + x)
    prev2 = prev1
    prev1 = cur
return prev1         # O(n) time, O(1) space
```

Starting both at 0 handles empty input and the first two houses uniformly — a clean trick that avoids special-casing `dp[0]` and `dp[1]`.

**Path reconstruction ("return which houses you robbed").** The rolling variables throw away the decisions, so keep the full `dp[]` array and walk it backward: at each `i`, if `dp[i] != dp[i-1]` you must have robbed `i`, so record it and jump to `i-2`; otherwise you skipped, step to `i-1`. This backward trace is O(n) and is the standard answer when the interviewer wants the *solution*, not just its value.

### House Robber II (LC 213) — the circular reduction

Houses are in a **circle**, so house `0` and house `n-1` are now adjacent. The clean move is a **reduction, not new machinery**: house 0 and house n-1 can never both be robbed, so the optimal answer either excludes house 0 or excludes house n-1. Run the linear robber twice and take the max:

```text
if n == 1: return nums[0]
return max(rob_linear(nums[0 .. n-2]),   # drop the last house
           rob_linear(nums[1 .. n-1]))   # drop the first house
```

Why does this cover every case? Any valid selection falls into at least one of the two windows: if it doesn't rob house 0 it fits in `nums[1..n-1]`; if it doesn't rob house n-1 it fits in `nums[0..n-2]`. The only selection excluded by *both* windows would rob both endpoints — which the adjacency forbids. So no optimal solution is lost. Still O(n) time, O(1) space.

### Decode Ways (LC 91) — position DP with branching

`'A'..'Z'` map to `"1".."26"`. Count how many ways a digit string decodes.

**State:** `dp[i]` = number of ways to decode the first `i` characters (**prefix** convention). Two transitions merge into `dp[i]`:

```text
dp[i] += dp[i-1]   if s[i-1]        is a valid 1-digit code ('1'..'9')
dp[i] += dp[i-2]   if s[i-2..i-1]   is a valid 2-digit code ("10".."26")
base: dp[0] = 1    (one way to decode the empty string)
```

The zeros are where submissions die:

| Substring | Valid? | Reason |
|-----------|--------|--------|
| `"0"` alone | ✗ | no letter maps to 0; a lone `'0'` contributes nothing |
| `"10"`, `"20"` | ✓ | valid **two-digit** codes (10, 20) |
| `"30"`, `"40"`… | ✗ | > 26, and `'0'` can't stand alone → total decodings = 0 |
| `"06"` | ✗ | leading zero is not a valid two-digit code |

> **Pitfall:** The single-digit branch must reject `'0'` (`s[i-1] != '0'`), and the two-digit branch must accept only `"10".."26"`. A string like `"100"` decodes to **0** ways because the trailing `"00"` can be split neither way — get your guards right and this falls out automatically.

### Word Break (LC 139) — dictionary scan DP

Can `s` be segmented into a space-separated sequence of dictionary words?

**State:** `dp[i]` = `true` if `s[0..i-1]` (first `i` chars) can be fully segmented. Transition: `s[0..i-1]` is breakable if there's a split point `j` where the prefix `s[0..j-1]` is breakable *and* the tail `s[j..i-1]` is a dictionary word:

```text
dp[0] = true
for i in 1..n:
    for j in 0..i-1:
        if dp[j] and s[j..i-1] in dict:
            dp[i] = true; break
return dp[n]
```

**Complexity: O(n² · L).** The outer `i` and inner `j` loops give O(n²) substring boundaries; each `s[j..i-1] in dict` check costs O(L) to build/hash the substring of length up to `L` (or a Trie walk of the same length). Put the dictionary in a hash set for O(L) membership. This is a great one to state precisely — interviewers love the "where does each factor come from" follow-up.

### Delete and Earn (LC 740) — House Robber in disguise

Picking value `v` earns `v` points but deletes every `v-1` and `v+1`. This *is* House Robber once you change axes: **bucket by value.** Build `sum[v] = v * count(v)`, then you can't take adjacent *values* — run House Robber over the value axis `0..maxVal`:

```text
gain[v] = v * frequency(v)
answer  = house_robber(gain[0 .. maxVal])   # adjacency = consecutive values
```

Recognizing that the constraint lives on the *value axis*, not the array order, is the entire insight.

## Variations & Alternatives

**Climbing Stairs (LC 70)** is the *counting-shaped* cousin: `ways[i] = ways[i-1] + ways[i-2]` — same two-back dependency as House Robber, but the combining operator is `+` (count paths) instead of `max` (optimize). Same machinery, different monoid. Min Cost Climbing Stairs swaps back to `min`.

**Jump Game (LC 55) — when DP is overkill.** You *can* write `reach[i] = OR over j<i of (reach[j] and j + nums[j] >= i)`, which is O(n²). But a one-pass greedy tracking the farthest reachable index is O(n): iterate, if `i > farthest` you're stuck, else `farthest = max(farthest, i + nums[i])`. Knowing that greedy dominates here — and being able to say *why* (a single "farthest reachable" scalar is a sufficient summary of all earlier states) — is a senior signal. Not every 1D-scan problem needs a DP table.

> **Deep dive:** The lens for "DP vs greedy" is whether a *constant-size summary* of the past suffices. Jump Game needs only `farthest`, so greedy wins. House Robber needs the best-with-`i-1` **and** best-with-`i-2` — two numbers, still tiny, but the `max` genuinely combines two branches, so it's DP. When the summary is one scalar and each step monotonically extends it, suspect greedy.

The tree analog of this family is **House Robber III** (rob a binary tree, no parent-child pair), which returns a `(robbed, skipped)` pair up the recursion — covered in [dp-on-trees](/courses/dsa-daa/dynamic-programming/dp-on-trees/).

## Where It Shows Up in Interviews

- **House Robber** (LC 198): `max(skip, rob)` recurrence; O(n)/O(1). The template everything else reskins.
- **House Robber II** (LC 213): circular → two linear runs on `[0..n-2]` and `[1..n-1]`; O(n)/O(1).
- **Decode Ways** (LC 91): prefix DP with 1-/2-digit branching; the zero edge cases are the whole test; O(n)/O(1).
- **Word Break** (LC 139): `dp[i] = OR_j (dp[j] && s[j..i] ∈ dict)`; O(n²·L) time, O(n) space.
- **Delete and Earn** (LC 740): bucket by value, then House Robber on the value axis; O(n + maxVal).
- **Climbing Stairs** (LC 70) / **Min Cost Climbing Stairs** (LC 746): counting/min cousins; O(n)/O(1).
- **Maximum Subarray** (LC 53, Kadane): `best_ending_here = max(x, best_ending_here + x)` — the purest index-convention 1D DP.
- **Jump Game** (LC 55): DP works (O(n²)) but greedy `farthest` beats it (O(n)) — the "know when to abandon DP" question.

A frequent live follow-up is *"now return which houses you robbed"* — that's the backward path-reconstruction trace from the full table.

## Trade-offs & Failure Modes

- **Decode Ways zeros.** The most-failed edge cases: `'0'` never stands alone, `"10"`/`"20"` are the only valid `x0` pairs, and any `"30"`+ makes the whole decode count `0`. Test `"0"`, `"06"`, `"100"`, `"230"` before you claim it works.
- **Prefix vs index convention drift.** Deciding `dp[i]` means "first `i` items" in the base case but "index `i`" in the loop silently shifts every transition by one. Pick one, write it in a comment, and keep it.
- **Compressing away path info.** The two-variable version can't reconstruct the choices. If the problem wants the actual selection, keep the full array (or store back-pointers) — don't compress prematurely.
- **Circular robber edge case.** `n == 1` must return `nums[0]`; slicing `[1..n-1]` on a single element yields an empty range and, if unhandled, a wrong `0`.
- **Word Break exponential blowup.** The naive recursion without memoization is exponential (`"aaaa...ab"` against `{"a","aa","aaa",...}`); the DP array (or memoized recursion) is what makes it O(n²·L).

## Interview Follow-up Questions

**"Define your House Robber state in one sentence, then derive the recurrence."**
`dp[i]` = the maximum loot considering houses `0..i`. At house `i` I either skip it (keep `dp[i-1]`) or rob it (`nums[i] + dp[i-2]`, since robbing `i` forbids `i-1`). So `dp[i] = max(dp[i-1], dp[i-2] + nums[i])`.

**"Your solution is O(n) space — make it O(1), and say when that's a bad idea."**
`dp[i]` reads only `dp[i-1]` and `dp[i-2]`, so two rolling scalars suffice. It's a bad idea when the interviewer wants *which* houses were robbed — reconstruction needs the full table (or back-pointers).

**"Why does splitting the circular robber into two linear runs cover all cases?"**
House 0 and house n-1 are adjacent, so no valid plan robs both. Every plan therefore fits in `[0..n-2]` (skips the last) or `[1..n-1]` (skips the first). The only selection both windows exclude would rob both endpoints, which is illegal — so the max of the two runs loses nothing.

**"Walk through why `"100"` decodes to 0 ways."**
`dp[1]=1` (`"1"`). For `dp[2]` over `"10"`: single `'0'` invalid, two-digit `"10"` valid → `dp[2]=dp[0]=1`. For `dp[3]` over the last `'0'`: single `'0'` invalid, two-digit `"00"` invalid → `dp[3]=0`. No valid segmentation of the trailing `"00"` exists.

**"Word Break is O(n²·L) — where does each factor come from?"**
The outer index `i` and inner split `j` enumerate O(n²) substring boundaries; each dictionary check on `s[j..i]` costs O(L) to hash/compare a substring of length up to the longest word `L`. Product: O(n²·L).

**"Delete and Earn looks nothing like House Robber — how are they the same?"**
Bucket points by value: `gain[v] = v·count(v)`. Taking value `v` deletes `v±1`, i.e. you can't take *adjacent values*. That's exactly the no-adjacent constraint of House Robber, now indexed by value instead of position.

**"When would you *not* reach for DP on a left-to-right scan?"**
When a constant-size summary of the past suffices and each step monotonically extends it — e.g. Jump Game needs only the farthest reachable index, so an O(n) greedy dominates the O(n²) DP.

## Resources

- [House Robber — LeetCode editorial](https://leetcode.com/problems/house-robber/editorial/) — the canonical `max(skip, rob)` derivation and the two-variable compression.
- [House Robber II — NeetCode](https://www.youtube.com/watch?v=rWAJCfYYOvM) — animates the "run it twice on two windows" reduction and why it's complete.
- [Decode Ways — NeetCode](https://www.youtube.com/watch?v=6aEyTjOwlJU) — walks the 1-/2-digit branching and every zero edge case explicitly.
- [Word Break — LeetCode editorial](https://leetcode.com/problems/word-break/editorial/) — DP array vs memoized recursion with the complexity breakdown.
- [Delete and Earn — LeetCode editorial](https://leetcode.com/problems/delete-and-earn/editorial/) — the bucket-by-value transform into House Robber.
- [Jump Game — NeetCode](https://www.youtube.com/watch?v=Yan0cv2cLy8) — contrasts the O(n²) DP with the O(n) greedy and when to switch.
- [Errichto — Introduction to DP](https://www.youtube.com/watch?v=YBSt1jYwVfU) — a rigorous state-first walkthrough that reinforces the "define the state before the recurrence" discipline.
