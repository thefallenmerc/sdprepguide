---
title: "Dead Letter Queues & Poison Pills"
description: "Retry policy design, DLQ routing, redrive workflows, and why the transient-vs-permanent failure distinction decides everything."
order: 4
status: complete
chapterType: pattern
difficulty: intermediate
tags: [dlq, poison-pill, error-handling, message-queue, retries, redrive]
companies: [Amazon, Uber, Swiggy, Shopify, Atlassian]
---

## What & Why

A **poison pill** is a message that your consumer cannot successfully process no matter how many times it tries. Without special handling, a poison pill does one of two catastrophic things depending on your consumer model:

- **In an ordered stream (Kafka partition, Kinesis shard, FIFO queue group):** it blocks the head of the line. The consumer retries the same offset forever, and every message behind it waits. One bad payload stalls the whole partition.
- **In a competing-consumers queue (SQS, RabbitMQ):** it cycles endlessly between delivery and visibility timeout, burning consumer capacity, inflating error dashboards, and never leaving.

A **dead letter queue (DLQ)** is the escape hatch: after a bounded number of failed attempts, the broker (or your application) moves the message to a separate queue where it no longer blocks live traffic. The pipeline keeps flowing, and the failure becomes an **observable, replayable backlog** instead of either an infinite loop or a silent drop.

The senior-level insight is that a DLQ is not error handling — it is *deferral* of error handling. The message still represents work the business expected to happen. A DLQ converts "we crashed" into "we owe someone an answer," and the rest of this chapter is about paying that debt correctly.

### Anatomy of a poison pill

Poison pills come in three flavors, and the mitigation differs for each:

| Cause | Example | Retrying helps? | Correct handling |
|---|---|---|---|
| **Malformed payload** | Truncated JSON, wrong schema version, corrupted encoding | Never | Dead-letter immediately; fix producer or add upcasting |
| **Unhandleable state** | Event references an order that was deleted; FK violation; business invariant broken | Never (usually) | Dead-letter immediately; triage reveals an upstream bug |
| **Downstream permanent failure** | Payment gateway rejects the card with a hard decline; recipient email is invalid | Never | Dead-letter or route to a compensation flow |
| **Transient failure** *(not a poison pill)* | DB failover, downstream 503, lock timeout, network blip | Yes | Retry with backoff — this must **not** reach the DLQ |

> **Interview tip:** The transient-vs-permanent distinction is the entire game. If you retry permanent failures you waste capacity and delay detection; if you dead-letter transient failures you turn a 30-second database failover into hundreds of messages requiring manual redrive. Say this classification out loud before the interviewer asks — it is the difference between a mid-level and a senior answer.

## How It Works

### Retry-then-DLQ policy design

The standard lifecycle: deliver → fail → retry with backoff → exceed max attempts → move to DLQ. Each knob deserves a deliberate choice:

- **Max attempts (maxReceiveCount in SQS, `x-death` count in RabbitMQ):** typically 3–5. High enough to survive a rolling deploy of a downstream service, low enough that an ordered stream isn't blocked for minutes. For latency-sensitive pipelines, 2–3.
- **Backoff between attempts:** exponential with jitter (see [Retries, Backoff & Jitter](/courses/system-design-patterns/resilience-and-reliability/retries-backoff-and-jitter/)). In SQS you get this by extending the visibility timeout per receive; in Kafka you get it with retry topics (below).
- **Exception classification:** the consumer should map exceptions to a decision, not treat all failures equally:
  - `DeserializationException`, schema validation error, `4xx` from an internal API → **dead-letter immediately**, attempt 1. Retrying a parse error five times is cargo culting.
  - `5xx`, timeouts, connection errors, optimistic-lock conflicts → **retry**.
  - Unknown/unclassified → retry (safe default), but log loudly so it gets classified.

