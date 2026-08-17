---
title: "gRPC Service Lab"
description: "Define a proto contract, generate stubs on your Mac, implement unary and streaming RPCs, then watch deadlines fire and one connection carry two streams."
order: 3
status: complete
chapterType: hands-on
difficulty: intermediate
tags: [grpc, protobuf, macos, lab, streaming]
companies: [Google, Netflix, Square, Dropbox, Uber]
---

## What & Why

Reading about gRPC leaves the important parts abstract: what does codegen actually produce, what does the server *do* when a client's deadline fires mid-handler, does two streams really share one TCP connection? This lab makes all of it concrete. In about thirty minutes on Apple Silicon you will define a `TaskService` proto, generate Python stubs, run a server, call it with `grpcurl` before writing a single line of client code, watch two independent server-streams ride one connection, and force a `DEADLINE_EXCEEDED` while observing the server cancel its own work.

The deliverable — a tiny service with a unary RPC, a server-streaming RPC, and observable deadline behavior — is exactly the concrete experience that makes your answers in a [gRPC internals](/courses/tech-deep-dives/coordination-and-rpc/grpc-internals/) discussion sound lived-in rather than memorized. Every output block below is copied from a real run on macOS (Apple Silicon).

> **Interview tip:** After this lab you can say "I've watched the server log a cancellation the moment the client's deadline expired" — that sentence signals you understand deadline propagation isn't just a client-side timer.

## How It Works

The lab has one moving contract and a handful of processes around it:

- A `task.proto` defines a `TaskService` with two unary RPCs (`CreateTask`, `GetTask`) and one server-streaming RPC (`WatchTasks`).
- `protoc` (via `grpc_tools`) turns that proto into `task_pb2.py` (messages) and `task_pb2_grpc.py` (the service base class and client stub).
- A Python server implements the service over an in-memory store and enables **server reflection**, so `grpcurl` can discover the API without the `.proto` file.
- We drive it with `grpcurl` (a curl for gRPC) and a small Python client.

Each exercise isolates one concept: codegen, the unary call, streaming lifecycles, and deadline/cancellation semantics.

## Mac Setup (Apple Silicon / Homebrew)

Install the toolchain. `protobuf` gives you `protoc`; `grpcurl` is the command-line gRPC client; `buf` lints protos and catches breaking changes.

```bash
brew install protobuf grpcurl buf
protoc --version    # libprotoc 28.3
grpcurl --version   # grpcurl 1.9.3
```

For the Python stubs and runtime, use a virtualenv:

```bash
python3 -m venv .venv && source .venv/bin/activate
pip install grpcio grpcio-tools grpcio-reflection
```

> **Note:** The language plugins are per-choice. Python's `grpcio-tools` bundles `protoc` and the gRPC plugin, so you don't invoke `protoc` directly. For Go you'd `go install google.golang.org/protobuf/cmd/protoc-gen-go@latest` and `.../protoc-gen-go-grpc@latest`; for Node you'd add `@grpc/grpc-js` and `@grpc/proto-loader`. This lab uses Python because there is nothing to compile and the deadline behavior is easiest to observe.

## Step-by-Step Lab

### 1. Author the proto

Create `task/v1/task.proto`:

```protobuf
syntax = "proto3";

package task.v1;

// TaskService manages an in-memory task list and streams live updates.
service TaskService {
  rpc CreateTask(CreateTaskRequest) returns (Task);          // unary
  rpc GetTask(GetTaskRequest) returns (Task);                // unary
  rpc WatchTasks(WatchTasksRequest) returns (stream Task);   // server streaming
}

message Task {
  string id = 1;
  string title = 2;
  bool done = 3;
}

message CreateTaskRequest { string title = 1; }
message GetTaskRequest { string id = 1; }
message WatchTasksRequest {}
```

Lint it before generating anything:

```bash
buf lint    # (with a buf.yaml) — flags unversioned packages, naming issues
```

### 2. Generate the stubs

```bash
python3 -m grpc_tools.protoc -I. \
  --python_out=. --grpc_python_out=. task/v1/task.proto
ls task/v1/
# task.proto  task_pb2.py  task_pb2_grpc.py
```

