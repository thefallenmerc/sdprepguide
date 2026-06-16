---
title: "Serverless Patterns"
description: "FaaS beyond hello-world: event-driven compositions, cold starts, and where Lambda-style compute fits."
order: 4
status: stub
chapterType: pattern
difficulty: intermediate
tags: [serverless, lambda, faas, event-driven]
companies: [Amazon, Cloudflare, Vercel, Capital One]
---

## What & Why

- Compute that scales to zero and bills per invocation — operations traded for constraints (statelessness, time limits).
- Fits spiky, event-driven, and glue workloads; misfits long-lived connections and latency-critical hot paths.

## How It Works

- Invocation model: event sources (API Gateway, SQS, S3, cron) → function instances; concurrency = instance count.
- Cold starts: init cost anatomy, provisioned concurrency, SnapStart; keep-warm folklore.
- Composition patterns: function-per-endpoint, queue-buffered workers, fan-out/fan-in, Step Functions for orchestration.

## Variations & Alternatives

- Edge runtimes (Cloudflare Workers isolates — near-zero cold start, tighter limits) vs container serverless (Cloud Run, Fargate).
- Alternatives: autoscaled containers when you need long connections or big memory.

## Where It Shows Up in Interviews

- Image-thumbnail pipelines, webhook processors, cron/batch jobs — the canonical serverless answers.
- Cost-model questions: 10 req/day vs 10k req/s break-even reasoning.

## Trade-offs & Failure Modes

- Cold-start tail latency, execution limits (15 min), and DB connection exhaustion (need RDS Proxy/pooling).
- Lock-in of the event-source wiring; local testing and debugging friction.

## Interview Follow-up Questions

- 5-8 pushes: taming cold starts for p99, Lambda + relational DB connection math, orchestration vs choreography, when to leave serverless.

## Resources

- AWS Lambda operator guide (cold starts), Cloudflare Workers isolate architecture post, "Serverless Architectures" (Fowler site, Roberts), CIDR paper "Serverless Computing: One Step Forward, Two Steps Back".
