# Authoring Guide

The contract for all chapter content in `src/content/courses/`. The build fails
on schema violations (`astro check` + zod) and `npm run check:links` fails on
missing template headings, so follow this exactly.

## Directory layout

```
src/content/courses/<course-slug>/course.yaml
src/content/courses/<course-slug>/<module-slug>/module.yaml
src/content/courses/<course-slug>/<module-slug>/<chapter-slug>.md
```

- Slugs are kebab-case and **permanent once published** — reader progress is
  keyed on `<course>/<module>/<chapter>`. Never rename a published file.
- Ordering lives in frontmatter `order` (1-based within parent), never in
  filename prefixes.

## course.yaml

```yaml
title: System Design
tagline: Master the interview's hardest round
description: >-
  In-depth HLD and LLD preparation: requirements, capacity math, API and data
  design, diagrams, deep dives, and trade-offs for 55+ real interview problems.
order: 1
icon: system-design      # identifier consumed by the design system
accent: indigo           # theme hue token
status: available        # or coming-soon
```

## module.yaml

```yaml
title: Foundational Problems
description: The canonical starter problems every interviewer expects fluency in.
order: 2
```

## Chapter frontmatter

```yaml
---
title: "Design a URL Shortener"
description: "TinyURL-style design: hashing vs counters, 301 vs 302, read-heavy scaling."
order: 1
status: complete          # complete | stub
chapterType: problem      # problem | concept | hands-on | pattern
difficulty: intermediate  # beginner | intermediate | advanced
tags: [hashing, caching, read-heavy]
companies: [Google, Meta, Flipkart]   # "asked at" badges — not only MAANG
---
```

`draft: true` removes a chapter from the build entirely. `estMinutes` is
auto-computed; only set it to override. `status: stub` renders a "Coming soon"
badge; stub bodies are real outlines (see below), never empty files.

## Body templates (headings are validated for `status: complete`)

### `chapterType: problem` (system design problems)

```markdown
## Problem Statement
## Functional Requirements
## Non-Functional Requirements
## Capacity Estimation
## API Design
## Data Model
## High-Level Design
## Deep Dives & Bottlenecks
## Trade-offs
## Interview Follow-up Questions
## Resources
```

Expectations:
- **Capacity Estimation** shows the arithmetic (QPS, storage, bandwidth,
  cache sizing) step by step — never just the results.
- **High-Level Design** contains at least one mermaid diagram.
- **Deep Dives & Bottlenecks** is the staff-level differentiator: hot
  partitions, thundering herds, failure modes, consistency edge cases.
- **Interview Follow-up Questions** lists 5-8 realistic interviewer pushes,
  each with a 1-3 sentence strong answer.
- **Resources** links 4-8 curated blog posts / engineering-blog articles /
  YouTube videos with a one-line note on why each is worth the time.

### `chapterType: concept` and `pattern`

```markdown
## What & Why
## How It Works
## Variations & Alternatives
## Where It Shows Up in Interviews
## Trade-offs & Failure Modes
## Interview Follow-up Questions
## Resources
```

### `chapterType: hands-on` (tech deep dives)

Same as concept, plus these two after "How It Works":

```markdown
## Mac Setup (Apple Silicon / Homebrew)
## Step-by-Step Lab
```

Setup sections give exact commands (`brew install …`, `docker run …`) verified
for Apple Silicon; labs are numbered steps with expected output shown.

### Stubs (`status: stub`)

Use the full heading skeleton for the chapter's type with 1-3 bullets of
outline under each heading — what the finished chapter will cover. This keeps
stubs useful as a study checklist before they're written.

## Diagrams

Use fenced mermaid blocks (rendered client-side, theme-aware):

````markdown
```mermaid
flowchart LR
  Client --> LB[Load Balancer] --> API
  API --> Cache[(Redis)]
  API --> DB[(Postgres)]
```
````

Keep diagrams focused (one concern per diagram); prefer `flowchart` and
`sequenceDiagram`. Avoid `%%{init}%%` theme overrides — the site injects theme
config.

## Callouts

Blockquotes starting with a bold label render as styled callouts:

```markdown
> **Interview tip:** Say the trade-off out loud before the interviewer asks.
```

Labels: `Interview tip`, `Pitfall`, `Deep dive`, `Note`.

## Style

- Write for a senior engineer prepping for staff-level interviews: precise,
  no filler, numbers and named systems (Dynamo, Spanner, Kafka) over vague
  claims.
- Short paragraphs, tables for comparisons, code blocks for APIs/schemas.
- Internal links use absolute paths with trailing slash:
  `/courses/system-design-patterns/partitioning-replication/consistent-hashing/`.

## DSA & DAA exercises

For new DSA/DAA lessons, include the input contract, an invariant or correctness
argument, time and auxiliary-space bounds with assumptions, and concrete
exercises with expected answers or solution sketches. Keep executable examples
in `python` fences and pseudocode in `text` fences. Add boundary cases (empty
inputs where allowed, duplicates, unreachable results, and sign constraints).
Use `python3 -m unittest discover -s tests -p '*_test.py'` to check the published
examples currently covered by the small-input oracle suite. This is separate
from the site build and is not an exhaustive test of every existing chapter.

## LeetCode practice lists

Each DSA & DAA chapter slug has a rule in `scripts/leetcode-topics.json`.
Use space-separated problem numbers and LeetCode tag slugs. A plus sign
requires both tags on one problem, as in `tree+dynamic-programming`.
Separate rules are combined. Numeric-only rules produce curated lists.
Chapter LC numbers and recognized problem URLs appear before other matches.

Run `python3 scripts/leetcode.py` with internet access after changing the
rules or adding references. Review and commit the resulting
`src/lib/leetcode.json` snapshot. The script reads LeetCode's public
problemsetQuestionListV2 catalog in batches and stores only matching problem
metadata and chapter IDs. The site builds offline from this file. Premium status,
difficulty, and new problems change only when the snapshot is refreshed.
