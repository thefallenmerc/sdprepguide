---
title: "Actor Model"
description: "State + mailbox + sequential message processing: concurrency without shared memory, location transparency, let-it-crash supervision, from Erlang to Akka to Orleans."
order: 8
status: complete
chapterType: pattern
difficulty: advanced
tags: [actor-model, erlang, akka, orleans, message-passing, supervision]
companies: [WhatsApp, Discord, Ericsson, Microsoft, Riot-Games]
---

## What & Why

The actor model attacks concurrency's root cause instead of its symptoms. Shared
mutable state forces you into locks, and locks bring
[deadlocks](/courses/system-design-patterns/concurrency-patterns/deadlocks/),
race conditions, and the whole
[mutex/semaphore/monitor](/courses/system-design-patterns/concurrency-patterns/locks-mutexes-semaphores-and-monitors/)
toolkit you have to wield perfectly every time. The actor model's move is
radical: **there is no shared state**. The only way two actors interact is by
**sending each other messages**.

An **actor** is a unit with three things:

1. **Private state** no other actor can touch directly.
2. A **mailbox** — an inbound queue of messages.
3. A **behavior** — a function that processes **one message at a time**.

Because an actor handles exactly one message before starting the next, its state
is mutated by a single logical thread of control. **Data races are impossible by
construction — there are no locks because there is nothing shared to lock.** You
get the safety of single-threaded code with the throughput of running millions
of these units concurrently.

```mermaid
flowchart LR
  A1["Actor A"] -->|"msg"| MB[["Actor B<br/>mailbox"]]
  MB --> B["Actor B behavior<br/>(processes 1 at a time)"]
  B --> S[("B's private<br/>state")]
  B -->|"send"| C[["Actor C mailbox"]]
```

