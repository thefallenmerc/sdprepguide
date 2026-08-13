---
title: "Designing for Privacy & Compliance"
description: "GDPR/DPDP-era architecture: data classification at ingestion, right-to-be-forgotten deletion pipelines, crypto-shredding, residency pinning, consent propagation, and audit trails."
order: 3
status: complete
chapterType: concept
difficulty: advanced
tags: [privacy, gdpr, encryption, data-deletion, compliance, crypto-shredding]
companies: [Apple, Stripe, Google, Atlassian, Adobe, Razorpay]
---

## What & Why

Privacy is an architectural constraint, not a legal checkbox. GDPR (EU), DPDP (India, 2023), CCPA (California), PCI-DSS (cardholder data), and HIPAA (health data) all impose requirements that change *schemas, topology, retention, and key management* — decisions that are nearly impossible to retrofit. A system designed without deletion in mind will spend years building a deletion pipeline; a system designed with per-user encryption keys can satisfy the same requirement in one key-delete operation.

The structural demands, regulation by regulation:

| Regulation | What it demands structurally |
|---|---|
| GDPR / DPDP | Deletion on request (Art. 17 "right to erasure"), consent as a first-class signal, purpose limitation, data-residency options, 72-hour breach notification |
| CCPA/CPRA | Deletion + "do not sell" flags that must propagate to third parties |
| PCI-DSS | Cardholder data isolated in a minimal, audited scope — most of your infra must *never* see a PAN |
| HIPAA | Access controls + audit logs on every PHI touch; BAAs with every processor |

Why this is a staff-level dimension: interviewers rarely prompt for it. The signal is raising it *unprompted* — "we're storing emails and location history, so let me spend two minutes on data classification and the deletion story" — and then showing you know the genuinely hard parts: deletion across derived stores, backups, and ML training sets; residency vs global features; consent flowing through async pipelines.

> **Interview tip:** One sentence during the data-model section — "I'll tag these columns as PII now, because everything downstream (retention, deletion, access control) hangs off that classification" — is a cheap, high-signal staff move. Don't turn the interview into a law lecture; show that privacy shapes the *architecture*.

## How It Works

### Data classification and minimization at ingestion

Everything starts with knowing what you have. Mature systems (Google, Meta, Stripe) maintain a **data inventory**: every column/field/topic annotated with a classification (`PII_DIRECT` — email, phone; `PII_INDIRECT` — IP, device ID; `SENSITIVE` — health, payments; `NON_PII`) and a purpose. Practically:

- **Annotate at the schema level.** Protobuf/Avro field options, SQL column comments, or a central catalog (DataHub, Amundsen-style) — enforced in CI so a new PII column without a tag fails review.
- **Lineage tracking**: classification must *propagate* through pipelines. If `users.email` is PII, then the Kafka topic, the warehouse table, and the feature derived from it inherit the tag. Without lineage, deletion and audits are guesswork.
- **Minimize at the edge**: drop or truncate what you don't need *before* it enters the system — coarsen geolocation to city level, hash IPs, never log full request bodies. Data you never ingest is data you never have to delete, secure, or disclose.

### The right-to-be-forgotten problem, in depth

A deletion request looks trivial — `DELETE FROM users WHERE id = ?` — until you enumerate where that user's data actually lives:

1. **Primary OLTP database** — the easy part.
2. **Replicas** — deletion replicates, but with lag; a read replica can serve deleted data for seconds to minutes.
3. **Caches** — Redis/CDN entries keyed by user, session blobs, materialized fragments. Need explicit invalidation or short TTLs.
4. **Search indexes** — Elasticsearch documents containing the user's name/content.
5. **Message queues / event logs** — Kafka topics with retention; the delete event itself races the data it's deleting.
6. **Data lake / warehouse** — immutable Parquet files in S3; deleting one row means rewriting the file (this is exactly what Delta Lake / Iceberg `DELETE` + `VACUUM` do).
7. **Backups and snapshots** — point-in-time database backups you *cannot* mutate without invalidating them.
8. **ML training sets and models** — the user's behavior is baked into feature snapshots and, diffusely, into model weights.
9. **Third-party processors** — analytics vendors, email providers, support tools.

