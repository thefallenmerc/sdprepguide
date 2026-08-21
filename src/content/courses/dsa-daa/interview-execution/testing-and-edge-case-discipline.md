---
title: "Testing & Edge-Case Discipline"
description: "The unprompted verification pass: dry-run tracing, an edge-case checklist by input type, and fixing bugs found live without spiraling."
order: 3
status: complete
chapterType: concept
difficulty: intermediate
tags: [testing, edge-cases, verification]
companies: [Google, Meta, Amazon, Microsoft, Bloomberg]
---

## What & Why

The most common senior-level ding is not a missed optimization — it is typing the last line, saying "done," and looking up. Declaring done without verifying tells the interviewer you would ship unverified code, and they cannot un-see it. At every serious company the **unprompted verification pass is expected, not optional**; skipping it caps your score no matter how good the algorithm is.

The counterintuitive part is that finding a bug during your own dry run *raises* your score. It seems like exposing a flaw, but what the interviewer actually observes is a candidate whose process catches its own mistakes — which is exactly the engineer they want. **A bug you find and fix in the trace scores higher than code that was never wrong but never checked**, because the second candidate got lucky and the first has a repeatable safety net. Verification is not damage control; it is the part of the round where you demonstrate engineering discipline directly.

> **Interview tip:** Never say "done." Say "let me verify this." Then run a real trace before you hand it over. The transition from writing to testing should be automatic — the closing move of [the problem-solving framework](/courses/dsa-daa/interview-execution/a-repeatable-problem-solving-framework/), not something you do only when prompted.

## How It Works

Verification is three disciplined activities: the dry-run trace, the edge-case sweep, and the bug-fix protocol.

**The dry-run method.** Pick one small, non-trivial input — small enough to trace fully, rich enough to exercise the logic — and trace the variable states line by line *in writing*, then compare the final state against the answer you computed by hand back in the examples phase. Writing the states down matters: a trace you keep only in your head skips the exact step where the bug hides. The right input size is four or five elements, and it should contain something interesting: a duplicate, a boundary, a value that hits the tricky branch.

```text
DRY-RUN TRACE  (longest substring w/o repeat, input = "abba")
  keep a window [left..right], a set of chars, best = 0
  right=0 'a': set={a},   left=0, window="a",  best=1
  right=1 'b': set={a,b}, left=0, window="ab", best=2
  right=2 'b': dup! shrink: remove 'a'? NO -> remove until 'b' gone
               remove s[left]='a' left=1; still 'b' in set;
               remove s[left]='b' left=2; add 'b' set={b} best=2
  right=3 'a': set={a,b}, left=2, window="ba", best=2
  RESULT best=2  == hand-computed 2  ✓
```

That trace does real work: it surfaces the subtle shrink loop and confirms the boundary case where the duplicate is adjacent. A candidate who only eyeballs `"abcabcbb"` misses whether the shrink-until-gone logic is right.

**The edge-case checklist by input type.** Do not brainstorm edge cases from scratch under pressure — run a fixed checklist keyed to the input type. This is the same list you seeded during the clarify phase.

| Input type | Edge cases to name |
| --- | --- |
| Array / list | empty `[]`, single element, all-equal, already-sorted, reverse-sorted |
| Numbers | negatives, zero, integer overflow, the max/min value |
| Strings | empty `""`, one char, all-same char, unicode/spaces, case |
| `k` parameter | `k = 0`, `k = 1`, `k = n`, `k > n` |
| Trees | empty root, single node, skewed (linked-list shaped), complete |
| Graphs | disconnected, self-loop, cycle, single node, no edges |
| Linked lists | empty, one node, two nodes, cycle present |

You do not test all of them — you *name* the relevant ones aloud and trace the one or two most likely to break your specific code. "Empty input returns 0 by the guard; `k > n` — let me check... yes, the loop bound caps it." Naming them is itself graded; it shows you think in terms of the input space, not the happy path.

**The bug-fix protocol.** When the trace reveals a wrong value, do not start editing lines at random. Run a fixed loop:

```mermaid
flowchart TD
  A[Trace shows wrong value] --> B[Localize: which line first<br/>diverged from expected?]
  B --> C[State one hypothesis aloud:<br/>'best not updated before shrink']
  C --> D[Make one targeted fix]
  D --> E[Re-trace from the divergence point]
  E --> F{Matches now?}
  F -->|yes| G[Done. State what the bug was.]
  F -->|no| C
```

**Localize** using the trace — find the first iteration where the actual state diverged from the expected; the cause is at or before that line. **State one hypothesis** out loud: "I think `best` is updated after the shrink instead of before, so it misses the peak." **Fix once**, then **re-trace**. Shotgun edits — changing three things and hoping — are the anti-pattern; they read as not understanding your own code, and they frequently introduce a second bug while chasing the first.

## Variations & Alternatives

**Choosing trace inputs that exercise branches.** A trace over `[1, 2, 3]` that never triggers the duplicate handling, the shrink, or the overflow guard proves almost nothing. Deliberately pick an input that *hits the interesting branch*: a duplicate for dedup logic, a boundary for a binary search, a negative for a running sum. The value of a trace is proportional to how much of the code it forces through.

**Assertion-style reasoning when time is short.** When two minutes remain, a full line-by-line trace is a luxury. Fall back to stating the **loop invariant** at each stage instead: "At the top of each iteration, `left` is the smallest index keeping the window duplicate-free, and `best` holds the longest valid window seen so far." If the invariant holds on entry, holds across the body, and gives the answer on exit, you have argued correctness without a full trace. This is faster and, for some candidates, more convincing.

