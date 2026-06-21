---
title: "Gathering Requirements Like a Staff Engineer"
description: "Turning a vague prompt into a scoped requirement set: functional vs non-functional extraction, quantified NFRs, finding the one hard problem, and the red flags interviewers watch for."
order: 3
status: complete
chapterType: concept
difficulty: beginner
tags: [requirements, interview-process, scoping, nfrs]
companies: [Google, Amazon, Meta, Atlassian, Uber]
---

## What & Why

The first ten minutes of a system design interview are not a warm-up. They are the part of the interview where the level decision is most often made. A mid-level candidate asks "what features should I build?" and waits. A staff-level candidate proposes a scope, defends it with reasoning, quantifies the non-functional requirements, and names the one hard problem the design must solve — then checks alignment before drawing a single box.

The reason interviewers weight this phase so heavily is that it is the closest proxy to real staff work. In production, nobody hands you a spec. You are handed "we need something like Instagram for enterprise" and your job is to convert that into a bounded, prioritized, measurable set of commitments. Interviewers at Google, Amazon, and Meta explicitly grade *problem navigation* — did the candidate drive the ambiguity down, or did the interviewer have to do it for them?

There are two categories of requirements, and they play different roles:

| | Functional requirements | Non-functional requirements |
|---|---|---|
| Answer the question | "What does the system do?" | "How well must it do it?" |
| Examples | Post a photo, follow a user, view a feed | p99 latency < 200 ms, 99.99% available, eventually consistent feed |
| Determines | API surface, data model | Architecture: replication, caching, partitioning, queues |
| Typical count in a 45-min interview | 3–4 core flows | 4–6 quantified targets |
| Failure mode if skipped | You build the wrong thing | You build the right thing wrongly |

The critical insight most candidates miss: **functional requirements shape the API; non-functional requirements shape the architecture.** Two systems with identical features — "store and retrieve short messages" — become WhatsApp or become Twitter depending entirely on NFRs (delivery guarantees, fan-out ratios, ordering, retention). If your requirements phase produced no numbers, your design phase has no constraints, and an unconstrained design cannot demonstrate judgment.

> **Interview tip:** Say the meta-move out loud: "Before I design anything, I want to spend about five minutes scoping — I'll propose the core flows and the NFR targets, and you correct me where my assumptions are off." Announcing the plan signals you have one.

## How It Works

### Step 1 — Disambiguate the prompt: "Are we building X or Y?"

Most prompts hide a fork. Your first questions should surface it, because the fork changes everything downstream. A reliable script is to offer the interviewer a **binary choice with consequences attached**, rather than an open question:

- "Design a chat app" → "Are we building 1:1 messaging like WhatsApp, or channels with thousands of members like Slack? The fan-out and ordering problems are completely different."
- "Design a ride-sharing service" → "Is the hard part matching riders to drivers in real time, or is it the trip lifecycle and payments? I'd like to focus on matching."
- "Design a URL shortener" → "Is this read-heavy public redirection at billions of clicks, or an internal tool where analytics matter more than latency?"

This question form does double duty: it narrows scope *and* demonstrates you already know the design landscape on both sides of the fork.

### Step 2 — Extract functional requirements, then cut

List candidate features fast — a minute, no more — then explicitly prioritize down to 3–4 core flows and say "out of scope" with a justification for each cut:

- **In scope:** the flows that exercise the hard problem.
- **Out of scope, with a reason:** "I'll skip auth and user registration — it's well-understood and doesn't interact with the interesting parts. Happy to revisit if you disagree."

The justification is the staff signal. "Out of scope: search" is a dodge; "Out of scope: search, because it's a separate indexing system and I want the time for feed fan-out, which is where this design gets hard" is judgment.

### Step 3 — Quantify the NFRs

Every fuzzy adjective becomes a number or a named guarantee. Use this checklist; it covers ~95% of prompts:

