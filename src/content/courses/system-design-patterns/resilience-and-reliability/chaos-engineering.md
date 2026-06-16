---
title: "Chaos Engineering"
description: "Deliberately injecting failure to prove resilience assumptions before production does it for you."
order: 6
status: stub
chapterType: pattern
difficulty: advanced
tags: [chaos-engineering, fault-injection, gamedays, reliability]
companies: [Netflix, Amazon, Gremlin, Hotstar]
---

## What & Why

- Hypothesis-driven experiments: "if an AZ dies, checkout still works" — verified by killing the AZ on purpose.
- Finds the gap between designed resilience and actual resilience (misconfigured timeouts, missing fallbacks).

## How It Works

- Method: steady-state metric → hypothesis → minimal blast radius experiment → measure → widen or fix.
- Injection types: instance kill (Chaos Monkey), latency injection, dependency blackhole, AZ/region evacuation drills.
- Guardrails: abort conditions, business-hours runs, opt-in scopes.

## Variations & Alternatives

- Automated continuous chaos (Netflix ChAP) vs scheduled gamedays vs DR drills.
- Fault injection in CI/staging vs production (and why staging lies).

## Where It Shows Up in Interviews

- Staff-level differentiator: "how do you know your failover works?"
- Reliability-focused rounds at Netflix/Amazon-style companies; Hotstar's pre-cricket-final load rehearsals.

## Trade-offs & Failure Modes

- Real user impact when blast radius is misjudged; chaos without observability is just vandalism.
- Cultural cost: needs blameless norms and mature on-call before it helps.

## Interview Follow-up Questions

- 5-8 pushes: first experiment you'd run, measuring blast radius, chaos in stateful systems, convincing leadership.

## Resources

- Principles of Chaos (principlesofchaos.org), Netflix Chaos Monkey/ChAP posts, AWS Fault Injection Simulator docs, "Chaos Engineering" O'Reilly book.