The standard architecture is a **deletion orchestrator**: a durable workflow (think [saga](/courses/system-design-patterns/consensus-and-coordination/saga-pattern/)-style, built on a job scheduler or workflow engine) that fans a `DeletionRequest(user_id, deadline)` out to every registered data store, tracks per-store acknowledgments, retries forever with [idempotent](/courses/system-design-patterns/consensus-and-coordination/idempotency/) handlers, and alerts when the SLA (GDPR allows ~30 days) is at risk. Meta's DELF system does exactly this at scale, with annotations on every object type declaring how it must be deleted.

```mermaid
flowchart TD
  REQ[User deletion request] --> ORCH[Deletion orchestrator<br/>durable workflow, 30-day SLA]
  ORCH --> DB[(Primary DB<br/>hard delete row)]
  DB -.replication.-> RR[(Read replicas<br/>lag: seconds)]
  ORCH --> CACHE[(Redis / CDN<br/>explicit invalidate + TTL)]
  ORCH --> ES[(Search index<br/>delete document)]
  ORCH --> KAFKA[Kafka topics<br/>tombstone + wait out retention]
  ORCH --> LAKE[(Data lake<br/>Iceberg DELETE + compaction)]
  ORCH --> KMS[KMS: destroy per-user DEK]
  KMS -. renders unreadable .-> BKP[(Encrypted backups)]
  KMS -. renders unreadable .-> COLD[(Cold archives)]
  ORCH --> TP[Third-party processors<br/>API deletion calls]
  ORCH --> AUDIT[(Immutable audit log:<br/>store, timestamp, ack)]
```

**Crypto-shredding** is the tractable answer for stores you can't practically mutate. Encrypt each user's data with a per-user **data encryption key (DEK)**, itself wrapped by a KMS-held key (envelope encryption); backups, cold archives, and append-only logs then hold only ciphertext. Deletion = destroy the DEK: every copy everywhere becomes unreadable at once, without touching a backup tape. The costs: key management at user scale (10⁸ users = 10⁸ DEKs — store wrapped DEKs alongside data, cache unwrapped keys with short TTLs), a KMS unwrap on cold reads, and the operational terror that losing the key store loses *everything* — the KMS becomes tier-0 infrastructure.

> **Pitfall:** Crypto-shredding only works if you were disciplined from day one. One un-encrypted export, one debug log line with the raw email, one analytics event with plaintext PII, and the guarantee is void. Crypto-shredding is a *design commitment*, not a feature you add later.

### Consent propagation

Consent (`analytics: yes, personalization: no`) changes over time and must gate processing *everywhere*. The clean design: a consent service owns the source of truth; consent state is **stamped onto events at ingestion**; downstream consumers — warehouse jobs, [feature pipelines](/courses/system-design/staff-level-dimensions/ml-systems-primer/), export jobs — filter on those bits. Revocation is a mini right-to-be-forgotten: stop future processing immediately, and purge or re-derive whatever was computed under the old consent.

### Data residency: regional pinning

"EU user data must stay in the EU" splits your architecture into a **global control plane** (accounts directory, routing, feature flags — minimal PII) and **regional data planes** (full user data, pinned). A thin directory maps `user_id → home_region`; requests route to the home region; cross-region replication is simply *disabled* for pinned data. This is the residency-constrained variant of [Multi-Region & Active-Active](/courses/system-design/staff-level-dimensions/multi-region-active-active/): you trade global availability for pinned data (if eu-west is down, EU users are down) and give up features requiring global reads (global search must fan out per-region and merge).

