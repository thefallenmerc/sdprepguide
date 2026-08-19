---
title: "Hash Map Patterns"
description: "Frequency counting, grouping by canonical key, and prefix-sum counts — the map idioms behind Group Anagrams, Top K Frequent, and Subarray Sum Equals K."
order: 1
status: complete
chapterType: concept
difficulty: beginner
tags: [hash-map, frequency-count, grouping]
companies: [Amazon, Google, Meta, Microsoft, Bloomberg]
---

## What & Why

The hash map is the default O(n) accelerator in an interview: it trades memory for an expected-O(1) lookup, and that lookup is usually what deletes an inner loop from a brute force. Whenever you catch yourself writing "for each element, scan the rest to find/count/match something," a map almost always collapses the second loop to a constant-time question.

Three idioms cover the overwhelming majority of hash-map interview problems. Naming which one you're using is the fast path to the right code:

| Idiom | Key → Value | Deletes which brute force | Canonical problem |
|-------|-------------|---------------------------|-------------------|
| **Count** | item → frequency | re-scanning to tally | Valid Anagram, Majority Element |
| **Group by canonical key** | signature → list | pairwise "are these equivalent?" | Group Anagrams |
| **Remember what you've seen** | value/prefix → index or count | scanning left part for a complement | Two Sum, Subarray Sum Equals K |

> **Interview tip:** State the idiom and the exact key before you code: *"I'll use a seen-map from complement value to index."* Half of hash-map bugs are a poorly chosen key; deciding it out loud forces you to get it right first.

## How It Works

### Counting

A frequency map answers "how many of each?" in one pass. **Valid Anagram** (LC 242): count characters of `s`, decrement for `t`, and any non-zero at the end means mismatch. **Ransom Note** (LC 383) is the same with a one-directional check. **Majority Element** (LC 169) can count then scan, though Boyer–Moore voting beats it on space.

```text
count = {}
for x in items:
    count[x] = count.get(x, 0) + 1
# now O(1) to ask "how many x?"
```

### Grouping by a canonical key

The insight in **Group Anagrams** (LC 49) is that anagrams share a *canonical form*. Map each word to that form and bucket by it:

```text
groups = {}                       # canonical key -> list of words
for w in words:
    key = canonical(w)            # e.g. sorted(w) OR a 26-count tuple
    groups.setdefault(key, []).append(w)
return list(groups.values())
```

Two natural keys: the **sorted string** (`"eat" -> "aet"`), costing O(L log L) per word, or a **26-length character-count tuple** (`(1,0,...,1,...)`), costing O(L). For lowercase input the count-tuple key removes the sort entirely — a good optimization to volunteer.

### Remembering what you've seen

The most powerful idiom: as you scan, store what you've encountered so a future element can query it in O(1). **Two Sum** (LC 1): for each `x`, ask whether `target - x` was already seen; if so you're done, otherwise record `x`'s index.

```text
seen = {}                         # value -> index
for i, x in enumerate(a):
    if target - x in seen:
        return (seen[target - x], i)
    seen[x] = i
```

**Longest Consecutive Sequence** (LC 128) is the subtle one. Put all numbers in a set, then only start counting a run from a number `x` whose predecessor `x-1` is absent — i.e. a genuine sequence start:

```text
S = set(a)
best = 0
for x in S:
    if x - 1 not in S:            # x starts a run
        y = x
        while y + 1 in S: y += 1
        best = max(best, y - x + 1)
return best
```

```mermaid
flowchart TD
  A["for each x in set"] --> B{"x-1 in set?"}
  B -->|yes| C["skip: x is mid-run,<br/>counted from its start"]
  B -->|no| D["walk x, x+1, x+2 ...<br/>until gap"]
  D --> E["update best length"]
```

The `while` inside the `for` looks quadratic but isn't: the inner walk only ever runs for a *start* element, and each number is visited by exactly one walk across the whole algorithm. Total inner steps ≤ n, so it's **O(n) time, O(n) space** — the same amortized reasoning as a [monotonic stack](/courses/dsa-daa/stacks-queues-hashing/monotonic-stack/).

### Prefix-sum counts

A map of prefix sums turns subarray questions into complement lookups. **Subarray Sum Equals K** (LC 560): a subarray `(j, i]` sums to `k` iff `prefix[i] - prefix[j] = k`, so count how many earlier prefixes equal `prefix[i] - k`.

```text
count = {0: 1}                    # empty prefix
running = 0; total = 0
for x in a:
    running += x
    total += count.get(running - k, 0)
    count[running] = count.get(running, 0) + 1
return total
```

The `{0: 1}` seed is essential — it credits subarrays that start at index 0. This idiom generalizes far; see [prefix-sums-and-difference-arrays](/courses/dsa-daa/arrays-and-strings/prefix-sums-and-difference-arrays/) for the family (counts mod k, longest zero-sum, and difference arrays).

## Variations & Alternatives

**Array as a map.** When keys are small bounded integers — 26 lowercase letters, ASCII, digits — a fixed-size array is a faster, allocation-free hash map with perfect hashing and better cache behavior. Prefer `int[26]` over a `HashMap<Character,Integer>` when you can.

**Bitmask as a key.** For set-membership over a small alphabet (does this string use an odd count of some letter?), a single integer bitmask replaces a map — the trick behind palindrome-permutation and "longest substring with even vowel counts" problems. See [bit-manipulation-patterns](/courses/dsa-daa/advanced-topics/bit-manipulation-patterns/).