| NFR dimension | Question to ask | Typical quantified answer |
|---|---|---|
| Scale | DAU? Requests/sec? Read:write ratio? | 100M DAU, 10:1 read:write, ~10k writes/s |
| Latency | What's the budget per operation? | p99 < 200 ms reads, < 500 ms writes |
| Availability | What does downtime cost? | 99.99% (≈ 52 min/year) for reads; writes can degrade |
| Consistency | Can a user see stale data? For how long? | Eventual for feeds (seconds); read-your-writes for own posts |
| Durability | Can we ever lose a write? | No data loss for posts; metrics can be lossy |
| Retention / compliance | How long do we keep data? Any regulatory constraints? | Media forever; messages per policy; GDPR delete within 30 days |

Two techniques make this phase impressive rather than mechanical:

1. **Derive, don't just ask.** "100M DAU, each opens the feed 5 times a day — that's 500M feed reads/day, roughly 6k/s average, so plan for ~20–30k/s peak with a 3–5× diurnal factor." You just did capacity estimation inline (details in [/courses/system-design/interview-foundations/capacity-estimation-cheat-sheet/](/courses/system-design/interview-foundations/capacity-estimation-cheat-sheet/)).
2. **Attach cost to every nine.** "I'm proposing 99.99%, not 99.999% — the fifth nine forces multi-region active-active writes, which is a large complexity jump for a photo app. If the business needs it, that changes my data-layer design." (See [/courses/system-design/staff-level-dimensions/multi-region-active-active/](/courses/system-design/staff-level-dimensions/multi-region-active-active/).)

### Step 4 — Name the ONE hard problem

Every well-formed prompt contains exactly one or two problems that are genuinely hard; everything else is commodity plumbing. Before leaving the requirements phase, say which one it is:

- URL shortener → generating unique short codes without coordination at high write rates.
- News feed → fan-out for celebrity accounts (write amplification vs read amplification).
- Ticketmaster → contention on a small set of hot rows during on-sale.
- Chat → message ordering and delivery guarantees on flaky mobile networks.

Naming the hard problem is a promise about where you will spend your deep-dive time — and it lets the interviewer redirect you early if they wanted a different focus. This is far cheaper than discovering the mismatch at minute 35.

```mermaid
flowchart TD
  A["Vague prompt<br/>('Design Instagram')"] --> B{"Disambiguate:<br/>are we building X or Y?"}
  B --> C["List candidate features<br/>(~1 min, breadth)"]
  C --> D["Cut to 3-4 core flows<br/>say 'out of scope' + why"]
  D --> E["Quantify NFRs<br/>DAU, QPS, p99, nines, consistency"]
  E --> F["Name the ONE hard problem"]
  F --> G{"Align with interviewer:<br/>'Does this scope match<br/>what you wanted?'"}
  G -- "yes" --> H["Proceed to API + high-level design"]
  G -- "redirect" --> D
```

### Worked example: "Design Instagram" in five minutes

Here is the full script, compressed to what you would actually say:

**Disambiguate.** "Instagram is many products — photo sharing, stories, reels, DMs, explore. I'll take the core: photo/video sharing with a follower feed. Stories and DMs out of scope — DMs alone are a chat-system interview ([/courses/system-design/messaging-and-realtime/design-whatsapp/](/courses/system-design/messaging-and-realtime/design-whatsapp/)). Sound right?"

**Functional requirements (in scope):**
1. Upload a photo with a caption.
2. Follow/unfollow users.
3. View a home feed of followed users' posts, reverse-chronological (ranking out of scope — that's an ML system, [/courses/system-design/search-and-discovery/design-a-recommendation-system/](/courses/system-design/search-and-discovery/design-a-recommendation-system/)).
4. Like a post (comments out of scope; same shape as likes but adds little).

