---
title: "Word Search & Pruning"
description: "Grid backtracking with in-place visited marking, and the pruning ladder that turns exponential search practical — through Word Search II."
order: 3
status: complete
chapterType: concept
difficulty: intermediate
tags: [backtracking, word-search, pruning, grid]
companies: [Amazon, Microsoft, Google, Meta, Bloomberg]
---

## What & Why

The recognition trigger is *"find a path through a grid that spells / satisfies something, where a cell can't be reused within one path."* **Word Search** (LC 79) is the archetype: does the board contain a given word along orthogonally-connected cells with no cell used twice? It is backtracking's cleanest test because the choose/unchoose discipline is *physical* — you mark a cell as visited on the way in and you must restore it on the way out, and a single missed restore corrupts every later path.

The naive worst case is brutal: from each of the `m·n` starting cells you branch up to 4 ways per step for up to `L` steps (`L` = word length), so O(m·n·4ᴸ). That is why interviews on grid backtracking are really interviews about **pruning** — the checks that let a branch die before it spends that exponential budget. The candidate who says "correct" places the marks; the candidate who says "finishes" also brings the pruning ladder.

> **Interview tip:** The two things graders watch for are the **unmark step** (does state fully reset after recursion?) and the **mismatch check placed *before* the recursive call**, not after. Get those two right out loud and you've shown the pattern.

## How It Works

### Word Search: mark, recurse four ways, restore

Match the current character, mark the cell with an in-place sentinel so the four recursive calls can't revisit it, recurse in all four directions, then restore the original character.

```text
function dfs(board, r, c, word, k):
    if k == len(word): return true              # matched the whole word
    if r,c out of bounds: return false
    if board[r][c] != word[k]: return false     # PRUNE before recursing

    saved = board[r][c]
    board[r][c] = '#'                           # CHOOSE (mark visited)
    found = dfs(r+1,c,word,k+1) or dfs(r-1,c,word,k+1)
         or dfs(r,c+1,word,k+1) or dfs(r,c-1,word,k+1)   # EXPLORE
    board[r][c] = saved                         # UNCHOOSE (restore)
    return found

# driver: try dfs(r,c,word,0) from every cell until one returns true
```

Using the board itself as the visited marker (`'#'`) is the standard O(1)-extra-space trick — no separate `visited` matrix, no per-call set. **Restore placement matters:** the restore must run *after* all four recursive calls return, so that a sibling path starting elsewhere sees the cell as free again. Restore too early (between the recursive calls) and a later direction may wrongly reuse the cell within the *same* path — a false positive.

Notice the mismatch check `board[r][c] != word[k]` sits *before* the mark. Checking after descending would still be correct but wastes a mark/unmark cycle and a stack frame on a cell that could never match.

```mermaid
flowchart TD
  S["start (r,c), k=0"] --> M{"board[r][c] == word[k]?"}
  M -->|"no"| P["return false (prune)"]
  M -->|"yes"| K{"k == len(word)-... last?"}
  K -->|"word done"| T["return true"]
  K -->|"more"| U["mark '#', recurse 4 dirs"]
  U --> D["any dir true?"]
  D --> R["restore cell"]
  R --> RET["return result"]
```

Time is O(m·n·4ᴸ) worst case (the 4 shrinks toward 3 after the first step since you never step back), space O(L) for the recursion stack.

### The pruning ladder

Three cheap prechecks, cheapest first, each of which can kill the whole search before the DFS starts:

1. **Character-frequency precheck.** If the board doesn't contain *enough* of some letter the word needs (count board letters, compare to the word's multiset), the answer is `false` with no search at all — O(m·n).
2. **Search from the rarer end.** Count how often the word's first vs last character appears on the board; if the last is rarer, reverse the word and search for it instead. Fewer starting cells means a smaller search tree — the branching starts narrower.
3. **Degree / start ordering.** Prefer starting DFS from cells that match the first character but sit in corners or low-connectivity regions; they fan out into fewer continuations.

None change correctness — they change which branches even get born.

## Variations & Alternatives

**Word Search II (LC 212): trie + single DFS.** When you must find *many* words in one board, running Word Search once per word is O(W·m·n·4ᴸ). Instead build a **trie** of all words, then DFS the grid *once*, walking the trie in lockstep with the path; a branch dies the instant the current prefix isn't a trie edge. This collapses shared prefixes into one traversal. The trie machinery is covered from the data-structure side in [tries](/courses/dsa-daa/trees-and-tries/tries/); the pruning payoff — pruning by "is this prefix even a word-prefix?" — is the backtracking half. A standard optimization: delete a word's trie node once found, and prune trie leaves that become childless, so the tree shrinks as you go.

**Why you can't memoize like grid DP.** In [grid-dp](/courses/dsa-daa/dynamic-programming/grid-dp/) the value of a cell depends only on the cell, so overlapping subproblems cache cleanly. Here the answer from `(r,c)` depends on the *entire visited set on the current path* — the same cell reached by two different routes has different remaining moves. The subproblem key would have to include the whole path, so there is nothing stable to cache; the visited state is what prevents memoization.

