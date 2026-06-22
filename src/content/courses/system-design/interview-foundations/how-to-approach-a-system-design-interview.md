---
title: "How to Approach a System Design Interview"
description: "The definitive 4-phase framework: requirements, high-level design, deep dives, and wrap-up — plus what interviewers actually grade and how staff-level candidates drive the room."
order: 1
status: complete
chapterType: concept
difficulty: beginner
tags: [framework, interview-strategy]
companies: [Google, Meta, Amazon, Microsoft, Uber]
---

## What & Why

A system design interview is 45 minutes of open-ended ambiguity graded against a rubric you never see. The prompt ("Design Instagram") is deliberately underspecified. The interviewer is not checking whether you can reproduce Instagram's actual architecture — they are checking whether you can take a vague business problem and drive it to a defensible design under time pressure, the way you would in a real design review.

That distinction explains why smart engineers fail this round: they treat it as a knowledge test and recite architectures, when it is actually a **navigation test**. The rubric at most companies (Google, Meta, Amazon all use variants of the same dimensions) looks like this:

| Rubric dimension | What it means in practice |
|---|---|
| Problem navigation | Did you scope the problem, prioritize, and manage the 45 minutes yourself? |
| Technical breadth | Did the high-level design cover all major components without gaps (API, data, caching, delivery)? |
| Technical depth | Could you go three questions deep on at least one or two components? |
| Quantitative reasoning | Did numbers (QPS, storage, latency budgets) drive decisions, or was everything vibes? |
| Trade-off judgment | Did you present alternatives and choose with justification, unprompted? |
| Communication | Could the interviewer follow your thinking without dragging it out of you? |

A repeatable framework matters because it converts a stressful open-ended hour into a sequence of small, practiced steps — and because *visibly having a process* is itself a strong seniority signal. Interviewers calibrate dozens of candidates; the ones who structure the hour themselves stand out immediately.

> **Note:** Every dimension above except "technical depth" is about process, not trivia. That's why practicing the framework on 10 problems beats memorizing 50 reference architectures.

## How It Works

The standard 45-minute interview breaks into four phases. The time budget below is the single most useful thing to internalize — most failures are time-allocation failures.

```mermaid
flowchart LR
  A["Phase 1<br/>Requirements & Scope<br/>~5 min"] --> B["Phase 2<br/>High-Level Design<br/>~15 min"]
  B --> C["Phase 3<br/>Deep Dives<br/>~15 min"]
  C --> D["Phase 4<br/>Wrap-Up<br/>~5 min"]
  A -.-> E["Capacity estimation<br/>~3-5 min, inline<br/>where it earns its keep"]
  E -.-> B
```

### Phase 1 — Requirements & scope (~5 minutes)

Goal: turn "Design X" into 3-4 core features plus explicit non-functional requirements (NFRs), and say what's out of scope.

1. **Functional requirements.** Ask what the system must do, then propose a cut: "For a news feed I'd focus on posting, following, and reading a ranked feed. I'll treat ads, stories, and DMs as out of scope — sound good?" Proposing the cut yourself, rather than asking "what should I build?", is the first seniority signal of the hour.
2. **Non-functional requirements.** These drive the architecture, so make them numeric: scale (DAU, QPS), latency targets (p99 < 200 ms for feed load), availability (99.9% vs 99.99%), consistency needs (is it acceptable for a follower to see a post 5 seconds late? almost always yes).
3. **Key numbers.** Run just enough capacity math to shape the design — read/write ratio, peak QPS, storage order-of-magnitude. Full method and worked examples are in the [capacity estimation cheat sheet](/courses/system-design/interview-foundations/capacity-estimation-cheat-sheet/).

> **Pitfall:** Spending 15 minutes here. Requirements are a 5-minute investment that pays off later; they are not the performance itself. Timebox it out loud: "I have what I need — let me sketch the high-level design."

### Phase 2 — High-level design (~15 minutes)

Goal: an end-to-end skeleton that satisfies the functional requirements, with every box justified.

Work in a fixed order so nothing gets skipped: **API → data model → architecture diagram → walk a request through it**.

