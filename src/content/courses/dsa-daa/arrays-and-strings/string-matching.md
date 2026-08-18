---
title: "String Matching (Rabin-Karp, KMP)"
description: "Substring search beyond the naive scan: rolling hashes, the KMP failure function, and what to actually reach for in an interview."
order: 6
status: complete
chapterType: concept
difficulty: advanced
tags: [strings, kmp, rabin-karp, hashing]
companies: [Google, Meta, Amazon, Microsoft, Bloomberg]
---

## What & Why

Naive substring search — try to match the pattern at every text position — is O(n·m) for text length `n` and pattern length `m`, because each failed alignment throws away everything it learned and re-scans from scratch. **Rabin-Karp** and **KMP** both reach O(n + m) by *never re-examining confirmed characters*, but they get there through completely different ideas: Rabin-Karp fingerprints windows with a rolling hash, KMP precomputes how far it can safely skip on a mismatch.

The honest interview framing: you are rarely asked to produce a bug-free KMP on the whiteboard. You're tested on whether you *know these exist*, can explain the core idea, and can pick the right one — most often on **Find the Index of the First Occurrence in a String** (LC 28, `strStr`), where the naive O(n·m) is accepted but the interviewer wants to hear the O(n + m) options.

| Algorithm | Idea | Time | Space | Best when |
|-----------|------|------|-------|-----------|
| **Naive** | re-scan each alignment | O(n·m) | O(1) | tiny inputs, safe fallback |
| **Rabin-Karp** | rolling hash + verify | O(n + m) avg, O(n·m) worst | O(1) | multiple patterns, 2D, dup-substring search |
| **KMP** | failure-function skip | O(n + m) worst | O(m) | single pattern, guaranteed linear |

> **Interview tip:** Under pressure, say: "Naive is O(nm) and correct; I can get linear with KMP's failure function or a Rabin-Karp rolling hash — want me to code the naive first and then optimize?" That sequencing shows judgment and de-risks a live KMP implementation.

## How It Works

### Rabin-Karp: rolling hash

Treat a window of the text as a base-`b` number mod a large prime `M`. Compute the pattern's hash once and the first window's hash once; then **slide** the window in O(1) by removing the leading character's contribution and adding the new trailing one. On a hash *match*, verify character-by-character to rule out a collision.

```text
h_pat  = hash(pattern)                       # sum p[i]*b^(m-1-i) mod M
h_win  = hash(text[0..m-1])
power  = b^(m-1) mod M
for i in 0 .. n-m:
    if h_win == h_pat and text[i..i+m-1] == pattern:   # verify!
        return i
    if i < n-m:                              # roll to next window
        h_win = ( (h_win - text[i]*power) * b + text[i+m] ) mod M
        h_win = (h_win + M) mod M            # keep non-negative
return -1
```

Average time is O(n + m); worst case degrades to O(n·m) if hashes collide constantly (or an adversary crafts inputs). The verify step is non-negotiable — a raw hash equality is a *probable* match, not a certain one.

### KMP: the failure (prefix) function

KMP's insight: when a mismatch happens at pattern position `j`, the prefix `pattern[0..j-1]` already matched the text. If that prefix has a **border** — a proper prefix that is also a suffix of length `L` — then those first `L` characters are already aligned with the text, so we can resume comparing at pattern position `L` *without moving the text pointer back*. The `lps` array stores, for each position, the length of the longest proper prefix that is also a suffix.

**Building `lps`** is itself a two-pointer self-match of the pattern against itself:

```text
lps[0] = 0
len = 0                         # length of current longest border
i = 1
while i < m:
    if pattern[i] == pattern[len]:
        len += 1; lps[i] = len; i += 1
    elif len > 0:
        len = lps[len-1]        # fall back — the key line
        # do NOT advance i
    else:
        lps[i] = 0; i += 1
```

The `len = lps[len-1]` fallback is the entire algorithm's heart: instead of resetting to 0 on mismatch, it drops to the next-longest border. **Searching** reuses the exact same logic against the text:

```text
i = 0   # text index
j = 0   # pattern index
while i < n:
    if text[i] == pattern[j]:
        i += 1; j += 1
        if j == m: return i - m        # full match
    elif j > 0:
        j = lps[j-1]                   # skip using the border
    else:
        i += 1
```

The text pointer `i` never moves backward, so search is O(n); building `lps` is O(m). Total O(n + m) worst case, O(m) space.

```mermaid
flowchart LR
  A["compare text[i], pattern[j]"] --> B{"equal?"}
  B -->|yes| C["i++, j++"]
  C --> D{"j == m?"}
  D -->|yes| E["match at i-m"]
  D -->|no| A
  B -->|no| F{"j > 0?"}
  F -->|yes| G["j = lps[j-1]<br/>(skip, keep i)"]
  F -->|no| H["i++"]
  G --> A
  H --> A
```

## Variations & Alternatives

**Rolling hash beyond search.** The Rabin-Karp fingerprint is a general tool. **Longest Duplicate Substring** (LC 1044) binary-searches the answer length `L` and, for each `L`, hashes every length-`L` window to detect a duplicate — [binary-search-on-the-answer-space](/courses/dsa-daa/binary-search/binary-search-on-the-answer-space/) plus hashing. **Repeated DNA Sequences** (LC 187) hashes fixed length-10 windows into a set. **Longest Common Subpath** and many "compare two substrings in O(1)" problems precompute prefix hashes.

**Z-function** is often easier to derive than KMP under pressure: `z[i]` is the length of the longest substring starting at `i` that matches a prefix of the string. Run it on `pattern + '#' + text`; any `z[i] == m` marks a match. Same O(n + m), and the construction is arguably more intuitive — see [suffix-arrays-and-z-function-overview](/courses/dsa-daa/advanced-topics/suffix-arrays-and-z-function-overview/).

**Shortest Palindrome** (LC 214) is a slick KMP application: build `lps` of `s + '#' + reverse(s)`; the final `lps` value is the longest prefix of `s` that is a palindrome, so you prepend the reverse of the remaining suffix.

**Multiple patterns at once** call for **Aho-Corasick** — KMP's failure function generalized onto a trie ([tries](/courses/dsa-daa/trees-and-tries/tries/)) so you match all patterns in one O(n + total pattern length + matches) pass. Worth name-dropping, not coding live.

> **Deep dive:** Rabin-Karp shines in 2D pattern search (hash each row, then hash the column of row-hashes) and in "many patterns" settings where you hash all patterns of a given length into a set and slide one window — something KMP doesn't do naturally.

## Where It Shows Up in Interviews

- **Find the Index of the First Occurrence** (LC 28, `strStr`): the setup; naive is accepted, KMP/Rabin-Karp is the "can you do better" follow-up.
- **Repeated Substring Pattern** (LC 459): the elegant test is `s in (s + s)[1:-1]`, but the KMP one-liner uses `lps[m-1]`: the string is periodic iff `m % (m - lps[m-1]) == 0`.
- **Longest Duplicate Substring** (LC 1044): binary search on length + Rabin-Karp hashing.
- **Repeated DNA Sequences** (LC 187): rolling hash over length-10 windows.
- **Shortest Palindrome** (LC 214): KMP `lps` on `s + '#' + reverse(s)`.
- **Longest Happy Prefix** (LC 1392): literally "compute `lps[m-1]`" — the prefix function in disguise.
- **Implement strStr with huge text, many patterns**: the door to Aho-Corasick and rolling-hash multi-pattern search.

## Trade-offs & Failure Modes