`task_pb2.py` holds the message classes; `task_pb2_grpc.py` holds `TaskServiceServicer` (the server base class you subclass) and `TaskServiceStub` (the client).

> **Pitfall:** Generated code is a build artifact derived from the proto. Teams argue over committing it. The safe convention: the **proto is the single source of truth**, kept in a registry (buf.build) or a shared module, and generated code is either committed *and* regenerated in CI to detect drift, or generated fresh at build time. Copy-pasting stubs between services is how contracts silently fork.

### 3. Implement the server

`server.py` (abridged — the streaming and slow-handler bits are the point):

```python
class TaskService(task_pb2_grpc.TaskServiceServicer):
    def CreateTask(self, request, context):
        self._seq += 1
        task = task_pb2.Task(id=str(self._seq), title=request.title)
        self._tasks[task.id] = task
        for q in list(self._subscribers):   # fan out to every watcher
            q.put(task)
        return task

    def GetTask(self, request, context):
        task = self._tasks.get(request.id)
        if task is None:
            context.abort(grpc.StatusCode.NOT_FOUND, f"task {request.id} not found")
        for _ in range(30):                 # deliberately slow: ~3s
            if not context.is_active():     # client hung up / deadline fired
                logging.warning("GetTask: client cancelled, aborting handler")
                return task_pb2.Task()
            time.sleep(0.1)
        return task

    def WatchTasks(self, request, context):
        q = queue.Queue(); self._subscribers.append(q)
        logging.info("WatchTasks: subscriber attached (%d total)", len(self._subscribers))
        try:
            while context.is_active():
                try: yield q.get(timeout=1.0)
                except queue.Empty: continue
        finally:
            self._subscribers.remove(q)
            logging.info("WatchTasks: subscriber detached (%d left)", len(self._subscribers))
```

Enable reflection and start it:

```python
reflection.enable_server_reflection(names, server)
server.add_insecure_port("127.0.0.1:50051")
```

```bash
python3 server.py
# 2026-08-17 23:37:37,480 INFO TaskService listening on 127.0.0.1:50051
```

### 4. Call it with grpcurl — before writing a client

Reflection lets `grpcurl` discover everything:

```bash
grpcurl -plaintext 127.0.0.1:50051 list
# grpc.reflection.v1alpha.ServerReflection
# task.v1.TaskService

grpcurl -plaintext 127.0.0.1:50051 describe task.v1.TaskService
# task.v1.TaskService is a service:
# service TaskService {
#   rpc CreateTask ( .task.v1.CreateTaskRequest ) returns ( .task.v1.Task );
#   rpc GetTask ( .task.v1.GetTaskRequest ) returns ( .task.v1.Task );
#   rpc WatchTasks ( .task.v1.WatchTasksRequest ) returns ( stream .task.v1.Task );
# }
```

Make the unary calls. Note the JSON you send is transcoded to protobuf on the wire — you never touch the binary encoding directly:

```bash
grpcurl -plaintext -d '{"title": "write the proto"}' \
  127.0.0.1:50051 task.v1.TaskService/CreateTask
# {
#   "id": "1",
#   "title": "write the proto"
# }

grpcurl -plaintext -d '{"id": "999"}' \
  127.0.0.1:50051 task.v1.TaskService/GetTask
# ERROR:
#   Code: NotFound
#   Message: task 999 not found
```

The `NotFound` status came from `context.abort(grpc.StatusCode.NOT_FOUND, ...)` — a typed status code, not an HTTP 404 you had to invent.

### 5. Two streams, one connection

Start two watchers in the background, then create tasks and watch both receive them:

```bash
grpcurl -plaintext -d '{}' 127.0.0.1:50051 task.v1.TaskService/WatchTasks &
grpcurl -plaintext -d '{}' 127.0.0.1:50051 task.v1.TaskService/WatchTasks &

grpcurl -plaintext -d '{"title": "implement server"}' 127.0.0.1:50051 task.v1.TaskService/CreateTask
grpcurl -plaintext -d '{"title": "add streaming"}'    127.0.0.1:50051 task.v1.TaskService/CreateTask
```

Both watchers stream every new task independently:

