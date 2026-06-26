---
title: "Design a Web Crawler"
description: "BFS at internet scale: the Mercator frontier (priority + per-host politeness), Bloom-filter dedup, SimHash, DNS at scale, and trap defense."
order: 6
status: complete
chapterType: problem
difficulty: advanced
tags: [crawler, url-frontier, bloom-filter, politeness, simhash]
companies: [Google, Microsoft, Amazon, Adobe]
---

## Problem Statement

Design a crawler that discovers and downloads billions of web pages for a search index, continuously, without taking down the sites it visits. The naive mental model — "BFS over the web graph with an HTTP client" — dies in the first hour of production: the queue is billions of URLs and doesn't fit in memory, half the frontier points at ten giant domains you must not hammer, 30%+ of the web is duplicate or near-duplicate content, DNS becomes your first bottleneck before bandwidth does, and adversarial sites serve infinite auto-generated link mazes. The real design problem is **scheduling** (what to fetch next, under politeness and priority constraints) and **dedup** (what not to fetch at all). Fetching bytes is the easy part.

This is an advanced problem because it's a pipeline of five sub-systems, each with its own scaling story — and because the hardest constraint, politeness, is *adversarial to throughput*: the design must be fast in aggregate while being deliberately slow per host.

## Functional Requirements

- **Seed → crawl loop**: start from seed URLs; fetch pages; store raw content; extract links; enqueue new URLs; repeat forever.
- **Politeness**: honor `robots.txt` (including `Crawl-delay`), never open more than 1 concurrent connection per host, and space requests per host (adaptive, default ≥ 1 s or a multiple of observed response time).
- **Dedup**: never re-fetch a URL already seen in the current crawl cycle; detect near-duplicate *content* reached via different URLs.
- **Freshness**: recrawl pages on a schedule driven by observed change frequency and page importance.
- **Extensibility**: pluggable processors (indexing, mirroring, ML dataset collection); admin controls for seed injection, domain blocklists, and per-domain rate overrides.
- Out of scope (state it): ranking/serving the index — see [distributed search](/courses/system-design/search-and-discovery/design-distributed-search/); full JS rendering for every page (a costed option, see Deep Dives).

## Non-Functional Requirements

- **Scale**: 1 billion pages/month sustained, headroom to 10×.
- **Politeness is a hard constraint, not an SLO** — an impolite crawler gets IP-banned and makes headlines; correctness of politeness beats throughput every time.
- **Robustness**: malformed HTML, 100 MB "pages", hung connections, redirect loops, and deliberate traps must never wedge the pipeline; assume everything on the input side is adversarial.
- **No lost URLs**: frontier state survives crashes (it *is* the crawl); dedup state may be probabilistically lossy (a Bloom false positive skips one page — acceptable).

## Capacity Estimation

**Fetch rate.** 1 B pages/month → 10⁹ / (30 × 86,400 s) ≈ 10⁹ / 2.59 × 10⁶ ≈ **386 pages/s** average; provision 2× for stalls and retries → **~800 fetches/s** design target.

**Bandwidth.** Average page (HTML only) ≈ 500 KB: 800/s × 500 KB = 400 MB/s ≈ **3.2 Gbps** ingress. That's a serious but ordinary number for a small fleet — say 50 fetcher nodes at ~65 Mbps each. The per-node limit isn't bandwidth, it's **concurrent connections**: at ~1.5 s average fetch time, 800 fetches/s requires 800 × 1.5 = **1,200 in-flight connections** fleet-wide — trivial with async I/O (a few hundred per node), impossible with thread-per-connection at scale.

**Storage.**

- Raw HTML: 1 B × 500 KB = **500 TB/month**; with ~4:1 compression (HTML compresses well) → **125 TB/month** to object storage. Keep raw for reprocessing.
- Extracted text: ~10% of raw → **~12 TB/month** to the indexing pipeline.
- 5-year raw archive at constant rate: 125 TB × 60 ≈ **7.5 PB** — this is why crawlers are object-storage customers, not database customers, for content.

