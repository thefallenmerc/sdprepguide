---
title: "LCS Family (Edit Distance, LIS)"
description: "Two-sequence prefix DP: Longest Common Subsequence with traceback, Edit Distance's three operations, Longest Increasing Subsequence's O(n log n) upgrade, and their re-weighted cousins."
order: 4
status: complete
chapterType: concept
difficulty: advanced
tags: [dynamic-programming, lcs, edit-distance, lis, sequence-alignment]
companies: [Google, Amazon, Microsoft, Meta, Apple]
---

## What & Why

A huge slice of string DP reduces to one shape: **two sequences, a 2D state `dp[i][j]` indexed by prefixes.** You process `a[0..i)` against `b[0..j)`, and every transition asks one question — *does `a[i-1]` line up with `b[j-1]`, or does one side skip a character?* Once you internalize that grid, Longest Common Subsequence, Edit Distance, Longest Common Substring, Distinct Subsequences, and Interleaving String stop looking like separate problems and start looking like re-weightings of the same recurrence.

The family earns its keep in the real world, which is why interviewers love it. `git diff`, `diff`, and Myers' algorithm are LCS. Spell-checkers, fuzzy search, and autocorrect are Edit Distance. Bioinformatics sequence alignment (Needleman–Wunsch) is Edit Distance with a substitution matrix. When you say "this is the same DP that powers `git diff`," you signal you understand *why* the pattern matters, not just how to fill a table.

| Problem | State meaning | Match transition | Mismatch transition |
|---------|---------------|------------------|---------------------|
| **LCS** | longest common subsequence of prefixes | `dp[i-1][j-1] + 1` | `max(dp[i-1][j], dp[i][j-1])` |
| **Edit Distance** | min edits to turn `a[0..i)` into `b[0..j)` | `dp[i-1][j-1]` | `1 + min(insert, delete, replace)` |
| **Longest Common Substring** | LCS *ending exactly* at `a[i-1]`,`b[j-1]` | `dp[i-1][j-1] + 1` | `0` (reset) |

> **Interview tip:** Before writing any code, say the state out loud in one English sentence: *"`dp[i][j]` is the answer for the first `i` characters of `a` and the first `j` of `b`."* Getting that sentence precise is 80% of the battle — the recurrence usually writes itself once the state is nailed. This is the same discipline drilled in [DP Foundations](/courses/dsa-daa/dynamic-programming/dp-foundations/).

## How It Works

### Longest Common Subsequence (LC 1143) — the archetype

`dp[i][j]` = length of the LCS of `a[0..i)` and `b[0..j)`. Row 0 and column 0 are all zeros (an empty prefix shares nothing). Then:

```text
if a[i-1] == b[j-1]:
    dp[i][j] = dp[i-1][j-1] + 1          # extend the match on the diagonal
else:
    dp[i][j] = max(dp[i-1][j], dp[i][j-1])  # drop a[i-1] OR drop b[j-1]
```

Worked table for `a = "AGCAT"`, `b = "GAC"` (answer: 2, e.g. `"AC"` or `"GC"` or `"GA"`):

```text
        ""  G   A   C
   ""    0  0   0   0
    A    0  0   1   1
    G    0  1   1   1
    C    0  1   1   2
    A    0  1   2   2
    T    0  1   2   2
```

The bottom-right cell `dp[5][3] = 2` is the answer. **Complexity: O(m·n) time, O(m·n) space.**

**Traceback** to recover the actual subsequence: start at `dp[m][n]` and walk backward. On a diagonal match, emit the character and go to `dp[i-1][j-1]`; otherwise move to whichever of `dp[i-1][j]` / `dp[i][j-1]` holds the larger value. Reverse the collected characters.

```text
i,j = m,n; out = []
while i>0 and j>0:
    if a[i-1]==b[j-1]: out.append(a[i-1]); i-=1; j-=1
    elif dp[i-1][j] >= dp[i][j-1]: i-=1
    else: j-=1
reverse(out)
```