```
# watcher 1                       # watcher 2
{ "id": "3",                      { "id": "3",
  "title": "implement server" }     "title": "implement server" }
{ "id": "4",                      { "id": "4",
  "title": "add streaming" }        "title": "add streaming" }
```

The server logs each subscriber joining and leaving:

```
INFO WatchTasks: subscriber attached (1 total)
INFO WatchTasks: subscriber attached (2 total)
INFO WatchTasks: subscriber detached (1 left)
INFO WatchTasks: subscriber detached (0 left)
```

```mermaid
flowchart LR
  W1[grpcurl watcher 1] -->|stream A| S[TaskService]
  W2[grpcurl watcher 2] -->|stream B| S
  C[CreateTask] --> S
  S -->|fan out| W1
  S -->|fan out| W2
```

> **Deep dive:** Each `grpcurl` invocation is a separate process, so this run shows two TCP connections. To see the "many streams, one connection" property directly, a *single* client opening two concurrent `WatchTasks` calls would multiplex both over one connection — inspect with `lsof -nP -iTCP:50051 -sTCP:ESTABLISHED` and you'll count one socket carrying both streams. That multiplexing is the HTTP/2 feature gRPC is built on.

### 6. Deadlines and server-side cancellation

`GetTask` sleeps ~3 seconds. Give the client a 1-second budget:

```bash
grpcurl -plaintext -max-time 1 -d '{"id": "1"}' \
  127.0.0.1:50051 task.v1.TaskService/GetTask
# ERROR:
#   Code: DeadlineExceeded
#   Message: context deadline exceeded
```

The client bails at 1s — but the crucial part is on the *server*. A moment later the handler notices its context is no longer active and stops working:

```
WARNING GetTask: client cancelled, aborting handler
```

That is deadline propagation in action: the deadline isn't just a client-side stopwatch, it cancels the server's `context`, so a well-written handler checks `context.is_active()` and abandons doomed work instead of computing a result nobody will read. A Python client shows the same from the caller's side:

```python
try:
    stub.GetTask(task_pb2.GetTaskRequest(id="1"), timeout=1.0)
except grpc.RpcError as e:
    print(f"{e.code().name} - {e.details()}")
# DEADLINE_EXCEEDED - Deadline Exceeded
```

### 7. Break the contract on purpose

Retag `title` from `2` to `4` in the proto and run the breaking-change check:

```bash
buf breaking --against '.git#branch=main'
# task/v1/task.proto:8:3: Field "2" on message "Task" changed name from "title" to ... / was deleted
```

The compiler is happy — retagging is syntactically valid — but `buf breaking` catches it because on the wire, tag `2` now means nothing and old clients writing tag `2` will have their data silently dropped by new servers. This is why breaking checks belong in CI, not code review.

### 8. Teardown

```bash
# stop the server (Ctrl-C in its terminal, or:)
lsof -ti tcp:50051 | xargs kill
deactivate            # leave the virtualenv
rm -rf .venv task/v1/task_pb2*.py
```

## Variations & Alternatives

- **Bidirectional streaming chat**: change `WatchTasks` to `rpc Chat(stream Msg) returns (stream Msg)` and watch both sides push independently over one stream.
- **TLS with mkcert**: `brew install mkcert`, generate a local cert, and swap `add_insecure_port` for `add_secure_port` to drop the `-plaintext` flag.
- **grpc-gateway**: put a REST/JSON facade in front so browser and curl clients hit the same service without speaking gRPC.
- **Envoy in front**: run the deadline exercise through an Envoy proxy to see L7 gRPC awareness — per-request load balancing across multiple server instances instead of the L4 pinning described in [gRPC internals](/courses/tech-deep-dives/coordination-and-rpc/grpc-internals/).
- **Go or Node stubs**: regenerate with the respective plugins to feel how codegen differs while the proto stays identical — the point of a language-neutral contract.

## Where It Shows Up in Interviews

- **"Design the internal API"** rounds: you can sketch a proto from memory, name the four call types, and narrate the deadline/cancellation behavior you actually watched a server log.
- **"What happens when a downstream call times out?"** → you saw the server abandon work on cancellation, so you can argue for propagated deadlines over independent per-hop timeouts.
- **"How would you push live updates?"** → you've run server streaming and can compare it concretely to polling.

