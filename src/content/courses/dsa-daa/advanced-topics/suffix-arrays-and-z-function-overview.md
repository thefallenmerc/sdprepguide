---
title: "Suffix Arrays & Z-Function Overview"
description: "Advanced string indexing at conversational depth: Z-array matching, suffix arrays with LCP, and when to name them instead of coding them."
order: 5
status: complete
chapterType: concept
difficulty: advanced
tags: [strings, suffix-array, z-function]
companies: [Google, Meta, Amazon, Bloomberg, Uber]
---

## What & Why

Beyond KMP lies a small toolkit for problems about **repeated substrings** and **many string queries against one text**: the Z-function, suffix arrays, and the LCP array. In a coding interview these are usually *recognize-and-discuss* topics — the senior move is naming the right tool, estimating its cost, and negotiating whether you actually need to code it. Knowing the map earns credit even when the interviewer never asks you to draw every road.

The recognition trigger is: *"find the longest repeated/duplicate substring,"* *"answer many substring queries,"* *"longest common substring of several strings,"* or *"count distinct substrings."* A naive scan is O(n²) or worse; these structures index all `n` suffixes so those questions drop to `O(n log n)` or `O(n)`.

| Tool | Build | Answers | Interview role |
|------|-------|---------|----------------|
| **Z-function** | O(n) | pattern match, prefix-repeat structure | re-derivable live; KMP alternative |
| **Suffix array + LCP** | O(n log n) | repeated substrings, ranked suffixes | usually discuss, sometimes code |
| **Rolling hash** | O(n) | substring equality with high probability | the pragmatic substitute |
| **Suffix automaton / tree** | O(n) | all substrings, online | one-sentence name-drop |

> **Interview tip:** Say "I'd reach for a suffix array conceptually, but for a 45-minute window I'd solve the same problem with binary search plus rolling hash." That shows judgment about *cost of implementation*, which is exactly what advanced-string questions probe.

## How It Works

### The Z-function

`z[i]` is the length of the longest substring starting at `i` that is also a **prefix** of `s`. By convention `z[0] = 0`. The magic is a maintained **Z-box** `[l, r]` — the interval, with the largest `r`, that is known to match a prefix.

```text
z[0] = 0; l = r = 0
for i in 1..n-1:
    if i < r:
        z[i] = min(r - i, z[i - l])   # reuse mirror info inside the box
    while i + z[i] < n and s[z[i]] == s[i + z[i]]:
        z[i] += 1                     # extend past the box by naive compares
    if i + z[i] > r:
        l = i; r = i + z[i]           # slide the box forward
```

Each character is examined a bounded number of times because `r` only ever moves right, so construction is **O(n)**. The reuse step is the whole idea: inside a known match, the value at the mirror position `i − l` is already computed, so you skip straight ahead.

### Pattern matching with Z (the KMP alternative)

To find pattern `P` in text `T`, build the Z-array of `P + '#' + T` where `#` is a separator not in either string. Any position where `z[i] == len(P)` marks a full occurrence of `P` starting in `T`.

```text
concat = P + '#' + T
z = zfunction(concat)
for i in range(len(P)+1, len(concat)):
    if z[i] == len(P):
        report match at (i - len(P) - 1) in T
```

This is O(|P| + |T|), the same bound as KMP, and it's often faster to re-derive under pressure than KMP's failure function — you only need to remember the Z-box invariant.

```mermaid
flowchart LR
  A["P + '#' + T"] --> B["Compute Z-array in O(n)"]
  B --> C{"z[i] == len(P)?"}
  C -->|yes| D["Match at i - len(P) - 1 in T"]
  C -->|no| E["skip"]
```

### Suffix arrays and the LCP array

A **suffix array** is the sorted order of all `n` suffixes, stored as their start indices. The practical build sorts by first `2^k` characters and **doubles** `k` each round, using the previous ranks as keys — `O(n log n)` with `O(log n)` rounds of counting sort, or `O(n log² n)` with a comparison sort.

The **LCP array** stores the longest-common-prefix length of each pair of *adjacent* suffixes in sorted order. **Kasai's algorithm** builds it in O(n) by exploiting that the LCP of a suffix drops by at most one as you move to the next start index. What adjacent-LCPs unlock:

- The **longest repeated substring** is simply `max(LCP)` — the deepest shared prefix between any two suffixes.
- The **number of distinct substrings** is `n(n+1)/2 − sum(LCP)`.
- Substring search becomes binary search over the sorted suffixes in `O(m log n)`.

Complexities to state: suffix array `O(n log n)` build, LCP `O(n)`, and most queries `O(n)` or `O(m log n)`.

## Variations & Alternatives

**Longest Duplicate Substring** (LC 1044) is the canonical comparison. The suffix-array route builds SA + LCP and returns the substring at `argmax(LCP)` — clean but heavy to code. The interview-pragmatic route is **binary search on the length** `L`: for a candidate `L`, rolling-hash every length-`L` window into a set and check for a collision; feasibility is monotonic in `L`, so binary search gives `O(n log n)` with far less code. Knowing both, and choosing the hash route for time reasons, is the answer graders want.