**Frontier size.** URLs discovered ≫ URLs fetched: ~50 links/page × 1 B pages = 50 B discovered/month; after dedup maybe 5 B distinct new URLs vs 1 B fetched → frontier *grows* ~4 B URLs/month. At ~100 bytes/URL (URL + priority + metadata): 4 B × 100 B = **400 GB/month of frontier growth** — the frontier is a disk-backed structure with memory heads, never a pure in-RAM queue.

**Dedup structures.** Seen-URL test for 10 B URLs in a Bloom filter at 0.1% false-positive rate needs ~14.4 bits/URL: 10¹⁰ × 14.4 / 8 ≈ **18 GB** — fits in RAM on one box (or sharded on a few). The authoritative seen-set (hashes in RocksDB): 10 B × 16 bytes ≈ **160 GB** on SSD. SimHash fingerprints: 8 bytes × 10 B = **80 GB**.

**DNS.** 800 fetches/s ≈ 800 lookups/s uncached. Public resolvers throttle far below that; with per-host batching (back-queues mean you fetch many URLs per host consecutively) and a local caching resolver at ~90% hit rate → **~80 authoritative lookups/s** — fine, but only *because* the frontier design batches by host. DNS capacity is downstream of frontier design; interviewers love this connection.

## API Design

Internal service contracts (the crawler is a pipeline, so the APIs are between stages):

```protobuf
service Frontier {
  rpc Enqueue(EnqueueRequest) returns (EnqueueResponse);
  // { url, priority_hint, discovered_from, depth }
  rpc Dequeue(DequeueRequest) returns (DequeueResponse);
  // fetcher asks for next URL it is ALLOWED to fetch now;
  // response includes host politeness token + not-before timestamp
  rpc Ack(AckRequest) returns (AckResponse);       // fetch done: success/fail/retry-after
}

service DedupService {
  rpc SeenUrl(UrlHash) returns (SeenReply);         // Bloom check + RocksDB confirm on maybe
  rpc CheckContent(SimHashFingerprint) returns (NearDupReply);  // Hamming ≤ 3 search
}
```

Admin surface: `POST /admin/seeds`, `PUT /admin/domains/{domain}/rate` (override politeness delay), `POST /admin/blocklist`, `GET /admin/crawl-stats?domain=`. Design notes: `Dequeue` is pull-based (fetchers pull when they have capacity — natural backpressure); `Ack` carries the observed response time so the frontier can *adapt* the host's delay (a slow server gets crawled slower — politeness proportional to load you impose).

## Data Model

**The URL frontier — the Mercator two-tier design** (this is the heart of the chapter):