**Map + heap or bucket sort.** **Top K Frequent Elements** (LC 347): count with a map, then either a size-k min-heap (O(n log k)) or bucket sort by frequency (O(n)). The map does the counting; a second structure does the selection — see [top-k-patterns](/courses/dsa-daa/heaps-and-greedy/top-k-patterns/).

**Map + array composition.** **Insert Delete GetRandom O(1)** (LC 380) pairs a `value → index` map with a dynamic array: the map gives O(1) membership and locate-for-delete, the array gives O(1) random access; deletion swaps the target with the last element to keep the array dense.

**When sorting beats hashing.** If n is tiny, if the output must be ordered, or if memory is tight and the values are already sortable in place, an O(n log n) sort can win — no hashing overhead, no worst-case blowup, and it often makes duplicate/grouping logic a simple adjacent-comparison.

## Where It Shows Up in Interviews

- **Two Sum** (LC 1): seen-map of complement→index; the reason unsorted Two Sum doesn't need [two-pointers](/courses/dsa-daa/arrays-and-strings/two-pointers/).
- **Group Anagrams** (LC 49): canonical-key grouping; sorted string vs count-tuple key.
- **Top K Frequent Elements** (LC 347): count-map plus heap or bucket sort.
- **Subarray Sum Equals K** (LC 560): prefix-sum count map with the `{0:1}` seed.
- **Longest Consecutive Sequence** (LC 128): set membership with the "only start at a run's head" O(n) trick.
- **Valid Anagram** (LC 242) / **Ransom Note** (LC 383): frequency counting.
- **First Unique Character in a String** (LC 387): count then re-scan for the first with frequency 1.
- **Insert Delete GetRandom O(1)** (LC 380): map + array composed design.
- **Contains Duplicate II** (LC 219): seen-map of value→last index with a distance check.

## Trade-offs & Failure Modes

- **Average O(1), worst-case O(n).** Hash collisions degrade a bucket to a linear scan; the adversarial story is **hash flooding**, where crafted keys all collide (real CVEs exist). Interview answer: randomized hashing or a tree-backed bucket (Java 8's `HashMap` degrades to a red-black tree at 8 collisions).
- **Mutable keys.** Mutating an object after using it as a key corrupts its bucket placement. Keys must be effectively immutable — a frequent Java/Python-with-lists gotcha.
- **Float keys.** Floating-point equality and hashing are treacherous (`0.1 + 0.2 != 0.3`); avoid floats as keys, or quantize to an integer representation.
- **Forgetting the empty-prefix seed.** Omitting `{0: 1}` in prefix-sum counting silently drops every subarray that begins at index 0.
- **Counting order-sensitive keys wrong.** In Group Anagrams, using the raw string (not a canonical form) as the key defeats the whole point.
- **Iteration-order assumptions.** A plain hash map has no defined order; if you need insertion or sorted order, use a `LinkedHashMap` / `TreeMap` (or Python's insertion-ordered `dict` deliberately, not by accident).

## Interview Follow-up Questions

**"How does Longest Consecutive Sequence stay O(n) with a while-loop inside the for-loop?"**
The inner walk runs only for numbers that start a run (whose predecessor is absent), and each number is visited by exactly one such walk over the entire execution. Total inner iterations are bounded by n, so despite the nesting the algorithm is linear — an amortized argument.

**"Your Group Anagrams key is a sorted string — total complexity, and can you avoid the sort?"**
Sorting each of the words costs O(L log L), so O(N · L log L) overall. Replace the key with a 26-length character-count tuple (or a comma-joined count string) built in O(L); that drops it to O(N · L) and removes the sort entirely.

**"What's the worst case for a hash map and when does it bite?"**
O(n) per operation when all keys collide into one bucket — either pathological data or a deliberate hash-flooding attack. Mitigations: a randomized/seeded hash function, or buckets that convert to balanced trees so a hot bucket is O(log n) instead of O(n).

**"Two Sum on a sorted array — do you still reach for the map?"**
No — sorted input unlocks the [two-pointer](/courses/dsa-daa/arrays-and-strings/two-pointers/) converging scan at O(1) extra space. The map is the tool precisely when the array is unsorted and you need original indices, which sorting would destroy.

**"When would you pick an array over a hash map?"**
When keys are small bounded integers (letters, digits, small ranges). A fixed array is a perfect hash: no collisions, no hashing cost, contiguous and cache-friendly — strictly better than a general map for that key space.

**"Chaining vs open addressing — why care in an interview?"**
Chaining stores collisions in per-bucket lists (simple, tolerates high load factors); open addressing probes for the next free slot (better cache locality, but performance craters as the load factor approaches 1 and deletion needs tombstones). Naming the trade-off signals you understand the map's internals rather than treating it as magic.

## Resources

- [LeetCode Explore — Hash Table](https://leetcode.com/explore/learn/card/hash-table/) — the official card covering set vs map design and the core idioms with problems.
- [Two Sum editorial](https://leetcode.com/problems/two-sum/editorial/) — the cleanest statement of the seen-map complement pattern.
- [Subarray Sum Equals K editorial](https://leetcode.com/problems/subarray-sum-equals-k/editorial/) — derives the prefix-sum count map and the empty-prefix seed.
- [NeetCode — Group Anagrams](https://www.youtube.com/watch?v=vzdNOK2oB2E) — contrasts the sorted-string and count-tuple keys.
- [CP-Algorithms — Hashing / string hashing](https://cp-algorithms.com/string/string-hashing.html) — for the follow-up on how hashing actually works and collision handling.
- [Wikipedia — Hash table](https://en.wikipedia.org/wiki/Hash_table) — chaining vs open addressing, load factor, and the hash-flooding attack for depth.