```mermaid
sequenceDiagram
    participant P as Producer
    participant Q as Main Queue
    participant C as Consumer
    participant D as DLQ
    participant O as On-call / Triage

    P->>Q: publish OrderPlaced
    Q->>C: deliver (attempt 1)
    C--xQ: nack — downstream 503 (transient)
    Note over Q: backoff 2s
    Q->>C: deliver (attempt 2)
    C--xQ: nack — downstream 503
    Note over Q: backoff 8s
    Q->>C: deliver (attempt 3)
    C--xQ: nack — still failing
    Q->>D: maxReceiveCount exceeded → dead-letter
    D-->>O: alarm: DLQ depth > 0
    O->>D: inspect payload + failure metadata
    O->>Q: redrive after fix (deploy / patch payload)
    Q->>C: deliver — success
    C->>Q: ack
```

### Broker-native mechanics

- **SQS:** attach a **redrive policy** (`deadLetterTargetArn`, `maxReceiveCount`) to the source queue. The broker counts receives; on exceeding the limit the message moves to the DLQ automatically. Since 2021 SQS also has one-click **redrive to source**. Crucially, DLQ retention is independent — set it to the maximum (14 days) because triage is slow.
- **RabbitMQ:** declare a **dead letter exchange (DLX)** on the queue via `x-dead-letter-exchange`. Messages are dead-lettered on reject/nack with `requeue=false`, on TTL expiry, or on queue overflow. The `x-death` header accumulates the routing history — your triage tooling reads it.
- **Kafka:** has **no broker-native DLQ**. The consumer (or framework — Spring Kafka's `DeadLetterPublishingRecoverer`, Kafka Connect's `errors.deadletterqueue.topic.name`) publishes the failed record to a dead-letter *topic*, then commits the offset to unblock the partition. Uber's well-known pattern chains **retry topics with escalating delays** (`orders-retry-5s`, `orders-retry-1m`, `orders-retry-10m`) before the terminal `orders-dlq`, so the main partition never blocks and retries don't hot-loop.

### DLQ consumer patterns

A DLQ with no consumer is a write-only graveyard. The mature setup has three layers:

1. **Alerting:** alarm on `ApproximateNumberOfMessagesVisible > 0` (or DLQ topic lag > 0) with a short evaluation period. The *correct threshold for a DLQ alarm is one message*, not a percentage — every dead letter is a broken business promise. Add a second, paging alarm on rate-of-increase to distinguish "one weird payload" from "deploy broke everything."
2. **Triage dashboard:** a small internal tool that lists dead letters with payload, error message, stack trace, attempt count, and first/last failure time. Group by exception type — 500 dead letters are usually 2 distinct bugs, not 500.
3. **Redrive with fix:** after deploying the fix (or patching the payload), replay messages back to the source queue. Redrive **must assume the consumer is idempotent** — some "failed" attempts actually completed their side effects before the ack was lost, so redriven messages can be second deliveries. This is why the DLQ pattern is inseparable from [idempotent consumers](/courses/system-design-patterns/consensus-and-coordination/idempotency/): keyed on a message/business ID, redrive becomes safe; without it, redrive double-charges customers.

> **Pitfall:** Redriving the DLQ *before* fixing the bug just runs every message through the same failure and back into the DLQ — but now with reset receive counts and shuffled ordering. Fix first, redrive second. And redrive in controlled batches: a 50k-message redrive is a self-inflicted thundering herd on the downstream you just repaired.

### Ordering: the part everyone gets wrong

Dead-lettering removes a message from the middle of a per-key ordered stream. If `OrderCancelled` dead-letters but `OrderRefunded` (same order, later offset) processes fine, you have processed events **out of causal order**. For state-machine consumers this corrupts state.

The **parking-lot pattern** handles this: when a message for key *K* dead-letters, the consumer records *K* in a parked-keys store and diverts **all subsequent messages for K** to the parking lot too, preserving their relative order. Healthy keys flow normally. After the fix, the parked sequence for each key replays in order. This costs a lookup per message and a state store, so reserve it for consumers where per-key order actually matters (ledgers, order lifecycles) — for commutative or last-write-wins consumers, plain dead-lettering is fine.

