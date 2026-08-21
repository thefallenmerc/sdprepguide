---
title: "A Repeatable Problem-Solving Framework"
description: "A named five-phase loop — clarify, examples, brute-force, optimize, code, test — that survives pressure, plus constraint-driven pattern matching and a 40-minute time budget."
order: 1
status: complete
chapterType: concept
difficulty: intermediate
tags: [interview-strategy, framework, problem-solving, umpire, time-management]
companies: [Google, Meta, Amazon, Stripe, Airbnb]
---

## What & Why

Under interview pressure you do not rise to your ambitions — you fall to your process. The candidate who freezes on an unfamiliar problem and the candidate who blurts out code before understanding it are making the *same* mistake: they have no rehearsed structure to fall back on, so the adrenaline decides for them. A named, repeatable framework is the fix. It converts a terrifying open-ended prompt into a sequence of small, mechanical moves you have done a hundred times.

The framework you pick matters less than having one you have drilled until it is automatic. The most widely taught is **UMPIRE** (Understand, Match, Plan, Implement, Review, Evaluate), popularized by CodePath; Gayle Laakmann McDowell's *Cracking the Coding Interview* teaches a nearly identical "listen, example, brute force, optimize, walk through, implement, test" loop. They converge because they encode the same truth: **understanding and approach must fully precede code, and verification must follow it.**

> **Interview tip:** The framework is not overhead you do *instead of* solving — it is graded *alongside* the solution. At senior level the process signal often outweighs whether you reach the optimal answer. See [The Senior DSA Round: What Actually Changes](/courses/dsa-daa/analysis-and-design/the-senior-dsa-round-what-actually-changes/).

A second, underrated benefit: the framework *is* pattern recognition. The clarify and example phases surface the exact constraints — input size, value ranges, whether data is sorted — that map a problem onto a shortlist of candidate techniques. You are not guessing; you are reading signals.

## How It Works

The loop has five phases. Say each phase name in your head as you enter it — that is the discipline that keeps you from skipping straight to code.

```mermaid
flowchart TD
  A[Phase 1: Clarify<br/>restate, ranges, edge cases, output] --> B[Phase 2: Examples<br/>typical + edge + adversarial, by hand]
  B --> C[Phase 3: Brute force<br/>state it aloud + its complexity]
  C --> D[Phase 4: Optimize<br/>constraint-driven pattern match]
  D --> E{Interviewer<br/>agrees on<br/>approach?}
  E -->|no| D
  E -->|yes| F[Phase 5: Code<br/>then dry-run + edge cases]
  F -->|bug found| D
  F --> G[State final complexity]
```

**Phase 1 — Clarify (2-4 min).** Restate the problem in your own words and get a nod; this catches misreads immediately. Then nail down: input ranges (is `n` up to 100 or 10^9?), value ranges (negatives? overflow?), duplicates, empty and single-element cases, and the exact output format (index vs value, in-place vs new array, ties broken how?). Every answer here is either a future edge-case test or a pattern hint.

**Phase 2 — Examples (2-3 min).** Write down three concrete inputs: one *typical*, one *edge* (empty, single element, all-equal), and one *adversarial* (the case designed to break a naive approach — a duplicate, a negative, a boundary). Compute the expected output by hand. This is where you actually understand the problem, and the worked examples become your test cases in Phase 5.

**Phase 3 — Brute force (1-2 min).** State the obvious solution out loud *with its complexity*, even if it is O(n²) or exponential. This does three things: proves you understand the problem, banks a fallback you can implement if you run out of time, and gives you a baseline to optimize *from*. Never skip this to look clever — interviewers read a stated brute force as a strong signal, not a weak one.

**Phase 4 — Optimize (3-5 min).** This is pattern matching driven by constraints. Ask: what is the bottleneck in the brute force, and what does the input shape suggest?

