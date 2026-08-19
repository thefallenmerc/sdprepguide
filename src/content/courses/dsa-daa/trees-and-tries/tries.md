---
title: "Tries (Prefix Problems, Word Search II)"
description: "Implement Trie, prefix search, wildcard matching, and the trie-guided backtracking that makes Word Search II tractable."
order: 5
status: complete
chapterType: concept
difficulty: advanced
tags: [trie, strings, prefix, backtracking]
companies: [Google, Amazon, Meta, Microsoft, Uber]
---

## What & Why

A trie (prefix tree) indexes a set of strings by their **shared prefixes**: each edge is a character, each root-to-node path spells a prefix, and a flag marks where a real word ends. The payoff is that insert and lookup cost **O(L)** where L is the length of the query string — completely independent of how many words the trie holds. A hash set of a million words still finds a key in O(L) too, but it cannot answer *"which stored words start with `pre`?"* without scanning everything. The trie makes prefix queries first-class.

The recognition cue is a two-part pattern: **many strings** plus a query that is either a **prefix question** ("does anything start with X", autocomplete, longest common prefix) or a **per-character decision** (walk the grid one letter at a time, match a wildcard position by position). When you hear "autocomplete," "dictionary," or "match many words against a stream," the trie is usually the intended structure.

| Query | Hash set of words | Hash set of all prefixes | Trie |
|-------|-------------------|--------------------------|------|
| exact word lookup | O(L) | O(L) | O(L) |
| "any word with prefix P?" | O(n·L) scan | O(L) but O(n·L) space to build | O(P) |
| enumerate words under a prefix | full scan | not supported | O(P + matches) |
| shared-prefix memory reuse | none | none | yes |

> **Interview tip:** If the only operation is exact membership, a hash set wins on simplicity — say so. Reach for the trie the moment the problem needs *prefixes*, *ordered enumeration under a prefix*, or *character-by-character branching* (wildcards, grid walks).

## How It Works

### Implement Trie (LC 208)

A node holds a map (or fixed array) of child links plus an `isEnd` boolean. Insert walks the string, creating missing children; `search` walks and checks `isEnd`; `startsWith` walks and only checks that the path exists.

```text
class TrieNode:
    children = {}        # char -> TrieNode
    isEnd = false

insert(word):
    node = root
    for c in word:
        if c not in node.children: node.children[c] = TrieNode()
        node = node.children[c]
    node.isEnd = true

search(word):            # exact word must exist AND end here
    node = walk(word)
    return node != null and node.isEnd

startsWith(prefix):      # path just has to exist
    return walk(prefix) != null

walk(s):
    node = root
    for c in s:
        if c not in node.children: return null
        node = node.children[c]
    return node
```

All three are O(L). The only difference between `search` and `startsWith` is the final `isEnd` check — a distinction candidates often blur.

### Children: 26-array vs hash map

For a lowercase-only alphabet, `children` can be a fixed 26-slot array: O(1) indexing, cache-friendly, but 26 pointers per node even for sparse branches. A hash map stores only present children — better for large or unknown alphabets (Unicode, mixed case) at a small constant-factor cost. State the trade-off explicitly; interviewers probe the memory implications.

### Design Add and Search Words (LC 211) — the `.` wildcard

Adding a wildcard that matches any single character turns a linear walk into a **branching DFS**. On a `.`, you cannot pick one child — you must recurse into *all* of them.

```text
search(word):
    def dfs(node, i):
        if i == len(word): return node.isEnd
        c = word[i]
        if c == '.':
            for child in node.children.values():
                if dfs(child, i + 1): return true
            return false
        if c not in node.children: return false
        return dfs(node.children[c], i + 1)
    return dfs(root, 0)
```

With w wildcards over a branching factor of 26, the wildcard search is O(26^w · L) worst case, but concrete tries prune most branches immediately.

## Variations & Alternatives

### Word Search II (LC 212) — trie-guided backtracking

The naive approach runs Word Search once per dictionary word: O(W · cells · 4^L). Instead, **build one trie of all words**, then DFS the grid *once*, walking the trie in lockstep with the path. The board cell must be a child of the current trie node or you prune immediately — the trie tells you, at every step, whether *any* word can still extend this path.

```mermaid
flowchart TD
  A["DFS at cell (r,c), trie node t"] --> B{"grid[r][c] a child of t?"}
  B -->|no| C["prune this branch"]
  B -->|yes| D["advance to child node"]
  D --> E{"child.word set?"}
  E -->|yes| F["record word, clear its mark"]
  E --> G["recurse into 4 neighbors"]
  G --> H["prune child if it became a leaf"]
```

Two optimizations are what make it pass:
- **Store the whole word on its end-node** and *unset it* after collecting, so the same word is never added twice (replaces a separate visited-word set).
- **Prune dead nodes:** after a branch returns, if a trie node has no children left, detach it from its parent so future paths never explore it.

Complexity is roughly O(cells · 4 · 3^(L−1)) for the grid walk, with the trie collapsing the per-word factor into shared prefixes — a large practical win over the per-word approach.

### Bitwise tries over numbers

**Maximum XOR of Two Numbers in an Array** (LC 421) builds a binary trie of the numbers' bits, MSB first. To maximize XOR for a query, greedily walk toward the *opposite* bit at each level. This is a trie whose "alphabet" is `{0, 1}` — a useful reframing that connects to [bit-manipulation patterns](/courses/dsa-daa/advanced-topics/bit-manipulation-patterns/).