**Suffix automaton** and **suffix tree** (Ukkonen's O(n) online construction) are strictly more powerful — they represent *all* substrings and support online extension — but they're notoriously error-prone to write in an interview. Name them, state that a suffix automaton counts distinct substrings and does substring queries in linear time, and move on unless explicitly pushed.

**Rolling hashes** (Rabin-Karp style) are the "good enough" substitute for most interview string problems: equality checks in O(1) after O(n) preprocessing, with a small false-positive probability you mitigate with a second modulus. They pair naturally with binary search, as above, and connect back to [string-matching](/courses/dsa-daa/arrays-and-strings/string-matching/).

> **Deep dive:** Z-function and KMP's failure function encode nearly the same information — prefix-match structure — and either can simulate the other. Deriving both from scratch mid-interview burns minutes; pick the one you can write correctly and commit to it.

## Where It Shows Up in Interviews

- **Longest Duplicate Substring** (LC 1044): SA+LCP max, or the more codeable binary-search + rolling-hash route.
- **Shortest Palindrome** (LC 214): build Z (or KMP) on `s + '#' + reverse(s)` to find the longest palindromic prefix in O(n).
- **Sum of Scores of Built Strings** (LC 2223): a direct Z-function application — the score at each step is exactly `z[i]` summed.
- **Implement strStr()** (LC 28): the entry point; Z on `P + '#' + T`, or KMP, or rolling hash.
- **Repeated Substring Pattern** (LC 459): the prefix-function/Z structure reveals the smallest repeating unit.
- **Longest Common Substring / Longest Common Subpath** (LC 1923): generalized suffix array or hashing across multiple strings.
- **Distinct Echo Substrings** (LC 1316): rolling hash over all centers; the "advanced strings without a suffix structure" pattern.

These build on the [string-matching](/courses/dsa-daa/arrays-and-strings/string-matching/) fundamentals (KMP, Rabin-Karp), and when a query becomes "does this exact substring exist" over many patterns, a [trie](/courses/dsa-daa/trees-and-tries/tries/) or Aho-Corasick is often the better-scoped answer.

## Trade-offs & Failure Modes

- **Implementing suffix structures live is a time sink.** A correct SA-doubling build with Kasai LCP is 40+ lines with easy index bugs. Offer the concept, then negotiate: "shall I code the full suffix array, or is a hashing solution acceptable given the time?"
- **Z vs KMP indecision.** They're nearly interchangeable; deciding mid-solve wastes minutes and risks a half-written hybrid. Pick one before you start typing.
- **Separator collisions.** The `#` in `P + '#' + T` must be a character that appears in neither string, or a match can span the boundary and report a false positive. Choose a sentinel outside the alphabet.
- **Rolling-hash false positives.** A single modulus can collide adversarially; use double hashing (two moduli) or verify candidates directly when correctness must be certain.
- **Off-by-one in LCP-derived counts.** Distinct-substring counting is `n(n+1)/2 − sum(LCP)`; mixing 0- and 1-indexing or forgetting `z[0]=0` throws every downstream count off.

## Interview Follow-up Questions

**"What does the LCP array give you that the suffix array alone doesn't?"**
The suffix array only orders suffixes; the LCP array quantifies *how much* adjacent suffixes share. That's what turns "sorted suffixes" into answers: `max(LCP)` is the longest repeated substring, and `n(n+1)/2 − sum(LCP)` counts distinct substrings — neither is readable from the SA alone.

**"For one pattern and one text, would you use Z, KMP, or hashing — and why?"**
For a single pattern I'd use Z or KMP: both are O(|P|+|T|), deterministic, and no false positives. I lean Z because the Z-box invariant is easier to re-derive correctly. Hashing is my choice only when I need many patterns or substring-equality queries where its O(1) comparisons shine.

**"How does the Z-function achieve O(n) when it has an inner while loop?"**
The Z-box's right edge `r` only moves rightward across the whole run, and the inner loop only executes when it pushes `r` further. Total forward motion is bounded by `n`, so the naive extensions sum to O(n) amortized — the classic "the pointer only moves forward" argument.

**"Longest repeated substring — walk me from suffix array to answer."**
Build the suffix array, then Kasai's LCP array. The largest LCP value is the length of the longest substring shared by two different suffixes — i.e., the longest repeat — and the suffix at that position gives you the actual string. Build O(n log n), query O(n).

**"When would you refuse to code a suffix array in an interview?"**
Almost always in a 45-minute round. I'd state that a suffix array conceptually solves it, then implement the equivalent with binary search on length plus rolling hash — a fraction of the code with the same asymptotic cost and far lower bug risk.

**"Suffix tree vs suffix automaton — one line each?"**
A suffix tree (Ukkonen, O(n) online) is a compressed trie of all suffixes, great for substring and repeat queries. A suffix automaton is the minimal DFA accepting all substrings, also O(n), and counts distinct substrings elegantly — both are name-drops I'd avoid coding live.

## Resources

- [CP-Algorithms — Z-function](https://cp-algorithms.com/string/z-function.html) — the Z-box construction with the amortized O(n) argument and matching application.
- [CP-Algorithms — Suffix Array](https://cp-algorithms.com/string/suffix-array.html) — the O(n log n) doubling build plus Kasai's LCP, with distinct-substring and LRS applications.
- [CP-Algorithms — Prefix function (KMP)](https://cp-algorithms.com/string/prefix-function.html) — for the Z-vs-KMP comparison; shows how interchangeable they are.
- [cp-algorithms — String hashing](https://cp-algorithms.com/string/string-hashing.html) — the rolling-hash substitute, double hashing, and collision-probability reasoning.
- [LC 1044 Longest Duplicate Substring editorial](https://leetcode.com/problems/longest-duplicate-substring/editorial/) — contrasts the suffix-array and binary-search-plus-hash routes directly.
- [Competitive Programmer's Handbook — Ch. 26 (String algorithms)](https://cses.fi/book/book.pdf) — concise reference covering Z, suffix arrays, and hashing in one place.
