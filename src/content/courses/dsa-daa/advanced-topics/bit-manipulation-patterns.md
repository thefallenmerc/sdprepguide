---
title: "Bit Manipulation Patterns"
description: "The bitwise operator toolkit for interviews: XOR self-cancellation, n & (n-1) tricks, bitmask-as-set, power-of-two checks, and subset enumeration."
order: 1
status: complete
chapterType: concept
difficulty: intermediate
tags: [bit-manipulation, xor, bitwise, bitmask]
companies: [Google, Meta, Amazon, Apple, Bloomberg]
---

## What & Why

Bit manipulation is a small set of algebraic identities on integers that, once you internalize them, collapse an entire family of array and counting problems into O(1) extra space and a couple of instructions. The interview payoff is disproportionate: problems that look like they need a hash map or a sort get solved with a single XOR fold or a bit-counting loop, and the interviewer is really checking whether you know the identity and can *name the property that makes it work*.

There are two distinct uses to keep separate in your head:

- **Bits as arithmetic.** XOR, AND, OR, shifts, and two's-complement negation obey clean algebraic laws (XOR is associative, commutative, self-inverse). You exploit those laws to cancel duplicates, isolate bits, or add without a `+`.
- **Bits as a compact set.** A 32- or 64-bit integer *is* a subset of `{0, 1, …, 63}`. Membership, union, intersection, and iteration over subsets all become single operations. This is the bridge to [Bitmask DP](/courses/dsa-daa/dynamic-programming/bitmask-dp/), where the DP state is an integer standing for "which elements are used."

> **Interview tip:** Before you write the clever line, say the property out loud: "XOR is its own inverse, so pairs cancel and only the unique value survives." A silent bit trick reads as memorization; a narrated one reads as understanding.

## How It Works

### The operator toolkit

| Operation | Expression | Effect |
|---|---|---|
| Test bit `i` | `(x >> i) & 1` | 1 if bit `i` is set |
| Set bit `i` | `x \| (1 << i)` | turns bit `i` on |
| Clear bit `i` | `x & ~(1 << i)` | turns bit `i` off |
| Toggle bit `i` | `x ^ (1 << i)` | flips bit `i` |
| Lowest set bit | `x & -x` | isolates the lowest 1-bit |
| Clear lowest set bit | `x & (x - 1)` | drops the lowest 1-bit |
| Is power of two | `x > 0 && (x & (x - 1)) == 0` | exactly one bit set |
| Full-set mask of `n` bits | `(1 << n) - 1` | `n` low bits all 1 |

Two identities do most of the heavy lifting. `x & (x - 1)` clears the lowest set bit because subtracting 1 flips the lowest 1 to 0 and all the zeros below it to 1; AND-ing keeps everything above untouched and zeroes that run. `x & -x` isolates that same lowest bit, because `-x` is `~x + 1` in two's complement, which is exactly the bit pattern that lines up a single 1 at the lowest set position.

### XOR patterns

XOR obeys `a ^ a = 0`, `a ^ 0 = a`, and it is commutative and associative. That means XOR-ing a whole array folds every value that appears an even number of times to zero.

- **Single Number I** (every element twice except one): fold the array with XOR; pairs vanish, the loner remains. O(n) time, O(1) space.
- **Missing Number** (`0..n` with one missing): XOR all indices `0..n` and all values; everything present cancels its index-twin and the missing number is left. Equivalently `sum(0..n) - sum(arr)`, but XOR dodges overflow.
- **Single Number III** (two uniques, rest in pairs): XOR everything to get `a ^ b`. Since `a ≠ b`, that result has at least one set bit; pick any with `diff = xorAll & -xorAll`. That bit differs between `a` and `b`, so partition the array by whether that bit is set and XOR each half independently — each half now has exactly one unique.

### Counting set bits