| Signal in the problem | Likely technique |
| --- | --- |
| Array is sorted / you can sort it | [Two pointers](/courses/dsa-daa/arrays-and-strings/two-pointers/), [binary search](/courses/dsa-daa/binary-search/boundaries-on-indexes/) |
| "Contiguous subarray / substring" + a condition | [Sliding window](/courses/dsa-daa/arrays-and-strings/sliding-window/) |
| "Count pairs / subarrays summing to k" | [Hash map of prefix state](/courses/dsa-daa/stacks-queues-hashing/hash-map-patterns/) |
| "Max/min over a monotone yes/no predicate" | [Binary search on the answer](/courses/dsa-daa/binary-search/binary-search-on-the-answer-space/) |
| "Number of ways / optimal over a sequence" | [Dynamic programming](/courses/dsa-daa/dynamic-programming/dp-foundations/) |
| "Top / smallest k" | [Heap or quickselect](/courses/dsa-daa/heaps-and-greedy/top-k-patterns/) |
| Generate all valid configurations | [Backtracking](/courses/dsa-daa/backtracking/subsets-permutations-combinations-framework/) |

**Then state your approach before writing any code.** Two or three sentences: "I'll use a sliding window keyed on a frequency map, expanding right and shrinking left while the window is invalid — that's O(n) time, O(k) space." Wait for agreement. This checkpoint is the single cheapest insurance in the interview: it turns a 20-minute wrong turn into a 20-second correction.

**Phase 5 — Code, then test (12-20 min).** Now that the approach is locked, code it cleanly with real variable names. When done, do not say "done" — dry-run your Phase 2 examples through the code by hand and walk the [edge-case checklist](/courses/dsa-daa/interview-execution/testing-and-edge-case-discipline/). Close by restating the final time and space complexity precisely.

## Variations & Alternatives

**Constraint-driven inference** deserves its own drill because interviewers plant these numbers deliberately. Read the constraints *before* you brute-force and reverse-engineer the intended complexity:

| Constraint | Intended complexity | Typical technique |
| --- | --- | --- |
| `n ≤ 12` (or ≤ 20) | Exponential is fine | Backtracking, bitmask DP |
| `n ≤ 500` | O(n³) | Interval DP, Floyd-Warshall |
| `n ≤ 5,000` | O(n²) | Grid DP, pairwise |
| `n ≤ 10^5` – `10^6` | O(n log n) or O(n) | Sort, heap, sliding window, two pointers |
| `n ≥ 10^8` or "streaming" | O(n) one pass, O(1)/O(k) space | Running aggregates, sampling |
| Values bounded (e.g. ≤ 10^4) | O(n + V) | Counting sort, bucket, boolean array |

**Adapting the loop.** For a *debugging-style* round the phases compress: clarify the intended behavior, reproduce with a small example, form one hypothesis, fix, re-trace. For a *pair-programming / practical* round you spend far more of the budget on Phase 1 (requirements) and Phase 5 (testing) and less on Phase 4. The loop bends; it does not break.

**When to abandon an approach.** Time-box Phase 4 exploration. If you have spent five minutes and the optimization is not crystallizing, say so and pivot: "I don't see the O(n) trick yet — let me code the O(n log n) sort-based version so we have working code, and I'll keep the faster idea in mind." That sentence is a *graceful pivot*, and it reads as senior judgment, not defeat.

> **Deep dive:** Generate *two* candidate approaches before committing. The most common Phase 4 failure is anchoring on the first pattern that superficially matches — "it's about substrings, must be sliding window" — when negatives or a non-monotone condition quietly rule it out. Naming a second candidate and eliminating it out loud is exactly the reasoning interviewers want to hear.

## Where It Shows Up in Interviews

Every coding round, at every level. The framework is the meta-skill the rubric grades under "problem solving" and "communication," and it is most visible precisely when the problem is *unfamiliar* — many strong interviewers deliberately pick unusual problem shapes to watch whether you have a process or just pattern-memorized. A candidate with a visible framework stays calm on a novel problem; a candidate without one visibly flails, and that is the signal.

It also shows up as an explicit prompt. "Before you code, what's your brute force?" and "What in the constraints told you it's DP and not greedy?" are direct tests of Phases 3 and 4. If you have been running the loop, these are gimmes.