> **Deep dive:** Kafka retry topics have the same ordering hazard in miniature — a record for key *K* sitting in `retry-1m` while newer records for *K* process from the main topic is reordering. Uber's answer is the same: consumers that need per-key order must gate on "is there an earlier in-flight retry for this key," which is exactly the parking-lot check. Frameworks don't do this for you; say so in the interview.

## Variations & Alternatives

- **Broker-native DLQ (SQS, RabbitMQ DLX):** zero application code, receive counting is exact, but the policy (which exceptions retry) still lives in your consumer.
- **Application-managed retry/DLQ topics (Kafka):** more moving parts, but gives you delayed retries without blocking the partition, and the DLQ topic gets full Kafka tooling (retention, replay by offset, consumer groups for triage).
- **Quarantine table:** in DB-backed job systems (Sidekiq, pg-boss, custom outbox processors), the "DLQ" is a `failed_jobs` table with the payload, error, and attempt history. Same pattern, SQL-queryable triage for free. Pairs naturally with the [outbox pattern](/courses/system-design-patterns/consensus-and-coordination/outbox-pattern-and-transactional-messaging/), whose relay needs its own poison-message policy.
- **Skip-and-log:** for low-value, high-volume events (clickstream, metrics), dead-lettering may be overkill — increment a counter, log a sample, drop the message. Legitimate only when losing an event has no business consequence; be explicit about that judgment.
- **Circuit breaker instead of retries:** when the downstream is *entirely* down, per-message retry-then-DLQ floods the DLQ with thousands of transient failures. A circuit breaker that pauses consumption (stops polling / pauses the partition) is the right complement — DLQs are for *per-message* failures, breakers are for *systemic* ones.

## Where It Shows Up in Interviews

- **Any consumer/worker design:** the moment you draw a queue, expect "what happens when processing throws?" A retry budget + classification + DLQ + alarm is the complete answer.
- **Webhook delivery systems** (Stripe/Shopify-style): retries with backoff over hours, then a dead state visible to the customer with a manual redeliver button — a customer-facing DLQ.
- **Payment and reconciliation pipelines:** poison pills here are money; interviewers probe the redrive-idempotency interaction hard.
- **Ordered-stream designs** (ledger, inventory, order lifecycle): dead-lettering vs head-of-line blocking vs parking lot is a staff-level discriminator.

## Trade-offs & Failure Modes

| Decision | Win | Cost / failure mode |
|---|---|---|
| Low max attempts (2–3) | Fast unblocking, fast detection | Transient blips (failovers, deploys) land in DLQ; noisy redrives |
| High max attempts (10+) | Rides out real outages | Ordered streams blocked for minutes; permanent failures detected late |
| Dead-letter immediately on non-retryable exceptions | No wasted retries, instant signal | Requires exception classification discipline; misclassification drops retryable work into DLQ |
| Kafka retry topics | Main partition never blocks | Per-key ordering broken unless you add parking-lot gating; topic sprawl |
| Parking lot | Preserves per-key order through failures | State store + per-message lookup; parked keys need their own alerting |

The two failure modes that actually bite in production:

1. **The empty-DLQ-forever anti-pattern.** A team wires up the DLQ, never wires up the alarm, and eighteen months later discovers 40,000 expired messages — or worse, messages silently deleted by a 4-day retention policy. A DLQ without an alarm and an owner is *worse* than crashing loudly, because it converts a visible failure into an invisible one while everyone believes the system is safe. In an interview, always say "DLQ depth ≥ 1 pages, retention is maxed, and there's a runbook for redrive" in the same breath as "DLQ."
2. **DLQ depth as a health signal.** Treat DLQ arrival *rate* as a first-class SLI. A slow trickle means data-quality bugs; a step function means a bad deploy (correlate with deploy markers); growth proportional to traffic means a capacity or dependency problem being misclassified as per-message failure. Teams that graph DLQ rate next to error rate find bad deploys minutes earlier.

