---
title: "gRPC Service Lab"
description: "Define a proto contract, generate client and server on your Mac, then add streaming, deadlines, and an interceptor — and watch the wire."
order: 3
status: stub
chapterType: hands-on
difficulty: intermediate
tags: [grpc, protobuf, macos, lab, streaming]
---

## What & Why

- Writing one real proto-first service makes contract-driven development, codegen, and deadline behavior concrete instead of theoretical.
- The deliverable — a small service with unary + streaming RPCs and observable failure behavior — backs every gRPC claim you make in interviews.

## How It Works

- Lab shape: a `TaskService` proto (unary CRUD + server-streaming watch), generated stubs, a server and two clients, driven and inspected with grpcurl.
- What each exercise isolates: codegen workflow, streaming lifecycles, deadline/cancellation semantics, interceptor cross-cutting.

## Mac Setup (Apple Silicon / Homebrew)

- `brew install protobuf grpcurl buf` — protoc, a curl for gRPC, and buf for linting/breaking-change checks.
- Language plugins per choice: Go (`protoc-gen-go`, `protoc-gen-go-grpc` via go install), Python (`grpcio-tools` via pip), or Node (`@grpc/grpc-js` + `@grpc/proto-loader`).
- Enable server reflection so grpcurl can discover services without the proto file.

## Step-by-Step Lab

- Author the proto with request/response messages and comments; lint with `buf lint`, generate stubs, and commit generated code policy notes.
- Implement the server (in-memory store) and call it with grpcurl before writing any client — reflection + JSON-to-proto in action.
- Add the server-streaming `WatchTasks` RPC; run two clients concurrently and observe independent streams over one connection (inspect with `lsof`/netstat: one TCP connection).
- Set a client deadline shorter than an artificially slow handler: observe DEADLINE_EXCEEDED on the client and context cancellation server-side; then propagate the deadline through a nested call.
- Write a logging/auth interceptor on both sides; make a breaking proto change (retag a field) and let `buf breaking` catch it.

## Variations & Alternatives

- Bidirectional-streaming chat variant; TLS with mkcert; gateway layer with grpc-gateway for REST clients.
- Re-run the deadline exercises through an Envoy proxy to see L7 gRPC awareness.

## Where It Shows Up in Interviews

- "Design the internal API" rounds: you can sketch a proto from memory and narrate deadline/retry behavior you've actually observed.

## Trade-offs & Failure Modes

- Generated-code churn in review diffs; keeping protos as the single source of truth (registry/buf.build) vs copy-paste drift.
- Streaming's server resource cost per open watch; forgetting keepalives behind idle-connection-killing middleboxes.

## Interview Follow-up Questions

- What did the server log when the client's deadline expired mid-handler, and why must handlers check cancellation?
- Why did retagging a field pass the compiler but fail buf breaking — and what would it corrupt in production?

## Resources

- Curated links: gRPC quickstart per language, buf docs, grpcurl README, deadline-propagation posts (gRPC blog "Deadlines").