- **Front queues (priority)**: F queues (say 64), one per priority level. A **prioritizer** assigns each incoming URL a priority from importance (PageRank-ish score, domain authority, seed distance) and freshness need (change frequency for recrawls). Refreshing a news homepage lands in a high queue; a deep forum page from 2009 lands low.
- **Back queues (politeness)**: B queues (≈ 3× the number of fetcher threads, per Mercator's guidance), each holding URLs of **exactly one host** at a time. A `host → back-queue` table enforces the mapping. A **min-heap keyed on next-allowed-fetch-time** orders the back queues: a fetcher pops the heap root — the queue whose politeness delay has expired — fetches one URL, and re-inserts the queue with `next_time = now + delay(host)`.
- **Flow between tiers**: when a back queue empties, it pulls from the front queues with **biased sampling toward higher priorities** (not strict priority — strict starves low queues forever), and adopts the host of the next URL.

The elegance to call out: the heap makes politeness *the scheduler* rather than a filter — fetchers can't violate per-host delays even by accident, and priority still shapes what enters the pipeline.

Other stores:

| Store | Structure | Medium |
|---|---|---|
| Seen-URL test | Bloom filter (18 GB) + RocksDB authoritative set (160 GB) | RAM + SSD |
| Content fingerprints | SimHash 64-bit, indexed for Hamming-distance ≤ 3 lookup (4 rotated tables) | SSD |
| robots.txt cache | per-host rules, TTL 24 h | Redis |
| Host metadata | last-crawl time, adaptive delay, error counts, IP(s) | KV store |
| URL metadata | fetch history, change history (for recrawl scheduling), content hash | wide-column (Cassandra/Bigtable) |
| Raw content | compressed WARC-style blobs | Object storage (S3) |

> **Pitfall:** URL *normalization* is dedup's unglamorous prerequisite: lowercase host, strip default ports and fragments, sort/strip tracking query params, resolve `../`, percent-decode consistently. Skip it and `example.com/a?utm_source=x` and `example.com/a` count as different pages — dedup structures fill with garbage and you crawl everything twice.

## High-Level Design

```mermaid
flowchart LR
  SEED[Seeds / Admin] --> FR
  subgraph FR [URL Frontier]
    P[Prioritizer] --> FQ[Front queues<br/>by priority]
    FQ -->|biased sample| BQ[Back queues<br/>one host each]
    BQ --> H{{Min-heap:<br/>next-allowed time}}
  end
  H --> F[Fetcher fleet<br/>async I/O]
  F --> DNS[(Local DNS<br/>cache/resolver)]
  F --> ROB[(robots.txt cache)]
  F --> WEB((Internet))
  F --> CS[(Content store<br/>S3, compressed)]
  F --> PARSE[Parser / extractor]
  PARSE --> CD[Content dedup<br/>SimHash]
  CD --> IDX[Index pipeline]
  PARSE --> LE[Link extractor<br/>+ normalizer]
  LE --> UD[URL dedup<br/>Bloom + RocksDB]
  UD --> P
  SCHED[Recrawl scheduler] --> P
```

**Distributed coordination — partition by host.** Shard the entire pipeline by `hash(host)`: each crawler node owns a host partition and runs its own complete frontier, politeness heap, and seen-URL shard for those hosts. Politeness state never needs cross-node coordination (one node = sole authority for a host), DNS caching gets locality, and per-host connection limits are enforceable locally. Extracted links that hash to another partition are shipped to the owning node — the **only** cross-node traffic (batch it). Rebalancing on node loss uses consistent hashing over host-space; the departed node's frontier partition is recovered from its replicated log/checkpoint.

```mermaid
sequenceDiagram
  participant BQ as Frontier (heap)
  participant F as Fetcher
  participant R as robots cache
  participant D as DNS cache
  participant W as example.com
  F->>BQ: Dequeue()
  BQ-->>F: url=example.com/page7 (delay elapsed)
  F->>R: rules for example.com?
  R-->>F: cached: allowed, crawl-delay 2s
  F->>D: resolve example.com
  D-->>F: cached IP
  F->>W: GET /page7 (If-Modified-Since)
  W-->>F: 200, 480 KB in 900 ms
  F->>BQ: Ack(success, rtt=900ms)
  Note over BQ: reinsert host queue,<br/>next_time = now + max(2s, 10×rtt)
```

> **Interview tip:** When asked "how do you make it distributed?", the winning sentence is: "Partition by host hash so politeness state is node-local — the frontier is the thing you shard, and links crossing partitions are the only coordination." Sharding by URL hash instead scatters one host across all nodes and turns politeness into a distributed-lock problem.

## Deep Dives & Bottlenecks

**1. Politeness under skew — the wikipedia.org problem.** Host-partitioned queues have a brutal corollary: a domain with 500 M known URLs still yields ~1 fetch/s under politeness. Crawling it fully takes 15 years no matter how big your fleet is — per-host politeness caps per-host throughput *by design*. Answers: (a) accept it and let priority pick the best pages from giant hosts — coverage of a domain is not a goal, coverage of *important pages* is; (b) sitemaps — large sites publish them precisely so crawlers can skip discovery crawling; (c) negotiated rate raises for partners (Search Console-style verified rate settings); (d) recognize multi-host platforms (`*.blogspot.com`) where per-*subdomain* queues are legitimate but per-IP caps must still apply so you don't melt shared infrastructure. Conversely, millions of tiny hosts are *free throughput* — the heap naturally interleaves them, which is why breadth across hosts, not depth into one, is how crawlers actually achieve their aggregate rate.

**2. Crawl storms and the failure side of politeness.** The pipeline can attack a site by accident: a bug drops the heap delay, or a redistributed partition replays un-acked fetches, or a site's URL space explodes (calendar pages) and every fetch is "new." Defense in depth: per-host token buckets *inside the fetcher* as a second, independent enforcement of the frontier's promise (never trust one mechanism for a politeness guarantee); global per-IP caps aggregating hosts that resolve to the same address (CDNs, shared hosts); circuit breakers on 429/503 responses — back off exponentially and honor `Retry-After`; and a kill switch per domain in the admin API for when a webmaster emails you. Treat 429s as a hard signal, not noise: rising 429 rate is the "we are the incident" alarm.

**3. Traps and infinite spaces.** Adversarial or accidental infinite URL generators: calendars that paginate to year 9999, session IDs in paths, faceted search with combinatorial filters, and deliberate spider traps. Detection stack: max URL length and max path depth; per-host URL-count budgets with alerting when a host's discovered-URL count grows superlinearly vs its fetched-content novelty (fetching 100 K URLs from one host that are 95% near-duplicates = trap signature — SimHash feeds this); pattern heuristics (repeating path segments, ever-growing query strings); and depth-from-seed limits. Budgets beat blocklists: you can't enumerate traps in advance, but you can cap how much any single host is allowed to cost you.

**4. Content-level dedup with SimHash.** ~30% of the web is duplicate/near-duplicate (mirrors, print views, boilerplate variants). Exact hashing catches byte-identical copies only. **SimHash** produces a 64-bit fingerprint where *similar documents differ in few bits*: hash each feature (shingled tokens) to 64 bits, sum +1/−1 per bit position weighted by feature frequency, take the sign vector. Near-dup ⇔ Hamming distance ≤ 3. The lookup trick (Manku et al., used at Google): split 64 bits into 4 blocks of 16; any fingerprint within distance 3 matches at least one block exactly (pigeonhole), so maintain 4 tables keyed by block value and verify candidates — millisecond lookups over billions of fingerprints. On near-dup detection: keep the copy with higher authority, index the canonical, still extract links from the duplicate.

**5. Freshness and recrawl scheduling.** The crawl never ends; the question is budget allocation between *discovery* (new URLs) and *refresh* (known URLs). Model each page's change rate as a Poisson process: estimate λ from observed change history (did the content hash change between visits?), and set recrawl interval ∝ 1/λ weighted by importance — a news front page every few minutes, a stable doc page monthly. Two production notes: use conditional GETs (`If-Modified-Since`/ETag) so unchanged refreshes cost a 304 and ~0 bandwidth; and cap both ends (never more than X/day even for hyper-changing pages — some pages change on *every* fetch (timestamps, ads), which is where SimHash again earns its keep by distinguishing cosmetic from substantive change).

> **Deep dive — JS rendering:** A large share of the modern web renders content client-side; a raw-HTML crawler sees empty `<div id="root">`. Headless-Chrome rendering costs ~100–1000× a plain fetch (hundreds of ms of CPU, ~100 MB RAM per browser context, plus fetching subresources). Nobody renders everything: classify pages (does raw HTML contain the content? does the page signal a JS framework?), render only the subset that needs it in a **separate rendering fleet** consuming from its own queue (Google's "second wave of indexing" — render lag of days is acceptable), sandbox aggressively (rendering executes adversarial code — this is RCE-adjacent), and budget renders like any scarce resource, spending them on important hosts first.

**Geo-distributed crawling** is a smaller deep dive worth one breath: crawling from multiple regions cuts RTT to distant origins (fetch time ∝ RTT for small pages), avoids single-region egress-IP reputation problems, and sees geo-targeted content variants. Partition host-space by origin geography (via DNS/IP geolocation), keep each host owned by exactly one region (politeness again), and replicate only the URL-dedup layer globally.

## Trade-offs

| Decision | Option A | Option B | Call |
|---|---|---|---|
| Seen-URL test | Bloom filter: 18 GB RAM, ~0.1% FPs = silently skipped pages | Exact KV: 160 GB SSD, no misses, slower | **Both**: Bloom as front filter, RocksDB confirms "maybe" answers — FPs cost one SSD read, not a lost page |
| Frontier scope | Centralized frontier service: global priority view, coordination bottleneck | Host-partitioned per node: politeness local, priority only locally optimal | Partitioned — politeness locality wins; global priority approximated by the partitioner |
| Crawl ordering | Pure BFS: simple, matches "important pages are shallow" | Priority-driven (importance × freshness) | Priority; BFS is the degenerate case with one front queue |
| Content storage | Store raw HTML: 4× cost, enables reprocessing forever | Extracted text only: cheap, parser bugs are unrecoverable | Raw, compressed, cold-tiered — reprocessing history is how search teams ship parser improvements |
| Politeness delay | Fixed (1 s/host): predictable, wrong for both fast and slow hosts | Adaptive (k × observed RTT, floor 1 s): load-proportional | Adaptive with floors/ceilings, plus `Crawl-delay` and 429 overrides |
| JS rendering | Render all: complete view, ~100–1000× cost | Render classified subset async | Subset on a separate fleet; lag is acceptable |
| robots.txt failure | Treat fetch-error as "allow" | Treat as "disallow" (4xx = allow, 5xx/timeout = retry-later per RFC 9309) | Follow RFC 9309: 4xx → crawl allowed; 5xx → don't crawl yet |

## Interview Follow-up Questions

**"How do you crawl 1M pages from one domain without getting banned?"**
You mostly don't — you crawl it *slowly* and *selectively*: single connection, adaptive delay respecting `Crawl-delay`, so ~50–80 K pages/day, with priority selecting the most important slice first. Accelerators: consume the site's sitemap instead of discovery-crawling, use conditional GETs so refreshes are nearly free, and for genuinely partner-scale needs, negotiate an explicit rate with the site. If you're getting 429s, the correct response is exponential backoff — not IP rotation, which is the abusive-crawler answer and interviewers notice.

**"A page's content changed but its URL didn't — how does your system notice?"**
Only by revisiting: the recrawl scheduler estimates each URL's change rate from its observed history (content-hash deltas across past fetches) and schedules visits ∝ estimated change frequency × importance. Cheap confirmation via `If-Modified-Since`/ETag (304 = no change, ~free), and SimHash distance on refetch distinguishes substantive change from cosmetic churn so the estimator doesn't learn that ad rotation = "changes constantly."

**"Walk me through what happens when a fetcher node dies mid-crawl."**
Its host partition's frontier is recovered from the replicated write-ahead log/checkpoint the frontier maintains (frontier durability is a hard requirement). Consistent hashing reassigns its hosts to peers, which replay from the checkpoint. In-flight un-acked URLs are re-dequeued after a timeout — fetches are idempotent (refetching a page is wasteful, not incorrect), so at-least-once is fine. The subtle risk is politeness during recovery: the new owner doesn't know the dead node's "last fetch time" per host, so it should assume the delay clock starts *now* (conservative) rather than risk a double-tap.

**"Bloom filter false positives mean you silently never crawl some URLs. Acceptable?"**
As designed here it never happens: Bloom answers "definitely new" (proceed, no SSD read) or "maybe seen" (confirm against RocksDB). FPs only cost an extra SSD read on ~0.1% of checks. A Bloom-only design *would* silently drop ~1 in 1,000 new URLs — acceptable for coverage-tolerant crawls, but the two-tier design buys exactness for one cheap read, so take it. Also mention the real Bloom limitation: no deletes, so recrawl cycles need either counting Blooms or periodic filter rebuilds.

**"How do you handle robots.txt at this scale, and what if it's unavailable?"**
Cache per-host rules with ~24 h TTL (Google's practice) — at 800 fetches/s across maybe 100 K active hosts/hour, that's a trivial Redis working set; refetch on expiry via the same polite pipeline. Semantics per RFC 9309: 404 → everything allowed; 5xx/timeout → treat as temporarily disallowed and retry, don't crawl; and honor per-host, not per-domain (subdomains have their own robots.txt). Check rules at *fetch* time, not enqueue time — rules may have changed while a URL sat in the frontier for days.

**"Estimate the DNS load and how you'd keep it from becoming the bottleneck."**
Naively 800 lookups/s — enough to get rate-limited by upstream resolvers and to add 10–100 ms per fetch. Three-layer fix: per-node cache honoring TTLs; a shared caching resolver per cluster doing its own recursion (no third-party resolver dependency); and — the structural fix — host-partitioned back-queues mean consecutive fetches hit the same host, so cache hit rate is ~90%+ by construction. Also: pre-resolve asynchronously when a host enters a back queue, and pin the resolved IP for the queue's session so politeness applies to a stable target.

**"Your crawler is being served different content than users see (cloaking) — do you care, and what can you do?"**
For a search engine, yes — cloaking is an adversarial ranking attack. Detection: occasional verification fetches with browser-like fingerprints from IPs outside your published crawler range, and comparing SimHash distance between the two renders. It's a policy/spam-team problem as much as an infrastructure one; the crawler's job is to make verification fetches possible and cheap, and to keep your official fetches honestly identified (published user-agent + IP ranges) so the ecosystem can whitelist you.

## Resources

- [Mercator: A Scalable, Extensible Web Crawler (Heydon & Najork, 1999)](https://www.cindoc.csic.es/cybermetrics/pdf/68.pdf) — the canonical paper behind the front/back-queue frontier; §3's data structures are what interviewers mean by "the Mercator model."
- [Stanford CS276 / IIR Chapter 20: Web Crawling and Indexes](https://nlp.stanford.edu/IR-book/pdf/20crawl.pdf) — Manning et al.'s textbook distillation of Mercator with the clearest diagrams of the two-tier frontier and politeness heap; the fastest way to internalize the design.
- [Detecting Near-Duplicates for Web Crawling (Manku, Jain & Das Sarma, WWW 2007)](https://www2007.org/papers/paper215.pdf) — Google's SimHash paper, including the 4-block Hamming-distance lookup trick described above, validated on 8 B pages.
- [IRLbot: Scaling to 6 Billion Pages and Beyond (Lee et al., WWW 2008)](https://irl.cse.tamu.edu/people/hsin-tsang/papers/tweb2009.pdf) — a single-server crawler that hit 6 B pages; the best source on trap defense and their DRUM structure for disk-efficient seen-URL checking.
- [How Google Search crawls pages — Google Search Central documentation](https://developers.google.com/search/docs/crawling-indexing/googlebot) — production ground truth on Googlebot's politeness, robots.txt caching behavior, and the two-wave JS rendering pipeline.
- [RFC 9309: Robots Exclusion Protocol](https://www.rfc-editor.org/rfc/rfc9309.html) — robots.txt finally standardized (2022); §2.3.1 settles the 4xx-vs-5xx handling question interviewers ask.
- [Bloom filter math calculator](https://hur.st/bloomfilter/) — interactive m/k/n/FP-rate tradeoff explorer; use it to sanity-check the 14.4-bits-per-URL figure in the capacity section.
- [Common Crawl — architecture and dataset docs](https://commoncrawl.org/the-data/get-started/) — a real petabyte-scale public crawl (WARC format, monthly snapshots); concrete numbers to compare your capacity estimates against.