- **API:** 3-5 endpoints, with the important parameters. `POST /posts`, `GET /feed?cursor=...` is enough — don't write exhaustive schemas.
- **Data model:** the core entities and which store they live in, with a one-line justification ("posts in a partitioned wide-column store like Cassandra because writes are append-heavy and we shard by user").
- **Diagram:** client → edge (CDN/LB) → stateless services → caches → databases → async pipelines (queues, workers). Draw arrows as you narrate.
- **Trace a request:** "A user opens the app, the feed service checks the feed cache, on a miss it..." Tracing catches your own gaps before the interviewer does.

Breadth-first, not depth-first: resist designing the ranking algorithm before the skeleton exists. Park depth explicitly: "The fan-out strategy is the interesting problem here — I'll flag it and come back in the deep dive."

### Phase 3 — Deep dives (~15 minutes)

Goal: demonstrate depth on the 1-2 components where this problem is actually hard. Every classic problem has a known center of gravity:

| Problem | The deep dive it's really about |
|---|---|
| News feed | Fan-out on write vs read; celebrity accounts |
| URL shortener | Key generation; read-path caching; 301 vs 302 |
| Chat | Connection management; message ordering; delivery guarantees |
| Ride matching | Geospatial indexing; supply/demand skew |
| Rate limiter | Algorithm choice; distributed counter accuracy |

Senior+ candidates **nominate the deep dive themselves**: "The scaling risk in my design is the fan-out service — want me to go deep there, or is there another area you'd rather probe?" This keeps you driving while giving the interviewer steering input. In each dive, follow the same micro-loop: name the bottleneck → quantify it → present 2 options → pick one with justification → name its failure mode.

### Phase 4 — Wrap-up (~5 minutes)

Summarize the design in 3-4 sentences, restate the key trade-offs you made, and name what you'd do with more time ("I'd add a proper discussion of the ranking service, and I'd want to load-test the fan-out worker pool"). Ending with known limitations reads as confidence, not weakness — it's what a staff engineer's design doc looks like.

### Phrases that signal seniority

These aren't magic words — they're the audible surface of the right habits:

- *Scoping:* "I'll optimize for the read path and explicitly deprioritize X — flag me if that's the wrong cut."
- *Quantifying:* "That's ~100M writes a day, roughly 1,000 writes/sec average, call it 3-5K at peak — a single Postgres primary handles that, so I won't shard yet."
- *Trade-offs, unprompted:* "There are two ways to do this: A gives us simplicity, B gives us lower p99. Given our latency NFR, I'd take B and accept the operational cost."
- *Pre-empting failure modes:* "Before you ask — if this cache cluster dies, we get a thundering herd on the DB. I'd mitigate with request coalescing and a stale-while-revalidate policy."
- *Time management:* "I'm going to timebox this to two minutes and move on; happy to return to it."
- *Collaboration:* "Does this match what you wanted to probe, or should I shift focus?"

## Variations & Alternatives

**Senior vs staff expectations.** The framework is identical; the bar shifts on three axes. At senior (L5/E5), it's acceptable for the interviewer to steer you into deep dives and to leave some trade-offs implicit. At staff (L6/E6+), you are expected to (1) **drive the entire session** — the interviewer should mostly be listening and probing, not directing; (2) **quantify by default** — every scaling claim comes with an order-of-magnitude number attached; and (3) **name trade-offs and failure modes unprompted** — "what happens when this breaks" appears in your narration before it appears in their questions. Staff loops also add cross-cutting concerns: cost, operability, migration paths, and organizational blast radius ("this pushes complexity into the client teams — is that acceptable?").

**Company flavor.** Meta ("Pirate"/product design) weights product sense and requirements — expect vague prompts and grading on scoping. Google skews infra-heavy and quantitative — capacity math and consistency reasoning matter more. Amazon threads Leadership Principles through it — expect "why" pressure and cost-consciousness. Uber/Stripe-style loops often use their own domain (ride matching, payments), where correctness and failure handling dominate. The framework doesn't change; the deep-dive selection does.

**Alternative frameworks.** You'll see named variants — RESHADED (Educative), the "delivery framework" (Hello Interview), Alex Xu's 4-step method. They're all the same skeleton: *clarify → design broad → design deep → conclude*, with capacity math inserted where useful. Pick one, drill it until it's automatic, and don't debate frameworks in the interview.

**Format variants.** In a 60-minute slot, deep dives expand to ~25 minutes — expect 2-3 dives instead of 1-2. In virtual interviews with a shared whiteboard (Excalidraw, Google Drawings), keep the diagram tidy and label arrows; the diagram *is* your shared state, and a messy one taxes the interviewer's attention.

