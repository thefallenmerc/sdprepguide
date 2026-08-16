---
title: "Serialization & Schema Evolution (Avro/Protobuf)"
description: "Wire formats compared byte-for-byte, the backward/forward compatibility rules per format, and how schema registries let producers and consumers deploy independently."
order: 8
status: complete
chapterType: pattern
difficulty: intermediate
tags: [serialization, avro, protobuf, schema-evolution, schema-registry, kafka]
companies: [Google, Confluent, LinkedIn, Uber, Netflix]
---

## What & Why

The real problem is not "turn an object into bytes" — every format does that. The problem is that **data outlives code**. A message written to Kafka today will be read by a consumer deployed next quarter; a row serialized into storage in 2023 will be read by 2026's code. Meanwhile, rolling deploys guarantee that at any moment, *old and new versions of your services are reading and writing the same topics simultaneously*. Serialization is therefore a contract-management problem wearing an encoding costume.

The vocabulary interviewers expect, defined precisely:

- **Backward compatibility:** new code can read data written by old code. (New *reader*, old *writer*.) Required to upgrade consumers first, and to read historical data at all.
- **Forward compatibility:** old code can read data written by new code. (Old *reader*, new *writer*.) Required to upgrade producers first, or whenever any old consumer lags behind.
- **Full compatibility:** both directions hold — the only mode that makes deploy ordering a non-issue.

The format landscape, compared on a worked example — a `User {id: 42, name: "Ada Lovelace", email: "ada@example.com", active: true}` payload:

| Format | Encoded size (approx) | Schema on the wire? | Encode/decode speed | Field identity | Best fit |
|---|---|---|---|---|---|
| **JSON** | ~80 bytes | Self-describing (keys repeated per message) | Slow (text parsing) | Field *names* | Public APIs, debuggability, low-volume config |
| **Protobuf** | ~35 bytes | No — tags only; schema compiled into code | Fast | Field *numbers* | Internal RPC (gRPC), mobile payloads |
| **Avro** | ~28 bytes | No — not even tags; schema travels alongside (registry/file header) | Fast | Field *position + name resolution* | Kafka pipelines, data lakes, Hadoop lineage |
| **Thrift** | ~34 bytes (compact protocol) | No — tags, like Protobuf | Fast | Field *numbers* | Legacy Facebook-lineage RPC stacks |

Where the bytes go in the example: JSON spends most of its ~80 bytes repeating key names and quoting values. Protobuf drops names, spending 1 tag byte per field plus varint/length-prefixed values: `id` costs 2 bytes (tag + varint 42), `name` costs 1 + 1 + 12, `email` 1 + 1 + 15, `active` 2 — ~35 bytes. Avro drops even the tags: values are concatenated in schema-declared order (zigzag-varint length prefixes for strings), so the same record is ~28 bytes — but the bytes are *uninterpretable without the exact writer schema*. That trade — smallest wire size in exchange for total schema dependence — is Avro's defining property and the reason it's welded to a schema registry in practice.

> **Interview tip:** "2–3× smaller and ~10× faster than JSON" is the honest ballpark for binary formats — but the senior framing is that the *decisive* differences are schema-evolution mechanics and operational coupling, not the size delta. Say that explicitly.

## How It Works

### Protobuf: field numbers are the contract

Every field has a permanent number: `string email = 3;`. On the wire, each value is prefixed by a tag encoding (field number, wire type); integers use varint encoding. The consequences cascade:

- **Renaming a field is free** — names exist only in generated code; the wire carries numbers.
- **Re-numbering is fatal** — readers will decode field 3's bytes as whatever field 3 means in *their* schema. Same wire type: silent data corruption (the worst outcome). Different wire type: parse failure.
- **Unknown fields are preserved**, not errored: an old reader skips fields with numbers it doesn't know (wire type tells it how many bytes to skip) and, in proto3 since v3.5, retains them through re-serialization — which is what makes old readers safe pass-throughs and gives Protobuf forward compatibility by default.
- **Removed fields must have their numbers retired** with `reserved 3;` — otherwise a future developer reuses the number and resurrects zombie bytes from old data.
- **proto3 has no `required` and no explicit defaults**: missing fields decode to zero-values (0, "", false). Cheap evolution, but readers cannot distinguish "absent" from "explicitly zero" — the reason `optional` presence tracking was re-added in proto3.15 and wrapper types exist.

Safe Protobuf changes: add a field (new number), remove a field (reserve the number), rename anything. Unsafe: reuse numbers, change a field's type across wire-type boundaries, or change meaning while keeping the number.

### Avro: no tags — reader and writer schemas negotiate