**Non-functional requirements (quantified):**
- 500M DAU; each views ~50 posts and uploads ~0.1 posts per day → ~25B feed-item reads/day vs 50M uploads/day, a ~100:1 read:write system. Design for reads.
- Feed load p99 < 200 ms; upload can take seconds (async processing acceptable).
- Availability 99.99% for reads; a degraded feed (slightly stale) is acceptable, a blank feed is not.
- Consistency: eventual for followers' feeds (a few seconds of delay is invisible); read-your-writes for the author — you must see your own post immediately.
- Durability: never lose an uploaded photo; media storage is the durability-critical path.
- Media dominates storage: 50M uploads/day × ~2 MB ≈ 100 TB/day → object storage + CDN are foregone conclusions ([/courses/system-design/media-and-storage/design-a-cdn/](/courses/system-design/media-and-storage/design-a-cdn/)).

**The hard problem.** "Feed fan-out. With a 100:1 read ratio, fan-out-on-write (push to follower feed caches) is the default — but celebrity accounts with 100M followers make a single upload cost 100M writes. My deep dive will be the hybrid push/pull split. That's where I'd like to spend the back half."

**Align.** "Does that scope match what you had in mind, or should I shift weight?"

That is roughly four minutes of speech, and it has already earned points on scoping, estimation, trade-off framing, and prioritization — before any architecture exists. The full design continues in [/courses/system-design/social-and-feeds/design-instagram/](/courses/system-design/social-and-feeds/design-instagram/).

> **Pitfall:** Do not turn the checklist into an interrogation. Firing twenty questions at the interviewer and transcribing answers reads as junior. Propose defaults ("I'll assume 500M DAU unless you'd like a different number") and let them correct you — proposing-with-defaults is faster and shows ownership.

## Variations & Alternatives

**Pre-scoped prompts.** Some interviewers hand you numbers up front: "Design a rate limiter for 1M rps, assume the rules are given." Do not re-litigate the givens — that wastes time and signals you run a script instead of reading the room. Confirm them in thirty seconds, add only the missing NFRs (what happens on limiter failure: fail-open or fail-closed?), and move.

**Product-sense-heavy loops (Meta-style).** Meta's product architecture interview grades whether your requirements reflect real user behavior: which entities exist, which relationships matter, what people actually do with the product. Spend more time on the functional side and on data relationships, less on capacity math. Amazon and Google infra loops flip that weighting: the prompt is often an internal system (job scheduler, metrics pipeline) where the NFRs *are* the product.

**The moving-target interviewer.** Some interviewers deliberately add requirements mid-design ("now make it multi-region," "now add editing"). This tests whether your design has clean seams. The right response is to return briefly to requirements mode: state what the new requirement changes ("editing breaks my immutable-post assumption; the CDN caching strategy has to change") rather than bolting on a component silently.

**Reverse scoping.** When genuinely stuck on what to cut, invert the question: "What would you like me to spend the deep-dive on?" Used once, this is collaboration. Used repeatedly, it is abdication — the interviewer wanted to see *you* drive.

**Time-boxed variants.** In a 60-minute interview you can afford 8 minutes of requirements; in a 35-minute screen, cap it at 4. The compression tactic: skip feature brainstorming entirely and open with a proposed scope — "I'll build upload, follow, and feed, cut everything else, and assume 500M DAU read-heavy; stop me if that's wrong."

## Where It Shows Up in Interviews

Every design interview opens here, and the phase's output is graded twice: once directly (did you scope well?) and once indirectly (did the NFRs you stated actually shape the design you drew?). The second grading is where candidates leak points. If you declared "99.99% availability" and then drew a single-region, single-primary database with no failover story, the interviewer noticed — an NFR you state and then ignore is worse than one you never stated.

Classic trap prompts and what they are really testing:

| Prompt | The trap | The staff move |
|---|---|---|
| "Design Facebook" | Trying to design all of it | Narrow to one subsystem and defend the choice |
| "Design a parking lot" (as HLD) | Treating it as an OO/LLD problem | Ask whether they want class design or a distributed reservation system |
| "Design Twitter" | Building the write path first | Notice it's ~1000:1 read-heavy; the read path is the product |
| "Design a payment system" | Racing to architecture | Consistency and idempotency NFRs dominate; correctness > scale here |
| "Make it handle Black Friday" | Bolting on "add more servers" | Recognize it as a load-shape change: 100× peak, flash-sale contention ([/courses/system-design/infrastructure-problems/design-a-flash-sale-system/](/courses/system-design/infrastructure-problems/design-a-flash-sale-system/)) |

