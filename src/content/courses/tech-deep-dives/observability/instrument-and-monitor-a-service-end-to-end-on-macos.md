---
title: "Instrument & Monitor a Service End-to-End on macOS"
description: "Run Prometheus + Grafana + an instrumented app with docker compose on Apple Silicon: expose a counter and histogram, scrape it, write PromQL, build a RED panel and an alert, drive load, and read the results."
order: 4
status: complete
chapterType: hands-on
difficulty: intermediate
tags: [observability, prometheus, grafana, opentelemetry, macos, lab]
companies: [Grafana Labs, Uber, DoorDash, Shopify, Datadog]
---

## What & Why

You can read about scraping, histograms, and burn-rate alerts forever; running the pipeline once makes it stick. This lab wires the whole loop on your Mac: **instrument → scrape → store → visualize → alert → generate load → read the results → tear down.** After it, "how would you monitor this?" becomes autobiographical — you answer with a stack you have actually stood up and an alert you have actually fired.

The concepts behind each piece live in [Prometheus Architecture](/courses/tech-deep-dives/observability/prometheus-architecture/) and [Grafana Dashboards & Alerting](/courses/tech-deep-dives/observability/grafana-dashboards-and-alerting/); this is where they become muscle memory. We deliberately build an endpoint that is slow and error-prone on purpose — otherwise the dashboards are flat lines and the alert never fires, and you learn nothing.

## How It Works

The stack is four containers on one Docker network, plus a load generator you run from the host:

```mermaid
flowchart LR
  Load[oha load<br/>from host] -->|HTTP| App["Flask app :8000<br/>counter + histogram<br/>exposes /metrics"]
  App -->|scrape /metrics every 5s| Prom[(Prometheus :9090)]
  Prom -->|PromQL| Graf[Grafana :3000<br/>RED dashboard + alert]
  Graf -->|firing alert| WH[webhook receiver :8080]
```

- The **app** is a tiny Flask service instrumented with the official `prometheus_client`. It exposes two signals on `/metrics`: `http_requests_total` (a **counter** labelled by route + status) and `http_request_duration_seconds` (a **histogram**). One endpoint, `/work`, is fast and healthy; another, `/flaky`, is slow 30% of the time and errors 15% of the time.
- **Prometheus** scrapes the app every 5s and stores the series locally.
- **Grafana** is provisioned (as code) with Prometheus as a data source, a RED dashboard, and a Grafana-managed alert on error ratio.
- A **webhook receiver** container just logs incoming alert notifications so you can watch the alert fire without configuring Slack.

Everything is arm64-native, so it runs cleanly on Apple Silicon (M1/M2/M3/M4).

## Mac Setup (Apple Silicon / Homebrew)

You need a container runtime and a load tool. **Colima** is the lightweight, license-free option; Docker Desktop works identically if you already have it.

```bash
# 1. Container runtime + compose CLI + load generator
brew install colima docker docker-compose oha

# 2. Start Colima with a little headroom (arm64 VM)
colima start --cpu 4 --memory 6 --arch aarch64

# 3. Sanity check — should print a version and "OK"
docker version
docker compose version
```

> **Note:** All four images (`prom/prometheus`, `grafana/grafana`, `python:3.12-slim`, `python:3.12-slim` for the webhook) publish native `linux/arm64` manifests, so there is no QEMU emulation and no `--platform` flag needed. If you later add `jaegertracing/all-in-one` or `otel/opentelemetry-collector-contrib` (see Variations), those are arm64-native too.

Create a working directory:

```bash
mkdir -p ~/obs-lab && cd ~/obs-lab
mkdir -p app prometheus grafana/provisioning/datasources grafana/provisioning/dashboards grafana/dashboards webhook
```

## Step-by-Step Lab

### Step 1 — Instrument the app (counter + histogram)

`app/app.py` — a Flask service with two endpoints and Prometheus instrumentation:

