---
title: "Bit Manipulation Patterns"
description: "XOR tricks, n & (n-1), bit counting, and masked-state encoding: Single Number, Counting Bits, and the interview bit toolkit."
order: 1
status: stub
chapterType: concept
difficulty: intermediate
tags: [bit-manipulation, xor, bitwise]
---

## What & Why

- A small set of identities (XOR self-cancellation, n & (n-1) clears the lowest set bit, x & -x isolates it) solves a whole problem family in O(1) space
- Bits also serve as compact state: sets, visited flags, and DP dimensions

## How It Works

- XOR patterns: Single Number, Missing Number, swap-free pairing; Single Number III's split-by-differing-bit
- n & (n-1): Number of 1 Bits, Power of Two checks; Counting Bits' dp[i] = dp[i >> 1] + (i & 1)
- Building answers bit by bit: Sum of Two Integers (XOR + carry), Reverse Bits

## Variations & Alternatives

- Single Number II: per-bit counting mod 3, and the two-variable automaton version
- Bitmask subsets and Maximum XOR of Two Numbers (greedy bit-by-bit with a set or trie)
- Language notes: arbitrary-precision ints in Python vs 32-bit semantics, signed shifts

## Where It Shows Up in Interviews

- Single Number and Counting Bits as screens; Sum of Two Integers as the "no + operator" curveball
- Subtle appearances: hash functions, bloom filter follow-ups, permission-flag design questions

## Trade-offs & Failure Modes

- Negative numbers and arithmetic vs logical shift — the portability trap across languages
- Cleverness without explanation reads poorly: narrate the identity before using it

## Interview Follow-up Questions

- "Why does XOR-ing everything find the single number? State the two properties used"
- "Do Single Number II without the mod-3 counting array"

## Resources

- Bit-trick compendiums (Hacker's Delight excerpts, competitive programming bit guides)
- Editorials on Single Number III's partition-by-bit argument
