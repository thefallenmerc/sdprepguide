---
title: "Graceful Degradation & Feature Flags"
description: "Shedding non-essential work under stress, and using flags as operational kill switches."
order: 5
status: stub
chapterType: pattern
difficulty: intermediate
tags: [graceful-degradation, feature-flags, load-shedding, kill-switch]
companies: [Facebook, Netflix, Flipkart, LaunchDarkly]
---

## What & Why

- Serve a worse-but-working experience instead of an error page: stale cache, fewer recommendations, read-only mode.
- Feature flags double as kill switches — the fastest mitigation in an incident is a config change, not a deploy.

## How It Works

- Degradation ladders: rank features by criticality, shed from the bottom under load (Facebook's Defcon-style levers).
- Flag architecture: flag service, local evaluation with cached rules, percentage rollouts, targeting.
- Automated triggers: shed when p99 or queue depth crosses thresholds vs manual operator levers.

## Variations & Alternatives

- Static fallbacks (default data) vs dynamic (stale-while-revalidate) vs feature removal.
- Load shedding at the edge (reject) vs degradation (serve less) — complementary, not interchangeable.

## Where It Shows Up in Interviews

- Flash-sale designs: "traffic is 10× projection — what do you turn off?"
- Any answer to "what happens when the recommendation service dies?"

## Trade-offs & Failure Modes

- Flag debt: hundreds of stale flags with unknown interactions; flag-service outage as a new SPOF.
- Silent degradation hiding real failures if not surfaced in metrics.

## Interview Follow-up Questions

- 5-8 pushes: testing degraded paths regularly, flag evaluation latency, default-on vs default-off during flag-service outage, cleanup process.

## Resources

- Facebook "Defcon" reliability talks, Fowler feature-toggle article, LaunchDarkly/Unleash architecture docs, Google SRE on load shedding and graceful degradation.