```python
import random, time
from flask import Flask, Response
from prometheus_client import Counter, Histogram, generate_latest, CONTENT_TYPE_LATEST

app = Flask(__name__)

# RED signals. Labels are BOUNDED: route template + status, never user IDs.
REQUESTS = Counter(
    "http_requests_total", "Total HTTP requests",
    ["route", "status"],
)
LATENCY = Histogram(
    "http_request_duration_seconds", "Request latency in seconds",
    ["route"],
    buckets=(0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5),
)

def observe(route, status, started):
    REQUESTS.labels(route=route, status=str(status)).inc()
    LATENCY.labels(route=route).observe(time.perf_counter() - started)

@app.route("/work")
def work():
    started = time.perf_counter()
    time.sleep(random.uniform(0.01, 0.05))       # fast + healthy
    observe("/work", 200, started)
    return "ok\n"

@app.route("/flaky")
def flaky():
    started = time.perf_counter()
    if random.random() < 0.30:                    # 30% slow
        time.sleep(random.uniform(0.5, 2.0))
    if random.random() < 0.15:                    # 15% error
        observe("/flaky", 500, started)
        return Response("boom\n", status=500)
    time.sleep(random.uniform(0.02, 0.08))
    observe("/flaky", 200, started)
    return "ok\n"

@app.route("/metrics")
def metrics():
    return Response(generate_latest(), mimetype=CONTENT_TYPE_LATEST)

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=8000)
```

`app/requirements.txt`:

```
flask==3.0.3
prometheus_client==0.21.0
```

`app/Dockerfile`:

```dockerfile
FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app.py .
EXPOSE 8000
CMD ["python", "app.py"]
```

### Step 2 — Prometheus scrape config

`prometheus/prometheus.yml`:

```yaml
global:
  scrape_interval: 5s          # small so the lab reacts quickly
  evaluation_interval: 5s

scrape_configs:
  - job_name: "demo-app"
    static_configs:
      - targets: ["app:8000"]  # container DNS name on the compose network
```

### Step 3 — Provision Grafana (data source + dashboard as code)

`grafana/provisioning/datasources/prometheus.yml`:

```yaml
apiVersion: 1
datasources:
  - name: Prometheus
    type: prometheus
    access: proxy
    url: http://prometheus:9090
    isDefault: true
```

`grafana/provisioning/dashboards/dashboards.yml`:

```yaml
apiVersion: 1
providers:
  - name: "lab-dashboards"
    type: file
    options:
      path: /var/lib/grafana/dashboards
```

`grafana/dashboards/red.json` — a minimal RED dashboard (three panels: rate, error ratio, p99):

```json
{
  "title": "Demo App — RED",
  "uid": "demo-red",
  "timezone": "browser",
  "schemaVersion": 39,
  "refresh": "5s",
  "panels": [
    {
      "type": "timeseries", "title": "Request rate (req/s)",
      "gridPos": {"h": 8, "w": 8, "x": 0, "y": 0},
      "targets": [{"expr": "sum by (route) (rate(http_requests_total[1m]))", "legendFormat": "{{route}}"}]
    },
    {
      "type": "timeseries", "title": "Error ratio",
      "gridPos": {"h": 8, "w": 8, "x": 8, "y": 0},
      "targets": [{"expr": "sum(rate(http_requests_total{status=\"500\"}[1m])) / sum(rate(http_requests_total[1m]))", "legendFormat": "5xx ratio"}]
    },
    {
      "type": "timeseries", "title": "p99 latency (s)",
      "gridPos": {"h": 8, "w": 8, "x": 16, "y": 0},
      "targets": [{"expr": "histogram_quantile(0.99, sum by (le, route) (rate(http_request_duration_seconds_bucket[1m])))", "legendFormat": "{{route}}"}]
    }
  ]
}
```

### Step 4 — A webhook receiver to catch the alert

`webhook/receiver.py` (logs any POST so you can watch the alert land):

```python
from http.server import BaseHTTPRequestHandler, HTTPServer

class H(BaseHTTPRequestHandler):
    def do_POST(self):
        n = int(self.headers.get("Content-Length", 0))
        print("ALERT >>>", self.rfile.read(n).decode(), flush=True)
        self.send_response(200); self.end_headers()

HTTPServer(("0.0.0.0", 8080), H).serve_forever()
```

### Step 5 — Compose the stack

`docker-compose.yml`:

