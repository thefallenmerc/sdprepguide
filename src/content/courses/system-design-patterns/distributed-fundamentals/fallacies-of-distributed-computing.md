---
title: "Fallacies of Distributed Computing"
description: "The eight classic fallacies, the production failures each one causes, and the defensive patterns that answer them."
order: 4
status: stub
chapterType: pattern
difficulty: beginner
tags: [fallacies, reliability, networking, failure-modes]
companies: [Amazon, Netflix, Uber, Swiggy]
---

## What & Why

- The eight fallacies (reliable network, zero latency, infinite bandwidth, secure network, fixed topology, one admin, zero transport cost, homogeneous network)
- Why they persist: local-call intuition transplanted onto RPCs
- Each fallacy maps to a real outage class — this chapter pairs every fallacy with its failure story and its countermeasure

## How It Works

- Fallacy-by-fallacy walkthrough: the wrong assumption, a concrete production symptom, the defensive pattern (timeouts, retries with jitter, idempotency, circuit breakers, TLS/zero-trust, service discovery)
- The partial-failure model: unlike a single machine, a distributed call can succeed, fail, or time out ambiguously
- How mature RPC stacks (gRPC deadlines, Envoy retries, mTLS) encode the countermeasures

## Variations & Alternatives

- Modern additions: "the cloud is homogeneous", "autoscaling is instant", "the clock is correct"
- Chaos engineering as institutionalized fallacy-testing

## Where It Shows Up in Interviews

- Reliability follow-ups: "what happens when this call times out?" — the fallacies are the checklist behind the question
- Design-review framing: naming the fallacy you're defending against earns senior signal
- Behavioral crossover: incident stories almost always reduce to one of the eight

## Trade-offs & Failure Modes

- Defensive machinery has costs: retry storms, timeout tuning, added latency from circuit breakers
- Over-defensiveness (aggressive retries without budgets) converts one failure into a cascading one

## Interview Follow-up Questions

- 5-7 pushes: design a safe retry policy, what breaks when a topology changes mid-deploy, ambiguous timeout on a payment call
- Each with a 1-3 sentence answer naming the pattern (idempotency key, retry budget, hedged request)

## Resources

- Deutsch/Gosling original list with modern commentaries, AWS Builders' Library on timeouts/retries/jitter
- "Notes on Distributed Systems for Young Bloods" and a Netflix chaos-engineering write-up