**Property-based thinking as a talking point.** Even without writing property tests, naming a *property* signals depth: "For any sorted input, the output length should equal the input length — no elements created or dropped." Or: "The result should always be ≤ the total sum." These universal statements catch whole classes of bugs a single example would miss, and interviewers notice the shift from example-checking to reasoning about invariants over all inputs.

> **Pitfall:** Do not fix the symptom at the failing line when the cause lives upstream. If iteration 3 shows the wrong `best`, the bug may be an initialization error (`best = 0` should be `best = 1` for non-empty input) three lines above the loop. Trace *backward* from the divergence to the root, don't patch where it surfaces.

## Where It Shows Up in Interviews

- **The closing minutes of every coding round.** After the algorithm works, the verification pass is a distinct graded block. Rushed candidates who spent too long optimizing skip it and forfeit the verification signal entirely — a common way a technically-correct solution still earns "no hire."
- **Debugging-focused rounds.** Some companies (and many practical/pair rounds) hand you broken code with a *planted* bug. Here the entire evaluation is the process from this chapter: reproduce with a small input, localize with a trace, hypothesize, fix once. The algorithm is given; the discipline is the whole test.
- **Explicit prompts.** "What would you test before shipping this?" is a direct request for the edge-case checklist. "Your trace shows the wrong value at iteration 3 — what now?" is a direct test of the bug-fix protocol. Both are gimmes if you have drilled the discipline.

## Trade-offs & Failure Modes

**Tracing with a too-big example.** A twelve-element input produces a trace you will abandon halfway, having proven nothing and burned three minutes. Five elements beats twelve — pick the smallest input that still exercises the tricky branch. Discipline here is choosing *small and pointed*, not thorough and unfinished.

**Fixing symptoms instead of causes.** Editing the line where the wrong value appears when the real fault is upstream state initialization. The trace exists precisely to point at the *first* divergence; trust it and fix there.

**Shotgun debugging.** Changing several things at once so that when the output happens to become correct, you cannot say why — and cannot be sure you did not mask the bug rather than fix it. One hypothesis, one fix, one re-trace.

**Verifying only the happy path.** Tracing the case you know works to feel reassured, while the empty input, the `k > n`, and the all-duplicates cases go untested. The checklist exists to counter exactly this comfort-seeking.

**Testing so late there's no time to fix.** If a bug surfaces with thirty seconds left, you found it too late to act. Start the verification pass with enough runway — budget five to eight minutes — so a discovered bug is fixable, not just confessable.

## Interview Follow-up Questions

**"What inputs would you test before shipping this?"**
Walk the checklist for this input type, don't improvise: "Empty array, single element, all duplicates, and the `k` boundaries — `k = 0`, `k = n`, `k > n`. For the numbers, I'd check negatives and potential overflow on the running sum." Naming the space, not one example, is the point.

**"Your trace shows the wrong value at iteration 3 — what's your next step?"**
Run the protocol out loud: "I'll find the first line where the actual state diverged from expected — that localizes the cause to iteration 3 or earlier. My hypothesis is `best` updates after the shrink instead of before. I'll move that one line and re-trace from iteration 3." One hypothesis, one fix.

**"You're low on time — how do you verify without a full trace?"**
Switch to invariants: "I'll state the loop invariant and argue it holds on entry, through the body, and at exit — that's a correctness argument without tracing every state. Then I'd still spot-check the empty and single-element guards, since those bypass the loop."

**"How do you pick which example to trace?"**
"The smallest input that still hits the tricky branch — for dedup logic, an input with an adjacent duplicate like `abba`; for binary search, one where the target sits on a boundary. A happy-path trace that skips the hard branch doesn't buy me confidence."

**"This passes your example — how confident are you it's correct?"**
Reach for a property, and be honest about the gap: "One example isn't proof. I'm relying on the loop invariant holding and on having covered the edge classes — empty, duplicates, boundaries. If I could run code I'd add property checks, like output length equaling input length for a sorted input." Calibrated confidence beats false certainty.

**"Where's the overflow risk in this code?"**
Point at the exact operation: "The running sum of up to 10⁵ values each up to 10⁹ exceeds 32-bit range, so I'd use a 64-bit integer there. The index arithmetic is safe." Knowing *where* numbers can blow up is a senior tell.

## Resources

- **[A Repeatable Problem-Solving Framework (this course)](/courses/dsa-daa/interview-execution/a-repeatable-problem-solving-framework/)** — the framework whose final phase is this verification pass; the examples you write in its Phase 2 become the traces you run here.
- **[Tech Interview Handbook — Coding Interview Best Practices (Yangshun Tay)](https://www.techinterviewhandbook.org/coding-interview-cheatsheet/)** — a concise during-and-after checklist that treats the test pass as a required, gradeable step.
- **[Cracking the Coding Interview (Gayle Laakmann McDowell)](https://www.crackingthecodinginterview.com/)** — Chapter 7's "test cases" guidance and its taxonomy of normal, edge, and stress cases, which this chapter's checklist operationalizes.
- **[interviewing.io recorded mock interviews](https://interviewing.io/recordings)** — watch strong candidates run an unprompted trace and catch their own bugs versus weak ones who say "done" and stop. The behavior is clearer seen than described.
- **[Hypothesis — property-based testing docs](https://hypothesis.readthedocs.io/)** — the tool behind the property-based-thinking talking point; skimming its examples sharpens how you phrase invariants aloud.
- **[Debugging by David J. Agans — the 9 rules](https://debuggingrules.com/)** — "understand the system, make it fail, quit thinking and look, one change at a time" — the exact hypothesis-driven, one-fix-at-a-time discipline of the bug-fix protocol.
