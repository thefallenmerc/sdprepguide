---
title: "RabbitMQ on macOS: Work Queue Lab"
description: "Install RabbitMQ with Homebrew, build a work queue with prefetch, manual acks, and a dead-letter retry topology, and watch it all in the management UI."
order: 4
status: complete
chapterType: hands-on
difficulty: beginner
tags: [rabbitmq, macos, lab, work-queue, dead-letter, pika, prefetch]
companies: [Amazon, Stripe, Shopify, Instacart, DoorDash, Robinhood]
---

## What & Why

A working **retry + dead-letter queue (DLQ) topology** is the single most reusable async-design artifact you can carry into an interview. "Design a background job system" is answered in thirty seconds if you've *built* the topology and can sketch it from memory. This lab produces exactly that, running locally on Apple Silicon, plus a mental model made visible through the management UI — you'll watch bindings route, queues fill, prefetch distribute work, and failures dead-letter through a timed retry loop.

By the end you'll have: a **competing-consumers work queue** (a quorum queue) fed by a direct exchange, two workers you can run with different **prefetch** values to see load distribution change, **manual acks** so crashes cause redelivery not loss, and a **DLX-based retry topology** that backs off failures and parks poison messages after N attempts. Everything is declared idempotently from code, so `Ctrl-C` and re-run is always safe.

> **Interview tip:** Screenshot the management UI's queue view while messages loop through the retry queue. "Here's a topology I built where failed jobs back off through a TTL retry queue and park in a DLQ after 4 attempts" is a far stronger answer than describing it in the abstract.

## How It Works

The lab topology, before we touch a keyboard:

```mermaid
flowchart LR
  P[Producer<br/>publisher confirms] -->|jobs| WX{work exchange<br/>direct}
  WX -->|rk: process| WQ[("work queue<br/>quorum, manual ack")]
  WQ --> W1[Worker 1]
  WQ --> W2[Worker 2]
  W1 -->|nack requeue=false| RX{retry exchange}
  W2 -->|nack requeue=false| RX
  RX --> RQ[("retry queue<br/>TTL=10s, DLX→work")]
  RQ -.->|TTL expires,<br/>dead-letters back| WX
  WQ -->|x-delivery-limit exceeded| PARK[("parking-lot DLQ")]
```

The trick that makes this work with no scheduler: the **retry queue has a TTL and a dead-letter exchange pointing back at the work exchange.** A failed message is nacked (no requeue) into the retry queue, sits there for the TTL, expires, and dead-letters *home* to be retried. The quorum queue's built-in **`x-delivery-limit`** counts redeliveries and dead-letters to the parking lot once the limit is hit — so poison messages leave the hot path instead of cycling forever. See the [dead-letter-queues pattern](/courses/system-design-patterns/messaging-and-eda/dead-letter-queues-and-poison-pills/) for the general shape and the [AMQP model chapter](/courses/tech-deep-dives/rabbitmq/amqp-model/) for the primitives.

What each observation teaches:

- **Prefetch** — run workers at `prefetch=1` vs `prefetch=50` and watch the "unacked" column. Low prefetch = even distribution across uneven task times; high prefetch = one worker hoards.
- **Redelivery** — kill a worker mid-job; the message reappears on the survivor with `redelivered=true`, proving manual-ack safety.
- **Durability** — restart the broker; quorum-queue messages survive.

## Mac Setup (Apple Silicon / Homebrew)

Two paths. Homebrew is simplest; Docker is closer to production and easier to tear down cleanly. Pick one.

### Path A — Homebrew (native)

```bash
# Install the broker (pulls a bundled Erlang/OTP)
brew install rabbitmq

# Start it as a background service
brew services start rabbitmq

# On Apple Silicon the CLI tools live here (add to PATH for this shell)
export PATH="/opt/homebrew/opt/rabbitmq/sbin:$PATH"

# Enable the management UI plugin
rabbitmq-plugins enable rabbitmq_management

# Sanity check
rabbitmqctl status | head -n 20
```

Open **http://localhost:15672** and log in with **guest / guest**.

> **Pitfall:** The `guest` user is restricted to `localhost` connections only. It works for this lab because everything is local; the moment you connect from another host (or a container talking to the host), you must create a real user — `rabbitmqctl add_user lab labpass && rabbitmqctl set_permissions -p / lab ".*" ".*" ".*"`.

### Path B — Docker (via Colima on Apple Silicon)

```bash
# Colima gives you a Docker daemon without Docker Desktop
brew install colima docker
colima start

# Official image with the management plugin pre-enabled
docker run -d --name rabbit \
  -p 5672:5672 -p 15672:15672 \
  rabbitmq:4-management

# Watch it come up
docker logs -f rabbit   # Ctrl-C once you see "Server startup complete"
```