```mermaid
sequenceDiagram
  participant U as EU User
  participant GLB as Global edge / router
  participant DIR as Global directory (user → region)
  participant EU as eu-west data plane
  participant US as us-east data plane
  U->>GLB: request
  GLB->>DIR: lookup home region (cached)
  DIR-->>GLB: eu-west
  GLB->>EU: route request (PII never leaves EU)
  EU-->>U: response
  Note over EU,US: No PII replication crosses the boundary.<br/>Only anonymized aggregates flow to global analytics.
```

### Audit trails and retention as TTLs

Auditors ask "prove it": prove deletion completed, prove who accessed record X. That demands an **immutable, append-only audit log** — every sensitive-data access and every deletion-pipeline step, written to WORM storage (S3 Object Lock) or a hash-chained log. The subtlety: audit logs must themselves be privacy-safe — log `user_id` references and pseudonyms, not PII payloads, or the compliance mechanism becomes a PII store with an indefinite retention problem.

Retention should be **TTL-first**: every store declares a maximum age for personal data and enforces it natively — Kafka retention, Redis TTLs, S3 lifecycle rules, partition-drop jobs on time-partitioned tables, DynamoDB/Cassandra TTL columns. TTLs shrink the deletion problem to "data younger than N days" and shrink breach blast radius for free.

## Variations & Alternatives

**Pseudonymization vs anonymization vs differential privacy** — for keeping analytics value while shedding risk:

| Technique | Mechanism | Reversible? | GDPR status | Cost |
|---|---|---|---|---|
| Pseudonymization | Replace identifiers with tokens; mapping table held separately | Yes (with the mapping) | Still personal data — lighter obligations, not exempt | Low; keeps joins working |
| Anonymization (k-anonymity family) | Generalize/suppress quasi-identifiers so every record is indistinguishable from ≥ k−1 others; l-diversity/t-closeness patch its leaks | No (if done right) | Out of GDPR scope | Medium; destroys precision; re-identification risk if k is small or auxiliary data exists |
| Differential privacy | Calibrated noise on aggregates with a privacy budget (ε) | No | Out of scope for released aggregates | High rigor; only suits aggregate statistics |

k-anonymity's classic failure: 87% of the US population is uniquely identified by {ZIP, birth date, sex} (Sweeney). "We removed the name" is not anonymization.

**Retention posture**: TTL-first (data expires by default; keeping data requires justification) vs keep-forever-plus-deletion-pipeline. TTL-first wins because deletion pipelines only cover the stores you remembered to register; TTLs are enforced by the store itself and fail *closed*.