Avro writes *nothing* per field: no names, no numbers. Just values, back to back, in the writer schema's declared order. Decoding therefore requires the **exact schema the writer used** — byte offsets are meaningless without it. Avro turns this constraint into its evolution mechanism, **reader/writer schema resolution**: the decoder takes *both* schemas and translates on the fly:

1. Fields are matched **by name** (with `aliases` available to bridge renames).
2. Writer has a field the reader lacks → the reader **skips** it (the writer schema tells it the type, hence how many bytes).
3. Reader expects a field the writer lacks → filled from the reader schema's **`default`** — and if no default is declared, **resolution fails at read time**. This is why "every field you might ever remove — and every field you add — needs a default" is the cardinal Avro rule.
4. Types may be **promoted** along defined paths (int → long → float → double; string ↔ bytes).

The elegance: neither side needs the "latest" schema — any writer version and any reader version interoperate as long as each individual change followed the rules. The catch: the writer schema must reach the reader somehow. In files (Avro Object Container Files), it rides in the header, amortized over thousands of records. In Kafka, per-message schemas would dwarf the payload — enter the registry.

### The schema registry

```mermaid
sequenceDiagram
  participant P as Producer
  participant R as Schema Registry
  participant K as Kafka
  participant C as Consumer
  P->>R: register(subject "orders-value", schema v2)
  R->>R: check v2 against v1 per compatibility mode
  R-->>P: schema id 7 (or 409 incompatible)
  P->>K: [magic 0x0][id=7][avro bytes]
  C->>K: poll
  C->>R: get schema 7 (cached after first fetch)
  R-->>C: writer schema v2
  C->>C: resolve(writer=v2, reader=own schema)
```

A registry (Confluent Schema Registry, AWS Glue, Apicurio) does three jobs:

- **Schema distribution.** Producers register a schema once, get a small integer id, and prepend it (5 bytes) to every message. Consumers resolve id → schema and cache it. Writer schema delivered, ~5-byte overhead.
- **Compatibility enforcement.** Each *subject* has a mode — `BACKWARD` (default: new schema can read data written by the previous one), `FORWARD`, `FULL`, and `*_TRANSITIVE` variants that check against **all** prior versions, not just the latest. Incompatible registrations are rejected at CI/deploy time — turning "we broke every consumer at 2 a.m." into a failed build.
- **Governance.** The registry is the audit trail of every contract version, and the choke point where org-wide rules (naming, PII tagging, deprecation) attach.

**Subject naming strategies** decide the granularity of enforcement: `TopicNameStrategy` (default — one schema lineage per topic, compatibility checked per topic), `RecordNameStrategy` (lineage per record type, allowing many event types on one topic — the event-sourcing pattern), and `TopicRecordNameStrategy` (per type *per topic* — the strictest). Choosing wrong is painful to reverse: it's baked into every stored message's registration.

### Evolution in practice: deploy ordering

Rolling deploys mean old and new readers/writers coexist. The compatibility mode dictates **who upgrades first**:

| Compatibility mode | Guarantee | Safe deploy order |
|---|---|---|
| Backward | new reader ← old writer | **Consumers first**, then producers |
| Forward | old reader ← new writer | **Producers first**, then consumers |
| Full | both | Any order |
| None | none | You are the incident |

