---
title: "Design a Collaborative Editor (Google Docs)"
description: "Concurrent editing without conflicts: OT transform functions, sequence CRDTs, snapshot + oplog storage, presence, and offline merge at scale."
order: 5
status: complete
chapterType: problem
difficulty: advanced
tags: [ot, crdt, websockets, consistency, real-time]
companies: [Google, Microsoft, Atlassian, Notion, Figma, Coda]
---

## Problem Statement

Design a Google-Docs-style editor where many users edit the same document simultaneously, every keystroke appears on collaborators' screens in well under a second, and all replicas converge to the same text — even when edits happen at the same position at the same time.

The core difficulty is precise. Say the document is `"cat"`. Alice inserts `"s"` at offset 3 (`"cats"`) while Bob concurrently deletes the character at offset 0 (`"at"`). If Bob's replica applies Alice's op as-received — insert at offset 3 — it produces `"ats"` + `"s"` at index 3 = `"ats"`... actually `"at"` has length 2, so insert at 3 is out of bounds or lands wrong. Positions are relative to a state the other replica no longer has. Naive last-write-wins destroys keystrokes; locking the document kills the product. We need **convergence** (all replicas end identical), **causality preservation** (an op is applied only after the ops it depended on), and **intention preservation** (Alice's `"s"` still lands after `"t"`, not at some stale numeric offset).

Interviewers use this problem to test whether you actually understand OT and CRDTs — not just their names — plus the supporting system: sequencing, presence, storage, and offline merge.

## Functional Requirements

- Character-level real-time co-editing with rich-text attributes (bold, lists); all replicas converge.
- Remote cursors and selections with names/colors; presence (who's viewing/editing).
- Offline editing that merges cleanly on reconnect.
- Version history: browse and restore past revisions; per-author attribution.
- Permissions: viewer / commenter / editor, changeable while a session is live.
- Out of scope (name them): comments/suggestions, images, exports.

## Non-Functional Requirements

- Local echo is instant (optimistic apply, ~0 ms); remote propagation p95 < 300 ms same-region.
- No lost edits, ever — durability of acknowledged ops beats availability of the edit session.
- Convergence is guaranteed, not probabilistic; the merge algorithm must be provably correct.
- Scale: 100M documents, ~5M concurrent editors platform-wide; a single hot doc may have 100+ participants.
- A doc-session server crash loses no acknowledged ops and reconnects clients in < 5 s.

## Capacity Estimation

Work per document first, then platform-wide.

**Op rate.** A fast typist produces ~5 keystrokes/sec, sustained editing averages ~1 op/sec. A doc with 10 active writers → ~10 ops/sec; a hot doc with 50 writers → ~50 ops/sec. This is tiny per doc — the sequencer bottleneck is fan-out, not ingest: 50 writers × 100 connected clients = **5,000 messages/sec broadcast** for one hot doc.

**Platform ops.** 5M concurrent editors × 1 op/sec × (assume 20% actively typing) = **1M ops/sec** ingest. At ~200 bytes/op on the wire (op + revision + auth + envelope), that's 200 MB/s ingest — trivially shardable by doc ID.

**Oplog growth.** One editor-hour ≈ 3,600 ops ≈ 3,600 × 150 B stored ≈ **540 KB/hour**. A 10-person meeting-notes doc edited for an hour ≈ 5.4 MB of raw oplog for maybe 8 KB of final text — a ~700× amplification. This is why compaction is not optional.

**Snapshot cadence.** Target: replay ≤ 1,000 ops to open a doc (< 100 ms). Snapshot every 1,000 ops or 10 minutes, whichever first. Storage per doc = latest snapshots + compacted history, not the raw keystroke log forever.

**Presence traffic.** Cursor moves fire far more often than ops (every arrow key). Throttle to 10 Hz per client; 100 clients × 10 Hz × 100 recipients = 100K presence messages/sec on a hot doc — which is why presence must be a separate, lossy, non-persisted channel.

## API Design

Document CRUD, history, and ACLs are boring REST. The interesting surface is the per-document WebSocket session.

```
REST
POST   /v1/docs                       → create
GET    /v1/docs/{id}?rev=latest       → snapshot + revision number
GET    /v1/docs/{id}/history?from=…   → revision list (compacted)
POST   /v1/docs/{id}/restore  {rev}   → restore = new forward op, history preserved
PUT    /v1/docs/{id}/acl              → role changes (propagated to live sessions)

WebSocket  wss://docs.example.com/session/{docId}
client → server:
  {type: "submit", baseRev: 4102, clientSeq: 17,
   ops: [{retain: 120}, {insert: "s"}, {retain: 40}]}
  {type: "presence", cursor: {rev: 4102, pos: 121}, selection: …}
server → client:
  {type: "ack",   rev: 4103, clientSeq: 17}
  {type: "op",    rev: 4103, author: "u42", ops: […]}       // transformed, canonical order
  {type: "presence", user: "u42", cursor: …}                 // lossy, latest-wins
```

Key detail interviewers probe: every submitted op carries **`baseRev`** — the last server revision the client had applied. The server uses it to know which concurrent ops to transform against. `clientSeq` makes retries idempotent: on reconnect the client resends unacked ops and the server dedupes.

## Data Model

```
documents(doc_id PK, owner, acl, head_rev, current_snapshot_ref, created_at)
oplog(doc_id, rev PK-within-doc, author, op_payload, client_seq, ts)   -- append-only
snapshots(doc_id, rev, blob_ref, size)                                  -- every ~1000 revs
```

The document's truth is **snapshot + oplog suffix**: `state(rev) = apply(snapshot(revₛ), ops revₛ+1 … rev)`. Ops in OT form are compact — `(retain n | insert s | delete n)` sequences with attribute maps, ~50–200 bytes each.

The CRDT alternative stores the sequence itself: every character carries a permanent unique ID `(clientId, counter)` plus its left-origin reference. Text becomes a list of ID-tagged runs; deletions become **tombstones** (hidden, not removed, because a concurrent remote op may still reference that position). Overhead is roughly 2–3× the text size with run-length-encoded IDs (Yjs) and grows with edit churn until garbage collection — versus OT's plain string snapshot. Store it as a periodically-persisted binary update blob plus incremental updates, same snapshot+log shape.

Compaction: fold ops older than the history-retention granularity into coarser named revisions (per-minute, then per-day), keep full-resolution ops only for the recent window. "Restore" writes a new op that sets the doc to an old state — history is never rewritten.

## High-Level Design

Route by doc ID to a **single authoritative session server per document** — this is the load-bearing decision. One sequencer per doc gives a total order of ops, which makes OT dramatically simpler (only ever transform client-vs-server, never arbitrary peer pairs).

```mermaid
flowchart LR
  A[Client A] -->|wss| GW[Edge Gateway]
  B[Client B] -->|wss| GW
  C[Client C] -->|wss| GW
  GW -->|route by docId - consistent hashing| S1[Doc Session Server docs 0..n]
  GW --> S2[Doc Session Server other docs]
  S1 -->|append ops| L[(Oplog store - Bigtable/Spanner)]
  S1 -->|every ~1000 revs| SN[(Snapshot blobs)]
  S1 -.->|lossy pub/sub| P[Presence fan-out]
  CP[Control plane: ACLs, doc metadata] --> S1
```

**The OT flow** (Jupiter model, used by Docs/Etherpad/ShareDB): the client applies its op locally at once, sends it with `baseRev`, and buffers further keystrokes. The server transforms the incoming op against every op it committed after `baseRev`, appends the transformed op as the next revision, and broadcasts it. Clients receiving a remote op transform it against their own unacked ops before applying — the classic **diamond**: both sides apply "the other op, transformed," and the transform property TP1 `apply(apply(S,a), b′) = apply(apply(S,b), a′)` guarantees they meet at the same state.

```mermaid
sequenceDiagram
  participant Alice
  participant Server as Sequencer (rev 100)
  participant Bob
  Alice->>Alice: insert("s"@3) applied locally
  Bob->>Bob: delete(@0) applied locally
  Alice->>Server: submit ins("s"@3) baseRev=100
  Bob->>Server: submit del(@0) baseRev=100
  Server->>Server: commit ins@3 as rev 101
  Server->>Server: transform del@0 against ins@3 → del@0, commit rev 102
  Server-->>Bob: rev101 ins("s"@3) → Bob transforms vs pending del → ins("s"@2)
  Server-->>Alice: ack 101; rev102 del(@0)
  Note over Alice,Bob: Both converge to "ats" — Alice's "s" still follows "t"
```

Transform functions must cover every op-type pair — `T(ins,ins)`, `T(ins,del)`, `T(del,del)`, plus attribute ops. `T(ins,ins)` at the same index needs a deterministic tie-break (e.g., site ID) so both sides order identically. **Undo** must be collaborative: undo inverts *your own* last op, transformed against everything committed since — otherwise undo after a collaborator's edit corrupts the doc.

**CRDT alternative** (RGA / Yjs-style YATA): each insert references the ID of its left neighbor at insertion time; concurrent inserts after the same neighbor are ordered by a deterministic ID rule. Because positions are identities rather than integers, ops commute — no transform, no central sequencer required, merges work peer-to-peer and offline by design. The costs: per-character metadata, tombstones that only a coordinated GC can reclaim, and interleaving anomalies in naive implementations (two users' concurrently-typed words shuffling character-by-character — solved by origin-tracking in YATA/RGA).

> **Interview tip:** State the sequencer decision explicitly: "I'll use OT with a single server-side sequencer per doc, because with a total order I only need client-vs-server transforms — full peer-to-peer OT transform correctness (TP2) is notoriously hard and several published algorithms were later shown wrong." That one sentence signals real depth.

| Dimension | OT (Docs, Etherpad, ShareDB) | Sequence CRDT (Yjs, Automerge, Figma-ish) |
|---|---|---|
| Needs central sequencer | Yes — total order is the simplifier | No — ops commute; P2P and multi-master fine |
| Op size / doc overhead | Tiny ops; snapshot = plain text | ID metadata per char; tombstones until GC |
| Offline / long-fork merge | Transform long chains server-side; complex | Native — just exchange missing ops |
| Correctness burden | Transform-pair proofs (TP1; TP2 if no sequencer) | Merge is commutative by construction |
| Undo, rich text | Mature, well-trodden | Harder; solved in Yjs/Peritext but subtle |
| Best fit | Server-centric SaaS editor (this problem) | Offline-first, P2P, plugin/embedded editors |

## Deep Dives & Bottlenecks

**Offline sync and conflict UX.** An hour offline ≈ 3,600 unacked ops against a doc that moved 5,000 revisions. Mechanically it works — OT: server transforms the client's chain against the concurrent suffix (compose the client's ops first to keep it O(client-ops × server-ops) manageable; CRDT: trivially merge). The real problem is **product**, not math: two people rewriting the same paragraph converge to interleaved garbage that is "correct" and useless. Ship a diff-review UX for long-fork merges (Docs shows suggested-edit-style conflict review) and cap offline age — beyond retention of full-resolution history, force fork-as-copy.

> **Pitfall:** "CRDTs solve offline sync" is a half-truth candidates get burned on. CRDTs guarantee *convergence*, not *semantic sensibleness*. No algorithm knows both users rewrote the same sentence with different intents. Say this before the interviewer does.

**Permissions changing mid-session.** ACLs live in the control plane, but enforcement must happen at the session server on **every op**, not at connect time. On revoke: control plane pushes an ACL update to the doc's session server → server flips the connection to read-only (or drops it), and rejects in-flight ops that arrive after the flip. Race window: ops the demoted editor submitted before the revoke landed are legitimate (they were authorized at their `baseRev`); accept those, reject after. Never rely on client-side hiding — the WebSocket is an API.

**Very large documents.** A 500-page doc breaks three things: initial load (MBs of snapshot), transform cost against big offsets, and memory per session. Fix with **block sharding**: model the doc as a tree of blocks (chapters/paragraphs), lazy-load blocks in the viewport, scope ops to a block, and keep per-block oplogs. Cross-block ops (drag a section) become a small transaction of block-level ops. This is also the natural road to Notion's model — block-structured docs where sequence-merge only happens within a block's text.

**Hot document, 100+ participants.** Sequencer ingest is fine (100 ops/sec) but broadcast is O(participants × op-rate) and presence is worse. Split roles: writers hold the full OT session; the long tail of **viewers** get batched, coalesced diffs (e.g., 200 ms ticks) via a fan-out tier of read-only relays subscribed to the sequencer. Presence goes on a separate lossy channel, throttled and latest-wins, never through the oplog.

**Session server failure.** All state is recoverable: acknowledged ops are durable in the oplog *before* the ack is sent (write-ahead). On crash, gateway reassigns the doc (consistent hashing / lease in the control plane), the new server loads snapshot + oplog suffix, clients reconnect with `lastSeenRev` + unacked ops (idempotent via `clientSeq`). Guard against split-brain: the oplog append is fenced by a per-doc lease/epoch token so a zombie old server's writes are rejected — two sequencers for one doc is the one unrecoverable sin.

> **Deep dive:** Why did Figma choose CRDT-ish and Docs choose OT? Figma's document is a tree of objects with last-writer-wins properties — no text-sequence merging, so they took CRDT convergence *without* tombstone-heavy sequence types, and still kept a central server (which lets them GC and simplify). Docs is dominated by text sequence edits with a guaranteed-online server — OT's tiny ops and plain-text snapshots win. The lesson to say out loud: pick the algorithm per data shape, not by fashion.

## Trade-offs

- **OT + central sequencer vs CRDT + multi-master:** chose OT — simplest correct thing given we control the server; accepted cost: every edit round-trips one home region, offline merges are server-side work, and the sequencer is a per-doc availability chokepoint (mitigated by fast failover).
- **Optimistic local apply vs server-confirmed:** optimistic is non-negotiable for typing feel; cost is client-side transform logic and rare visible "shift" when concurrent remote ops land.
- **Character ops vs block locking:** section locks would eliminate merge logic but wreck the flagship UX ("two people, one paragraph"); we pay algorithmic complexity for it.
- **Full keystroke history vs compaction:** per-keystroke history forever is ~700× text size; compaction trades away fine-grained old history for bounded storage.
- **Durability before ack vs latency:** fsync-to-oplog before ack adds ~5–10 ms; we pay it because replaying a "lost" acked edit is a trust-destroying failure.

## Interview Follow-up Questions

**"Two users insert at the same offset simultaneously — walk both ops through."** Both submit with the same `baseRev`. Server commits Alice's `ins("x"@5)` as rev N; Bob's `ins("y"@5)` transforms against it — same-position tie broken deterministically (e.g., by site ID), say to `ins("y"@6)` — committed as N+1. Bob meanwhile transforms Alice's incoming op against his pending op with the mirrored tie-break, so both replicas order "x" before "y". TP1 guarantees the states match.

**"Why route all edits for a doc through one server? What does it cost?"** A single sequencer yields a total order, reducing OT to client-vs-server transforms — avoiding the TP2 correctness swamp of decentralized OT. Costs: cross-region editors eat the round-trip to the doc's home region; the server is a per-doc SPOF needing lease-fenced failover; one hyper-hot doc can't be write-scaled horizontally.

**"How does undo work when others edited after you?"** Undo is per-user: invert your own last op, then transform the inverse against every op committed since, and submit it as a new op. Global stack-pop undo would revert other people's work and diverge replicas.

**"Why do CRDT deletes leave tombstones?"** A concurrent remote op may reference the deleted element's ID as its position anchor. Physically removing it would make that op unresolvable. Tombstones keep identity resolvable; they're GC'd only once you can prove no live replica can still reference them (version-vector horizon or a central-server checkpoint — Yjs GCs aggressively because it can coordinate).

**"Cursor positions are offsets — how do they survive remote edits?"** Presence messages carry `(rev, offset)`; each client transforms remote cursors through subsequent ops exactly like an op (insert before cursor shifts it right). In CRDTs it's cleaner: anchor the cursor to a character ID. Presence is lossy/ephemeral — never persisted, latest-wins.

**"A client's WebSocket drops for 30 s — what exactly happens on reconnect?"** Client reconnects with `lastAppliedRev` and its unacked op queue. Server streams ops `lastAppliedRev+1..head`; client transforms its queue against them, reapplies, resubmits with original `clientSeq` values so server-side dedupe kills duplicates from acks lost in flight.

**"How would you support 1,000 read-only viewers on a live doc?"** Don't give viewers OT sessions. A relay tier subscribes to the sequencer's broadcast, coalesces ops into ~200 ms batched diffs, and fans out over plain pub/sub; viewers apply diffs without transform logic. Promotion to editor = open a real session at current head.

## Resources

- [High-latency, low-bandwidth windowing in the Jupiter collaboration system (Nichols et al., 1995)](https://dl.acm.org/doi/10.1145/215585.215706) — the paper behind the client/server OT model Docs and every modern OT editor use; short and readable.
- [Operational Transformation visualization](https://operational-transformation.github.io/) — interactive diamond-diagram walkthrough; the fastest way to make transforms click before an interview.
- [How Figma's multiplayer technology works](https://www.figma.com/blog/how-figmas-multiplayer-technology-works/) — a real team explaining why they went CRDT-inspired-but-centralized instead of OT or pure CRDTs; perfect trade-off talk material.
- [CRDTs are the future — Joseph Gentle](https://josephg.com/blog/crdts-are-the-future/) — written by an ex-Google-Wave OT engineer; the most honest OT-vs-CRDT comparison you'll find.
- [5000x faster CRDTs: An adventure in optimization — Joseph Gentle](https://josephg.com/blog/crdts-go-brrr/) — shows how sequence-CRDT metadata overhead is engineered away (run-length IDs, B-trees); ammunition for the "CRDTs are too heavy" pushback.
- [Yjs internals documentation](https://docs.yjs.dev/api/internals) — how a production sequence CRDT (YATA) actually encodes items, tombstones, and deltas.
- [Collaborative editing in CodeMirror — Marijn Haverbeke](https://marijnhaverbeke.nl/blog/collaborative-editing-cm.html) — a working editor author on the practical middle ground between OT and CRDT.
- [ShareDB](https://github.com/share/sharedb) — production open-source OT backend (Jupiter-style); reading its protocol docs is a concrete reference for the session API above.