### Alternatives to name

For a **static** prefix set, a sorted array plus binary search answers prefix queries in O(L log n) with far less memory and no pointer overhead. For **substring** (not prefix) queries, tries do not help — you want suffix structures ([suffix arrays and the Z-function](/courses/dsa-daa/advanced-topics/suffix-arrays-and-z-function-overview/)). And a **compressed trie (radix tree)** merges single-child chains into one edge, cutting the node count dramatically for sparse dictionaries.

## Where It Shows Up in Interviews

- **Implement Trie (Prefix Tree)** (LC 208): the design-coding medium; write insert/search/startsWith cleanly.
- **Design Add and Search Words Data Structure** (LC 211): the `.` wildcard forces branching DFS.
- **Word Search II** (LC 212): the hard that genuinely requires a trie plus grid backtracking with pruning.
- **Replace Words** (LC 648): replace each word by the shortest dictionary root that is a prefix — a single trie walk per word.
- **Search Suggestions System** (LC 1268): return top-3 lexicographic matches as each character is typed — trie plus sorted enumeration under the prefix.
- **Longest Word in Dictionary** (LC 720): the word buildable one character at a time; DFS the trie keeping only paths where every prefix `isEnd`.
- **Maximum XOR of Two Numbers in an Array** (LC 421): the binary-trie greedy walk.
- **Implement Magic Dictionary** (LC 676): exactly-one-character-change search — a bounded wildcard DFS.

The grid backtracking in Word Search II builds directly on [word search and pruning](/courses/dsa-daa/backtracking/word-search-and-pruning/) and on DFS [traversal patterns](/courses/dsa-daa/trees-and-tries/traversal-patterns/).

## Trade-offs & Failure Modes

- **Memory bloat.** A 26-pointer array per node is wasteful for sparse dictionaries; use a hash-map child table, or mention a compressed/radix trie as the mitigation.
- **Confusing `search` with `startsWith`.** `search` must verify `isEnd`; `startsWith` only that the path exists. Returning `true` for a prefix that is not a stored word is the classic LC 208 bug.
- **Word Search II without pruning.** Failing to remove matched words re-finds them (duplicates), and failing to detach emptied nodes re-explores dead branches — both cause TLE on large boards.
- **Forgetting to restore grid state.** The DFS must mark a cell visited and *unmark it on the way out*; a missing restore corrupts sibling paths.
- **Wildcard blow-up.** A leading `.` in LC 211 forces branching into all 26 children; unbounded wildcards can be exponential — acknowledge the worst case.
- **Case / alphabet assumptions.** A hard-coded 26-array breaks on uppercase, digits, or Unicode; size the child structure to the real alphabet.

## Interview Follow-up Questions

**"Why a trie here instead of a hash set of all prefixes? Compare the costs."**
A hash set of every prefix answers `startsWith` in O(L) but costs O(n·L) space and rebuilds entirely on each insert. A trie stores each shared prefix once, supports O(P) prefix checks *and* ordered enumeration of all words under a prefix, and inserts in O(L). For anything beyond boolean prefix existence, the trie wins.

**"How does the trie change Word Search II's complexity vs running Word Search per word?"**
Per-word Word Search is O(W · cells · 4^L) — it re-walks the board for every dictionary word. The trie collapses all words into shared prefixes and walks the board once, pruning any path no word can extend, so the W factor is replaced by shared-prefix reuse. On dictionaries with common prefixes the practical speedup is large.

**"When would you use a hash map for children instead of a fixed array?"**
When the alphabet is large, unknown, or sparse — Unicode, mixed case, or dictionaries where most nodes have few children. The map stores only present links, trading a small constant-factor lookup cost for much lower memory.

**"How do you return the top-k autocomplete suggestions under a prefix?"**
Walk to the prefix node, then DFS the subtree collecting `isEnd` words in lexicographic order (children visited in sorted order), stopping after k. Alternatively store a small sorted cache of top words at each node for O(1) retrieval.

**"How would you delete a word from a trie?"**
Unset the `isEnd` flag at the terminal node, then walk back up removing any node that has no children and is not itself the end of another word. Deleting eagerly without that check would corrupt other words sharing the prefix.

**"What is a compressed (radix) trie and when is it worth it?"**
It merges chains of single-child nodes into one edge labeled with the substring, cutting node count and pointer overhead dramatically for sparse dictionaries. Worth it when memory matters and words share long unique tails.

## Resources

- [LeetCode 208 editorial — Implement Trie](https://leetcode.com/problems/implement-trie-prefix-tree/editorial/) — the canonical node design and the search vs startsWith distinction.
- [LeetCode 212 editorial — Word Search II](https://leetcode.com/problems/word-search-ii/editorial/) — the trie-guided backtracking with the word-marking and node-pruning optimizations spelled out.
- [NeetCode — Word Search II (YouTube)](https://www.youtube.com/watch?v=asbcE9mZz_U) — animates walking the grid and the trie in lockstep.
- [CP-Algorithms — Trie / prefix structures](https://cp-algorithms.com/string/aho_corasick.html) — extends the trie to multi-pattern matching (Aho–Corasick) for streams.
- [Wikipedia — Trie](https://en.wikipedia.org/wiki/Trie) — the data-structure definition plus the radix/compressed-trie variants.
- [LeetCode Explore — Trie card](https://leetcode.com/explore/learn/card/trie/) — a guided ramp from basics through applied prefix problems.