Concretely, under `BACKWARD` (the Confluent default): adding a field **with a default** is allowed, and removing a field is allowed — so you upgrade all consumers to the new schema first (they can still read old messages), then let producers start writing the new shape. Under `FORWARD` the safe changes invert: add any field / remove only defaulted fields, producers roll first. If consumers lag producers indefinitely (typical in large orgs where teams don't coordinate), you effectively need `FULL_TRANSITIVE`, whose intersection of safe changes is small: **add or remove fields that have defaults, nothing else**.

> **Deep dive:** Notice that "backward compatibility" restricts *reads of the past* while messages already in the topic are immutable — a consumer with 7 days of retention will replay week-old messages after any reset. That's why `*_TRANSITIVE` modes matter: non-transitive `BACKWARD` only checks v(n) against v(n−1), but your topic may still hold v(n−5) messages. Retention duration, not deploy cadence, defines how far back compatibility must reach.

## Variations & Alternatives

- **JSON + JSON Schema.** Keeps human-readability and adds registry-enforceable contracts (Confluent supports JSON Schema subjects). Pays the size/speed tax; validation is structural rather than binary-resolution-based. Common at organizational edges where partners can't run codegen.
- **Zero-copy formats: FlatBuffers, Cap'n Proto.** No decode step — accessors read directly from the buffer with offset arithmetic. For latency-critical hot paths (games, HFT, on-device inference) where even Protobuf's parse is too much. Trade: larger payloads (alignment/vtables) and clunkier evolution ergonomics.
- **Thrift.** Protobuf's sibling from Facebook — tags, IDL, codegen, plus a bundled RPC framework with pluggable protocols (binary/compact). Same evolution model as Protobuf; chiefly encountered in legacy stacks today.
- **Language-native serialization (Java Serializable, pickle).** Never for durable or cross-service data: version-brittle, language-locked, and a standing RCE vulnerability class. Worth naming in interviews precisely to rule it out.
- **Expand–contract (parallel change) for databases.** The same discipline applied to tables: *expand* (add nullable column; write both old and new), *migrate* (backfill), *contract* (drop the old column only after no reader depends on it). Recognizing that schema evolution and zero-downtime DB migration are one idea is a strong senior signal.
- **API versioning at the HTTP layer.** "Ignore unknown fields, never repurpose existing ones, additive changes only" is forward/backward compatibility restated for REST. Same logic, different substrate.

## Where It Shows Up in Interviews

- **Kafka-centric event designs** — the direct hit: "Two years of order events are in this topic and you need a new field — walk me through the change." The expected answer names compatibility mode, registry enforcement, and deploy ordering.
- **gRPC/microservice LLD rounds** — designing proto contracts: field numbering discipline, `reserved`, optional-vs-zero-value semantics, and why you never break a deployed number.
- **Event sourcing / CQRS designs** — events are immutable and replayed forever, so *transitive* backward compatibility (or upcaster layers that rewrite old events on read) is mandatory, not optional. See [CQRS](/courses/system-design-patterns/messaging-and-eda/cqrs/).
- **Data-lake/warehouse pipelines** — Avro/Parquet files written over years, read by today's Spark jobs; reader/writer resolution is what makes old partitions queryable.
- **"How do you deploy this without downtime?"** — any design with independently-deployed producers and consumers eventually gets this push; the compatibility-mode/deploy-order table above is the answer skeleton.

## Trade-offs & Failure Modes

- **JSON's silent schema drift.** With no enforced contract, a producer refactor renames `userId` to `user_id` and consumers read `undefined` — no error, just nulls flowing downstream into analytics. Type flip-flops (`"42"` vs `42`) are the same failure. Binary formats convert these silent corruptions into loud build-time or registration-time failures — that's the actual reason to adopt them, more than size.
- **`required` fields are a trap.** Both proto2's `required` and Avro fields without defaults make removal a breaking change forever — the field can never go away because some reader will demand it. proto3 deleted `required` for exactly this reason. Rule: everything optional-with-default; enforce presence in application-level validation, not the wire contract.
- **Renames.** Protobuf: free (numbers are identity). Avro: breaking unless you declare `aliases`, because names *are* the identity for resolution. JSON: breaking, silently. A rename that's safe in one format and corrupting in another is a favorite interview trap.
- **Enum additions break old readers.** An old consumer receiving an unknown enum value must do *something*: proto3 preserves the unknown integer, Avro resolution fails unless the reader's enum declares a `default` symbol, and hand-rolled JSON parsers throw. Always design an `UNKNOWN` catch-all and treat enum growth as a forward-compatibility event.
- **Field-number reuse resurrects the dead.** Deleting `email = 3` without `reserved 3` lets a future `phone = 3` decode years-old email bytes as phone numbers. Lint proto files for reserved discipline (Buf's `breaking` checks automate this).
- **The registry is a dependency and a SPOF-shaped risk.** Producers can't serialize new schemas during a registry outage (cached ids keep steady-state flowing). Mitigations: aggressive client caching, HA deployment, and failing closed on *registration* but open on *cached reads*. Governance failure mode: `NONE` compatibility "temporarily" set during an incident and never reverted.
- **Non-transitive compatibility + long retention.** Checked only against v(n−1), your v5 schema may be unable to read v1 messages still sitting in a 30-day topic — discovered during the consumer-group reset you least wanted to prolong.

> **Pitfall:** Don't say "Avro is backward compatible" or "Protobuf handles evolution automatically." Neither format is compatible *by nature* — each defines which *changes* preserve which *direction* of compatibility, and the registry (or Buf-style CI checks) is what enforces that humans only make those changes. Compatibility is a property of your change discipline, not the file format.

## Interview Follow-up Questions

**1. Add a field to a Protobuf message safely — what are the rules?**
Pick a never-used field number, keep it optional (proto3 default), and give consuming code a sensible zero-value interpretation. Old readers skip the unknown tag (and preserve it through re-serialization); new readers see the zero-value when reading old data. Both compatibility directions hold, so deploy order doesn't matter.

**2. Now remove one — what can go wrong?**
Deleting the field from the `.proto` is wire-compatible in both directions, but you must `reserved` its number (and ideally name) forever; otherwise a future field reusing the number will decode historical bytes as the wrong field — same wire type means silent corruption, not an error. Also grep for readers that treated the field as semantically required.

**3. Why does Avro need the writer's schema when Protobuf doesn't?**
Protobuf self-delimits per field: every value carries a tag with field number and wire type, so any reader can walk the bytes. Avro carries no tags — values are concatenated in writer-schema order, so byte boundaries are only computable *from* that schema. That's the price of Avro's smaller payloads, and why Kafka+Avro is inseparable from a registry (or file headers, for object container files).

**4. Define backward vs forward compatibility and tell me which lets producers deploy first.**
Backward: new reader handles old writers' data — consumers deploy first. Forward: old reader handles new writers' data — producers deploy first. In a large org where consumer teams upgrade on their own schedule, you effectively need full transitive compatibility, which shrinks the safe-change set to "add/remove fields with defaults."

**5. Choose a format for (a) internal service RPC, (b) a Kafka event backbone, (c) a public REST API.**
(a) Protobuf/gRPC: codegen'd typed stubs, fast, and field-number evolution suits point-to-point contracts. (b) Avro with a schema registry: compact, registry-native compatibility gates, and reader/writer resolution built for many independent consumers over long retention (Protobuf-on-registry is also legitimate — the registry is the load-bearing part). (c) JSON: human-debuggable and universally consumable — governed by JSON Schema and additive-only change policy rather than binary tooling.

**6. A consumer starts failing on an enum value it doesn't recognize. Diagnose and fix.**
A producer deployed a new enum symbol — a forward-compatibility event the reader couldn't absorb. Immediate: patch the consumer to map unknown symbols to a catch-all (or, in Avro, add a `default` symbol to the reader schema so resolution succeeds). Structural: require every enum to ship with an UNKNOWN sentinel from day one, and gate enum additions behind forward-compatibility checks in CI.

**7. How does a schema registry actually prevent breakage — what happens on an incompatible change?**
At registration (producer startup or CI), the registry diffs the candidate against prior versions under the subject's mode — e.g., under BACKWARD, "new field without default" is rejected with an HTTP 409 before any message is produced. The failure moves from consumers-at-runtime to producer-at-deploy, which is the whole value proposition. The residual risks are process ones: someone flipping the mode to NONE, or non-transitive checking with long topic retention.

**8. Your Kafka topic holds 30 days of Avro messages across schema v1–v4. A consumer resets its offset to the beginning. What must be true for it to survive?**
Every message resolves independently: the consumer fetches each message's writer schema by embedded id and resolves it against its own reader schema. So the reader schema must be backward compatible with *all four* writer versions — which is only guaranteed if the subject enforced BACKWARD_TRANSITIVE (or every individual change happened to comply). This is why transitive modes should be the default anywhere retention or replay exists.

## Resources

- [Designing Data-Intensive Applications, Chapter 4 (Kleppmann)](https://dataintensive.net/) — the best treatment in print of encoding formats and evolution semantics; the mental model this chapter compresses.
- [Protobuf official guide: encoding](https://protobuf.dev/programming-guides/encoding/) — tags, varints, and wire types from the source; read it once and Protobuf's evolution rules stop being folklore.
- [Protobuf: proto3 language guide — updating a message type](https://protobuf.dev/programming-guides/proto3/#updating) — the canonical list of safe and unsafe changes, including `reserved` mechanics.
- [Avro specification: schema resolution](https://avro.apache.org/docs/1.11.1/specification/#schema-resolution) — the exact reader/writer matching, default, and promotion rules; short and worth reading verbatim before an interview.
- [Confluent: Schema Evolution and Compatibility](https://docs.confluent.io/platform/current/schema-registry/fundamentals/schema-evolution.html) — the definitive table of compatibility modes, allowed changes per mode, and required upgrade ordering.
- [Confluent: subject name strategies](https://docs.confluent.io/platform/current/schema-registry/fundamentals/serdes-develop/index.html#subject-name-strategy) — how subject strategy choices change what compatibility is enforced against, including the multi-event-type-per-topic pattern.
- [Buf: breaking-change detection docs](https://buf.build/docs/breaking/overview/) — modern Protobuf governance: compatibility checks as a CI gate, the practical realization of "enforce the rules mechanically."
- [Martin Kleppmann: Schema evolution in Avro, Protocol Buffers and Thrift](https://martin.kleppmann.com/2012/12/05/schema-evolution-in-avro-protocol-buffers-thrift.html) — a classic side-by-side with actual byte layouts of the same record in each format; the fastest way to internalize the wire-level differences.