## Where It Shows Up in Interviews

Every design round is this chapter — so here's the framework applied end-to-end to a compressed **"Design a news feed"** (the single most common prompt at Meta and a frequent one everywhere):

**Minutes 0-5 — Requirements.** "Core features: post text/images, follow users, read a reverse-chron feed. Out of scope: ranking ML, ads, stories. Scale check: assume 200M DAU, each posts ~0.2 times/day and reads the feed ~10 times/day. That's 40M posts/day ≈ 500 writes/sec, and 2B feed loads/day ≈ 23K reads/sec — call it 25K, peaking near 75K. Read:write is ~50:1, so this is a read-optimized system. NFRs: feed p99 under 200 ms, eventual consistency fine (seconds of staleness), 99.9% availability."

**Minutes 5-20 — High-level.** API: `POST /posts`, `GET /feed?cursor=`, `POST /follow`. Data: users and follow-graph in a relational store; posts in a partitioned store sharded by author; a **feed cache** per user in Redis holding the latest ~300 post IDs. Diagram: client → LB → post service (writes) and feed service (reads); post service publishes to a queue; **fan-out workers** consume it and push the post ID into each follower's feed cache. Trace a read: feed service hits Redis, hydrates post content from a post cache, returns — no fan-out at read time, which is how we hit p99 < 200 ms at 75K QPS.

**Minutes 20-35 — Deep dive (self-nominated).** "The risk is fan-out-on-write for celebrities: 100M followers × one post = 100M cache writes for a single action. I'd go hybrid: fan-out-on-write for normal users, fan-out-on-**read** for accounts above ~1M followers — merge their recent posts into the feed at read time. Trade-off: hot-user reads get a merge cost and slightly higher latency; in exchange the write path stays bounded. Failure mode: if the fan-out queue backs up, feeds go stale — I'd monitor consumer lag and shed load by capping fan-out per post before I'd let the queue grow unboundedly."

**Minutes 35-40 — Wrap-up.** "Read-optimized hybrid fan-out design; key trade-offs were precomputed feeds vs storage cost, and hybrid fan-out vs uniform simplicity. With more time: ranking, media pipeline, and multi-region cache strategy."

That's the whole framework — every phrase in it maps to a rubric row from the first section.

## Trade-offs & Failure Modes

The framework itself has tensions you must manage live, and there are recurring ways candidates blow the round:

**Structural trade-offs.** Breadth vs depth is the core one: covering everything shallowly fails "technical depth"; getting lost in one component fails "breadth" and "navigation." The 15/15 split in phases 2-3 is the hedge. Similarly, rigid framework adherence vs responsiveness: if the interviewer redirects you, follow them immediately — the framework is your default, not a script you defend.

**Common failure modes**, roughly ordered by how often they kill an otherwise-strong candidate:

1. **Jumping to boxes.** Drawing microservices 90 seconds in, before any requirements. Almost universally graded down — it signals you design before you understand.
2. **Reciting a memorized design.** Interviewers detect pattern-matching instantly (they've seen the same YouTube video) and will fork the requirements — "actually, make it strongly consistent" — to see if you can adapt. If you can't, the memorization becomes negative signal.
3. **Silent whiteboarding.** Long quiet stretches while you think. Narrate; the interviewer can only grade what they can observe.
4. **Never quantifying.** "We'll shard the database" — why? At 500 writes/sec you don't need to, and saying so is worth more than sharding reflexively.
5. **Ignoring your own NFRs.** Declaring p99 < 200 ms in minute 3, then designing a synchronous cross-region write path in minute 20. Interviewers specifically watch for whether the NFRs shaped anything.
6. **Buzzword depth-charges.** Saying "Kafka" and then being unable to discuss partitions, ordering, or consumer lag. Only name technologies you can go two questions deep on; otherwise say "a partitioned log" and describe the properties you need.
7. **Not driving.** Waiting for the interviewer to ask the next question. At senior+ this is often the difference between hire and no-hire even when the technical content was fine.
8. **No failure-mode thinking.** A design where nothing ever breaks. Staff-level answers volunteer what happens when the cache dies, the queue lags, or a zone goes down.

> **Interview tip:** Rehearse the transitions, not just the content. The sentences that move you between phases ("I have enough — let me sketch the design", "the interesting problem here is X, let me go deep") are what make you look in command of the hour, and they're identical across every problem.

## Interview Follow-up Questions

**Q: "We only have 35 minutes today — how do you adjust?"**
Compress phases 1 and 4, not the middle: 3 minutes of requirements with only the 2-3 numbers that change the design, ~13 minutes of high-level, one deep dive instead of two, and a 60-second wrap-up. Say the adjusted plan out loud so the interviewer knows it's deliberate.

**Q: "You assumed eventual consistency — what if I require read-your-own-writes?"**
Keep global eventual consistency but pin the author's own reads: serve their recent posts from a session-local write-through cache (or route their reads to the primary for a short window). This is a targeted fix that avoids paying strong-consistency costs system-wide for a UX-only requirement.

**Q: "Why did you start with capacity estimation instead of jumping into the design?"**
Because the numbers pick the architecture: 500 writes/sec means no sharding and a simple primary; 500K would mean partitioning from day one. Three minutes of arithmetic prevents both over-engineering and a design that collapses under the load the interviewer had in mind.

**Q: "Your interviewer keeps interrupting and redirecting you. What do you do?"**
Follow them — interruptions are usually signal about what's on the rubric, not rudeness. Answer the redirect fully, then explicitly re-anchor: "Coming back to the diagram, the next gap is the delivery path." Fighting for your planned agenda reads as inflexible.

**Q: "How is what you'd say different at a staff-level interview vs senior?"**
Same design, different framing: at staff I'd add cost ("this cache tier is ~30 servers — worth it for the p99 win"), operability ("what does on-call look like when fan-out lags"), migration ("how we move from single-region without downtime"), and organizational impact — and I'd expect to volunteer all of that before being asked.

**Q: "What if you get a prompt you've never seen — 'design a system for X' where X is unfamiliar?"**
That's the framework's best case: spend extra time in phase 1 asking how the domain works (interviewers happily explain their own domain), extract read/write patterns and NFRs, and the rest proceeds normally — most 'novel' systems reduce to a known shape like read-heavy content serving, fan-out, or stream processing.

**Q: "You proposed two options and picked one. The interviewer says 'convince me the other one is wrong.'"**
Don't defend to the death — steelman the alternative honestly, show the crossover point where it wins ("fan-out-on-read wins if the follow graph is dense and reads are rare"), and re-tie the choice to the stated NFRs. The interviewer is grading judgment under pushback, not the specific answer.

**Q: "How do you practice this framework effectively?"**
Full 45-minute mock runs against a clock, out loud, on a real whiteboard or Excalidraw — solo runs recorded, plus mocks with another engineer playing an interrupting interviewer. Doing 10 problems end-to-end under time pressure builds the time-allocation instinct that reading 50 solutions never will.

## Resources

- [System Design Primer (GitHub)](https://github.com/donnemartin/system-design-primer) — the canonical free repo; its "How to approach a system design interview question" section is the compact version of this chapter, with linked exercises.
- [Hello Interview — System Design in a Hurry](https://www.hellointerview.com/learn/system-design/in-a-hurry/introduction) — written by ex-FAANG interviewers; the best free writeup of the delivery framework and what each level's bar actually looks like.
- [ByteByteGo (YouTube)](https://www.youtube.com/@ByteByteGo) — Alex Xu's channel; short animated walkthroughs of classic problems, ideal for calibrating what a clean high-level design looks like.
- [Jordan has no life (YouTube)](https://www.youtube.com/@jordanhasnolife5163) — deeper and more opinionated than most prep channels; strong on the deep-dive layer (consistency, partitioning, indexes) that separates senior from staff answers.
- [System Design Interview (YouTube)](https://www.youtube.com/@SystemDesignInterview) — Mikhail Smarshchok's channel; fewer videos but each models the interview *dialogue* itself, including how to narrate trade-offs.
- [High Scalability](http://highscalability.com/) — real-world architecture writeups (WhatsApp, YouTube, Twitter); reading these is how you make deep dives sound like experience instead of recitation.
- [The Google SRE Book](https://sre.google/sre-book/table-of-contents/) — free online; the chapters on SLOs and handling overload give you the vocabulary for NFRs and failure modes that staff loops reward.
