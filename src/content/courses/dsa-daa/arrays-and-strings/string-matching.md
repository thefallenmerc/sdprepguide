---
title: "String Matching (Rabin-Karp, KMP)"
description: "Substring search beyond the naive scan: rolling hashes, the KMP failure function, and what to actually reach for in an interview."
order: 6
status: stub
chapterType: concept
difficulty: advanced
tags: [strings, kmp, rabin-karp, hashing]
---

## What & Why

- Naive matching is O(nm); Rabin-Karp and KMP get to O(n + m) by never re-examining confirmed characters
- Interviews rarely demand full KMP — they test whether you know it exists and can explain the idea (Find the Index of the First Occurrence in a String)

## How It Works

- Rabin-Karp: polynomial rolling hash, O(1) window slide, verify on hash hit to handle collisions
- KMP failure function: longest proper prefix that is also a suffix, and how it dictates shift distance
- Building the LPS array with the two-pointer construction

## Variations & Alternatives

- Rolling hash beyond search: Longest Duplicate Substring (binary search + Rabin-Karp), Repeated DNA Sequences
- Z-function as the simpler-to-derive alternative to KMP
- Shortest Palindrome via KMP on s + '#' + reverse(s)

## Where It Shows Up in Interviews

- strStr as the setup, then "what if the text is huge and patterns are many?" (hashing, Aho-Corasick name-drop)
- Repeated Substring Pattern's LPS one-liner

## Trade-offs & Failure Modes

- Hash collisions and adversarial inputs: double hashing, random bases, always verifying matches
- Implementing KMP under pressure is high-risk — know when to offer the idea and code the naive fallback

## Interview Follow-up Questions

- "Why is Rabin-Karp O(nm) in the worst case and when does that bite?"
- "Explain what the failure function stores without writing code"

## Resources

- Step-by-step LPS array construction visualizations
- Rolling hash implementation notes: modulus choice and overflow handling
