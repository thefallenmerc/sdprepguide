---
title: "Math & Number Theory Essentials (GCD, Modpow, Primes)"
description: "Euclid's algorithm, fast modular exponentiation, sieve of Eratosthenes, and the modular arithmetic hygiene big-count problems demand."
order: 2
status: stub
chapterType: concept
difficulty: intermediate
tags: [math, number-theory, primes, modular-arithmetic]
---

## What & Why

- A compact math kit — GCD, modular exponentiation, prime sieves, combinatorics mod p — covers nearly every math-flavored interview ask
- Counting problems that overflow (answers mod 10^9+7) require modular discipline, not new algorithms

## How It Works

- Euclid's GCD and the O(log min(a,b)) argument; LCM via a/gcd*b to dodge overflow
- Fast modular exponentiation by squaring: O(log n) (Pow(x, n)); modular inverse via Fermat's little theorem
- Sieve of Eratosthenes: Count Primes, the n log log n intuition, and factorization by smallest prime factor

## Variations & Alternatives

- GCD applications: Water and Jug Problem (Bezout), Fraction to Recurring Decimal's cycle detection
- Combinatorics: Unique Paths via C(m+n-2, k), Pascal's Triangle; precomputed factorials + inverses mod p
- Randomized primality (Miller-Rabin) as a name-drop for big numbers

## Where It Shows Up in Interviews

- Count Primes, Pow(x, n), Excel Sheet Column Title (base conversion off-by-one)
- Mod-10^9+7 counting DPs where a missed mod or negative intermediate breaks submissions

## Trade-offs & Failure Modes

- Applying mod after subtraction without adding the modulus back — the negative-remainder bug
- Recomputing binomials per query vs O(n) factorial precomputation

## Interview Follow-up Questions

- "Why is Euclid's algorithm logarithmic? Sketch the argument"
- "Compute C(n, k) mod p for n up to 10^6 across many queries"

## Resources

- Modular arithmetic cheat sheets for contest-style counting
- Sieve visualizations and complexity derivations