Red flags interviewers explicitly watch for in this phase:

- **Jumping straight to boxes.** Drawing a load balancer within ninety seconds of the prompt is the single most common down-level signal.
- **Question-dumping without synthesis.** Asking ten questions, writing ten answers, and then designing something unrelated to the answers.
- **Unquantified NFRs.** "It should be highly available and low latency" — every system should; you have said nothing.
- **No prioritization.** Listing nine features and attempting all nine, guaranteeing depth nowhere.
- **Ignoring interviewer steering.** When the interviewer says "assume media storage is solved," continuing to design the blob store anyway.
- **Fake alignment.** Asking "does that sound good?" but not pausing for the answer.

> **Deep dive:** The reason "quantify availability" matters so much: nines are logarithmic in cost. 99.9% (≈ 8.7 h/year down) is achievable with a single region and good deploys. 99.99% (≈ 52 min/year) requires automated failover and redundancy at every tier. 99.999% (≈ 5 min/year) generally requires multi-region active-active, which changes your consistency story, your data layer, and your team's operational maturity. A candidate who prices the nines is a candidate who has been on call for a real system.

## Trade-offs & Failure Modes

**Over-scoping (requirements theater).** Spending 15–20 minutes on requirements leaves no time for the deep dive, and the deep dive is where senior-vs-staff separation actually happens. The requirements phase is an investment with sharply diminishing returns after minute five — its purpose is to constrain the design, not to be the performance. If you notice yourself refining feature lists past minute six, cut and move.

**Under-scoping.** The inverse failure: accepting the prompt at face value, skipping NFRs, and getting blindsided at minute 30 by "wait — what happens if two users book the same seat?" Now you are retrofitting consistency into a design that assumed none, which usually means redrawing the data layer live. Skipped requirements do not disappear; they come back as ambushes.

**Anchoring on the wrong core flow.** Optimizing the write path of a 100:1 read-heavy system (or vice versa) means every subsequent decision is subtly wrong. The read:write ratio is the single highest-leverage number in the whole interview — get it within an order of magnitude before designing anything. This is why the derivation habit matters: numbers you derived, you believe; numbers you skipped, you forget.

**Treating stated NFRs as decoration.** Failure mode: the NFR list and the architecture never touch. Antidote: every time you make a design decision, cite the requirement that forced it ("feeds are eventually consistent, so I can serve them from read replicas and cache aggressively"). This closes the loop the interviewer is grading. The habit continues into the trade-offs phase — see [/courses/system-design/interview-foundations/communicating-trade-offs/](/courses/system-design/interview-foundations/communicating-trade-offs/).

**Negotiation rigidity.** Requirements are a proposal, not a contract you defend to the death. If the interviewer pushes back on a cut ("actually, I do want stories"), the staff response is a cheerful re-plan — "okay, stories change my retention model: TTL'd media, which object storage handles with lifecycle rules" — not visible annoyance that the script changed.

**The silent assumption.** Any assumption you make but do not voice is a liability: if it is wrong, you find out late; if it is right, you get no credit. The rule is simple — assumptions are only worth points when spoken.

## Interview Follow-up Questions

**"Which requirement would you drop first under time pressure, and what breaks?"**
Drop the feature furthest from the hard problem — for Instagram, likes: the feed still demonstrates fan-out, and likes are an isolated counter service that can be added later. What breaks is engagement signals, which only matter once ranking is in scope.

