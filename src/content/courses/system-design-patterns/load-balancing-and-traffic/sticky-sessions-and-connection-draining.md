---
title: "Sticky Sessions & Connection Draining"
description: "Session affinity: when you need it, why to avoid it, and how to deploy and scale without dropping a request."
order: 8
status: stub
chapterType: pattern
difficulty: intermediate
tags: [sticky-sessions, session-affinity, connection-draining, graceful-shutdown, websockets]
companies: [AWS, Discord, Shopify, Atlassian]
---

## What & Why

- Session affinity: routing a client's requests to the same backend — cookie-based, IP-hash, or consistent-hash stickiness
- The two honest reasons for it: in-memory state you can't externalize yet (legacy sessions, WebSocket connections, local caches worth keeping warm) — and why stateless + shared session store is the preferred default
- Connection draining (deregistration delay): finishing in-flight work on an instance before killing it — the difference between zero-downtime deploys and 502 bursts

## How It Works

- Stickiness mechanics: LB-generated cookies (ALB's AWSALB) vs app cookies vs source-IP hash — and what each does when the target dies
- Draining choreography: deregister from LB → stop new connections → let in-flight requests and idle keep-alives finish within a drain timeout → SIGTERM handling in the app (stop accepting, finish, exit) → SIGKILL deadline
- The Kubernetes version: readiness-probe flip, endpoint propagation lag, preStop sleep, terminationGracePeriodSeconds — why the sleep-before-shutdown hack exists

## Variations & Alternatives

- Long-lived connections (WebSockets, gRPC streams): draining means telling clients to reconnect (GOAWAY frames, close-and-reconnect protocols) — Discord-style session resume on top
- Externalizing state to kill stickiness: Redis session stores, JWT stateless sessions — and their revocation/size trade-offs
- Consistent-hash affinity for cache locality as "soft stickiness" that survives topology change

## Where It Shows Up in Interviews

- "Your servers hold WebSocket connections — how do you deploy?" in chat/realtime designs
- The scaling flaw probe: sticky sessions create uneven load and break autoscaling-in — expected critique
- Zero-downtime deploy walkthroughs: the request that arrives 50ms after shutdown starts

## Trade-offs & Failure Modes

- Stickiness concentrates load (hot backends), loses sessions on instance death, and fights autoscaling and spot instances
- Drain timeouts vs long requests: what happens to the 10-minute upload during a 30-second drain
- Endpoint-propagation races: traffic arriving after shutdown began — the 502s that only appear during deploys

## Interview Follow-up Questions

- 5-7 pushes: deploy a WebSocket fleet safely, sticky vs shared session store decision, choose a drain timeout, why preStop sleep works
- Each with a 1-3 sentence model answer

## Resources

- AWS ALB sticky-sessions and deregistration-delay docs, Kubernetes graceful-shutdown guides (learnk8s)
- Discord's resume/reconnect gateway docs and a zero-downtime-deploy deep dive from a production engineering blog