```yaml
services:
  app:
    build: ./app
    ports: ["8000:8000"]

  prometheus:
    image: prom/prometheus:v2.53.0
    volumes: ["./prometheus/prometheus.yml:/etc/prometheus/prometheus.yml:ro"]
    ports: ["9090:9090"]

  grafana:
    image: grafana/grafana:11.1.0
    environment:
      - GF_SECURITY_ADMIN_PASSWORD=admin
      - GF_USERS_DEFAULT_THEME=dark
    volumes:
      - ./grafana/provisioning:/etc/grafana/provisioning:ro
      - ./grafana/dashboards:/var/lib/grafana/dashboards:ro
    ports: ["3000:3000"]
    depends_on: [prometheus]

  webhook:
    image: python:3.12-slim
    command: python /r/receiver.py
    volumes: ["./webhook:/r:ro"]
    ports: ["8080:8080"]
```

Bring it up:

```bash
cd ~/obs-lab
docker compose up -d --build
docker compose ps        # all four should show "running"/"Up"
```

### Step 6 — Verify the raw plumbing

```bash
# App exposes metrics?
curl -s localhost:8000/work && curl -s localhost:8000/metrics | grep http_requests_total
```

Expected `/metrics` excerpt:

```
# HELP http_requests_total Total HTTP requests
# TYPE http_requests_total counter
http_requests_total{route="/work",status="200"} 1.0
```

Confirm Prometheus is scraping: open **http://localhost:9090/targets** — the `demo-app` target should be **UP** (green). Then run a query at **http://localhost:9090/graph**:

```promql
rate(http_requests_total[1m])
```

Expected: at least one series with a small positive per-second value once you've sent a few requests.

### Step 7 — Build the panel view in Grafana

Open **http://localhost:3000** (login `admin` / `admin`, skip the password change). The provisioned **Demo App — RED** dashboard is already under *Dashboards*. It has three panels; they'll be near-flat until you generate load. Try editing the p99 panel to confirm the query:

```promql
histogram_quantile(0.99, sum by (le, route) (rate(http_request_duration_seconds_bucket[1m])))
```

### Step 8 — Create the alert rule (error ratio > 2% for 1m)

In Grafana: **Alerting → Alert rules → New alert rule**. Set the query (data source Prometheus, `Code` mode):

```promql
sum(rate(http_requests_total{status="500"}[1m])) / sum(rate(http_requests_total[1m]))
```

Condition: **IS ABOVE `0.02`**, evaluate every `10s`, **for `1m`**. Add a contact point of type **Webhook** pointing at `http://webhook:8080` and route the rule to it. Save. (In a real setup this is provisioned as code; the UI is faster to learn on.)

> **Interview tip:** Notice the `for: 1m`. Without it, the alert flaps in and out every evaluation cycle as the ratio jitters across 2%. The `for` duration is the single most common thing juniors omit — call it out unprompted.

### Step 9 — Generate load and watch it move

From the host, drive traffic with `oha` (a Rust HTTP load generator with a live TUI):

```bash
# Healthy traffic — dashboards stay green
oha -z 60s -q 50 http://localhost:8000/work

# In a second terminal: the flaky endpoint — errors + slow tail appear
oha -z 120s -q 30 http://localhost:8000/flaky
```

What you should observe within ~30–60s:

| Where | Expected result |
|-------|-----------------|
| Grafana "Request rate" | `/flaky` climbs to ~30 req/s, `/work` to ~50 req/s |
| Grafana "Error ratio" | rises to roughly **0.15** (the 15% error injection) |
| Grafana "p99 latency" | `/flaky` p99 jumps toward **1–2s** while `/work` stays ~50ms |
| Alert rule state | **Normal → Pending** (during the `for` window) → **Firing** |
| Webhook logs | `docker compose logs -f webhook` prints `ALERT >>> {...}` with the rule name |

Confirm the alert fired:

```bash
docker compose logs webhook | grep ALERT
```

You've now closed the loop: an induced fault raised the error ratio, the panel showed it, the rule crossed threshold, waited out `for`, and paged the webhook. The p99 panel proves latency and error rate are independent signals — `/flaky` is both slow *and* erroring, but they'd move separately if only one fault were injected.

