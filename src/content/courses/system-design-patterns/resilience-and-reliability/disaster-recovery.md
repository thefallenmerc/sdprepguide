---
title: "Disaster Recovery (RPO/RTO, Backups)"
description: "RPO and RTO as the vocabulary of loss, the four DR tiers priced against each other, backups that provably restore, and the failover runbook discipline nobody rehearses."
order: 7
status: complete
chapterType: pattern
difficulty: intermediate
tags: [disaster-recovery, rpo-rto, backups, failover, business-continuity]
companies: [Amazon, GitLab, HDFC-Bank, Atlassian, Stripe]
---

## What & Why

Disaster recovery is the discipline of answering two questions **before** the disaster: *how much data can we afford to lose?* and *how long can we afford to be down?* Those answers have names:

- **RPO (Recovery Point Objective)** — the maximum acceptable data loss, measured backwards in time from the disaster. RPO of 1 hour means "we may lose up to the last hour of writes."
- **RTO (Recovery Time Objective)** — the maximum acceptable downtime, measured forwards from the disaster until service is restored.

Every DR decision is a price tag attached to these two numbers. Shrinking RPO means copying data off-site more often (or continuously); shrinking RTO means keeping more infrastructure warm and idle. A bank clearing payments needs RPO ≈ 0 and pays for synchronous cross-region replication; an internal analytics dashboard can accept RPO = 24h with a nightly backup.

```mermaid
flowchart LR
  A["Last recoverable<br/>copy of data"] -->|"RPO window<br/>(data lost)"| B["💥 Disaster<br/>strikes"]
  B -->|"RTO window<br/>(service down)"| C["Service restored<br/>on recovered data"]
  style A fill:#22863a,color:#fff
  style B fill:#cb2431,color:#fff
  style C fill:#22863a,color:#fff
```

Read the timeline carefully: **RPO looks backwards** from the incident (everything between the last good copy and the disaster is gone), and **RTO looks forwards** (everything between the disaster and restoration is downtime). The two are independent — you can have a 5-minute RTO with a 24-hour RPO (fast failover onto stale data) or a zero RPO with a 6-hour RTO (no data lost, but restore is slow).

The reason DR is a *discipline* and not a feature: the technology (snapshots, replicas, DNS failover) is the easy 20%. The hard 80% is verification, runbooks, decision authority, and rehearsal — the parts that only reveal their absence during the incident.

> **Interview tip:** Open any DR discussion by asking for (or stating) RPO and RTO per system tier. "What's the RPO requirement?" instantly reframes the conversation from vague resilience talk into a costed engineering decision — a strong seniority signal.

## How It Works

### The DR tier ladder

There are four canonical strategies, each buying a better RTO/RPO with more standing cost:

| Tier | What's running in the recovery site | Typical RTO | Typical RPO | Relative cost | Fits |
|---|---|---|---|---|---|
| **Backup & restore** | Nothing — just backup storage | Hours–days | Hours (last backup) | $ | Dev/internal tools, tier-3 systems |
| **Pilot light** | Data replicated live; minimal core (DB replica) on; app servers off | 10s of minutes–hours | Minutes–seconds | $$ | Most business apps |
| **Warm standby** | Scaled-down but fully functional copy serving no (or shadow) traffic | Minutes | Seconds | $$$ | Revenue-critical services |
| **Multi-region active-active** | Full capacity in every region, all serving traffic | ~0 (traffic shifts) | ~0 | $$$$ | Payments, tier-0 platforms |

Active-active is really a *high-availability topology* more than a DR posture — it eliminates the failover event for region loss, at the price of multi-writer data complexity. That topology (write routing, conflict resolution, data residency) gets full treatment in [Multi-Region & Active-Active](/courses/system-design/staff-level-dimensions/multi-region-active-active/); this chapter stays on the DR discipline that even active-active systems still need — because active-active protects you from *region loss*, not from *bad data replicated everywhere instantly*.

### Backup mechanics that actually restore

**The 3-2-1 rule:** at least **3** copies of the data, on **2** different media/systems, with **1** off-site (different region, ideally different account/provider). The modern extension for ransomware is 3-2-1-1-0: **1** copy immutable/offline, **0** errors on restore verification.

**Backup types:**

