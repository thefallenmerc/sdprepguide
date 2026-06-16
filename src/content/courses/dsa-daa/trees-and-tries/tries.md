---
title: "Tries (Prefix Problems, Word Search II)"
description: "Implement Trie, prefix search, wildcard matching, and the trie-guided backtracking that makes Word Search II tractable."
order: 5
status: stub
chapterType: concept
difficulty: advanced
tags: [trie, strings, prefix, backtracking]
---

## What & Why

- Tries index strings by shared prefixes: O(L) insert/search independent of dictionary size — the structure behind autocomplete asks
- The recognition cue: many strings + prefix or per-character-decision queries

## How It Works

- Implement Trie (Prefix Tree): node with children map/array + isEnd flag; insert, search, startsWith
- Children as fixed 26-arrays vs hash maps — memory vs generality
- Design Add and Search Words: '.' wildcard forces branching DFS through children

## Variations & Alternatives

- Word Search II: build a trie of the words, DFS the grid walking the trie in lockstep, prune dead branches and mark found words
- Bitwise tries over numbers: Maximum XOR of Two Numbers in an Array
- Alternatives to name: sorted array + binary search for static prefix sets; suffix structures for substring (not prefix) queries

## Where It Shows Up in Interviews

- Implement Trie verbatim as a design-coding medium; Word Search II as the hard that requires it
- Search Suggestions System, Replace Words, Longest Word in Dictionary

## Trade-offs & Failure Modes

- Memory bloat: 26 pointers per node adds up — compressed tries (radix) as the mitigation to mention
- Word Search II without pruning (removing matched words, cutting empty nodes) re-finds words and times out

## Interview Follow-up Questions

- "Why a trie here instead of a hash set of all prefixes? Compare the costs"
- "How does the trie change Word Search II's complexity vs running Word Search per word?"

## Resources

- Trie implementation references in multiple languages
- Word Search II editorials focusing on the pruning optimizations
