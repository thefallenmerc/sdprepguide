---
title: "gRPC Internals"
description: "Protobuf encoding, HTTP/2 multiplexing, the four streaming modes, deadline propagation, and load balancing — why internal RPC isn't REST."
order: 2
status: complete
chapterType: concept
difficulty: intermediate
tags: [grpc, http2, protobuf, streaming, rpc]
companies: [Google, Netflix, Square, Dropbox, Uber]
---

## What & Why

gRPC is the default east-west protocol for microservices — the way services talk to *each other*, as opposed to the north-south REST/JSON that browsers and public clients speak. In a system-design interview, "our services communicate over gRPC" is a throwaway line until the interviewer asks *why*, and then the difference between a mid and a senior answer is whether you can explain the mechanics: a compact binary contract (Protocol Buffers) over a multiplexed, bidirectional transport (HTTP/2), with first-class deadlines, cancellation, and streaming.

The two interesting halves are worth separating. **Protobuf** is the contract and the wire format — a schema language plus a compact binary encoding. **HTTP/2** is the transport — one connection carrying many concurrent streams. gRPC is the glue that maps RPC semantics onto that transport. You can appreciate each independently, and interviewers probe each.

> **Interview tip:** The one-liner that lands: "gRPC gives us a typed contract, generated clients in every language, streaming, and deadline propagation out of the box — the cost is that it's binary, so it needs tooling like grpcurl to debug and doesn't work natively in browsers." Trade-off stated up front.

## How It Works

### Protobuf: the contract and the encoding

You define messages and services in a `.proto` file, and `protoc` generates typed client and server code for your language. Each field has a number — its **tag** — and the tag, not the name, is what goes on the wire.

```protobuf
message Task {
  string id = 1;
  string title = 2;
  bool done = 3;
}
```

On the wire, each field is a **key-value pair** where the key packs the tag number and a 3-bit wire type into a varint, followed by the value. Integers use **varints** — a variable-length encoding where small numbers take one byte. There are no field names, no quotes, no braces. A `Task{id:"1", title:"x", done:false}` is a handful of bytes versus the ~40 of the equivalent JSON. The `done:false` isn't even sent — proto3 omits fields at their default value.

This encoding is what makes schema evolution safe, and the rules are worth memorizing because interviewers love them:

| Change | Safe? | Why |
|---|---|---|
| Add a new field with a new tag | ✅ | Old clients don't know the tag, skip it as an unknown field |
| Remove a field | ✅ (reserve the tag) | Absent field decodes as default; **reserve** the number so it's never reused |
| Rename a field | ✅ | Names aren't on the wire; only tags matter |
| Reuse/change a tag number | ❌ | Old and new peers disagree on what tag N means → silent corruption |
| Change a field's type incompatibly | ❌ | The wire type mismatches; garbage or errors |

> **Deep dive:** There is no "required" in proto3 — every field is optional and has a default. This is deliberate: making a field required is a permanent, unbreakable contract, and Google learned the hard way that you can never safely remove a required field. Compatibility comes from *tolerating* absent and unknown fields, not from enforcing presence.

### HTTP/2: why not HTTP/1.1

A gRPC unary call is: request **headers** (including `:path` = `/task.v1.TaskService/GetTask`, `content-type: application/grpc`), a **length-prefixed message** in the body, and **trailers** at the end carrying `grpc-status` and `grpc-message`. That last part — status in *trailers*, after the body — is the crux of why gRPC requires HTTP/2 and why naive HTTP/1.1 proxies break it.

```mermaid
sequenceDiagram
  participant C as Client
  participant S as Server
  Note over C,S: One HTTP/2 connection, many streams
  C->>S: HEADERS (:path, grpc-timeout: 2S)
  C->>S: DATA (length-prefixed protobuf)
  S->>C: HEADERS (200, content-type)
  S->>C: DATA (length-prefixed protobuf)
  S->>C: TRAILERS (grpc-status: 0)
```

HTTP/2 provides exactly the features gRPC needs and HTTP/1.1 lacks:

- **Multiplexing**: many independent **streams** share one TCP connection concurrently, with no head-of-line blocking at the HTTP layer. HTTP/1.1 serializes requests per connection (or opens a pool of connections). gRPC leans on one long-lived connection carrying hundreds of in-flight calls.
- **Trailers**: HTTP/2 supports trailing headers, so `grpc-status` can arrive *after* a streamed body of unknown length. HTTP/1.1 has no clean equivalent.
- **Binary framing**: the protocol is already binary and length-framed, a natural fit for length-prefixed protobuf messages.
- **Header compression (HPACK)**: repeated headers across many calls compress away.
- **Flow control**: per-stream and per-connection windows let a slow consumer push back on a fast producer — the backbone of streaming.