| Type | What it captures | Restore path | Trade-off |
|---|---|---|---|
| **Full** | Everything, every time | Single restore step | Slow to take, expensive to store |
| **Incremental** | Changes since *last backup of any kind* | Full + every incremental in chain | Fast/cheap to take; long fragile restore chain |
| **Differential** | Changes since *last full* | Full + one differential | Middle ground; differentials grow until next full |
| **Continuous (WAL/binlog archiving)** | Every committed transaction | Base backup + log replay to any instant | Near-zero RPO + point-in-time recovery; operationally heavier |

**Snapshot vs logical backup:** a block-level snapshot (EBS, ZFS) is fast and captures everything, but it's storage-format-coupled — you restore it onto the same engine version, and a corrupted page snapshots corrupted. A logical backup (`pg_dump`, `mysqldump`) is portable, human-inspectable, and survives storage-level corruption, but is slow at TB scale and restores even slower (index rebuilds). Mature setups run both: snapshots for fast full-instance recovery, plus WAL archiving for point-in-time, plus periodic logical dumps as the corruption-proof last resort.

**Verification is the backup.** The canonical horror story is GitLab's 2017 database incident: an engineer deleted the wrong production data directory, and the team then discovered that of their five backup/replication mechanisms, effectively none was reliably working — the scheduled `pg_dump` had been silently failing for weeks (a version mismatch made it a no-op), S3 backups were empty, and they recovered only from a 6-hour-old staging snapshot that existed by luck. The lesson generalizes: **an unrestored backup is a hope, not a backup.** Verification means automated *restore drills* — regularly restore to a scratch environment, run integrity checks (checksums, row counts, application smoke tests), and alert on drill failure the way you'd alert on prod being down.

**Immutable and air-gapped copies:** modern ransomware deletes backups before encrypting production, and a compromised admin credential can do the same. Object-lock/WORM storage (S3 Object Lock in compliance mode), separate cloud accounts with independent credentials, or genuinely offline copies make the backup unreachable from the blast radius of the compromise.

> **Pitfall:** Replication is not backup. A replica applies your `DROP TABLE` in milliseconds — it faithfully copies your mistakes. Replication protects against *hardware/zone loss*; backups protect against *bad data* (bugs, fat fingers, ransomware). You need both, and interviewers love candidates who say this unprompted.

### Failover runbooks

The failover itself is a sequenced, rehearsed procedure, not an ad-hoc scramble:

1. **Declare** — a named role (incident commander / on-call lead) has pre-agreed authority to declare disaster and trigger failover. Deciding *who decides* during the incident wastes the RTO budget on a meeting.
2. **Fence the old primary** — stop writes at the source (kill connections, revoke credentials, isolate network) so a half-dead region can't keep accepting writes and create split-brain.
3. **Promote data stores** — replica promotion, checking replication lag first: whatever hadn't replicated is your *actual* RPO for this incident.
4. **Shift traffic** — DNS failover (mind TTLs and clients that ignore them), anycast/global load balancer, or client-side endpoint config.
5. **Communicate** — status page, stakeholder updates on a fixed cadence, support macros. The communication plan is written in the runbook, not improvised.
6. **Failback** — the step everyone forgets. The original region comes back with *stale* data; you must reverse-replicate everything written during the failover window, schedule a controlled cutback, and rehearse it — failback is a second failover, with the extra hazard that the old primary "thinks" it's still authoritative.

### DR testing cadence

| Level | What happens | Cadence (typical) |
|---|---|---|
| **Tabletop exercise** | Walk the runbook verbally with all roles present; find stale steps and unclear ownership | Quarterly |
| **Partial/component test** | Actually fail over one component (promote a replica, restore one DB to scratch) | Monthly–quarterly |
| **Full failover (game day)** | Fail the whole region, serve real traffic from DR, then fail back | Annually–semi-annually |

The gold standard is treating full failover as routine: organizations that regularly serve production from their DR site (or rotate active regions) have *evidence* their RTO is real. An untested runbook decays as fast as untested code.

### Scope DR by criticality tier

Uniform DR is either unaffordable or inadequate. Classify systems:

- **Tier 0** (payments, auth): RPO ≈ 0, RTO minutes → warm standby or active-active.
- **Tier 1** (core product): RPO minutes, RTO < 1h → pilot light with continuous replication.
- **Tier 2** (internal tools, analytics): RPO hours, RTO a day → backup & restore.

This tiering is also your restoration *order of operations* during a real disaster — restore tier 0 first, and know its dependency graph (tier-0 services that secretly depend on a tier-2 config store break the whole plan).