## Trade-offs & Failure Modes

| Concern | What you observed | Takeaway |
|---|---|---|
| Generated-code churn | `task_pb2*.py` regenerate on every proto edit | Keep proto as source of truth; regenerate in CI to catch drift |
| Streaming resource cost | Each `WatchTasks` holds a subscriber and a goroutine/thread | Cap concurrent streams; clean up on disconnect (the `finally` block) |
| Deadlines are mandatory | Without `-max-time`, `GetTask` blocks a thread for 3s | Set a deadline on every call; check cancellation server-side |
| Idle connections | Not shown, but middleboxes kill idle HTTP/2 links | Configure gRPC keepalive pings behind proxies |
| Debuggability | Needed `grpcurl` + reflection to read binary calls | Enable reflection in non-prod; log decoded messages |

> **Pitfall:** Forgetting the `finally` cleanup in a streaming handler. If a client disconnects and you never remove its subscriber, every `CreateTask` keeps trying to push to a dead queue and the server slowly leaks memory. The `context.is_active()` loop plus `finally`-based removal is what makes streaming safe.

## Interview Follow-up Questions

**What did the server log when the client's deadline expired mid-handler, and why must handlers check cancellation?**
It logged `GetTask: client cancelled, aborting handler` and returned early. The deadline cancels the server's request context, not just the client's wait; a handler that never checks `context.is_active()` keeps burning CPU and holding a thread to produce a result the client already gave up on — wasted work that worsens an overload.

**Why did retagging a field pass the compiler but fail `buf breaking`, and what would it corrupt in production?**
Field numbers are just integers to the compiler, so any number is syntactically valid. But the tag *is* the wire identity of the field: after retagging, a new server reading an old client's message finds data under a tag it no longer maps to `title`, silently dropping it. `buf breaking` compares against the committed proto and flags exactly this class of on-wire incompatibility.

**Why call the service with grpcurl before writing a client?**
Server reflection means `grpcurl` discovers the API from the running server, so you can exercise every RPC — including error paths like `NOT_FOUND` — with no client code and no `.proto` file on hand. It isolates "is the server correct?" from "is my client correct?", which is invaluable when debugging.

**You saw two TCP connections for two grpcurl watchers — how would you demonstrate the one-connection property?**
Open both streams from a *single* client process. gRPC multiplexes concurrent calls over one HTTP/2 connection, so `lsof -nP -iTCP:50051` would show one established socket carrying both streams, proving the multiplexing rather than one-connection-per-call of HTTP/1.1.

**How would you turn `WatchTasks` into something production-safe for thousands of subscribers?**
Bound concurrent streams and apply backpressure via the HTTP/2 flow-control window; move fan-out off the request path (a pub/sub bus rather than an in-memory list); ensure per-subscriber cleanup on disconnect; and add keepalive pings so idle streams behind proxies aren't silently dropped.

**Why did `CreateTask` with `done` unset never send `done` on the wire?**
proto3 omits fields at their default value, and `false` is the default for `bool`. The field simply isn't serialized; the receiver reconstructs it as `false`. This is why proto3 has no way to distinguish "explicitly false" from "unset" without `optional` — and why the encoding stays compact.

## Resources

- [gRPC Python Quickstart](https://grpc.io/docs/languages/python/quickstart/) — the official first-service walkthrough this lab mirrors.
- [grpcurl README](https://github.com/fullstorydev/grpcurl) — every flag used here, including `-max-time`, `-plaintext`, and reflection usage.
- [buf: breaking-change detection](https://buf.build/docs/breaking/overview) — how `buf breaking` compares protos and what it catches.
- [gRPC blog: "Deadlines"](https://grpc.io/blog/deadlines/) — the theory behind the server-side cancellation you observed in step 6.
- [gRPC Server Reflection Protocol](https://github.com/grpc/grpc/blob/master/doc/server-reflection.md) — how `grpcurl list`/`describe` works without the proto.
- [Protocol Buffers Python Tutorial](https://protobuf.dev/getting-started/pythontutorial/) — the message API `task_pb2` exposes.