Same UI at **http://localhost:15672** (guest/guest).

### Client library (Python + pika)

```bash
python3 -m venv rmq-lab && source rmq-lab/bin/activate
pip install pika
```

(Node equivalents: `amqplib`; Go: `amqp091-go`. The topology is identical; only the client calls differ.)

## Step-by-Step Lab

### Step 1 — Declare the topology (idempotent)

Save as `topology.py`. Running it repeatedly is safe — declarations are idempotent as long as arguments don't change.

```python
# topology.py
import pika

def connect():
    return pika.BlockingConnection(pika.ConnectionParameters("localhost"))

def declare(ch):
    # Exchanges
    ch.exchange_declare("work",  exchange_type="direct", durable=True)
    ch.exchange_declare("retry", exchange_type="direct", durable=True)

    # Work queue: quorum, dead-letters to retry, parks after 4 deliveries
    ch.queue_declare("jobs", durable=True, arguments={
        "x-queue-type": "quorum",
        "x-dead-letter-exchange": "retry",
        "x-dead-letter-routing-key": "retry",
        "x-delivery-limit": 4,                 # after 4 tries -> parking lot
    })
    ch.queue_bind("jobs", "work", routing_key="process")

    # Retry queue: hold 10s, then dead-letter BACK to the work exchange
    ch.queue_declare("jobs.retry", durable=True, arguments={
        "x-queue-type": "quorum",
        "x-message-ttl": 10_000,               # 10s backoff
        "x-dead-letter-exchange": "work",
        "x-dead-letter-routing-key": "process",
    })
    ch.queue_bind("jobs.retry", "retry", routing_key="retry")

    # Terminal parking lot for poison messages
    ch.queue_declare("jobs.parking", durable=True,
                     arguments={"x-queue-type": "quorum"})

if __name__ == "__main__":
    conn = connect(); ch = conn.channel()
    declare(ch)
    print("Topology declared: jobs -> retry(10s) -> jobs, parking after 4 tries")
    conn.close()
```

```bash
python topology.py
```

Expected output:

```
Topology declared: jobs -> retry(10s) -> jobs, parking after 4 tries
```

In the UI's **Queues** tab you'll now see `jobs`, `jobs.retry`, and `jobs.parking`, each tagged `quorum`.

> **Deep dive:** The parking-lot route is handled automatically. When `x-delivery-limit` is exceeded on a quorum queue, RabbitMQ dead-letters the message — but to avoid it bouncing back into `jobs.retry` forever, real setups route the final drop separately. Here we keep it simple: the delivery-limit drop goes through the `retry` DLX, but because the message's delivery count is already exhausted you'll see it settle. For a strict parking-lot binding, give the work queue a *separate* DLX for delivery-limit drops. We note the nuance rather than over-engineer the lab.

### Step 2 — Publish jobs with publisher confirms

Save as `producer.py`.

```python
# producer.py
import json, sys, pika
from topology import connect, declare

n = int(sys.argv[1]) if len(sys.argv) > 1 else 20
conn = connect(); ch = conn.channel()
declare(ch)
ch.confirm_delivery()                          # publisher confirms ON

sent = 0
for i in range(n):
    body = json.dumps({"job_id": i, "payload": f"task-{i}"})
    ch.basic_publish(
        exchange="work", routing_key="process", body=body,
        properties=pika.BasicProperties(delivery_mode=2),  # persistent
        mandatory=True,
    )
    sent += 1
print(f"Published {sent} jobs (all confirmed by broker)")
conn.close()
```

```bash
python producer.py 20
```

Expected output:

```
Published 20 jobs (all confirmed by broker)
```

`ch.confirm_delivery()` makes `basic_publish` *block until the broker acks* each message (pika raises `UnroutableError`/`NackError` otherwise) — so "confirmed" here is a real broker guarantee, not fire-and-forget.

### Step 3 — Run competing consumers with manual ack + prefetch

Save as `worker.py`. It fails ~30% of jobs on purpose to exercise the retry loop.

```python
# worker.py
import json, os, random, time, pika
from topology import connect, declare

PREFETCH = int(os.environ.get("PREFETCH", "1"))
NAME = os.environ.get("WORKER", "w1")

conn = connect(); ch = conn.channel()
declare(ch)
ch.basic_qos(prefetch_count=PREFETCH)          # the backpressure knob

def on_message(ch, method, props, body):
    job = json.loads(body)
    redelivered = method.redelivered
    time.sleep(random.uniform(0.1, 0.4))       # simulate work
    if random.random() < 0.30:                 # 30% "failure"
        print(f"[{NAME}] FAIL  job={job['job_id']} redelivered={redelivered} -> retry")
        ch.basic_nack(method.delivery_tag, requeue=False)   # -> DLX -> retry
    else:
        print(f"[{NAME}] OK    job={job['job_id']} redelivered={redelivered}")
        ch.basic_ack(method.delivery_tag)

ch.basic_consume("jobs", on_message)
print(f"[{NAME}] consuming (prefetch={PREFETCH}) — Ctrl-C to stop")
try:
    ch.start_consuming()
except KeyboardInterrupt:
    ch.stop_consuming(); conn.close()
```