### The four call types

The `stream` keyword on either side of the RPC signature picks the mode:

| Mode | Signature | Use case |
|---|---|---|
| **Unary** | `rpc Get(Req) returns (Resp)` | Ordinary request/response — a key lookup |
| **Server streaming** | `returns (stream Resp)` | Server pushes many: live price feed, tail-a-log, a large result set in chunks |
| **Client streaming** | `(stream Req)` | Client pushes many: uploading a large file in chunks, batching metrics |
| **Bidirectional** | `(stream Req) returns (stream Resp)` | Both push independently: chat, a real-time control channel |

All four ride the same HTTP/2 stream machinery; streaming is just "don't send the trailer until you're done." HTTP/2 flow-control windows govern how fast each side may push before the other acknowledges — a slow reader automatically throttles the writer instead of exhausting memory.

### Deadlines, cancellation, and metadata

Every gRPC call should carry a **deadline** — an absolute time by which it must complete, sent as the `grpc-timeout` header. This is the single most important operational feature. When a client sets a 2-second deadline and the call fans out to downstream services, the deadline **propagates**: each hop passes the *remaining* budget down, so a call that has already burned 1.5s tells its dependency "you have 500ms." When the deadline passes, every hop cancels simultaneously — the client sees `DEADLINE_EXCEEDED`, and servers see their request context cancelled so they can stop working instead of computing a result nobody will read.

```mermaid
flowchart LR
  C[Client<br/>deadline=2s] -->|budget 2.0s| A[Gateway]
  A -->|budget 1.6s| B[Service B]
  A -->|budget 1.6s| D[Service D]
  B -->|budget 0.9s| E[(DB)]
```

**Cancellation** flows the same way: a client hanging up, or an upstream deadline firing, propagates a cancel signal down the tree. **Metadata** is gRPC's key-value headers (auth tokens, trace ids, tenant). **Interceptors** are the middleware layer — client- and server-side hooks that wrap every call for auth, retries, logging, metrics, and tracing without touching business logic. **Status codes** are a fixed enum (`OK`, `NOT_FOUND`, `DEADLINE_EXCEEDED`, `UNAVAILABLE`, `RESOURCE_EXHAUSTED`, …) — richer and more uniform than the sprawl of HTTP status codes.

### Load balancing

Here is where gRPC's strength becomes a trap. Because gRPC multiplexes everything over one **long-lived** HTTP/2 connection, a classic **L4 (connection-level) load balancer pins all of a client's traffic to one backend** for the life of that connection. New backends get no traffic; one backend gets hammered. L7/gRPC-aware balancing is required:

- **Proxy (L7)**: an Envoy or a service mesh sidecar terminates HTTP/2 and balances *per-request* across backends. This is the standard production answer and where a service mesh earns its cost.
- **Client-side**: the client resolves all backend addresses (from DNS or a coordination store) and picks per-call with round-robin or pick-first. No extra hop, but every client needs the balancing logic and a way to learn the backend set — see [service discovery](/courses/system-design-patterns/load-balancing-and-traffic/service-discovery/).
- **Lookaside**: clients ask an external balancer service which backend to use, then connect directly. Centralized policy, direct data path.

## Variations & Alternatives

- **gRPC-Web and Connect**: browsers can't speak raw HTTP/2 trailers from JavaScript, so gRPC-Web uses a proxy to translate, and Connect (from Buf) speaks gRPC, gRPC-Web, and its own HTTP/JSON from one handler.
- **JSON transcoding gateways** (grpc-gateway, Envoy): expose a REST/JSON facade at the edge that maps onto gRPC internally — one contract, two audiences.
- **Thrift** (Facebook) predates gRPC with a similar IDL+codegen model but its own transport; **Twirp** is a deliberately simpler RPC-over-HTTP/1.1+protobuf, trading streaming and HTTP/2 for operability.
- **When REST+JSON is still right**: public APIs, third-party developers, human-debuggable payloads, browser clients, and anywhere ubiquity beats efficiency. The [API design primer](/courses/system-design/interview-foundations/api-design-primer/) covers the REST side of this trade-off. The rule of thumb: **gRPC for internal east-west, REST for external north-south.**

## Where It Shows Up in Interviews

- **"How do your services talk to each other?"** → gRPC for internal, with the deadline-propagation and retry-budget follow-ups that separate senior answers.
- **"Design live updates"** → server-streaming vs polling vs webhooks; when a persistent stream beats repeated requests and when it doesn't.
- **"You added a field to the proto — did you break old clients?"** → the schema-evolution rules above.
- **"Why is one backend getting all the traffic?"** → the L4-plus-long-lived-connection imbalance and the L7/client-side fix.

## Trade-offs & Failure Modes