- **Brian Kernighan:** loop `x &= x - 1`, incrementing a counter each iteration. It runs once per *set* bit rather than once per bit position — O(popcount) instead of O(32).
- **Counting Bits** (popcount for every `i` in `0..n`): the DP `dp[i] = dp[i >> 1] + (i & 1)` reuses the answer for `i` with its low bit stripped. O(n) total. An equivalent recurrence is `dp[i] = dp[i & (i - 1)] + 1`.

```mermaid
flowchart LR
  A["x = 1 0 1 1 0 0"] -->|"x & (x-1)"| B["1 0 1 0 0 0"]
  B -->|"x & (x-1)"| C["1 0 0 0 0 0"]
  C -->|"x & (x-1)"| D["0 0 0 0 0 0"]
  D --> E["count = 3 (three set bits, three steps)"]
```

### Building answers bit by bit

- **Sum of Two Integers** (no `+`): `a ^ b` is the sum without carries; `(a & b) << 1` is the carry. Loop until carry is zero. This is a hardware adder in software.
- **Reverse Bits:** shift the answer left, OR in the low bit of the input, shift input right, 32 times.

### Bitmask as a set

Represent a subset of up to ~20 elements as an integer. Add element `i` with `mask | (1 << i)`, test with `mask & (1 << i)`, remove with `mask & ~(1 << i)`. Iterate all `2^n` subsets with `for (int m = 0; m < (1 << n); m++)`. This is the entire representational trick behind [Bitmask DP](/courses/dsa-daa/dynamic-programming/bitmask-dp/) — the state that would be a `set<int>` becomes an `int`, so it can index a DP array.

> **Deep dive — enumerating submasks.** To visit every subset *of a given mask* `m` (not all `2^n`), use `for (int s = m; s > 0; s = (s - 1) & m)`. The `(s - 1) & m` step walks strictly downward through exactly the submasks of `m`. Summed over all masks this is `3^n`, the classic bound for "iterate every mask and each of its submasks" — the workhorse of SOS (sum-over-subsets) DP.

## Variations & Alternatives

- **Single Number II** (every element three times except one). Two clean approaches. (1) Per-bit counting: for each of 32 bit positions, count how many numbers have it set, take that count mod 3; the surviving bits form the answer. O(32n). (2) The two-variable finite automaton: maintain `ones` and `twos` bitmasks tracking "seen once (mod 3)" and "seen twice (mod 3)" per bit, updated with `ones = (ones ^ x) & ~twos; twos = (twos ^ x) & ~ones`. O(n) time, O(1) space, no 32-wide loop.
- **Maximum XOR of Two Numbers in an Array.** Greedy bit-by-bit from the most significant bit using a bit trie (or a hash set of prefixes): at each bit, check whether an opposite-bit prefix exists that lets you set this bit of the answer.
- **Language semantics.** Python integers are arbitrary precision, so there is no 32-bit wraparound and right shift is arithmetic (sign-extending) on negatives — you must mask with `& 0xFFFFFFFF` to emulate fixed-width behavior (this is why Sum of Two Integers is fiddly in Python). Java and C++ use two's complement with defined widths; C/C++ leave signed left-shift overflow undefined, so use `unsigned` when building masks near the sign bit.

## Where It Shows Up in Interviews

- **Screens:** Single Number and Counting Bits are common warm-ups; the interviewer expects the O(1)-space bit answer, not a hash map.
- **Curveballs:** Sum of Two Integers ("add without `+`") and Reverse Bits test whether you can simulate arithmetic on bits.
- **Design-flavored:** permission/feature-flag systems ("represent 40 capabilities compactly, test them in O(1)") are bitmask-as-set in disguise. Bloom-filter and hashing follow-ups lean on the same set-bit intuition.
- **The bridge to DP:** any problem with `n ≤ 20` and "which subset is used/visited" is a signal to encode state as a bitmask.

> **Pitfall:** `1 << i` is a 32-bit `int` in C++/Java. If `i` can be ≥ 31, you overflow; use `1L << i` (or `1ULL`). This bug silently corrupts bitmask DP over larger element sets.