This isn't academic. **WhatsApp** ran to ~2 million connections per server on
Erlang's actors with a tiny team; **Discord** built its real-time messaging and
presence on Elixir (Erlang's VM); **Microsoft** built Halo's services on Orleans;
Ericsson's telecom switches — Erlang's birthplace — hit nine-nines availability.
The common thread: **millions of cheap, isolated, independently-supervised units**.

> **Interview tip:** The one-liner that lands: "An actor is single-threaded
> inside and concurrent outside. You get lock-free correctness because each actor
> serializes access to its own state, and you get scale because actors are cheap
> and share nothing." That sentence contains the whole model.

## How It Works

### The actor's three operations

An actor does only three things: **create** child actors, **send** asynchronous
messages, and **change its own behavior** (Erlang's `become`) for the next
message. Sending is **fire-and-forget** and non-blocking: you drop a message in
the target's mailbox and move on — you do _not_ wait for it to be processed. This
async, decoupled send is what lets millions of actors run without threads
blocking on each other.

Crucially, a single actor imposes a strict serialization point: no matter how
many actors send it messages concurrently, it processes them **one at a time**
from its mailbox. So "one actor per bank account / chat room / game session"
gives you a natural, lock-free critical section around that entity's state — the
same guarantee a mutex would, but without any explicit locking and without the
risk of forgetting to unlock.

### Location transparency

An actor is addressed by an **identity/reference**, not a memory pointer. You
send to the reference; the runtime decides whether the target is on the same
machine or across the network. **Sending to a local actor and a remote actor look
identical in your code** — this is **location transparency**.

The payoff is enormous: **distribution is (almost) free**. You write actors as if
they're all local, and the runtime can place them on any node in a cluster and
route messages transparently. The same programming model spans one core and a
thousand machines. (The caveat — the network is not actually transparent — shows
up in Trade-offs.)

### Supervision and let-it-crash

Actors aren't just for concurrency; they're a **fault-tolerance** model. Actors
are organized into **supervision hierarchies**: a parent (supervisor) creates and
watches children, and when a child crashes, the parent decides what to do —
usually **restart it into a known-good state**.

This is Erlang's famous **"let it crash"** philosophy, and it inverts normal
error handling. Instead of defensively wrapping every operation in `try/catch`
and trying to nurse a corrupted actor back to health, you let the failing actor
**die cleanly** and let its supervisor **restart it fresh**. A restarted actor
starts from a clean, known state — far more reliable than one limping along in a
partially-corrupted one. The insight: most failures are transient (a bad message,
a flaky dependency), and "turn it off and on again" — applied at the granularity
of a single tiny actor, in microseconds, without touching its siblings — handles
the vast majority of them.

Supervisors pick a **restart strategy**:

| Strategy | On a child crash… | Use when |
|----------|-------------------|----------|
| **one-for-one** | restart only the failed child | children are independent |
| **one-for-all** | restart all siblings | children share fate / state |
| **rest-for-one** | restart the failed child and those started after it | ordered dependencies |

Because supervision is a tree, a failure that a low supervisor can't fix
**escalates** up to its parent, and so on — a structured, hierarchical answer to
"what happens when things break" rather than scattered exception handling.

### Scheduling: millions of actors on few threads

Actors are not OS threads. The runtime (Erlang's BEAM VM, Akka's dispatcher)
multiplexes **millions of lightweight actors onto a small pool of OS threads** —
the same many-to-few idea as
[coroutines and green threads](/courses/system-design-patterns/concurrency-patterns/threads-processes-and-coroutines/).
An actor consumes a thread only while it's actually processing a message; the
rest of the time it's just a small heap object with a mailbox. That's why "one
actor per connection × 2 million connections" is feasible on a single box.

## Variations & Alternatives

**Classic vs virtual actors.** In classic actors (Erlang, Akka) you explicitly
create, address, and stop actors, and manage their lifecycle. **Orleans**
introduced **virtual actors ("grains")**: a grain _always logically exists_. You
just address it by identity; the runtime **activates** it on some node on first
use and **deactivates** it when idle. You never create or destroy grains or worry
about placement — the framework handles activation, distribution, and lifecycle.
It trades some control for a dramatically simpler programming model, which is why
Orleans powered Halo's player services.

**Actors vs CSP / channels.** Go took a different route with the same "don't
share memory" goal — **"Do not communicate by sharing memory; instead, share
memory by communicating."**

| Aspect | Actor model (Erlang/Akka) | CSP / channels (Go) |
|--------|---------------------------|---------------------|
| First-class thing | The **actor** (has identity, address) | The **channel** (the process is anonymous) |
| Addressing | Send _to a named actor_ | Send _to a channel_; senders/receivers don't know each other |
| Coupling | Sender names the recipient | Decoupled via the channel |
| Buffering | Mailbox (usually unbounded) | Channel (usually bounded — built-in backpressure) |
| Send semantics | Async fire-and-forget | Can block (unbuffered = rendezvous) |
| Distribution | Built-in (location transparency) | In-process by default |

The essential difference: actors have **identity** (you send to _actor 42_);
channels are **conduits** (you send to _a channel_, and whoever reads it gets it).
Go's bounded channels give backpressure for free; classic actor mailboxes are
unbounded by default and must be bounded deliberately.

**Other alternatives:** plain shared-memory + locks (maximum control, maximum
footguns), and **event sourcing per actor** — persisting each actor's inbound
events so its state can be rebuilt on restart, which pairs naturally with the
let-it-crash model to give durability on top of in-memory actors.

## Where It Shows Up in Interviews

- **Entity-per-thing designs.** "Design a chat/game/wallet backend." One actor
  per chat room, game session, connected device, or wallet **serializes all
  access to that entity's state without locks** — the cleanest answer to "how do
  you avoid races on the balance / room membership?" is "there's one actor, it
  processes messages one at a time."
- **"How does WhatsApp handle millions of connections per node?"** One
  lightweight actor per connection on the BEAM VM, multiplexed onto a few OS
  threads, each isolated and supervised. See the
  [WhatsApp design](/courses/system-design/messaging-and-realtime/design-whatsapp/)
  chapter.
- **Fault tolerance.** "What happens when one user's session handler crashes?"
  Its supervisor restarts just that actor; every other user is untouched. Compare
  to a shared thread pool where one bad task can poison the pool.
- **Stateful services at scale.** Gaming (Riot, Halo), IoT device shadows,
  real-time collaboration — anywhere you have millions of small, independent,
  stateful entities.

## Trade-offs & Failure Modes

- **The mailbox is unbounded by default — the #1 production hazard.** If an actor
  receives messages faster than it processes them, its mailbox grows without
  limit until the node runs out of memory. The actor's serial processing is its
  safety guarantee _and_ its throughput ceiling: a "hot" actor is a single-
  threaded bottleneck. Mitigate with **bounded mailboxes + a drop/back-off
  policy**, explicit
  [backpressure](/courses/system-design-patterns/load-balancing-and-traffic/backpressure-and-load-shedding/),
  and sharding hot entities across multiple actors.
- **No global message ordering.** Ordering is guaranteed only **pairwise**: if A
  sends B messages m1 then m2, B sees m1 before m2. Across senders there's no
  order — messages from A and C interleave arbitrarily. Designs that assume a
  global sequence will break subtly.
- **Location transparency leaks under distribution.** Once actors span the
  network, "it looks local" hides real problems: remote sends can be lost, the
  target may be down, and delivery becomes **at-most-once** (or at-least-once with
  retries and the duplicates that implies). You're back to distributed-systems
  delivery semantics and must design for them — often with idempotency and, for
  shared external resources,
  [fencing tokens](/courses/system-design-patterns/consensus-and-coordination/distributed-locks-and-fencing-tokens/).
- **Request/response and ask-pattern deadlocks.** The model is fire-and-forget,
  but you often need a reply. The **ask pattern** sends a message and waits on a
  future for the response — and if you block an actor waiting for a reply from an
  actor that's (directly or transitively) waiting on you, you deadlock. Prefer
  non-blocking replies (send a "reply-to" address and handle the response as a
  normal message).
- **Debugging async flows is genuinely hard.** There's no stack trace spanning a
  logical operation — a request becomes a scatter of messages across many
  mailboxes and nodes. You need correlation IDs, distributed tracing, and message
  logging; a plain debugger won't reconstruct the flow.

> **Pitfall:** Teams adopt actors for the lock-free concurrency and then treat
> the mailbox as infinitely elastic. Under a traffic spike or a slow downstream,
> mailboxes balloon and the node OOMs — the exact "graceful degradation" the
> model was supposed to give you, defeated. Bound mailboxes and decide the drop
> policy _before_ production, not during the incident.

### Frameworks worth naming

- **Erlang / Elixir + OTP** — the original and still the gold standard.
  Actors are BEAM "processes"; **OTP** provides battle-tested supervisor and
  `GenServer` behaviors. Powers WhatsApp, Discord, telecom.
- **Akka (JVM, Scala/Java)** — the mainstream way to get actors on the JVM;
  `ActorSystem`, typed actors, clustering, and persistence.
- **Microsoft Orleans (.NET)** — **virtual actors (grains)**; the runtime handles
  activation, placement, and lifecycle. Powers Halo.

## Interview Follow-up Questions

1. **"Actors are fire-and-forget, but I need a response. How?"** Use the ask
   pattern (send-and-await-a-future) for simple cases, but prefer non-blocking:
   include a "reply-to" actor reference in the request and handle the reply as
   just another incoming message. Never block an actor waiting on a reply from an
   actor that may be waiting on it — that deadlocks.

2. **"An actor's state is in memory. What happens on restart, and how do you make
   it durable?"** By default state is lost on crash/restart — which is fine for
   ephemeral state that can be rebuilt. For durability, persist the actor's
   events (event sourcing) or periodic snapshots, and replay them on activation
   so the restarted actor recovers its state. Akka Persistence and Orleans grain
   persistence do exactly this.

3. **"You have a celebrity wallet / hot chat room — one actor is a bottleneck.
   How do you fix it?"** The single actor serializes access, so it can't scale
   past one core's worth of message processing. Shard it: split the entity into
   sub-actors (e.g., per-shard balances reconciled asynchronously), batch
   messages, or add a read-model/cache so reads don't all funnel through the one
   actor. Accept the consistency trade-off that sharding introduces.

4. **"Design a supervision strategy for a service with a connection pool and
   per-user session actors."** Session actors are independent → **one-for-one**
   (a crashed session doesn't affect others). Components that share a pooled
   resource and can't function if it dies → **one-for-all** under a sub-
   supervisor. Keep the tree shallow near the top so a broad failure escalates to
   a supervisor that can rebuild the shared dependency.

5. **"When would you choose Go channels over the actor model?"** When work is
   in-process, you want built-in bounded-channel backpressure, and you prefer
   anonymous decoupled communication over named entities. Choose actors when you
   need identity-addressed stateful entities, transparent distribution across a
   cluster, and hierarchical supervision — things channels don't give you.

6. **"Your mailbox is overflowing under load. Walk me through the options."**
   Bound the mailbox and pick a policy: drop oldest/newest, reject with an error
   the sender must handle (backpressure), or route to a dead-letter queue. Also
   attack the source: shard the hot actor, make processing faster/async, or add
   admission control upstream. Unbounded mailboxes just move the failure to OOM.

7. **"Two actors 'talk' to each other and the system hangs. What's happening?"**
   Almost always an ask-pattern / synchronous-reply deadlock: each is blocked
   waiting on a future for the other's response, so neither processes the message
   that would unblock it. Convert to non-blocking reply-to messaging so no actor
   blocks its own message loop.

8. **"Location transparency lets me treat remote actors like local ones. What's
   the catch?"** Remote calls can be lost, delayed, or hit a dead node, and
   delivery is at-most-once (or at-least-once with duplicates), whereas local
   sends effectively never fail that way. You must design for message loss,
   timeouts, idempotency, and partial failure — the transparency is a convenience,
   not a guarantee that the network is reliable.

## Resources

- **[Joe Armstrong — "Making reliable distributed systems in the presence of software errors" (PhD thesis)](https://erlang.org/download/armstrong_thesis_2003.pdf)** — the foundational text on Erlang, let-it-crash, and supervision, from the language's creator. The single best deep source.
- **[Carl Hewitt et al. — "A Universal Modular ACTOR Formalism" (1973)](https://www.ijcai.org/Proceedings/73/Papers/027B.pdf)** — the original actor-model paper; skim to cite the origin and the core send/create/become primitives.
- **[Akka — Actor Model documentation](https://doc.akka.io/docs/akka/current/typed/actors.html)** — the clearest modern, practitioner-oriented explanation of actors, mailboxes, and supervision on the JVM, with concrete APIs.
- **[Microsoft Research — "Orleans: Distributed Virtual Actors for Programmability and Scalability"](https://www.microsoft.com/en-us/research/publication/orleans-distributed-virtual-actors-for-programmability-and-scalability/)** — introduces virtual actors/grains and why they simplify distributed stateful services; essential for the classic-vs-virtual comparison.
- **[Discord Engineering — "Scaling Elixir & Erlang" / "How Discord Handles Millions of Concurrent Voice Users"](https://discord.com/blog/how-discord-scaled-elixir-to-5-000-000-concurrent-users)** — a real production account of actor-based scaling, hot-partition problems, and their fixes.
- **["Communicating Sequential Processes" (Hoare, 1978) / Rob Pike — "Concurrency is not Parallelism"](https://go.dev/blog/waza-talk)** — grounds the actors-vs-CSP contrast; Pike's talk articulates Go's "share memory by communicating" philosophy directly.
- **[WhatsApp — "1 million tcp connections" / Erlang Factory talks](https://blog.whatsapp.com/1-million-is-so-2011)** — WhatsApp's own numbers on pushing actor-per-connection concurrency to millions per node with a tiny team.