| Failure mode | Cause | Mitigation |
|---|---|---|
| Traffic imbalance | L4 LB pins long-lived HTTP/2 connections to one backend | L7 / client-side / lookaside balancing; a service mesh |
| Cascading hangs | Calls without deadlines block threads; failures pile up | Deadline on *every* call, propagated; bounded thread pools |
| Retry storms | Blind client retries amplify an outage | Retry budgets (cap retries as a % of traffic); only retry idempotent, `UNAVAILABLE`-class errors |
| Silent data corruption | A reused proto tag number | Reserve removed tags; enforce with `buf breaking` in CI |
| Undebuggable payloads | Binary wire format isn't greppable | Server reflection + grpcurl; structured logging of decoded messages |
| Idle connection drops | Middleboxes kill idle HTTP/2 connections | gRPC keepalive pings |

> **Pitfall:** Enabling retries and hedging without idempotency or caps. Hedging (send a second request if the first is slow) plus no cap plus a non-idempotent write can double-charge a customer *and* multiply load precisely when the system is already struggling. Retries belong behind an idempotency key and a retry budget.

## Interview Follow-up Questions

**Why does gRPC need HTTP/2 — which exact features does it use that HTTP/1.1 lacks?**
Trailers (so `grpc-status` can arrive after a streamed body of unknown length), stream multiplexing (many concurrent calls over one connection without head-of-line blocking), and flow control (per-stream windows for streaming backpressure). HTTP/1.1 has none of these cleanly, which is why HTTP/1.1-only proxies break gRPC.

**A client sets a 2s deadline and the call fans out to three services — how should each behave?**
The deadline propagates as remaining budget: each hop subtracts the time already spent and passes the rest down. When the deadline fires, every hop's context is cancelled simultaneously; servers should check cancellation and abandon work instead of computing a response nobody will read. The client gets `DEADLINE_EXCEEDED`.

**Why does adding a field to a proto never break old clients, and what *does* break compatibility?**
New fields get new tag numbers; old clients don't recognize the tag and skip it as an unknown field, while new fields absent from old messages decode to their defaults. What breaks compatibility is reusing or changing an existing tag number, or changing a field's wire type — both make peers disagree about what a tag means, silently corrupting data.

**Why does one gRPC backend get all the traffic behind a load balancer?**
Because gRPC multiplexes all calls over one long-lived HTTP/2 connection, and an L4 balancer routes per-connection, not per-request — so every call on that connection lands on the same backend. The fix is L7/gRPC-aware balancing (a proxy like Envoy) or client-side balancing that picks a backend per call.

**Server-streaming vs polling vs webhooks for live updates — how do you choose?**
Server streaming keeps a persistent connection and pushes with low latency and no repeated request overhead, ideal for frequent updates to a connected client. Polling is simpler and stateless but wastes requests and adds latency. Webhooks suit event delivery to *other servers* over the public internet where a persistent stream isn't practical. Streaming costs a held connection and server resources per subscriber.

**What's the difference between a deadline and a timeout, and why prefer deadlines?**
A timeout is a per-call duration; a deadline is an absolute point in time. Deadlines propagate correctly across hops — each service passes the same absolute deadline (as remaining budget) down — so the whole call tree agrees on when to give up. Independent per-hop timeouts can sum to far more than the client is willing to wait.

**How does gRPC prevent a fast producer from overwhelming a slow consumer in a stream?**
HTTP/2 flow control: each stream and the connection have a receive window, and a peer only sends as much as the window allows before the receiver acknowledges consumption. A slow reader stops advertising window space, which automatically throttles the writer instead of buffering unboundedly.

## Resources

- [gRPC Core Concepts](https://grpc.io/docs/what-is-grpc/core-concepts/) — the official model for the four call types, deadlines, and metadata.
- [gRPC blog: "gRPC Load Balancing"](https://grpc.io/blog/grpc-load-balancing/) — the definitive explanation of proxy vs client-side vs lookaside and why L4 fails.
- [Protocol Buffers Encoding](https://protobuf.dev/programming-guides/encoding/) — how varints, tags, and wire types actually serialize; the source for the schema-evolution rules.
- [gRPC blog: "Deadlines"](https://grpc.io/blog/deadlines/) — deadline propagation and cancellation with concrete language examples.
- [HTTP/2 spec (RFC 7540)](https://httpwg.org/specs/rfc7540.html) — streams, framing, flow control, and trailers from the source.
- [Protocol Buffers Dos and Don'ts](https://protobuf.dev/best-practices/dos-donts/) — Google's own guidance on tags, reserved fields, and safe evolution.
- [CNCF: gRPC vs REST](https://www.cncf.io/blog/2022/06/07/grpc-vs-rest-performance/) — a measured performance comparison for when the trade-off comes up.