**Encryption granularity**: per-user DEKs (crypto-shredding, per-user blast radius, 10⁸ keys) vs per-tenant keys (the sweet spot for B2B — one enterprise's breach or offboarding is one key; see [Multi-Tenancy Patterns](/courses/system-design-patterns/architecture-patterns/multi-tenancy-patterns/)) vs table/disk-level encryption (protects stolen disks, does nothing for deletion or tenant isolation).

**Deletion vs event-sourced immutability** — the famous tension. An [event-sourced](/courses/system-design-patterns/messaging-and-eda/event-sourcing/) system's whole value is a permanent log, and GDPR says erase. Options: (1) crypto-shred — encrypt PII fields in events with the subject's DEK, drop the key on erasure, keep the log structurally intact (the standard answer); (2) segregate — events carry only `user_id` references, PII lives in a mutable lookup store; (3) rewrite the log — technically possible, operationally awful, breaks hashes and consumers. Kafka's compacted-topic tombstones give you (3) cheaply, but only for `key → latest value` topics, not historical streams.

## Where It Shows Up in Interviews

- **The deletion follow-up on any user-data design**: "A user invokes their GDPR right to erasure — walk me through every box you've drawn." This tests whether you *remember your own diagram*: cache, search index, Kafka, warehouse, backups, the recommendation model.
- **Fintech/health prompts where compliance is the real test**: designing a [payment system](/courses/system-design/commerce-and-transactions/design-a-payment-system/) is substantially a PCI scope-minimization problem — tokenize the card at the edge (or let Stripe/a vault do it) so the PAN touches only a tiny audited enclave.
- **Residency colliding with multi-region**: "Now assume EU data can't leave the EU" turns an active-active design into the pinned-region topology above — interviewers use it to see if you understand *why* global features break.
- **Log/analytics designs**: "You're logging every request — what about PII in the logs?" (scrub at ingestion, short retention, restricted access tier).
- **ML designs**: "The user deleted their account; their clicks trained the model" — see the follow-ups below and the [ML Systems Primer](/courses/system-design/staff-level-dimensions/ml-systems-primer/).

> **Interview tip:** Raise compliance proactively when the domain makes it *load-bearing* (payments, health, messaging, anything EU/India consumer-scale) — a 60–90 second treatment: classify, minimize, TTL, deletion story, residency if multi-region. If the interviewer doesn't bite, move on; if they do, you've just chosen a differentiating deep dive yourself.

## Trade-offs & Failure Modes

- **Deletion vs immutability**: backups, event logs, and blockchain-ish audit chains all resist deletion. Crypto-shredding resolves it but has limits — it protects only what was encrypted under the key, and key destruction must itself be provable and irreversible (KMS "schedule key deletion" with a waiting period, then an audit-log entry).
- **The derived-data leak**: PII deleted at the source but alive in a warehouse extract, a cache that outlived its TTL, a debug log, or a model checkpoint. The fix is lineage — deletion coverage is only as complete as your data inventory. This is the single most common real-world compliance failure.
- **Residency vs global features**: per-region pinning sacrifices global search, global dedup, cross-region social graphs, and centralized analytics on raw data. You buy them back with per-region computation plus anonymized/aggregated global rollups — more infra, more cost (see [Cost-Aware Architecture](/courses/system-design/staff-level-dimensions/cost-aware-architecture/)).
- **ML unlearning**: retraining from scratch per deletion is unaffordable, so real systems excise the user from training *datasets* and pick up the change at the next scheduled retrain — acceptable under current guidance because a single user's influence on aggregate weights is diffuse, but say the honest version: "the model forgets at retraining cadence, not instantly."
- **Third-party processor boundaries**: every vendor you send PII to (analytics, email, support, LLM APIs) extends your compliance surface. You need DPAs, a processor inventory, deletion-forwarding hooks — and each vendor is a place your deletion pipeline can silently not reach.
- **Breach blast-radius**: per-tenant/per-user encryption, network-segmented PII enclaves, and short retention convert "we lost the database" into "we lost ciphertext" or "we lost 30 days, not 10 years." Compliance and security architecture are the same design here.
- **Consent race conditions**: consent revoked at T, event collected at T−1 still in flight through a pipeline with hours of lag. Stamping consent onto events at ingestion (process under collection-time consent, then purge) is defensible; checking consent at *processing* time against current state is stricter but makes pipelines read against a live service.

> **Deep dive:** Why do backups get a carve-out? Regulators accept that backups expire on their retention schedule rather than being surgically edited — *provided* deleted data isn't resurrected on restore. That means your restore procedure must replay the deletion log (or re-run the orchestrator) after any restore. An untested restore path that resurrects erased users is a reportable incident, not a quirk.

> **Pitfall:** Building the deletion pipeline but never *verifying* it. Staff-level systems run continuous verification: seed synthetic users, delete them, then scan every store (including the warehouse) for their identifiers. Meta's DELF and Google's deletion pipelines both treat verification as a first-class component, not an afterthought.

## Interview Follow-up Questions

**Q: "Your Kafka topics retain 30 days and backups 90 — is a deletion request satisfied on day 1?"**
A: Yes, defensibly, if you (a) delete from all live/serving stores immediately, (b) let time-bounded stores age out within a documented retention schedule shorter than the legal deadline's spirit, and (c) guarantee restores replay deletions. Stronger answer: encrypt PII in topics/backups with per-user DEKs and destroy the key on day 1 — then even the retained bytes are erased in effect.

**Q: "How do you prove to an auditor that deletion actually happened everywhere?"**
A: Three artifacts: a data inventory (every store holding PII, from lineage), an immutable audit log of the orchestrator's per-store acknowledgments with timestamps, and continuous verification — synthetic "canary users" deleted and then scanned for across all stores. The inventory is the linchpin: you can't prove coverage of stores you don't know about.

**Q: "PCI: how do you design checkout so most of your infra never touches card numbers?"**
A: Tokenize at the boundary — the card form posts directly to a vault (yours or Stripe/Adyen's), which returns an opaque token; your entire system stores and passes only tokens. PCI scope collapses to the vault and the iframe/SDK. Detokenization happens only inside the vault when calling the network. This is scope *minimization*, the whole game in PCI.

**Q: "A user deletes their account. Their clicks are in last month's training set and the current model. Now what?"**
A: Remove them from the training datasets (lineage from user_id to feature snapshots), so the next scheduled retrain excludes them; document that model weights forget at retraining cadence. Delete their online feature-store rows and embeddings immediately — those are directly serving personalized results. Full "machine unlearning" is a research area; the operational answer is dataset excision + bounded retrain cadence.

**Q: "EU residency: where can globally-deduplicated storage (like Dropbox-style content dedup) still work?"**
A: Only on non-personal or properly pseudonymized content, or dedup within the region. Cross-region dedup on user files moves EU data (or hashes that may count as personal data) out of region. Typical answer: per-region dedup pools, accepting the storage-efficiency loss, and global dedup only for public/system assets.

**Q: "Isn't hashing an email enough to anonymize it?"**
A: No — a hash of an identifier is a pseudonym, not anonymization: it's deterministic, joinable across datasets, and reversible by dictionary attack over the email space. GDPR treats it as personal data. Use keyed hashes (HMAC with a rotatable secret) for pseudonymization, and generalization/aggregation or differential privacy when you actually need anonymity.

**Q: "Where does the consent check live — every service, or a gateway?"**
A: Neither extreme. A consent service owns state; enforcement is at *processing boundaries*: stamped on events at ingestion for async pipelines, checked via a cached client library (with short TTL + revocation push) in online services. A single gateway check fails because consent is purpose-specific — the same request may be fine for serving and forbidden for analytics.

## Resources

- [GDPR Article 17 — Right to erasure (gdpr-info.eu)](https://gdpr-info.eu/art-17-gdpr/) — the primary text is short; knowing what it actually says (and its exceptions) beats folklore.
- [DELF: Safeguarding deletion correctness in online social networks (USENIX Security '20, Meta)](https://www.usenix.org/conference/usenixsecurity20/presentation/cohn-gordon) — the best public description of a deletion orchestrator at scale, including annotation-driven coverage and verification.
- [Google Cloud: Data deletion on Google Cloud (whitepaper)](https://cloud.google.com/docs/security/deletion) — how a hyperscaler actually pipelines deletion through replicas, snapshots, and backup expiry; great for the "backups carve-out" argument.
- [AWS KMS concepts: envelope encryption](https://docs.aws.amazon.com/kms/latest/developerguide/concepts.html) — the DEK/KEK model that crypto-shredding is built on, from the KMS you'd actually use.
- [Forget me please? Event sourcing and the GDPR (Michiel Rook)](https://www.michielrook.nl/2017/11/forget-me-please-event-sourcing-gdpr/) — the canonical walkthrough of the immutable-log-vs-erasure tension and the crypto-shredding resolution.
- [k-Anonymity: a model for protecting privacy (Latanya Sweeney)](https://dataprivacylab.org/dataprivacy/projects/kanonymity/kanonymity.pdf) — the original paper, including the {ZIP, DOB, sex} re-identification result you should be able to cite.
- [How Google anonymizes data](https://policies.google.com/technologies/anonymization) — a concise practitioner taxonomy of generalization, noise, and differential privacy in production.