> **Deep dive:** DR isn't only region loss. A logic bug or bad migration that corrupts data replicates to every region instantly — active-active makes this *worse*, not better. The recovery tool is **point-in-time recovery (PITR)**: base backup plus WAL replay to the moment before the corruption. The hard part is finding that moment (audit logs, binlog inspection) and reconciling legitimate writes that landed *after* it — often a selective, table-level restore plus manual replay, which is why the RTO for corruption events is usually far worse than for region failure.

## Variations & Alternatives

- **Same-region multi-AZ vs cross-region DR:** multi-AZ (synchronous replication across availability zones) handles data-center loss with RPO 0 and near-zero RTO, and should be the default for anything stateful. Cross-region DR covers regional outages (rare but real — e.g., the us-east-1 incidents that take out large fractions of the internet) and regulatory geo-redundancy requirements. Most systems need multi-AZ always, cross-region by tier.
- **Multi-cloud DR:** protects against a *provider-level* failure or account compromise, at the cost of lowest-common-denominator architecture, doubled operational surface, and egress fees. For most companies it fails cost-benefit; it appears in banking/regulated contexts where a regulator demands provider independence. A cheaper middle ground: backups (not live infra) replicated to a second cloud/account.
- **Backup vs replication vs PITR:** three different products often confused — replication for availability (seconds, copies mistakes), snapshots/backups for durability (restore points), WAL/binlog archiving for surgical point-in-time recovery. Robust designs layer all three.
- **DR-as-code:** the pilot-light environment defined entirely in Terraform/CloudFormation and spun up on demand — cheaper than warm standby, but your RTO now includes provisioning time *and* the risk that the IaC has drifted from production. Only viable with regular spin-up drills.

## Where It Shows Up in Interviews

- **"Your region just went down — walk me through recovery."** The interviewer wants the runbook shape: declare → fence → promote → shift traffic → communicate → (later) fail back, with RPO/RTO quantified at each step. Mentioning replication lag as the realized RPO, and failback as its own planned event, separates staff-level answers from mid-level ones.
- **Compliance-driven design:** "Design a payment ledger for a bank" implies RPO ≈ 0 and audited DR testing (regulators like RBI and frameworks like SOC 2 mandate documented, tested DR). Expect to defend synchronous replication's latency cost.
- **Trade-off pricing:** "Would you run this active-active?" is a cost question in disguise — 2× standing infra plus multi-writer complexity vs the revenue of the minutes of RTO saved. Quantify: "This service earns $X/minute; warm standby's 5-minute RTO risks $5X per event, active-active costs $Y/month extra — at our incident frequency, standby wins."
- **The verification probe:** "How do you know your backups work?" Any answer that isn't "automated restore drills with integrity checks" is the wrong answer.

## Trade-offs & Failure Modes

- **Untested restores** — the #1 DR failure. Backups silently fail (permissions changes, version mismatches, full disks) for months and are discovered only during the incident. Mitigation: restore drills are monitored production jobs.
- **Restore time at scale** — RTO math people skip: restoring a 10 TB database at 500 MB/s is ~5.5 hours of copy *before* WAL replay and index warm-up. If the measured restore time exceeds the RTO, the backup-restore tier is a paperwork fiction and you actually need standby replicas.
- **Split-brain after failover** — the old primary keeps accepting writes because it was never fenced; now two datasets have diverged and someone must merge them by hand. Fencing (STONITH-style) is a mandatory runbook step, not an optional one.
- **Failback amnesia** — teams rehearse failover, then run degraded in the DR region for weeks because nobody planned the reverse migration; data written during the outage complicates every day of delay.
- **Correlated backups** — all three "copies" in the same account, reachable by the same credentials, deletable by the same ransomware or the same angry script. 3-2-1 exists precisely to break this correlation.
- **Active-active's hidden costs** — conflict resolution, write routing, and doubled infra spend versus warm standby's "wasted" idle capacity. Neither is free; the choice is which cost profile matches the business. And remember active-active does nothing for corruption events — you still need PITR-capable backups.
- **DR plan rot** — the runbook references decommissioned hosts, the DNS TTL was raised to 24h by another team, the standby DB is three versions behind. Cadenced testing is the only antidote.

## Interview Follow-up Questions

**1. "How would you achieve RPO = 0 across regions?"**
Synchronous cross-region replication — a write isn't acknowledged until durable in ≥2 regions (e.g., Spanner's Paxos commit, or semi-sync replication to a remote replica). The cost is added write latency bounded by inter-region RTT (~10–70 ms) and reduced availability if the remote region is unreachable — you're choosing C over A in CAP terms for the replication link. Most systems compromise: sync within region (multi-AZ), async across regions, accepting seconds of cross-region RPO.

