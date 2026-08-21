---
title: "Math & Number Theory Essentials (GCD, Modpow, Primes)"
description: "Euclid's GCD, fast modular exponentiation, modular inverse, the sieve of Eratosthenes, nCr mod p, and the overflow discipline big-count problems demand."
order: 2
status: complete
chapterType: concept
difficulty: intermediate
tags: [math, number-theory, primes, modular-arithmetic, combinatorics]
companies: [Google, Amazon, Meta, Microsoft, Stripe]
---

## What & Why

Most "math" interview problems don't need deep number theory — they need a compact, reliable kit applied without arithmetic bugs. That kit is: Euclid's GCD, fast modular exponentiation, the sieve of Eratosthenes, modular inverse, and `nCr mod p`. Ninety percent of math-flavored asks are a thin wrapper over one of these.

The second half of the story is *discipline*. Combinatorial counting problems routinely produce answers larger than a 64-bit integer, so they ask for the result modulo a large prime — almost always `1_000_000_007` (`1e9 + 7`). The algorithm doesn't change; what changes is that every intermediate must be reduced mod p, and you must handle the two traps that reduction introduces: negative remainders after subtraction, and division (which becomes multiplication by a modular inverse). Getting the algorithm right but the modular hygiene wrong is the single most common way these problems fail.

> **Interview tip:** When you see "return the answer modulo `10^9 + 7`," that is a signal, not a decoration. It means the true answer overflows, so you must reduce as you go — never compute the big number and mod at the end.

## How It Works

### GCD and LCM (Euclid)

`gcd(a, b) = gcd(b, a mod b)`, terminating when `b = 0`. It works because any common divisor of `a` and `b` also divides `a mod b`.

```
gcd(a, b): while b: a, b = b, a % b; return a
```

It runs in **O(log min(a, b))** — see the follow-up below for why. For LCM, compute it as `a / gcd(a, b) * b`, dividing *before* multiplying so the intermediate never exceeds the true LCM and you dodge overflow.

### Modular arithmetic rules

Reduction distributes over `+`, `−`, `×` but **not** `÷`:

| Operation | Rule |
|---|---|
| Add | `(a + b) % m` |
| Subtract | `((a - b) % m + m) % m` — add `m` back |
| Multiply | `(a * b) % m` (cast to 64-bit first) |
| Divide by `b` | `a * inverse(b) % m` |

`1e9 + 7` is chosen because it's prime (so every nonzero residue has a modular inverse via Fermat), it's large enough that a single product of two reduced values fits in a signed 64-bit integer (`(1e9)^2 ≈ 1e18 < 9.2e18`), and it's small enough that the reduced values stay in 32 bits.

### Fast modular exponentiation (binary exponentiation)

Compute `x^n mod m` in **O(log n)** by squaring: examine `n` bit by bit, squaring the running base each step and multiplying it into the result when the current bit is 1.

```
modpow(x, n, m):
    result = 1; x %= m
    while n > 0:
        if n & 1: result = result * x % m
        x = x * x % m
        n >>= 1
    return result
```

This is the engine behind `Pow(x, n)` and behind every modular inverse and `nCr` below.

### Modular inverse (Fermat's little theorem)