### Step 10 — Teardown

```bash
cd ~/obs-lab
docker compose down -v          # stop containers + remove volumes
colima stop                     # free the VM (optional)
# full cleanup:
# docker compose down --rmi local -v && colima delete
```

## Variations & Alternatives

- **Add traces (Jaeger + OTel Collector).** Add `jaegertracing/all-in-one:1.60` (UI on `:16686`) and `otel/opentelemetry-collector-contrib`, instrument the app with `opentelemetry-instrumentation-flask`, and export OTLP to the collector, which forwards to Jaeger. Then correlate a p99 spike to a slow trace. See [Distributed Tracing](/courses/tech-deep-dives/observability/distributed-tracing/) for the concepts. Note Jaeger all-in-one stores traces **in memory** — they vanish on restart, which is fine for a lab and wrong for prod.
- **Exemplars.** Expose exemplars on the histogram and enable them in the Grafana data source, then click a dot on the p99 panel to jump straight into the corresponding trace — the metrics↔traces link made real.
- **Add logs (Loki + Promtail/Alloy).** Ship the app's stdout to Loki and put a logs panel next to the RED row for the single-pane-of-glass. Write the `trace_id` into each log line to correlate logs↔traces.
- **Tail sampling.** Once trace volume is real, configure the collector's `tail_sampling` processor to keep only errored/slow traces instead of a flat head-sample.
- **Long-term storage.** Add `remote_write` from Prometheus to a Thanos receiver or VictoriaMetrics to practice the scale-out story from [design a metrics monitoring system](/courses/system-design/infrastructure-problems/design-a-metrics-monitoring-system/) and [time-series storage](/courses/system-design-patterns/storage-engines/time-series-storage/).

## Where It Shows Up in Interviews

- **"How would you monitor it?"** answered with a stack you have actually run: instrument a counter + histogram, scrape, RED-dashboard it, and page on error-ratio — including the alert that fired and why `for` matters.
- **"Walk me through a metric from app to alert."** You can now narrate the real path: `Counter.inc()` → `/metrics` text → Prometheus scrape → TSDB → PromQL `rate()` → Grafana panel → alert rule → webhook. Tie it to your SLOs via [SLIs, SLOs & error budgets](/courses/system-design-patterns/resilience-and-reliability/slis-slos-and-error-budgets/).
- **Debugging rounds.** "The target shows DOWN" / "my `rate()` is empty" — you've hit and fixed both live.

## Trade-offs & Failure Modes

> **Pitfall:** **The cardinality temptation shows up even in a toy app.** It's tempting to label requests by user ID or full path to "get more detail." Don't — each unique value is a new series, and this is exactly how real Prometheus servers OOM. Keep labels to the bounded route template and status. If you want per-request detail, that's a job for traces, not metric labels.

- **`rate()` window vs scrape interval.** We use `rate(...[1m])` on a 5s scrape (12 samples per window) — comfortable. Drop the window to `[10s]` and it goes empty because it needs at least 2× the scrape interval. Try it to see the classic "blank graph" bug.
- **Histogram bucket choice distorts p99.** Our top bucket is `2.5s`; if `/flaky` sometimes sleeps 2.0s, p99 is estimated by interpolation inside the `1.0–2.5s` bucket and is only as precise as those boundaries. Coarse buckets → coarse tail. Add finer buckets around your real latency to sharpen it.
- **Jaeger all-in-one is ephemeral.** In-memory storage means every restart wipes traces — the right call for a lab, the wrong call for production, which needs Cassandra/Elasticsearch or object-storage-backed Tempo.
- **Prometheus local storage isn't durable at scale.** `docker compose down -v` wipes it; there's no replication. Fine here; production adds remote-write to long-term storage.
- **`for` and evaluation lag.** The alert won't fire the instant the ratio crosses 2% — it waits out the `for` window plus one evaluation interval. That delay is intentional (debounce), but surprises people watching the clock.

## Interview Follow-up Questions