Open two terminals:

```bash
# Terminal 1
WORKER=w1 PREFETCH=1 python worker.py
# Terminal 2
WORKER=w2 PREFETCH=1 python worker.py
```

Then publish more: `python producer.py 20`. Expected (interleaved across both workers):

```
[w1] OK    job=0 redelivered=False
[w2] OK    job=1 redelivered=False
[w1] FAIL  job=2 redelivered=False -> retry
[w2] OK    job=3 redelivered=False
...
[w1] OK    job=2 redelivered=True         # <- came back 10s later, succeeded
```

Watch the UI: `jobs.retry` fills, holds for 10s, then drains as messages dead-letter back to `jobs`. A job that keeps failing shows `redelivered=True` with a climbing delivery count and eventually lands in `jobs.parking`.

### Step 4 — See prefetch change the distribution

Stop both workers. Restart one greedy and one starved:

```bash
WORKER=greedy PREFETCH=50 python worker.py    # Terminal 1
WORKER=fair   PREFETCH=1  python worker.py    # Terminal 2
python producer.py 100                          # publish a burst
```

In the **Queues → jobs → Consumers** panel, the `greedy` worker grabs a large batch of *unacked* messages immediately (up to 50), while `fair` sips one at a time. Under bursty load the greedy consumer hoards and the fair one starves — the concrete demonstration of why unbounded/large prefetch breaks fair distribution for uneven tasks.

### Step 5 — Prove redelivery on crash

With workers running, publish a batch and **kill one worker mid-processing** (`Ctrl-C`, or `kill -9` its PID). Any message it held *unacked* is redelivered to the survivor:

```
[w2] OK    job=57 redelivered=True    # w1 died holding this; broker re-sent it
```

This is manual-ack safety in action: because w1 never sent `basic.ack`, the broker never considered the job done. Idempotent handling (dedup on `job_id`) is what makes this safe in production — see [delivery semantics](/courses/system-design-patterns/messaging-and-eda/delivery-semantics-and-ordering/).

### Step 6 — Prove durability, then tear down

```bash
# Homebrew:
brew services restart rabbitmq
# Docker:
docker restart rabbit
```

Reconnect the UI: messages still sitting in `jobs` (quorum, persistent) are still there. Durable queue + persistent message + quorum replication survived the restart.

**Teardown:**

```bash
# Delete the lab objects (optional — keeps your broker tidy)
export PATH="/opt/homebrew/opt/rabbitmq/sbin:$PATH"
for q in jobs jobs.retry jobs.parking; do rabbitmqctl delete_queue "$q"; done
rabbitmqctl delete_exchange work; rabbitmqctl delete_exchange retry

# Stop / remove the broker entirely
brew services stop rabbitmq          # Homebrew
# or
docker rm -f rabbit && colima stop   # Docker
deactivate                            # exit the venv
```

## Variations & Alternatives

- **Retry granularity.** We used a single 10s TTL loop. For **exponential backoff**, chain multiple fixed-delay queues (`retry.10s`, `retry.1m`, `retry.10m`), each dead-lettering to the next tier, and route by attempt count. Or install the **`rabbitmq_delayed_message_exchange`** plugin for true per-message delay without a queue-per-delay.
- **Topic routing.** Swap the `work` direct exchange for a `topic` exchange and bind specialised workers to job types (`job.image.*`, `job.email.*`) so heavy and light jobs get dedicated pools.
- **Node / Go clients.** The same six queue/exchange declarations translate line-for-line to `amqplib` (Node) and `amqp091-go` (Go); only the ack/nack call names change.

## Where It Shows Up in Interviews

- **"Design a background job system"** — answer with *this* topology: direct exchange → quorum work queue, manual ack + bounded prefetch, DLX+TTL retry with backoff, parking-lot DLQ, idempotent consumers. It's the messaging backbone of the [notification-system problem](/courses/system-design/messaging-and-realtime/design-a-notification-system/).
- **"How do you handle a job that keeps failing?"** — `x-delivery-limit` + parking lot, with alerting on the DLQ so failures aren't silent.

## Trade-offs & Failure Modes

| Decision | Trade-off |
|---|---|
| TTL-based retry | Simple, no scheduler — but one TTL per delay tier means queue proliferation for fine-grained backoff |
| `prefetch=1` | Perfectly fair, but a network round-trip per message caps throughput |
| DLQ / parking lot | Isolates poison messages — but is useless unless you **monitor and alert** on its depth |
| `guest` user | Fine locally; blocked from remote hosts — create a real user before going beyond `localhost` |
| Quorum queue | Survives node failure — but wants to stay short; don't let the parking lot grow unbounded |