> **Pitfall:** Don't dead-letter messages whose *side effects already happened*. If the handler charged the card and then crashed before ack, the message returns, retries, and may finally dead-letter — and a naive redrive charges again. Idempotency keys are not optional garnish on this pattern; they are load-bearing.

## Interview Follow-up Questions

**Q: How do you set the DLQ alarm threshold?**
Depth ≥ 1 alarms (ticket-level), because every dead letter is unfinished business work; rate-of-increase above a small burst threshold pages, because that means a systemic break. Percentage-based thresholds are wrong here — 0.1% of a payment stream is still real money.

**Q: How do you redrive without breaking ordering guarantees?**
If per-key order matters, you needed the parking-lot pattern at dead-letter time: divert all subsequent messages for the poisoned key so the full per-key sequence is parked in order, then replay each key's sequence sequentially after the fix. If you only have a bare DLQ, redrive re-enqueues at the tail, so you must reconcile state per key (e.g., replay against a version check) rather than trust order.

**Q: How do you detect a poison pill before exhausting retries?**
Classify exceptions: deserialization/validation/4xx errors are deterministic and dead-letter on attempt 1. For the rest, compare the failure against a fleet-level signal — if *only this message* fails while neighbors succeed, it's a pill; if everything fails, trip a circuit breaker and stop consuming instead of dead-lettering the world.

**Q: What retention do you set on a DLQ, and why does it matter?**
Maximum available (14 days on SQS; weeks on a Kafka DLQ topic). Triage involves humans, ticket queues, and fix-then-redrive cycles that take days. Short retention silently deletes evidence and unfinished work — the worst possible outcome.

**Q: Kafka has no broker DLQ — what exactly do you build?**
Consumer catches the failure, classifies it, publishes the record (with headers carrying the original topic/partition/offset, exception, and stack trace) to a retry topic or DLQ topic, then commits the offset to unblock the partition. Delayed-retry topics with escalating delays give backoff; a terminal DLQ topic plus a triage consumer completes it. The offset commit is the critical step — without it you've built a logging system, not a DLQ.

**Q: Why must redrive assume idempotent consumers?**
Because "failed" is judged by the *ack*, not the side effect. A handler can complete its work and crash before acking; that message retries, may dead-letter, and redrive delivers it again. Only an idempotency key (message ID or business key checked before the side effect) makes redelivery safe. No idempotency → redrive needs manual, per-message verification.

**Q: When would you deliberately not use a DLQ?**
Low-value telemetry where skip-and-log is cheaper than triage; strictly-ordered ledgers where you'd rather halt the partition and page a human than process out of order (fail-stop beats fail-around when correctness outranks availability); and synchronous request paths, where the caller's retry is the retry policy.

## Resources

- [Uber Engineering — Building Reliable Reprocessing and Dead Letter Queues with Apache Kafka](https://www.uber.com/blog/reliable-reprocessing/) — the canonical retry-topic + DLQ architecture; the diagrams alone are interview-ready.
- [AWS docs — Amazon SQS dead-letter queues](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-dead-letter-queues.html) — precise semantics of redrive policy, maxReceiveCount, and DLQ redrive-to-source; know these mechanics cold for AWS-flavored loops.
- [RabbitMQ docs — Dead Letter Exchanges](https://www.rabbitmq.com/docs/dlx) — how DLX routing and the `x-death` header work; the model everyone else's "DLQ" is compared against.
- [Confluent — Error Handling Patterns for Apache Kafka Applications](https://www.confluent.io/blog/error-handling-patterns-in-kafka/) — lays out stop-on-error vs DLQ vs retry-topic trade-offs, including the ordering caveats most posts skip.
- [Marc Brooker — Timeouts, retries, and backoff with jitter (AWS Builders' Library)](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/) — the retry-budget thinking that determines what should reach a DLQ at all.
- [Spring Kafka docs — Non-Blocking Retries](https://docs.spring.io/spring-kafka/reference/retrytopic.html) — a concrete framework implementation of retry topics + `DeadLetterPublishingRecoverer`; useful for grounding the pattern in real configuration.