**"How would your design change if writes were 100× higher?"**
The read:write ratio flips from 100:1 toward 1:1, which kills fan-out-on-write — write amplification becomes unaffordable. I would move to fan-out-on-read with heavy caching of merged feeds, and the write path would need partitioned, append-optimized storage (LSM-based stores like Cassandra) instead of read-optimized replicas.

**"What availability number did you assume, and what does one more nine cost?"**
I assumed 99.99% — about 52 minutes of downtime a year, achievable with multi-AZ redundancy and automated failover. The fifth nine costs multi-region active-active: conflict resolution for concurrent writes, region-aware routing, and a big operational bill — I would only pay it if the business case is explicit.

**"You said eventual consistency is fine — where exactly is it not fine in this system?"**
Read-your-writes for the author (you must see your own post instantly — serve the author from the primary or a session-sticky replica), and any counter shown at write time (follow counts can lag; a purchase confirmation cannot). Stating the exceptions is the point: "eventual consistency" is a per-flow decision, not a system-wide setting.

**"How did you get your QPS number? Walk me through it."**
Derived, not guessed: 500M DAU × 5 sessions × 10 feed items ≈ 25B reads/day; divide by ~86,400 s → ~290k/s average; multiply by 3× for diurnal peak → ~1M reads/s. Interviewers accept any reasonable inputs — what they check is that the arithmetic chain exists.

**"The PM now wants post editing. What does that break?"**
It breaks immutability, which my CDN and cache strategy relied on — cached copies of an edited post are now stale. I would version media URLs (edit = new object key) so CDN entries are never invalidated in place, and add a short TTL or explicit purge for post-metadata caches.

**"Why did you pick fan-out as the deep dive rather than media storage?"**
Media storage at this scale is a solved problem with a known shape — object store plus CDN — so it demonstrates recall, not judgment. Fan-out has a genuine trade-off (push vs pull vs hybrid) whose right answer depends on the follower distribution, which is exactly the kind of decision the interview exists to observe.

**"What clarifying question do most candidates fail to ask for this prompt?"**
The read:write ratio — most candidates ask about DAU (a vanity number) and skip the ratio, which is the number that actually picks the architecture. DAU tells you how big the system is; the ratio tells you what shape it is.

## Resources

- [The System Design Interview — Hello Interview's Delivery Framework](https://www.hellointerview.com/learn/system-design/in-a-hurry/delivery) — the clearest published breakdown of how much time each phase deserves and what "good" requirements output looks like, written by ex-Meta/Amazon interviewers.
- [Google SRE Book — Ch. 3, Embracing Risk](https://sre.google/sre-book/embracing-risk/) — the canonical treatment of availability targets as cost/benefit decisions; the source for "price every nine" reasoning that lands well in interviews.
- [Grokking the System Design Interview — Requirements chapters (DesignGurus)](https://www.designgurus.io/course/grokking-the-system-design-interview) — worked requirement sets for the standard prompt catalog; useful for pattern-matching what in-scope/out-of-scope splits look like across 20+ problems.
- [Jackson Gabbard — Intro to Architecture and Systems Design Interviews (YouTube)](https://www.youtube.com/watch?v=ZgdS0EUmn70) — an ex-Facebook interviewer narrating what he graded in the opening minutes; the best available recording of the interviewer's-eye view.
- [System Design Interview by Alex Xu — Ch. 1 & 3](https://www.amazon.com/System-Design-Interview-insiders-Second/dp/B08CMF2CQF) — the "scale from zero" and "framework" chapters model the propose-defaults-then-derive style of requirements gathering used in this chapter.
- [AWS Well-Architected Framework — Reliability Pillar](https://docs.aws.amazon.com/wellarchitected/latest/reliability-pillar/welcome.html) — production-grade vocabulary for availability and recovery objectives (RTO/RPO); quoting these terms precisely is an instant seniority signal.
- [Meta Careers — Preparing for the System Design Interview](https://www.metacareers.com/life/preparing-for-your-system-design-interview-at-facebook) — Meta's own description of what their loop rewards, including the product-scoping emphasis discussed in Variations above.