> **Deep dive — rolling-row space compression.** `dp[i][j]` only reads row `i-1` and the current row. Keep two rows (`prev`, `curr`) and you drop to **O(min(m, n)) space** by making the shorter string the inner dimension. The catch: with only two rows you *cannot* traceback — recovering the sequence needs the full table (or Hirschberg's divide-and-conquer, which reconstructs in O(m+n) space and O(m·n) time). State this trade-off aloud: "I can give you the *length* in O(n) space, but recovering the actual subsequence needs the full grid or Hirschberg."

### Edit Distance / Levenshtein (LC 72)

`dp[i][j]` = minimum single-character insertions, deletions, or replacements to turn `a[0..i)` into `b[0..j)`. The base cases are the crux: `dp[i][0] = i` (delete every char), `dp[0][j] = j` (insert every char).

```text
if a[i-1] == b[j-1]:
    dp[i][j] = dp[i-1][j-1]              # free, characters already agree
else:
    dp[i][j] = 1 + min(
        dp[i-1][j],      # delete a[i-1]
        dp[i][j-1],      # insert b[j-1]
        dp[i-1][j-1]     # replace a[i-1] -> b[j-1]
    )
```

Each of the three neighbors maps to exactly one operation, which is how you **read the operation sequence back**: traceback from `dp[m][n]`, and whichever neighbor achieved the min tells you insert (came from left), delete (came from up), or replace/match (came from diagonal). Complexity **O(m·n)** time; **O(min(m,n))** space if you only need the count.

### Longest Common Substring — the reset that changes everything

A *substring* must be contiguous. One character flips the recurrence: on a mismatch you reset to `0` instead of inheriting a neighbor, because the common run is broken.

```text
if a[i-1] == b[j-1]: dp[i][j] = dp[i-1][j-1] + 1
else:                dp[i][j] = 0
answer = max over all dp[i][j]      # the answer is NOT dp[m][n]
```

The answer is the global maximum anywhere in the table, not the corner — a favorite way interviewers check whether you actually understand the state versus pattern-matching LCS.

### Longest Increasing Subsequence (LC 300) — one sequence, two speeds

LIS is the family's one-sequence member. The O(n²) DP: `dp[i]` = length of the longest increasing subsequence *ending at* index `i`.

```text
dp[i] = 1 + max(dp[j] for j < i if a[j] < a[i], default 0)
answer = max(dp)
```

**The O(n log n) upgrade (patience sorting).** Maintain `tails`, where `tails[k]` = the *smallest possible tail* of any increasing subsequence of length `k+1`. For each `x`, binary-search the first element in `tails` that is `>= x` and overwrite it (or append if `x` beats every tail). The length of `tails` is the LIS length.

```text
tails = []
for x in a:
    pos = lower_bound(tails, x)     # first index with tails[pos] >= x
    if pos == len(tails): tails.append(x)
    else:                 tails[pos] = x
return len(tails)
```

> **Pitfall:** `tails` is **not the LIS itself** — it's a set of best-possible tails that gets overwritten as you scan, so its *contents* are often a sequence that never actually appeared. Only its *length* is meaningful. To reconstruct the real subsequence you must record, for each element, its length-position and a parent pointer, then walk the parents backward. Claiming `tails` *is* the LIS is the single most common LIS interview error.

Use `lower_bound` (first `>= x`) for strictly increasing; switch to `upper_bound` (first `> x`) to allow equal elements (non-decreasing). Binary search mechanics are covered in [Binary Search](/courses/dsa-daa/binary-search/).

## Variations & Alternatives

**Delete Operation for Two Strings (LC 583)** — only deletions allowed, minimize them. Answer = `m + n - 2·LCS(a,b)`: every character not in the common subsequence must be deleted from its side. Pure LCS re-weighting.

**Minimum ASCII Delete Sum (LC 712)** — same idea, but minimize the *sum of ASCII codes* deleted rather than the count. Run the LCS recurrence weighting matches by `ascii(char)` instead of `1`, then delete the rest. It's LCS with a value function.

**Shortest Common Supersequence (LC 1092)** — the shortest string containing both `a` and `b` as subsequences has length `m + n - LCS`. Build it by tracebacking the LCS table and emitting the skipped characters from both sides along the way.

**Russian Doll Envelopes (LC 354)** — 2D LIS. Sort by width ascending; **within equal widths, sort height descending**. Then run LIS on the height array.

> **Pitfall:** The descending secondary sort is not decoration — it is correctness. If two envelopes share a width, sorting heights *ascending* would let LIS pick both (heights increase), but equal widths can't nest. Sorting heights *descending* guarantees at most one envelope per width survives any increasing run, because a strictly increasing height subsequence can never include two entries from the same width group. Get this backward and you overcount.

**Distinct Subsequences (LC 115)** — count how many times `b` appears as a subsequence of `a`. `dp[i][j]` = number of subsequences; on a match you *add* the two branches (`dp[i-1][j-1] + dp[i-1][j]`), otherwise carry `dp[i-1][j]`. A *counting* DP over the same grid.

**Interleaving String (LC 97)** — is `c` an interleaving of `a` and `b`? Boolean 2D DP where `dp[i][j]` asks whether `c[0..i+j)` interleaves `a[0..i)` and `b[0..j)`. A *feasibility* DP over the grid.

The pattern generalizes cleanly: **max/min → optimization DP, count → counting DP, boolean → feasibility DP**, all on the same two-prefix state. Choosing the combining operator (`max`, `+`, `or`) is what distinguishes them.

## Where It Shows Up in Interviews

- **Longest Common Subsequence (LC 1143):** the archetype; expect the follow-up "recover the actual subsequence" and "reduce the space."
- **Edit Distance (LC 72):** a classic hard-turned-standard; know the three operations and the empty-string base cases cold.
- **Longest Increasing Subsequence (LC 300):** almost always paired with *"can you beat O(n²)?"* — the patience-sorting answer is the differentiator.
- **Delete Operation / Minimum ASCII Delete Sum (LC 583 / 712):** quick LCS re-weightings that test whether you see the reduction.
- **Distinct Subsequences (LC 115) and Interleaving String (LC 97):** the harder cousins that check whether you can swap the combining operator on the same grid.
- **Russian Doll Envelopes (LC 354):** the sort-then-LIS trick, tests the descending-height insight.

These lean on the memo→tabulation→space-optimization progression from [DP Foundations](/courses/dsa-daa/dynamic-programming/dp-foundations/); the O(n log n) LIS leans on [Binary Search](/courses/dsa-daa/binary-search/).

## Trade-offs & Failure Modes

- **1-based table vs 0-based string indices.** The table has an extra row/column for the empty prefix, so `dp[i][j]` compares `a[i-1]` with `b[j-1]`. Mixing `a[i]` into a 1-based table scrambles every transition — pick the convention and hold it.
- **Longest Common *Substring* answer location.** The answer is the global max cell, not `dp[m][n]`. Returning the corner silently gives wrong answers on most inputs.
- **`tails` is not the LIS.** Its length is the answer; its contents are throwaway. Reconstruction needs parent pointers.
- **Russian Doll sort direction.** Ascending secondary sort overcounts same-width envelopes; it must be descending.
- **Space compression forfeits traceback.** Two-row LCS gives the length but not the sequence — don't promise reconstruction after compressing.
- **Strict vs non-strict LIS.** `lower_bound` gives strictly increasing; `upper_bound` allows equals. Choosing wrong flips the answer by one on plateaus.

## Interview Follow-up Questions

**"Why does the LCS mismatch case take the max of left and up but never the diagonal?"**
On a mismatch, `a[i-1]` and `b[j-1]` can't both end the common subsequence, so at least one must be dropped. `dp[i-1][j]` drops `a[i-1]`; `dp[i][j-1]` drops `b[j-1]`. The diagonal `dp[i-1][j-1]` drops both, which is never better than dropping one, so it's dominated.

**"Recover the actual edit operations, not just the count."**
Traceback from `dp[m][n]`: a diagonal move with equal characters is a match; a diagonal move with a `+1` is a replace; an up move is a delete of `a[i-1]`; a left move is an insert of `b[j-1]`. Collect and reverse.

**"Beat O(n²) for LIS and explain why the greedy overwrite is correct."**
Maintain `tails[k]` = smallest tail of an increasing subsequence of length `k+1`. `tails` stays sorted, so binary search finds where `x` belongs in O(log n); overwriting the first tail `>= x` keeps that length reachable with a smaller (more extensible) tail. Total O(n log n).

**"Is the `tails` array the increasing subsequence itself?"**
No. It records the best possible tail per length and is overwritten in place, so its contents may be a sequence that never occurred. Only its length is the answer; reconstruction requires parent pointers recorded during the scan.

**"Compress LCS to O(n) space — what do you lose?"**
Keep two rows instead of the full grid, using the shorter string as the inner dimension. You lose the ability to traceback the actual subsequence; you only get the length. Full reconstruction needs the whole table or Hirschberg's O(m+n)-space divide-and-conquer.

**"Why sort heights descending within equal widths in Russian Doll Envelopes?"**
So that no strictly increasing height run can pick two envelopes of the same width (which can't nest). Descending heights within a width group means the second one is smaller, breaking any increasing run through that group.

**"Turn LCS into Shortest Common Supersequence."**
Its length is `m + n - LCS(a, b)`. Traceback the LCS table: on a match emit once and step diagonally; on a mismatch emit the character you skip and step toward the larger neighbor. The emitted string contains both inputs as subsequences.

## Resources

- [LeetCode LCS editorial (LC 1143)](https://leetcode.com/problems/longest-common-subsequence/editorial/) — the reference table-filling walkthrough with the match/mismatch cases spelled out.
- [Edit Distance editorial (LC 72)](https://leetcode.com/problems/edit-distance/editorial/) — clean derivation of the three operations and the empty-string base cases.
- [NeetCode — Longest Increasing Subsequence](https://www.youtube.com/watch?v=cjWnW0hdF1Y) — contrasts the O(n²) DP with the patience-sorting O(n log n) side by side.
- [Wikipedia — Patience sorting](https://en.wikipedia.org/wiki/Patience_sorting) — connects the card game to the LIS binary-search algorithm and proves the length correctness.
- [Wikipedia — Levenshtein distance](https://en.wikipedia.org/wiki/Levenshtein_distance) — the full recurrence, real-world uses, and the Wagner–Fischer table algorithm.
- [Hirschberg's algorithm (Wikipedia)](https://en.wikipedia.org/wiki/Hirschberg%27s_algorithm) — how to recover an LCS/alignment in linear space, the answer to the "compress but still traceback" follow-up.
- [CP-Algorithms — Longest Increasing Subsequence](https://cp-algorithms.com/sequences/longest_increasing_subsequence.html) — both approaches plus subsequence reconstruction with parent pointers.
