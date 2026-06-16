---
title: "Serialization & Schema Evolution (Avro/Protobuf)"
description: "Wire formats compared and the compatibility rules that let producers and consumers deploy independently."
order: 8
status: stub
chapterType: pattern
difficulty: intermediate
tags: [serialization, avro, protobuf, schema-evolution, schema-registry]
companies: [Google, Confluent, LinkedIn, Uber]
---

## What & Why

- The problem under the problem: data outlives code — messages in Kafka and rows in storage will be read by code that didn't write them
- Format landscape: JSON (self-describing, verbose), Protobuf (tags, codegen), Avro (schema-alongside, dynamic), Thrift, and when each fits
- Compatibility vocabulary interviewers expect: backward, forward, and full compatibility — defined precisely

## How It Works

- Protobuf mechanics: field tags, varint encoding, unknown-field preservation — why renaming is free and re-numbering is fatal
- Avro mechanics: no tags on the wire, writer schema + reader schema resolution — why it needs a schema registry with Kafka
- Evolution rules by format: safe changes (add optional with default), unsafe changes (type changes, removing required), enforced via registry compatibility modes

## Variations & Alternatives

- Schema registry patterns: subject strategies, compatibility gates in CI
- Zero-copy formats (FlatBuffers, Cap'n Proto) for latency-critical paths
- Database-side evolution: expand-contract migrations as the same discipline applied to tables

## Where It Shows Up in Interviews

- Event-driven and Kafka-centric designs: "how do you evolve this event without breaking consumers?"
- API versioning discussions — the same compatibility logic at the HTTP layer
- gRPC contract design in microservice LLD rounds

## Trade-offs & Failure Modes

- JSON's schema drift: silent field disappearance and type flip-flops
- Rolling deployments create simultaneous old-writer/new-reader and new-writer/old-reader pairs — you need both directions
- Registry as a new dependency: outage and governance considerations

## Interview Follow-up Questions

- 5-7 pushes: add/remove a field safely in Protobuf, why Avro needs the writer schema, choose a format for events vs internal RPC
- Each with a 1-3 sentence model answer

## Resources

- DDIA chapter 4 (the best treatment in print), Protobuf and Avro official evolution docs
- Confluent's schema-registry compatibility guide and a Buf blog post on proto best practices
