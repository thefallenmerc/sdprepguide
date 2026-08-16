---
title: "Publish-Subscribe"
description: "Decoupling anatomy, topic design, subscription models, and the schema contract that quietly re-couples publishers to subscribers."
order: 2
status: complete
chapterType: pattern
difficulty: beginner
tags: [pub-sub, topics, decoupling, messaging, sns-sqs, schema-registry]
companies: [Google, Amazon, Stripe, Razorpay, Netflix]
---

## What & Why

Publish-subscribe is the pattern where producers emit messages to a named **topic** without knowing who — or whether anyone — is listening, and consumers subscribe to topics without knowing who publishes. A broker in the middle handles fan-out.

The point is **decoupling**, and it's worth being precise about which couplings pub/sub actually removes, because interviewers reward the precise version:

| Decoupling | Meaning | Point-to-point RPC | Pub/sub |
|---|---|---|---|
| **Space** | Parties don't know each other's identity/address | Caller holds callee's endpoint | Both know only the topic |
| **Time** | Parties needn't be alive simultaneously | Callee must be up now | Broker buffers; subscriber can be down (if durable) |
| **Synchronization** | Neither blocks on the other | Caller blocks on response | Publish returns after broker ack; consumption is async, each side at its own rate |

The practical payoff: when checkout starts publishing `order.placed`, the team can later add fraud scoring, loyalty points, search indexing, and analytics — **without a single change to the checkout service**. Producer deploys stop being coordinated events across five teams.

> **Interview tip:** Name the three decouplings explicitly ("space, time, synchronization") — it's a one-line signal that you've read the literature rather than just used SNS once. Then immediately add the caveat this chapter ends on: pub/sub does *not* decouple the message **schema**.

## How It Works

### Fan-out mechanics

The broker's job is: accept one publish, deliver a copy to every subscription; within a subscription that has multiple consumer instances, deliver each copy to only one of them (competing consumers — see [queues vs streams](/courses/system-design-patterns/messaging-and-eda/queues-vs-streams/) for the two ways that's implemented).

```mermaid
flowchart LR
  CO[Checkout service] -->|publish order.placed| T[/Topic: orders/]
  T -->|copy| S1[Subscription: email]
  T -->|copy| S2[Subscription: fraud]
  T -->|copy| S3[Subscription: analytics]
  S1 --> E1[email worker 1]
  S1 --> E2[email worker 2]
  S2 --> F1[fraud svc]
  S3 --> A1[warehouse loader]
```

Two-layer structure is the key insight: **topic → subscriptions** is fan-out (everyone gets a copy); **subscription → consumer instances** is load balancing (one instance gets each copy). AWS makes the layers physically visible — SNS topic fanning out to one SQS queue per consumer team; Kafka does it with one consumer *group* per team over a shared log; Google Pub/Sub has first-class subscription objects. Deeper fan-out topologies (and their amplification costs) get their own chapter: [fan-out patterns](/courses/system-design-patterns/messaging-and-eda/fan-out-patterns/).

Delivery is **push** (broker calls you — SNS→HTTP, Pub/Sub push, RabbitMQ) or **pull** (you poll — SQS, Kafka, Pub/Sub pull). Push minimizes latency but needs broker-side flow control and retry policies; pull gives consumers natural backpressure.

### Subscription models

- **Durable subscription:** the broker remembers the subscription and retains messages while the subscriber is offline; on reconnect it gets everything it missed. This is what makes *time decoupling* real. (SQS queue bound to SNS, Kafka consumer group with committed offsets, Pub/Sub subscription.)
- **Ephemeral subscription:** exists only while connected; miss the window, miss the message. Redis Pub/Sub and MQTT QoS 0 work this way — fine for live dashboards and presence, disastrous for billing.
- **Shared subscription:** several consumer instances jointly consume one subscription (the load-balancing layer above). MQTT 5 and Pulsar name it explicitly; Kafka's consumer group and an SQS queue with N pollers are the same idea.

> **Pitfall:** A subscription created *after* an event was published never sees that event (SNS/RabbitMQ), or sees it only if it's still within retention (Kafka). "How does a brand-new subscriber get history?" is a standard interview push — the answers are log retention + replay from offset 0, event sourcing, or a backfill job from the system of record.

