---
title: "gRPC Internals"
description: "Protobuf encoding, HTTP/2 multiplexing, four streaming modes, deadlines, and load-balancing — why internal RPC isn't REST."
order: 2
status: stub
chapterType: concept
difficulty: intermediate
tags: [grpc, http2, protobuf, streaming, rpc]
---

## What & Why

- gRPC is the default east-west protocol in microservice designs; interviews expect you to justify it against REST/JSON with mechanics, not vibes.
- Its interesting parts are the transport (HTTP/2) and the contract (protobuf) — both worth understanding independently.

## How It Works

- Protobuf: field-tag binary encoding, varints, why it's compact and fast; schema evolution rules (add fields, never reuse tags, unknown-field tolerance).
- HTTP/2 mapping: one connection, many multiplexed streams; a unary call as request headers + length-prefixed message + trailers (grpc-status in trailers — the reason plain HTTP/1 proxies break gRPC).
- Streaming modes: unary, server-streaming, client-streaming, bidirectional — one concrete use case each; flow control from HTTP/2 windows.
- Cross-cutting machinery: deadlines propagating down the call chain, cancellation, metadata, interceptors (auth, retries, logging), status codes.

## Variations & Alternatives

- gRPC-Web and Connect for browsers; JSON transcoding gateways at the edge.
- Thrift/Twirp comparison; when REST+JSON remains the right call (public APIs, humans).

## Where It Shows Up in Interviews

- "How do your services talk?" — with the deadline-propagation and retry-budget follow-ups that separate senior answers.
- Streaming design: server-streaming vs polling vs webhooks for live updates.

## Trade-offs & Failure Modes

- L4 load balancing + long-lived HTTP/2 connections = traffic imbalance; the L7/client-side LB answer (and where the service mesh earns its cost).
- Missing deadlines → hung calls cascading into thread exhaustion; retries without idempotency or hedging without caps.
- Binary payloads and greppability: debugging needs grpcurl/reflection.

## Interview Follow-up Questions

- Why does gRPC need HTTP/2 — which exact features does it use that HTTP/1.1 lacks?
- A client sets a 2s deadline and the call fans out to three services — how should each behave?
- Why does adding a required-in-spirit field to a proto never break old clients, and what *does* break compatibility?

## Resources

- Curated links: gRPC docs (concepts, load balancing blog), protobuf encoding docs, "gRPC on HTTP/2" deep dives, grpcurl.
