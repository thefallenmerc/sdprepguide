---
title: "Disaster Recovery (RPO/RTO, Backups)"
description: "RPO and RTO as the vocabulary of loss, backup strategies that actually restore, and multi-region DR tiers."
order: 7
status: stub
chapterType: pattern
difficulty: intermediate
tags: [disaster-recovery, rpo-rto, backups, multi-region]
companies: [Amazon, GitLab, HDFC-Bank, Atlassian]
---

## What & Why

- RPO = how much data you can lose; RTO = how long you can be down — every DR decision prices these two numbers.
- Backups you've never restored are hopes, not backups (the GitLab 2017 incident as the canonical lesson).

## How It Works

- Backup mechanics: full/incremental/continuous (WAL archiving, PITR), the 3-2-1 rule, immutable/offsite copies.
- DR tiers: backup-restore → pilot light → warm standby → active-active, with cost and RTO for each.
- Failover runbooks: DNS/traffic shifting, data-store promotion, and the failback problem.

## Variations & Alternatives

- Same-region AZ redundancy vs cross-region DR vs multi-cloud (and whether the last is worth it).
- Logical backups vs snapshots; backup vs replication (replication copies your mistakes instantly).

## Where It Shows Up in Interviews

- "Your region is down — walk me through recovery" and compliance-driven designs (banking RPO≈0).
- Trade-off pricing: active-active cost vs RTO minutes.

## Trade-offs & Failure Modes

- Untested restores, backup corruption discovered during the incident, split-brain after failover.
- Active-active conflict resolution complexity vs standby's wasted spend.

## Interview Follow-up Questions

- 5-8 pushes: achieving RPO=0 across regions, restore-time math for TB-scale DBs, DR testing cadence, partial-failure (one service, not region) recovery.

## Resources

- AWS DR whitepaper (tiers), GitLab database incident postmortem, Google SRE on data integrity, Stripe/Atlassian region failover posts.