**2. "Your backup is 10 TB. Walk me through the restore-time math."**
Restore time = data size / effective restore throughput, plus log replay, plus warm-up. At 500 MB/s that's ~5.5 h to copy, then WAL replay (depends on write volume since the base backup — potentially hours more), then cold-cache latency. If RTO is 1 hour, backup-restore can't meet it; I'd keep a standing replica (pilot light) and use backups only for corruption recovery.

**3. "How often should DR be tested, and how?"**
Layered cadence: quarterly tabletop walkthroughs of the runbook, monthly automated restore drills with integrity verification, and at least annual full game-day failovers serving real traffic from the DR site including failback. The metric that matters is measured RTO/RPO from real drills vs the stated objectives — if you've never measured it, you don't have an RTO, you have an aspiration.

**4. "One service is corrupted, not the whole region. How does recovery differ?"**
This is surgical recovery, not failover: identify the corruption timestamp from audit/binlogs, restore that service's data store to a scratch instance via PITR to just before the bad write, extract and reconcile affected rows, and replay/merge legitimate writes that occurred after. Region-level DR machinery (DNS failover, replica promotion) is useless here — which is why PITR capability and per-service backup granularity matter even for active-active systems.

**5. "Replication already copies our data to another region. Why keep backups?"**
Replication copies mistakes at replication speed: `DROP TABLE`, a bad migration, or ransomware encryption arrive at the replica in milliseconds. Backups provide *historical* restore points decoupled from live state, and immutable backups survive credential compromise. Replication answers "what if the hardware dies?"; backups answer "what if the data is wrong?"

**6. "How do you prevent split-brain during a regional failover?"**
Fence before promoting: ensure the old primary cannot accept writes — network isolation, revoking credentials, or quorum-based leases where the primary must continuously hold a majority-granted lease to serve writes (so a partitioned primary self-demotes when the lease expires). Never promote on a timer alone; promote after confirmed fencing or lease expiry.

**7. "The CFO asks why we're paying for a warm standby that serves no traffic. Defend or change it."**
Quantify both sides: standby cost/month vs (revenue per minute × RTO saved × expected regional incidents/year), plus any contractual SLA penalties and compliance requirements. If the math is thin, propose pilot light with DR-as-code and *measured* spin-up drills to prove the longer RTO is still within objective — cutting the cost while keeping the objective honest. What I won't do is keep the objective and silently remove the capability behind it.

## Resources

- [AWS Disaster Recovery of Workloads: Recovery in the Cloud (whitepaper)](https://docs.aws.amazon.com/whitepapers/latest/disaster-recovery-workloads-on-aws/disaster-recovery-workloads-on-aws.html) — the canonical source of the four-tier model (backup-restore → pilot light → warm standby → active-active) with concrete RTO/RPO and cost framing; the vocabulary interviewers expect.
- [GitLab's 2017 database incident postmortem](https://about.gitlab.com/blog/2017/02/10/postmortem-of-database-outage-of-january-31/) — the definitive "five backup mechanisms, zero working" story, told with unusual transparency; read it to internalize why restore verification is non-negotiable.
- [Google SRE Book — Data Integrity chapter](https://sre.google/sre-book/data-integrity/) — the deepest published treatment of defense-in-depth for data: soft deletion, backups, and *proactive restore validation*, with Google-scale war stories including the 2011 Gmail restore-from-tape.
- [Atlassian's April 2022 outage post-incident review](https://www.atlassian.com/engineering/post-incident-review-april-2022-outage) — a faulty script deleted ~400 customers' sites; restores existed but took up to two weeks because tooling only supported full-fleet, not per-tenant restore — a masterclass in "restore granularity is part of RTO."
- [AWS Multi-Region Fundamentals](https://docs.aws.amazon.com/whitepapers/latest/aws-multi-region-fundamentals/aws-multi-region-fundamentals.html) — sober guidance on when cross-region is and isn't worth it, including the observability and operational-readiness prerequisites teams skip.
- [PostgreSQL documentation — Continuous Archiving and PITR](https://www.postgresql.org/docs/current/continuous-archiving.html) — the concrete mechanics of base backups + WAL replay to a target timestamp; grounds the PITR discussion in real commands.
- [Veeam 3-2-1-1-0 rule explainer](https://www.veeam.com/blog/321-backup-rule.html) — short, practical treatment of the modern backup rule including the immutability extension that answers ransomware.