**Q: Your p99 panel spiked but the error ratio stayed flat — what do you look at first?**
Latency-without-errors points at a slow dependency, not failures — think a slow DB query, lock contention, GC pause, or saturated connection pool. First pivot into a **trace** of a slow request (via an exemplar on the p99 panel) to see which span is wide, then check the USE metrics (saturation/utilization) of that dependency. In this lab it's the injected `time.sleep` in `/flaky`; in production it's the equivalent slow leg.

**Q: Which parts of this lab stack change at production scale, and what replaces them?**
Local Prometheus storage → remote-write to Thanos/Mimir/VictoriaMetrics on object storage for retention and a global view. Single Prometheus → an HA pair scraping the same targets, deduped downstream. Jaeger in-memory → Tempo/Cassandra with tail sampling. Webhook receiver → Alertmanager/PagerDuty with grouping, inhibition, and on-call routing. Click-ops dashboard/alert → provisioned as code in Git.

**Q: Why a histogram for latency instead of a summary or a gauge?**
A gauge only holds the last value — useless for a distribution. A summary computes quantiles inside each process and **can't be aggregated** across instances. A histogram ships bucket counts, so Prometheus aggregates buckets across all instances (`sum by (le)`) and *then* computes a correct fleet-wide p99 with `histogram_quantile`. That aggregation is essential the moment you have more than one replica.

**Q: How would you turn this error-ratio alert into a proper SLO burn-rate alert?**
Define an SLO (e.g. 99.5% success = 0.5% error budget), then alert on **burn rate** — how fast you're consuming the budget — using two windows: a fast burn (e.g. 14.4× over 1h and 5m) pages, a slow burn (3× over 6h and 30m) tickets. Requiring both a long and short window to trip suppresses single spikes while still catching sustained burns fast.

**Q: The Prometheus target shows DOWN — how do you debug it?**
Check `up{job="demo-app"}` and the `/targets` page for the scrape error. Common causes: wrong container DNS name/port in `prometheus.yml` (must be `app:8000` on the compose network, not `localhost`), the app not actually listening on `0.0.0.0`, a `/metrics` path typo, or a scrape timeout because the endpoint is too slow. `curl app:8000/metrics` from inside the Prometheus container isolates network vs app.

**Q: Why scrape every 5s here but 15–60s in production?**
Faster scrapes make the lab react quickly so you see graphs move in seconds. In production, 5s on millions of series is a huge sample volume and storage cost; 15–60s is the norm, trading spike resolution for cost. The `rate()` window must scale with it — a 60s scrape needs at least a `[2m]`+ window.

**Q: How do you make this dashboard and alert reproducible across environments?**
Everything is already config: the dashboard JSON, data source YAML, and (ideally) the alert rule are provisioned files. Commit them to Git and provision Grafana from that repo in CI, so dev/staging/prod get identical, reviewable, version-controlled monitoring instead of hand-clicked panels that drift.

## Resources

- [Prometheus — First steps / Getting started](https://prometheus.io/docs/prometheus/latest/getting_started/) — the official quickstart; mirrors this lab's scrape-and-query flow.
- [prometheus_client (Python) docs](https://prometheus.github.io/client_python/) — the counter/histogram API used in the app, with instrumentation best practices.
- [Grafana — Provisioning dashboards and data sources](https://grafana.com/docs/grafana/latest/administration/provisioning/) — how the `grafana/provisioning` files in Step 3 work.
- [Grafana — Create a Grafana-managed alert rule](https://grafana.com/docs/grafana/latest/alerting/alerting-rules/create-grafana-managed-rule/) — the exact flow behind Step 8's alert.
- [oha](https://github.com/hatoo/oha) — the arm64-native HTTP load generator with a live TUI used in Step 9.
- [Colima](https://github.com/abiosoft/colima) — the lightweight container runtime for Apple Silicon used in setup.
- [OpenTelemetry Demo](https://github.com/open-telemetry/opentelemetry-demo) — a full multi-service, metrics+logs+traces reference stack to graduate to after this lab.
- [Tom Wilkie — The RED Method](https://grafana.com/blog/2018/08/02/the-red-method-how-to-instrument-your-services/) — the dashboard structure this lab builds, from the method's author.