- **Rabin-Karp worst case.** Adversarial or unlucky inputs cause constant hash collisions, forcing verification on every window → O(n·m). This bites in security-sensitive or contest settings; defend with a random base and a large prime, or **double hashing** (two independent moduli).
- **Forgetting to verify.** A hash match is probabilistic; skipping the character-by-character check yields false positives. Always verify.
- **Modular arithmetic bugs.** Subtracting the leading term can go negative — add `M` back before the mod. Overflow in `base^(m-1)` needs 64-bit arithmetic or modular exponentiation.
- **KMP `lps` off-by-one.** The `len = lps[len-1]` fallback (not `len--`, not `len = 0`) is where implementations silently break; a wrong `lps` produces missed or spurious matches.
- **Live-coding risk.** Implementing KMP correctly under time pressure is high-variance. Know it well enough to explain, but offer the naive fallback if you're not confident — a working O(n·m) beats a broken O(n + m).
- **Wrong tool.** For fuzzy/approximate matching (edit distance ≤ k), these exact-match algorithms don't apply — that's dynamic programming ([lcs-family](/courses/dsa-daa/dynamic-programming/lcs-family/)).

## Interview Follow-up Questions

**"Why is Rabin-Karp O(n·m) in the worst case and when does that bite?"**
Every window can hash-collide with the pattern, forcing an O(m) verification at each of the O(n) positions. It bites on adversarial inputs or a weak modulus; mitigate with a random base and double hashing so an attacker can't predict collisions.

**"Explain what the failure function stores without writing code."**
For each prefix of the pattern, `lps[i]` is the length of the longest proper prefix of `pattern[0..i]` that is also a suffix of it — the longest border. On a mismatch it tells you the largest already-matched prefix you can reuse, so you resume there instead of restarting.

**"Why does the text pointer never move backward in KMP?"**
Because the `lps` value guarantees the first `lps[j-1]` characters of the pattern already match the text ending at the current position. Those alignments are proven, so you only ever slide the pattern forward relative to the text — the text index is monotically non-decreasing, giving O(n) search.

**"When would you choose Rabin-Karp over KMP?"**
Multiple patterns of the same length (hash them all into a set and slide one window), 2D pattern matching, or when you need O(1) substring-equality queries after precomputing prefix hashes. KMP is single-pattern; Rabin-Karp's fingerprint composes more flexibly.

**"How do you detect if a string is a periodic repetition of a substring?"**
Compute `lps` of the whole string. It's periodic iff `m % (m - lps[m-1]) == 0` and `lps[m-1] > 0`; the smallest period is `m - lps[m-1]`. That's the LC 459 one-liner.

**"You need substring search but the alphabet is enormous (Unicode) — any concern?"**
KMP is unaffected (it only compares characters). Rabin-Karp is fine too as long as the base exceeds the alphabet size or you map characters to codepoints; the hash is over integer codes, so the alphabet size only influences collision spread, handled by a large prime modulus.

## Resources

- [KMP — CP-Algorithms (prefix function)](https://cp-algorithms.com/string/prefix-function.html) — the definitive derivation of `lps` and its applications, including periodicity and Shortest Palindrome.
- [Rabin-Karp — CP-Algorithms](https://cp-algorithms.com/string/rabin-karp.html) — rolling-hash mechanics, modulus choice, and collision analysis.
- [strStr / Implement strStr editorial](https://leetcode.com/problems/find-the-index-of-the-first-occurrence-in-a-string/editorial/) — naive, KMP, and Rabin-Karp side by side on the canonical problem.
- [KMP algorithm (Wikipedia)](https://en.wikipedia.org/wiki/Knuth%E2%80%93Morris%E2%80%93Pratt_algorithm) — history and the failure-function correctness argument.
- [Z-function — CP-Algorithms](https://cp-algorithms.com/string/z-function.html) — the easier-to-derive alternative for matching; see also the site's [suffix-arrays-and-z-function-overview](/courses/dsa-daa/advanced-topics/suffix-arrays-and-z-function-overview/) chapter.
- [Aho-Corasick — CP-Algorithms](https://cp-algorithms.com/string/aho_corasick.html) — the multi-pattern generalization to name-drop when the text is huge and patterns are many.
