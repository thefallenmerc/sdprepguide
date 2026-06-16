---
title: "RabbitMQ on macOS: Work Queue Lab"
description: "Install RabbitMQ with Homebrew, build a work queue with retries and a dead-letter exchange, and watch it all in the management UI."
order: 4
status: stub
chapterType: hands-on
difficulty: beginner
tags: [rabbitmq, macos, lab, work-queue, dead-letter]
---

## What & Why

- A working retry + DLQ topology is the single most reusable async-design artifact for interviews and real jobs alike.
- The management UI makes broker concepts visible: you can watch bindings route, queues fill, and acks drain.

## How It Works

- Lab topology: producer → direct exchange → work queue (quorum) with consumers; failures dead-letter through a TTL retry queue back to work.
- What each observation teaches: prefetch effect on distribution, unacked counts, redelivery flags.

## Mac Setup (Apple Silicon / Homebrew)

- `brew install rabbitmq`; `brew services start rabbitmq`; CLI tools land in `/opt/homebrew/opt/rabbitmq/sbin`.
- `rabbitmq-plugins enable rabbitmq_management`, open `http://localhost:15672` (guest/guest).
- Client library for your language (pika / amqplib / amqp091-go); alternative: `rabbitmq:4-management` container under colima.

## Step-by-Step Lab

- Declare the exchange, quorum work queue, retry queue (with TTL + DLX back to work), and terminal DLQ — all from code, idempotently.
- Publish 1,000 jobs with publisher confirms; run two consumers with prefetch 1 vs 50 and compare distribution in the UI.
- Make the handler fail on 5% of jobs: nack without requeue, watch messages loop through the retry queue with backoff, then land in the DLQ after N attempts.
- Kill a consumer mid-job and verify redelivery (`redelivered` flag) to the survivor; confirm idempotent handling.
- Stop the broker and restart: verify durable/persistent messages survived.

## Variations & Alternatives

- Re-implement the retry loop with per-message TTLs vs multiple fixed-delay queues; try the delayed-message exchange plugin.
- Swap direct for topic exchange and route job types to specialized workers.

## Where It Shows Up in Interviews

- "Design a background job system" answered with a topology you have literally screenshotted.

## Trade-offs & Failure Modes

- TTL-based retry granularity vs queue proliferation; DLQ monitoring so failures aren't silent.
- guest-user localhost restriction when moving beyond local.

## Interview Follow-up Questions

- Why nack-without-requeue into a DLX instead of requeue=true for failures?
- What did prefetch=1 cost in throughput, and when is that price right?

## Resources

- Curated links: RabbitMQ work-queue tutorial, DLX docs, quorum-queue quickstart, CloudAMQP retry-pattern posts.