**Iterative deepening** is the name-drop for unbounded-depth path search: run DFS to depth 1, then 2, then 3…, getting BFS-like shortest-path guarantees with DFS-like O(depth) memory. Relevant when the target depth is unknown rather than fixed by a word length.

## Where It Shows Up in Interviews

- **Word Search** (LC 79): top-frequency medium; interviewers watch the unmark step and boundary checks.
- **Word Search II** (LC 212): trie over all words + single grid DFS; the "many words" escalation of LC 79.
- **Number of Islands** (LC 200): grid DFS/flood fill — related marking, but you *don't* restore (permanent sink), a useful contrast to Word Search's restore. See [bfs-dfs-templates-and-grid-islands](/courses/dsa-daa/graphs/bfs-dfs-templates-and-grid-islands/).
- **Generate Parentheses** (LC 22): prune by remaining-length feasibility (`open` and `close` counters) — pruning without a grid.
- **Restore IP Addresses** (LC 93): backtrack over segment cuts; prune segments > 255 or with leading zeros before recursing.
- **Letter Combinations of a Phone Number** (LC 17): the choice-set template with no pruning needed — a clean baseline.
- **Robot Room Cleaner** (LC 489): grid backtracking where you must physically undo moves (return to previous cell), the mark/restore idea made literal.

For the enumeration template these all build on, see [subsets-permutations-combinations-framework](/courses/dsa-daa/backtracking/subsets-permutations-combinations-framework/); for the constraint-heavy variants (N-Queens, Sudoku) see [constraint-problems](/courses/dsa-daa/backtracking/constraint-problems/).

## Trade-offs & Failure Modes

- **Forgetting to restore the cell.** The first path that visits a cell permanently blocks it for every other starting cell, producing wrong `false`s that depend on iteration order — maddening to debug because small boards may pass.
- **Restoring too early.** Restoring between the four recursive calls lets a later direction reuse the cell within the same path, yielding false positives (a word "found" by stepping on one square twice).
- **Copying a visited set per call.** A fresh `set(visited)` at each recursion is correct but O(m·n) time and space *per step*, turning the algorithm quadratic in board size at every node — the complexity smell interviewers flag. Mark the board in place instead.
- **Checking bounds after indexing.** Test `r,c` in range *before* reading `board[r][c]`, or you index out of the array.
- **Running LC 212 as W separate searches.** Correct but ignores shared prefixes; the expected answer is the single trie-guided DFS.

## Interview Follow-up Questions

**"Why can't you memoize Word Search the way you memoize grid DP?"**
Because the result at a cell depends on the full set of cells already visited on the current path, not just the cell's coordinates. Two routes reaching the same cell have different remaining options, so there is no path-independent subproblem to cache — the visited state that makes the problem correct is exactly what makes it non-memoizable.

**"The board is huge and there are many words — what's your first structural change?"**
Build a trie of all the words and DFS the grid once, advancing through the trie as you move. A branch dies the moment the current prefix leaves the trie, so shared prefixes are searched only once instead of re-walked per word — Word Search II's core idea.

**"Why search from the rarer end of the word?"**
The number of DFS roots equals the count of board cells matching the word's first character. If the last character is rarer, reversing the word gives fewer starting cells and a narrower tree — same answer, less work, since a path spelling the reversed word is just the original path traversed backward.

**"Prove restoring the cell after the recursive calls is correct."**
While the four calls run, the cell must stay marked so no descendant of this path reuses it (paths are simple). Once all four return, this path is fully explored, so the cell is free again for any *other* starting path — restoring exactly then preserves both invariants.

**"How do you prune Generate Parentheses without a grid?"**
Track `open` and `close` counts: only add `(` while `open < n`, only add `)` while `close < open`. Those two feasibility checks kill every invalid prefix before recursing, so you never generate an unbalanced string to discard later.

**"What's the space complexity, and where does it go?"**
O(L) for the recursion stack (path length) using in-place marking; if you add a trie for LC 212 it's O(total characters in all words) for the trie plus O(L) stack. Copying a visited set per call would blow this up to O(m·n) per frame — which is why you don't.

## Resources

- [Word Search editorial](https://leetcode.com/problems/word-search/editorial/) — the in-place marking pattern and boundary handling done cleanly.
- [Word Search II editorial](https://leetcode.com/problems/word-search-ii/editorial/) — trie construction, single-pass DFS, and leaf-pruning with measured speedups.
- [NeetCode — Word Search](https://www.youtube.com/watch?v=pfiQ_PS1g8E) — animated mark/unmark timing that makes the restore step obvious.
- [CP-Algorithms — Trie (prefix tree)](https://cp-algorithms.com/string/trie.html) — the data structure behind the Word Search II optimization.
- [LeetCode Explore — Trie card](https://leetcode.com/explore/learn/card/trie/) — trie fundamentals with the exact operations grid DFS piggybacks on.