### Topic design: the granularity tension

Topic naming and granularity is where real-world pub/sub gets political. The two failure directions:

- **Too broad** (`events`): every subscriber receives and discards mostly irrelevant traffic; consumers do their own filtering; a surge in one event type starves the rest; access control is all-or-nothing.
- **Too fine** (`order.placed.in.mumbai.cod`): thousands of topics, publishers must predict every consumer's slice, subscribers need many subscriptions and cross-topic ordering is lost (per-topic ordering doesn't compose).

Working heuristics:

- Partition topics by **domain entity + event category**, not by consumer: `orders.lifecycle`, `payments.events`. New consumers should never require new topics.
- Use **hierarchical names with wildcard subscriptions** where the broker supports it: RabbitMQ topic exchanges (`orders.*.cancelled`, `payments.#`), MQTT (`home/+/temperature`), Solace. Kafka has no broker-side wildcard routing — coarse topics + consumer-side filtering, or regex-subscribe to multiple topics.
- Prefer **broker-side filter policies** over topic explosion: SNS filter policies and EventBridge rules let a subscription say "only `event_type = refund` and `amount > 10000`" against a coarse topic.
- Keep **one ordering domain per topic-partition**: events that must be mutually ordered (all events of one order) must share a topic and a partition key — a hard constraint that pushes toward coarser topics.

### The payload decision: notification vs event-carried state transfer

What goes *inside* the message is a design decision interviewers love:

| | Event notification | Event-carried state transfer |
|---|---|---|
| Payload | `{order_id: 123, type: order.placed}` + link | Full order snapshot (or delta) in the event |
| Subscriber behavior | Calls producer's API to fetch details | Self-sufficient; maintains local replica |
| Coupling | Runtime coupling sneaks back in (thundering herd on producer's API after each event) | Schema coupling grows (everyone parses the full object) |
| Message size / bus load | Tiny | Large; bus carries the data |
| Consistency | Fetch returns *current* state — may have moved past the event | Subscriber sees state *as of the event*; replicas are eventually consistent |
| Good for | Few subscribers, sensitive/large data, strict source-of-truth reads | Many subscribers, read-heavy consumers, producer-API protection |

> **Deep dive:** The sneaky failure of thin notifications: publish `order.updated {id}`, 8 subscribers each call `GET /orders/123` — you've re-created synchronous fan-in and your "decoupled" producer falls over when the bus gets busy. The sneaky failure of fat events: the fetch-back race is gone, but *every field you put in the payload becomes public API*. Middle path used at scale: carry the commonly needed fields plus a version/sequence number, link for the rest.

### The schema contract: the hidden coupling

Pub/sub removes knowledge of *who* consumes, but every subscriber still parses the bytes the publisher wrote. The message schema is an API contract — one with **no compiler and no 400 response**. Rename a field and you don't get an error; you get five consumers silently dropping events at 2 a.m.

This is why serious event architectures run a **schema registry** (Confluent Schema Registry, AWS Glue Schema Registry, Buf for protobuf): producers register schemas, the registry enforces a compatibility mode (typically backward compatibility: new schema can read old data, so consumers upgrade lazily), and incompatible publishes are rejected at *build/publish* time instead of at consumer-crash time. The mechanics of Avro/Protobuf evolution rules — what changes are safe — are covered in [serialization & schema evolution](/courses/system-design-patterns/storage-engines/serialization-and-schema-evolution/); treat that chapter as the second half of this one.

### Unknown-subscriber governance

Decoupling's dark side: nobody knows who consumes what. Symptoms in mature orgs: teams afraid to change any event ("someone might depend on it"), zombie subscriptions consuming quota, compliance unable to answer "who receives PII from this topic?" Mitigations that name-drop well:

- **Event catalog** (AsyncAPI specs, Backstage, EventCatalog) — machine-readable registry of topics, schemas, owners, and subscribers.
- **Enforced registration:** subscriptions created only via IaC with a declared owner; broker ACLs so reading a topic requires an approved grant.
- **Consumer-driven contract tests** in the producer's CI, so a producer knows before merge which consumers a change breaks.
- **Deprecation process:** version topics (`orders.v2`), dual-publish during migration, watch per-subscription metrics until v1 traffic hits zero.

## Variations & Alternatives

| System | Model | Durability | Filtering/routing | Replay | Best fit |
|---|---|---|---|---|---|
| **SNS + SQS** | Topic → queue fan-out | Durable per queue | Filter policies (attributes/payload) | No | AWS-native service events, low ops |
| **Kafka** | Log + consumer groups | Retained log | None broker-side | Yes (offsets) | High-volume event backbone, stream processing |
| **Google Pub/Sub** | Topic + subscriptions | Durable | Subscription filters | Yes (seek/snapshot) | GCP-native, global, minimal tuning |
| **RabbitMQ** | Exchanges + bindings | Durable queues | Richest (direct/topic/fanout/headers) | No (classic) | Complex routing, on-prem, task+pubsub mix |
| **Redis Pub/Sub** | Ephemeral channels | None (fire-and-forget) | Channel patterns | No | Live signals: presence, cache-invalidation hints |
| **EventBridge** | Event bus + rules | At-least-once to targets | Content-based rules | Archive+replay | Cross-SaaS/service glue, low volume |

Non-broker variants worth naming: **brokerless** pub/sub (ZeroMQ pub sockets — no buffering, subscriber-joins-late loses data), **in-process event buses** (Guava EventBus, Node EventEmitter — space decoupling only, no time decoupling), and **webhooks** — pub/sub across organizational boundaries, where you inherit retry, signing, and endpoint-death problems yourself.

## Where It Shows Up in Interviews

- The classic: *"when an order is placed, email, inventory, loyalty, and analytics all need to react"* — the expected answer is a topic with four durable subscriptions, not four synchronous calls from checkout.
- **Notification systems:** `notification.requested` topic; channel processors (push/SMS/email) as independent subscriptions.
- **Cache invalidation broadcast:** every app node needs the invalidation → ephemeral pub/sub (Redis) is actually correct here, because a restarting node rebuilds its cache anyway.
- **Webhook dispatchers** (design Stripe webhooks): internal pub/sub feeding a per-endpoint delivery queue with retries.
- Any microservices design where the interviewer asks *"what happens when you add a fifth consumer?"* — the answer should cost zero producer changes.

## Trade-offs & Failure Modes

- **Visibility loss:** with RPC you can trace a call graph; with pub/sub the flow is emergent. Without correlation IDs and distributed tracing across the broker (W3C trace context in message headers), debugging "why didn't the email send?" is archaeology.
- **Slow/failing subscriber:** in queue-per-subscriber designs one team's backlog is isolated (their queue grows); in shared-log designs a lagging group risks falling past retention and silently losing data. Push models need retry-with-backoff and DLQs per subscription — see [dead-letter queues & poison pills](/courses/system-design-patterns/messaging-and-eda/dead-letter-queues-and-poison-pills/).
- **Missing-subscriber window:** events published before a subscription existed (or while it was misconfigured) are simply gone in non-replayable brokers. Terraform-drift deleting an SNS→SQS subscription loses data *silently* — alarm on subscription counts and publish/consume deltas.
- **Duplicates and ordering:** fan-out brokers are at-least-once; every subscriber must be idempotent, and cross-subscriber ordering does not exist. The full treatment is in [delivery semantics & ordering](/courses/system-design-patterns/messaging-and-eda/delivery-semantics-and-ordering/).
- **Schema drift:** the top *organizational* failure mode — producers evolve payloads, consumers break silently. Registry + compatibility rules, or suffer.
- **The mega-topic and the topic sprawl** failure modes from the granularity section — both are governance debts that compound.

> **Pitfall:** "The broker is down" is not the interesting failure — brokers are usually the most reliable component. The interesting failures are *contract* failures (schema drift, deleted subscriptions, silent filters) that produce no errors anywhere, only missing side effects discovered days later. Say this in an interview and you sound like you've operated one.

## Interview Follow-up Questions

**Q: How do publishers and subscribers evolve a schema without coordinated deploys?**
A: Enforce backward compatibility in a schema registry: producers may add optional fields but never remove/rename required ones; consumers ignore unknown fields. Producer CI validates against the registry before publish. For breaking changes, publish `orders.v2` alongside v1 (dual-publish) and migrate subscribers on their own schedule. Details in [serialization & schema evolution](/courses/system-design-patterns/storage-engines/serialization-and-schema-evolution/).

**Q: A new fraud service needs the last 90 days of order events. How does it bootstrap?**
A: Options in order of preference: (1) if the topic is a retained/compacted log, replay from offset 0 or from a snapshot; (2) if events are archived (Kafka tiered storage, EventBridge archive, Firehose→S3), backfill from the archive then switch to live; (3) otherwise bulk-load from the source-of-truth DB and join the topic from "now", handling the overlap idempotently. If the interviewer's design has none of these, that's the gap to call out.

**Q: One subscriber processes at 10 msg/s while the topic gets 1,000/s. What happens?**
A: With queue-per-subscriber, its queue grows — isolated from others; you alarm on depth/age, scale its consumers, or shed load. With a shared log it lags; the hard deadline is retention — lag > retention means silent data loss. Push delivery to a slow HTTP endpoint additionally needs backoff and a DLQ so retries don't hammer a dying service.

**Q: How do you guarantee per-order ordering when four services consume order events?**
A: Ordering is per-subscription, never cross-subscriber. Within each subscription: key messages by `order_id` onto the same Kafka partition (or SQS FIFO message group), one in-flight message per key. Cross-subscriber coordination (inventory must act before email) shouldn't be done via ordering at all — use a workflow/saga or have the email service react to inventory's *own* emitted event.

**Q: Notification event or full state in the payload — how do you choose?**
A: Decide by subscriber count × read amplification and data sensitivity. Many subscribers that each need order data → carry the state (else each event triggers N API fetches back at the producer). Sensitive fields or a strict-freshness read → thin notification + authorized fetch. Hybrid (common fields + version + link) is the defensible default; always include a version/sequence number so consumers detect stale or out-of-order snapshots.

**Q: How do you prevent "we can't change anything because we don't know who's subscribed"?**
A: Make subscription a governed, declarative act: IaC-only subscription creation with owner tags, broker ACLs per topic, an event catalog (AsyncAPI) as the source of truth, per-subscription consumption metrics to find zombies, and consumer-driven contract tests wired into producer CI. Governance is the answer; tribal knowledge is the anti-answer.

**Q: When is Redis Pub/Sub (no durability) actually the right choice?**
A: When missing a message is harmless because state is reconstructible or transient: cache-invalidation hints (a restarted node cold-starts its cache anyway), presence/typing indicators, live metrics. The litmus test: "if a subscriber is down for 30 seconds, is anything permanently wrong?" If no — ephemeral is simpler and faster; if yes — you need durable subscriptions.

## Resources

- [Eugster et al. — "The Many Faces of Publish/Subscribe" (ACM Computing Surveys)](https://dl.acm.org/doi/10.1145/857076.857078) — the paper that defined the space/time/synchronization decoupling framing; skim §1-2 for the vocabulary.
- [Martin Fowler — "What do you mean by 'Event-Driven'?"](https://martinfowler.com/articles/201701-event-driven.html) — the clearest 10-minute read separating event notification, event-carried state transfer, event sourcing, and CQRS; interviewers use these exact terms.
- [Enterprise Integration Patterns — Publish-Subscribe Channel](https://www.enterpriseintegrationpatterns.com/patterns/messaging/PublishSubscribeChannel.html) — Hohpe & Woolf's canonical pattern catalog; the shared vocabulary of messaging design.
- [AWS — SNS fan-out to SQS](https://docs.aws.amazon.com/sns/latest/dg/sns-sqs-as-subscriber.html) — the reference implementation of topic→queue-per-subscriber; note filter policies and DLQ-per-subscription.
- [Confluent — Schema Registry & compatibility documentation](https://docs.confluent.io/platform/current/schema-registry/fundamentals/schema-evolution.html) — the concrete compatibility modes (backward/forward/full) you should be able to cite when asked about schema drift.
- [Google Cloud Pub/Sub — subscription overview](https://cloud.google.com/pubsub/docs/subscription-overview) — clean model of durable subscriptions, push vs pull, seek/replay, and per-subscription DLQs.
- [AsyncAPI specification](https://www.asyncapi.com/docs/concepts) — the OpenAPI-of-events; the standard answer to "how do you document who publishes and consumes what?"