## Trade-offs & Failure Modes

**Over- vs under-clarifying.** Spending three minutes clarifying a trivially unambiguous problem burns budget and reads as stalling; skipping clarification on a genuinely ambiguous one builds the wrong solution. Calibrate to the *actual* ambiguity: one or two sharp questions on a clear problem, more on a vague one.

**Skipping the approach checkpoint.** The instinct under pressure is to start typing the moment an idea appears. Resist it. The 20 seconds it takes to state the approach and get a nod is the highest-leverage pause in the interview.

**Anchoring.** Committing to the first matching pattern without checking the constraints that would disqualify it. The two-candidate habit above is the antidote.

**Blowing the time budget.** A 45-minute round realistically gives you ~40 minutes of work. A rough split: Clarify+Examples 6-8 min, Brute+Optimize 6-8 min, Code 15-18 min, Test 5-8 min. If you are 20 minutes in and still optimizing, you are behind — bank the working solution.

## Interview Follow-up Questions

**"Before you code — what's your brute force and its complexity?"**
State the naive solution plainly and give its Big-O: "Brute force is checking every pair, O(n²) time, O(1) space. I think we can do better with a hash map, but this always works if the optimization doesn't pan out." Banking the brute force is a strength, never a weakness.

**"What in the constraints told you it was DP and not greedy?"**
"The problem asks for the optimal value over overlapping subproblems, and a greedy choice isn't safe — I can construct a case where taking the locally best option loses. `n ≤ 5000` also tolerates the O(n²) DP, which confirms it." Tie the reasoning to both correctness and the constraint size.

**"You've been stuck on the optimization for a few minutes — what now?"**
"Let me lock in the working O(n log n) version so we have correct code, then revisit whether O(n) is reachable. I'd rather ship a correct slower solution than gamble the whole round on a faster one I can't yet see."

**"Why did you restate the problem back to me?"**
"To catch a misread before it costs 20 minutes — and to confirm the output format and edge behavior, like whether ties or empty input matter. Those answers become my test cases later."

**"How do you decide how long to spend clarifying?"**
"I scale it to ambiguity. If input ranges, duplicates, and output format are already unambiguous, one confirming question. If the problem is underspecified, I ask until the intended difficulty is clear — sometimes the clarification *is* the problem."

**"You proposed sliding window, then switched to prefix sums — walk me through that."**
"Sliding window needs the window condition to be monotone as it grows. Once I noticed the array can contain negatives, expanding the window no longer monotonically increases the sum, so the shrink logic breaks. Prefix sums with a hash map handles negatives, so I switched." (This is the anti-anchoring signal in action.)

## Resources

- **[UMPIRE Interview Strategy — CodePath](https://guides.codepath.com/compsci/UMPIRE-Interview-Strategy)** — the canonical write-up of the six-step framework, phase by phase, with worked examples. The clearest single reference for the loop.
- **[Cracking the Coding Interview (Gayle Laakmann McDowell)](https://www.crackingthecodinginterview.com/)** — Chapter 7's "seven steps to a technical problem" is the framework this chapter operationalizes; the book also drills constraint-reading.
- **[Tech Interview Handbook — Coding Interview Best Practices (Yangshun Tay)](https://www.techinterviewhandbook.org/coding-interview-cheatsheet/)** — a during-the-interview checklist covering clarify → approach → code → test, plus what interviewers reward at each step.
- **[Grokking the Coding Interview — Educative](https://www.educative.io/courses/grokking-coding-interview-patterns)** — organizes problems by the exact patterns Phase 4's decision table maps to; useful for drilling constraint-to-pattern recognition.
- **[Sean Prashad's LeetCode Patterns](https://seanprashad.com/leetcode-patterns/)** — a categorized problem list with the tell-tale phrases ("subarray sum," "top k") that trigger each pattern; excellent for wiring up the pattern-match reflex.
- **[interviewing.io recorded mock interviews](https://interviewing.io/recordings)** — real, annotated coding interviews where you can watch strong candidates run this loop live (and weak ones skip it). The best way to see the framework as behavior, not theory.