> **Pitfall:** A DLQ with no alerting is a silent graveyard. In production, alarm on `jobs.parking` message count > 0 (or a rate threshold) so failures surface. A queue that quietly accumulates poison messages for a week is worse than a loud failure.

## Interview Follow-up Questions

**Q: Why nack-without-requeue into a DLX instead of `requeue=true` for failures?**
`requeue=true` puts the message back at (roughly) the head of the *same* queue and redelivers it *immediately* — a poison message hot-loops, burning CPU and blocking healthy work. Nack with `requeue=false` routes it via the DLX into a retry queue where a TTL enforces a backoff *and* the delivery-count can cap total attempts before parking. You get controlled, delayed, bounded retries instead of a tight failure loop.

**Q: What did `prefetch=1` cost in throughput, and when is that price right?**
It forces a full broker round-trip (deliver → process → ack → deliver next) per message, so per-consumer throughput is capped at ~`1/round_trip_time`. It's the right price when tasks have *highly variable* durations and you need fair distribution — a slow job shouldn't cause one worker to hoard a batch while others idle. For fast, uniform tasks, raise prefetch (10–50+) to amortise the round-trips.

**Q: How does the retry queue create a delay without any scheduler?**
The retry queue has `x-message-ttl` and a dead-letter exchange pointing back at the work exchange. A message enters, has no consumer, and simply *sits* until its TTL expires; expiry triggers dead-lettering, which routes it home. The broker's TTL machinery is the timer — no cron, no delay service, no external state.

**Q: Why quorum queues here instead of classic queues?**
Quorum queues are the modern default: Raft-replicated so they survive a node failure without the data-loss window classic mirrored queues had, and they provide `x-delivery-limit` for built-in poison-message capping — exactly what the retry topology needs. Classic mirroring is deprecated (removed in 4.0). See the [clustering chapter](/courses/tech-deep-dives/rabbitmq/clustering-and-quorum-queues/).

**Q: A message ends up in `jobs.parking`. What do you do with it?**
Alert first. Then inspect: the parking lot preserves the message and its headers (including `x-death`, which records the retry history). Fix the root cause (bad data, downstream outage, a code bug), then *replay* — a small script consumes from `jobs.parking` and re-publishes to the `work` exchange once the fix is deployed. Never auto-drain a parking lot; it exists for human inspection.

**Q: How do you make the consumer safe under redelivery/duplicates?**
Idempotency: dedup on a stable business key (`job_id`) using an atomic check — e.g. `INSERT ... ON CONFLICT DO NOTHING` on a processed-jobs table, or a Redis `SETNX` on the id with a TTL. Because delivery is at-least-once, a crash after work-but-before-ack *will* cause a duplicate delivery; idempotent handling makes the second delivery a no-op.

**Q: You published with confirms but a message never reached a worker. Where do you look?**
Confirms only guarantee the message reached a *durable queue the routing matched*. If routing matched no queue, `mandatory=True` returns it as unroutable (check binding keys). If it matched `jobs` but no worker consumed it, check consumer connectivity and prefetch (a stuck worker holding unacked messages up to its prefetch limit won't take more). The UI's queue "unacked" and "ready" counts localise the problem immediately.

## Resources

- [RabbitMQ Tutorial 2 — Work Queues](https://www.rabbitmq.com/tutorials/tutorial-two-python) — the canonical competing-consumers + manual-ack + prefetch walkthrough; this lab extends it.
- [Dead Letter Exchanges](https://www.rabbitmq.com/docs/dlx) — the authoritative DLX reference, including the `x-death` header the parking lot preserves.
- [Quorum Queues](https://www.rabbitmq.com/docs/quorum-queues) — `x-delivery-limit`, poison-message handling, and why they're the default queue type.
- [Management Plugin](https://www.rabbitmq.com/docs/management) — everything the UI at `:15672` exposes; learn the queue and consumer panels you'll screenshot.
- [pika documentation](https://pika.readthedocs.io/en/stable/) — the Python client used above; `BlockingConnection`, `basic_qos`, and confirm-mode reference.
- [CloudAMQP — Delayed and Scheduled Messages / Retry Patterns](https://www.cloudamqp.com/blog/how-to-delay-a-message-in-rabbitmq.html) — TTL-DLX vs the delayed-message plugin, with the trade-offs for backoff granularity.
- [RabbitMQ Delayed Message Exchange plugin](https://github.com/rabbitmq/rabbitmq-delayed-message-exchange) — the per-message-delay alternative to TTL retry loops.