When `m` is prime and `gcd(a, m) = 1`, Fermat gives `a^(m-1) ≡ 1 (mod m)`, so `a^(m-2)` is the inverse of `a`. Thus `inverse(a) = modpow(a, m - 2, m)` — one `O(log m)` call. (When `m` isn't prime, use the extended Euclidean algorithm instead.)

### Sieve of Eratosthenes

Mark composites by crossing off multiples of each prime starting from `p*p`:

```mermaid
flowchart LR
  A["is_prime[2..n] = true"] --> B["p = 2"]
  B --> C{"p*p <= n?"}
  C -->|yes| D["cross off p*p, p*p+p, ... as composite"]
  D --> E["p = next unmarked"]
  E --> C
  C -->|no| F["remaining unmarked are prime"]
```

The runtime is **O(n log log n)** because the total work is `n · Σ(1/p)` over primes `p ≤ n`, and that harmonic-over-primes sum grows like `log log n`. Store the *smallest prime factor* (SPF) of each number during the sieve and you can factorize any `k ≤ n` in `O(log k)` afterward by repeatedly dividing by its SPF.

### Combinatorics mod p

For many `nCr` queries with `n` up to ~`10^6`, precompute once:

- `fact[i] = i!  mod p` for all `i`,
- `invfact[i] = inverse(fact[i]) mod p`, computed efficiently as `invfact[n] = modpow(fact[n], p-2, p)` then `invfact[i-1] = invfact[i] * i % p` walking downward.

Then each query is O(1): `C(n, r) = fact[n] * invfact[r] % p * invfact[n-r] % p`. Precompute is O(n); each of the many queries is O(1).

## Variations & Alternatives

- **GCD applications.** *Water and Jug Problem* reduces to Bézout's identity: you can measure `t` liters with jugs `a` and `b` iff `t` is a multiple of `gcd(a, b)` (and `t ≤ a + b`). *Fraction to Recurring Decimal* uses remainder-cycle detection — the same modular-remainder machinery.
- **Combinatorics without heavy machinery.** *Unique Paths* is just `C(m + n - 2, m - 1)`; *Pascal's Triangle* builds `nCr` additively with `C(n, r) = C(n-1, r-1) + C(n-1, r)`, which needs no modular inverse at all when values fit.
- **Lucas' theorem** computes `nCr mod p` when `n` is astronomically large but `p` is small, by working on the base-`p` digits of `n` and `r`.
- **Randomized primality (Miller-Rabin)** is the name to drop for testing primality of numbers far beyond sieve range (hundreds of bits) — probabilistic, fast, the basis of real crypto libraries.

## Where It Shows Up in Interviews

- **Direct asks:** *Count Primes* (sieve), *Pow(x, n)* (binary exponentiation — watch the negative-exponent and `INT_MIN` cases), *Excel Sheet Column Title / Number* (bijective base-26, the classic off-by-one).
- **Counting DPs mod `10^9 + 7`:** distinct paths, ways to decode/tile/partition — the algorithm is a DP, but the grading criterion is whether every transition is reduced correctly.
- **GCD as a subroutine** inside array problems (e.g., "GCD of the whole array," "smallest subarray with GCD 1").

> **Pitfall:** `Pow(x, n)` with `n = INT_MIN` overflows when you negate it. Promote `n` to a `long` before doing `n = -n`, or handle the sign via the `long` accumulator.

## Trade-offs & Failure Modes

- **The negative-remainder bug.** After any subtraction under a modulus, the result can be negative in languages where `%` follows the sign of the dividend (C++, Java). Always write `((a - b) % m + m) % m`. Python's `%` is already non-negative, which hides the bug locally but not in ported code.
- **Overflow before reduction.** In C++/Java, `a * b` where both are near `10^9` overflows a 32-bit `int` *before* you mod. Cast to 64-bit first: `(long)a * b % m`.
- **Dividing under a modulus.** You cannot write `(a / b) % m`. Division requires multiplying by the modular inverse, which requires `m` prime (Fermat) or `gcd(b, m) = 1` (extended Euclid). Forgetting this silently returns garbage.
- **Recomputing binomials per query.** Calling an `O(n)`-per-query `nCr` inside a loop is quadratic; precompute factorials and inverse factorials once for `O(1)` queries.
- **Sieve memory.** A boolean sieve to `10^8` is ~100 MB; use a bitset or segment the sieve if the range is huge.

## Interview Follow-up Questions

- **"Why is Euclid's algorithm logarithmic?"** In two steps `gcd(a, b) → gcd(b, a mod b) → gcd(a mod b, b mod (a mod b))`, the larger argument at least halves: for any `a ≥ b`, `a mod b < a / 2` (if `b ≤ a/2` then `a mod b < b ≤ a/2`; if `b > a/2` then `a mod b = a - b < a/2`). So the values shrink geometrically — O(log min(a, b)) iterations.
- **"Compute `C(n, k) mod p` for `n` up to `10^6` across many queries."** Precompute `fact[]` and `invfact[]` in O(n) (one `modpow` for the top inverse factorial, then a downward recurrence). Each query is `fact[n] * invfact[k] % p * invfact[n-k] % p` in O(1).
- **"Why `10^9 + 7` specifically?"** It's prime (enables Fermat inverses), the product of two reduced values fits in signed 64-bit, and reduced values stay within 32 bits — a sweet spot for correctness and speed.
- **"Derive the modular inverse from Fermat's little theorem."** For prime `m` and `gcd(a, m) = 1`, `a^(m-1) ≡ 1`, so `a · a^(m-2) ≡ 1`, meaning `a^(m-2) mod m` is `a⁻¹`. Compute it with binary exponentiation in O(log m).
- **"Why start the sieve's inner loop at `p*p`?"** Every composite below `p*p` that has `p` as a factor also has a smaller prime factor, so it was already crossed off. Starting at `p*p` avoids redundant marking.
- **"How do you factorize many numbers up to `n` quickly?"** Store the smallest prime factor for each value during the sieve; then factorize any `k` by dividing out its SPF repeatedly — O(log k) per number, no trial division.
- **"How would you test whether a 200-bit number is prime?"** The sieve is hopeless at that scale; use Miller-Rabin, a probabilistic test that's correct with overwhelming probability across a few random witnesses (and deterministic below fixed bounds with chosen witnesses).

## Resources

- [CP-Algorithms: Binary exponentiation](https://cp-algorithms.com/algebra/binary-exp.html) — the definitive derivation of modpow and its use for modular inverse.
- [CP-Algorithms: Sieve of Eratosthenes](https://cp-algorithms.com/algebra/sieve-of-eratosthenes.html) — complexity proof, linear sieve, and SPF factorization.
- [CP-Algorithms: Modular inverse](https://cp-algorithms.com/algebra/module-inverse.html) — Fermat vs extended Euclid vs the O(n) batch method.
- [CP-Algorithms: Binomial coefficients](https://cp-algorithms.com/combinatorics/binomial-coefficients.html) — factorial precomputation and Lucas' theorem.
- [Khan Academy: Modular arithmetic](https://www.khanacademy.org/computing/computer-science/cryptography/modarithmetic/a/what-is-modular-arithmetic) — clean first-principles intro to the reduction rules.
- [LeetCode Pow(x, n) editorial](https://leetcode.com/problems/powx-n/editorial/) — fast exponentiation with the negative-exponent and overflow edge cases.
- [Numberphile: 1e9+7 and why competitive programmers love primes](https://www.youtube.com/watch?v=lJ3CD9M3nEQ) — accessible intuition for modular arithmetic in counting problems.
