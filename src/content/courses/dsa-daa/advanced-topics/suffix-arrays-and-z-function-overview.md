---
title: "Suffix Arrays & Z-Function Overview"
description: "Advanced string indexing at conversational depth: Z-array matching, suffix arrays with LCP, and when to name them instead of coding them."
order: 5
status: stub
chapterType: concept
difficulty: advanced
tags: [strings, suffix-array, z-function]
---

## What & Why

- Beyond KMP lies a toolkit for repeated-substring and multi-query problems: Z-function, suffix arrays, LCP — interviewers reward knowing the map even where implementation isn't expected
- These are "recognize and discuss" topics: the senior move is choosing the right tool and estimating its cost

## How It Works

- Z-function: z[i] = longest common prefix of s and s[i:], the Z-box maintenance idea, O(n) construction sketch
- Pattern matching via Z on pattern + separator + text — the simplest KMP alternative to re-derive live
- Suffix arrays: sorted suffixes via O(n log n) doubling; LCP array (Kasai) and what adjacent-suffix LCPs unlock

## Variations & Alternatives

- Longest Duplicate Substring: suffix-array LCP max vs binary search + rolling hash — comparing the practical routes
- Suffix automaton and suffix tree (Ukkonen) as one-sentence name-drops with cost/benefit
- Rolling hashes as the "good enough" substitute in most interview settings

## Where It Shows Up in Interviews

- Shortest Palindrome and Sum of Scores of Built Strings as Z-function applications
- Longest Common Substring of many strings, repeated-substring questions at the hard end

## Trade-offs & Failure Modes

- Implementing suffix structures live is a time sink — offer the concept, negotiate the scope
- Z vs KMP failure function: nearly interchangeable — inventing both mid-interview wastes minutes

## Interview Follow-up Questions

- "What does the LCP array give you that the suffix array alone doesn't?"
- "For one pattern and one text, would you use Z, KMP, or hashing — and why?"

## Resources

- Z-function derivations with Z-box animations
- Suffix array doubling + Kasai tutorials from competitive programming references