## Trade-offs & Failure Modes

- **Signed vs logical shift.** Right-shifting a negative number is arithmetic (fills with sign bit) in Java `>>` and in C for signed types; Java's `>>>` is logical. Mixing them up breaks bit-counting on negatives. Prefer unsigned types or explicit masking.
- **Readability cost.** Bit tricks are write-once, read-never unless commented. In a real codebase, a `HashSet` is often the better call; in an interview, the bit solution signals fluency *if* you explain it. Judge the room.
- **Overflow in adder loops.** Sum of Two Integers must terminate; in fixed-width languages the carry eventually shifts out, but in Python you must mask each step or the loop never ends on negatives.
- **Cleverness without narration.** The single biggest failure mode is writing `x & -x` with no explanation. Interviewers penalize unexplained magic even when it's correct.

## Interview Follow-up Questions

- **"Why does XOR-ing everything find the single number? Name the two properties."** XOR is associative/commutative (so order doesn't matter) and self-inverse with `a ^ a = 0` and `a ^ 0 = a`. Every paired value cancels to 0, leaving the unique value XOR-ed with 0, which is itself.
- **"Do Single Number II without the mod-3 counting array."** Use the two-mask automaton: `ones` and `twos` track each bit's count mod 3; after processing all numbers `ones` holds the answer. O(1) space, single pass.
- **"How does `x & (x - 1)` clear the lowest set bit — prove it."** Let the lowest set bit be at position `k`. Bits below `k` are 0; subtracting 1 turns bit `k` into 0 and sets bits `0..k-1` to 1, leaving bits above `k` unchanged. AND-ing with the original zeroes out positions `0..k` and preserves the higher bits, so exactly bit `k` is cleared.
- **"Isolate the lowest set bit and explain `x & -x`."** In two's complement `-x = ~x + 1`. `~x` flips every bit; adding 1 propagates a carry up to and including the lowest original 1-bit, so `-x` agrees with `x` only at that bit (and disagrees everywhere else), making the AND that single bit.
- **"How would you check if two integers have opposite signs without comparisons?"** `(a ^ b) < 0` — XOR of the sign bits is 1 exactly when signs differ, making the result negative in two's complement.
- **"Given `n ≤ 18` cities, how do you encode 'visited set' for a tour DP?"** As an integer bitmask; bit `i` means city `i` is visited. State is `(mask, last)`, transitions flip one bit. See [Bitmask DP](/courses/dsa-daa/dynamic-programming/bitmask-dp/).
- **"Count bits for every number 0..n in O(n)."** `dp[i] = dp[i >> 1] + (i & 1)`: `i >> 1` drops the low bit (already computed), and `i & 1` adds it back.

## Resources

- [Bit Twiddling Hacks (Sean Eron Anderson, Stanford)](https://graphics.stanford.edu/~seander/bithacks.html) — the canonical compendium of every bit trick, with derivations; skim it once and you'll recognize patterns for years.
- [*Hacker's Delight* by Henry S. Warren](https://en.wikipedia.org/wiki/Hacker%27s_Delight) — the book Bit Twiddling Hacks draws from; the authoritative reference on integer bit algorithms.
- [CP-Algorithms: Bit manipulation](https://cp-algorithms.com/algebra/bit-manipulation.html) — concise, correct explanations of popcount, lowest-bit isolation, and submask enumeration.
- [LeetCode Single Number editorial](https://leetcode.com/problems/single-number/editorial/) — walks the XOR-fold argument and the property it relies on.
- [LeetCode Counting Bits editorial](https://leetcode.com/problems/counting-bits/editorial/) — derives the `dp[i >> 1] + (i & 1)` recurrence clearly.
- [GeeksforGeeks: Brian Kernighan's Algorithm](https://www.geeksforgeeks.org/count-set-bits-in-an-integer/) — the popcount-in-popcount-steps loop with a worked trace.
