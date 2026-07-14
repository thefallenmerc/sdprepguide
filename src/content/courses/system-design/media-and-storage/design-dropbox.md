---
title: "Design Dropbox"
description: "File sync at scale: content-defined chunking, block-level dedup, delta sync protocol, metadata/block store split, and conflict resolution that never loses data."
order: 3
status: complete
chapterType: problem
difficulty: advanced
tags: [file-sync, chunking, dedup, metadata, delta-sync]
companies: [Dropbox, Google, Microsoft, Apple, Atlassian]
---

## Problem Statement

Design a file-hosting and sync service: a user drops a file into a folder on one device and it appears on their other devices — and on collaborators' devices — within seconds, correctly, even after offline edits, crashes, and concurrent modification.

The pivotal insight interviewers look for: **this is two systems with opposite scaling profiles glued together**. File *content* is large, immutable once written, cache-friendly, and cheap to store cold — a block problem. File *state* (names, folder trees, versions, who-has-what) is small, hot, transactional, and consistency-critical — a metadata problem. Dropbox literally split these into different storage systems (sharded MySQL for metadata, Magic Pocket / S3 for blocks). Candidates who design one blob-store-with-a-database monolith miss the core of the problem.

The second differentiator is the **sync protocol**: a 10-byte edit to a 2 GB file must not re-upload 2 GB. Everything interesting — chunking, rolling hashes, dedup, delta sync — exists to serve that requirement.

## Functional Requirements

- Upload, download, edit, delete, and rename files; changes propagate automatically to all of the user's devices.
- Shared folders: multiple users sync the same namespace with permissions (viewer/editor/owner).
- Offline edits sync on reconnect; **conflicting edits are never silently lost**.
- Version history: restore any file to a previous version within a retention window (e.g. 30/180 days).
- Selective sync: a client can exclude subtrees from local disk while keeping them in the cloud.

Out of scope (say so explicitly): document preview/thumbnailing, full-text search, real-time co-editing (that's a [collaborative editor](/courses/system-design/messaging-and-realtime/design-a-collaborative-editor/) problem — OT/CRDTs, not file sync).

## Non-Functional Requirements

- **Durability over everything: 11 nines.** Losing a customer's file is the one unforgivable failure. Availability can dip (sync retries later); durability cannot.
- **Bandwidth-efficient**: small edits move deltas, not whole files; sync must be usable on metered mobile links.
- **Sync latency**: seconds (2–10 s end-to-end) for the online case — fast enough to feel live, not a hard real-time bound.
- **Consistency**: metadata commits are strongly consistent per namespace (a device never sees version N+1's block list with version N's name). Cross-device propagation is eventually consistent.
- Scale targets for this design: 500 M registered users, 100 M daily-active devices, ~10 GB stored per user on average.

## Capacity Estimation

Work the numbers for both planes separately — that's the point of the split.

**Block storage (the big, cold plane):**

- 500 M users × 10 GB average = **5 EB logical**.
- Cross-user dedup + compression: installers, media libraries, and shared team files repeat heavily; assume ~35% savings → **~3.3 EB physical** before replication; ×~1.5 with erasure coding (e.g. 6+3 Reed–Solomon, not 3× replication — at exabyte scale the difference is hundreds of PB).

**Chunk metadata (the small, hot plane):**

- 4 MB chunks: 10 GB/user ÷ 4 MB = **2,560 chunks/user** → 500 M × 2,560 ≈ **1.3 trillion chunk references**.
- Per reference: SHA-256 (32 B) + file id, offset index, refcount ≈ 100 B → **~130 TB of chunk metadata**. Far too big for one MySQL — this single line of arithmetic justifies sharding the metadata tier by namespace.

**Metadata QPS:**

- 100 M active devices × ~50 metadata ops/day (commits, list-changes, stat) = 5 B ops/day ≈ **58 K QPS average, ~175 K QPS peak** (×3 diurnal). Tiny payloads, latency-sensitive — a cache-fronted sharded SQL tier handles this; an object store never could.

**Delta-sync bandwidth savings (the money slide):**

- Edited-file case: user edits a 25 MB PowerPoint, changing ~2%. Full-file upload: 25 MB. Chunked delta: ~2 changed 4 MB chunks = 8 MB (fixed chunking, no insertions) or ~1 MB with sub-chunk rolling-hash deltas — **3–25× less upload**.
- Fleet-wide: 100 M devices × 100 MB modified/day = 10 PB/day naive. At an observed ~10× delta+dedup reduction → 1 PB/day ≈ **~90 Gbps average ingest** instead of ~900 Gbps. Delta sync is not an optimization; it's what makes the ingest bill and users' upload links survivable.

## API Design

Two API families, mirroring the two planes.

**Block service (content-addressed, dumb, cacheable):**

```
POST /blocks/check          body: { hashes: [sha256...] }   → { missing: [sha256...] }
POST /blocks/{sha256}       body: chunk bytes (≤4 MB)       → 200
GET  /blocks/{sha256}                                       → chunk bytes
```

`check` is the dedup gate: the client hashes locally and only uploads chunks the server doesn't already have.

**Metadata service (transactional):**

```
POST /files/commit    { ns_id, path, block_list: [sha256...], size, mtime,
                        parent_version }                     → { version } | 409 conflict
GET  /changes         ?ns_id=...&cursor=...                  → { entries[], new_cursor }
GET  /notify/longpoll ?ns_ids=...&timeout=60s                → { changed_ns_ids[] } | 204
```

`commit` is compare-and-swap on `parent_version` — the concurrency-control heart of the system. `changes` is a cursor-based journal read, so clients resume after any disconnect without a full re-scan.

> **Interview tip:** Say out loud that `commit` only succeeds after all referenced blocks exist. That ordering (blocks first, metadata second) is what makes a half-finished upload invisible instead of a corrupt file.

## Data Model

**A file is metadata pointing at an ordered list of content-addressed chunks:**

```
namespaces(ns_id, owner, type)                  -- a user root or a shared folder
files(ns_id, path, version, block_list[],       -- block_list = ordered sha256s
      size, mtime, is_deleted)
file_journal(ns_id, journal_id, path, version,  -- append-only per-namespace log;
      block_list[], device_id, ts)              -- cursors point into this
blocks(sha256, storage_pointer, refcount, size) -- content-addressed store index
shares(ns_id, user_id, role)                    -- viewer | editor | owner
```

Key decisions:

- **Namespaces, not one giant tree.** A shared folder is its own namespace mounted into each member's view. Sharding key = `ns_id`, so a team's hot folder lives on one shard and commits to it are single-shard transactions.
- **`file_journal` is append-only.** Version history and the `changes` cursor both fall out of it for free; deletes are just journal entries with `is_deleted`, enabling restore.
- **Blocks are immutable and refcounted.** Editing a file writes new chunks and a new block list; old chunks are garbage-collected when refcount hits zero *and* the retention window expires.

## High-Level Design

```mermaid
flowchart LR
  subgraph Client["Client (each device)"]
    W[FS watcher] --> CH[Chunker + SHA-256]
    CH --> SDB[(Local sync DB<br/>journaled SQLite)]
  end
  CH -->|check / upload chunks| BS[Block service]
  BS --> OS[(Object store<br/>Magic Pocket / S3)]
  SDB -->|commit block list| MS[Metadata service]
  MS --> MDB[(Sharded MySQL<br/>by namespace)]
  MS -->|journal event| NS[Notification service]
  NS -->|long-poll wakeup| D2[Other devices]
  D2 -->|GET /changes since cursor| MS
  D2 -->|GET missing blocks| BS
```

**Upload path (device A):** the watcher detects a change → chunker splits the file and hashes chunks → `POST /blocks/check` → upload only missing chunks → `commit` the new block list with `parent_version`. **Download path (device B):** notification wakes B → B pulls the journal since its cursor → diffs block lists against local state → fetches only chunks it lacks → assembles the file, then atomically renames it into place.

The full protocol, including the CAS commit:

```mermaid
sequenceDiagram
  participant A as Device A
  participant B as Block service
  participant M as Metadata service
  participant N as Notifier
  participant D as Device B
  A->>A: watcher fires; CDC chunk + hash file
  A->>B: check([h1..h9])
  B-->>A: missing = [h4]
  A->>B: upload h4 (compressed, encrypted)
  A->>M: commit(path, [h1..h9], parent_version=12)
  M-->>A: version=13 (CAS ok)
  M->>N: journal event ns=42
  N-->>D: long-poll returns: ns 42 changed
  D->>M: changes(ns=42, cursor)
  M-->>D: v13: block_list=[h1..h9]
  D->>D: diff vs local: need h4
  D->>B: get(h4)
  D->>D: assemble in temp file, fsync, atomic rename
```

**Notification: long poll vs push.** Dropbox uses HTTP long polling (60 s timeout, immediate re-poll) rather than persistent push sockets: it traverses corporate proxies and NAT reliably, servers stay stateless behind ordinary load balancers, and the notifier can be a thin tier that only says *"something in namespace X changed"* — clients then pull details from the journal. Persistent WebSocket push saves one RTT and idle reconnect churn but costs connection-state management for 100 M devices. For file sync (seconds-scale latency budget), long poll's operational simplicity wins; for a chat app it wouldn't.

## Deep Dives & Bottlenecks

**Fixed vs content-defined chunking (CDC).** Fixed 4 MB chunks are cheap and fine for append-only or in-place edits. Their failure mode is *insertion*: add one byte at the start of a 2 GB file and every chunk boundary shifts — all 512 chunks re-hash differently and re-upload. CDC (rolling hash — Rabin fingerprint or FastCDC's gear hash — declares a boundary wherever `hash(window) mod 2^k == 0`) makes boundaries a function of *content*, so an insertion only disturbs the one or two chunks around the edit; boundaries downstream re-synchronize. Cost: ~2–4× more CPU per byte than fixed splitting and variable chunk sizes (bounded by min/max, e.g. 2–8 MB). For a sync product whose whole value is cheap edits, CDC wins; Dropbox additionally runs rsync-style rolling-hash *deltas within* changed chunks to shrink uploads further.

**Global vs per-user dedup.** Deduping across all users maximizes savings (popular installers stored once) but opens a side channel: `check` answering "already have it" for a hash confirms *someone* has that exact content — usable to probe whether a leaked document exists on the service, and it breaks per-user encryption keys. Per-user (or per-team) dedup scopes the hash index by account: smaller savings, no cross-tenant leak, client-side encryption stays possible. Modern Dropbox dedups within trust boundaries; say the trade-off explicitly.

> **Pitfall:** Proposing "hash the whole file and dedup file-level only." It's a valid first cut (and cheap), but it forfeits delta sync entirely — one changed byte re-uploads the whole file — and the interviewer will drive you into chunking anyway. Lead with chunk-level.

**Conflict handling: rename-and-keep-both.** Two devices edit the same file offline; both come back and `commit` with `parent_version=12`. The first CAS wins and becomes v13. The loser's commit returns 409; the client then saves its local content as a *new file* — `report (Priya's conflicted copy 2026-08-16).docx` — and downloads the winner. No merge, no last-writer-wins. Rationale: the sync layer can't semantically merge a .docx or a .sqlite, LWW silently destroys someone's work (violating the durability creed), and a visible conflicted copy converts a data-loss bug into a minor annoyance the *user* resolves. Deep-dive edge: directory-level conflicts (delete vs edit → resurrect the file; rename vs rename → keep both names) follow the same "preserve everything" rule.

**Client sync DB consistency (crash safety).** The client's local database (SQLite, WAL-journaled) maps paths → (version, block hashes, inode ids) and is the source of truth for "what have I already synced." Every mutation follows write-ahead discipline: record intent in the journal → do the filesystem operation (write temp file, fsync, atomic rename) → mark done. After a crash, replay the journal; any half-applied step is re-verified by re-hashing. Without this, a crash mid-download can convince the client a file is synced when the disk holds garbage — and it will happily *upload* that garbage everywhere. Dropbox's Nucleus rewrite (Rust) exists largely because the old engine's implicit state machine made these invariants untestable.

**LAN sync.** Devices on the same LAN discover each other (UDP broadcast + TLS with per-account certs) and fetch chunks peer-to-peer before hitting the WAN. Metadata still flows through the server — only *block transfer* is short-circuited. Office with 200 machines syncing a 1 GB shared design file: 1 upload + 199 LAN copies instead of 200 WAN downloads. Cuts server egress and makes sync feel instant; the invariant to state: **the server remains the commit authority — LAN is a cache path, never a consistency path.**

**Selective sync.** The client marks subtrees "cloud-only": journal entries for them update the local DB but skip block download. Hard part is the placeholder UX (files visible but not hydrated — OneDrive's Files On-Demand) and making sure a local delete of an unhydrated placeholder isn't misread as a real delete to propagate. This is a classic hot-partition saver too: a 2 TB team folder doesn't force 2 TB onto every member's laptop.

**Sharing & permissions.** Mounting a shared namespace into a user's root creates the one place the "tree per user" model breaks: permission checks must resolve *mount → namespace → role* on every metadata op, and unsharing must atomically unmount for all members while leaving their personal copies (if any) intact. Keep ACLs in the metadata plane (`shares` table), enforce at the metadata service; block service stays ACL-free because chunk hashes are unguessable capability tokens *only if* dedup `check` is scoped per trust boundary (see above — the two deep dives interlock).

> **Deep dive:** Hot namespace problem — a 10,000-member company folder makes one `ns_id` (one shard) take every commit. Mitigations: per-namespace commit queue with batching (journal absorbs bursts), read replicas for `changes` reads, and splitting giant trees into multiple mounted namespaces.

## Trade-offs

| Decision | Chosen | Alternative | Why |
|---|---|---|---|
| Chunking | Content-defined (~4 MB avg) | Fixed 4 MB | Insertions shift fixed boundaries → full re-upload; CDC costs CPU but localizes edits |
| Dedup scope | Per trust boundary (user/team) | Global | Global saves more storage but leaks content-existence via hash probing; blocks client-side encryption |
| Conflicts | CAS + conflicted copy | Last-writer-wins / server merge | LWW loses data; merging arbitrary binaries is impossible; visible copies are user-resolvable |
| Metadata store | Sharded MySQL by namespace | One NoSQL store for everything | Commits need multi-row transactions + CAS per namespace; object storage semantics don't fit |
| Blocks | Immutable, content-addressed, erasure-coded | Mutable files in object store | Immutability makes caching, LAN sync, dedup, and versioning trivial; EC ≈ 1.5× vs 3× replication |
| Change delivery | Long-poll notify + cursor pull | WebSocket push with payloads | Stateless servers, proxy-friendly; thin "something changed" signal keeps notifier trivially scalable |

## Interview Follow-up Questions

**"A user edits 10 bytes in the middle of a 2 GB file — exactly what goes over the wire?"**
Client re-chunks (CDC keeps all boundaries except around the edit), `check` shows one ~4 MB chunk missing; with intra-chunk rolling-hash delta only a few KB of literal data + copy instructions upload, plus one small metadata commit. Roughly 10 KB–4 MB instead of 2 GB.

**"Two devices edit the same file offline — reconcile without losing either edit."**
Both commit with the same `parent_version`; CAS lets one win, the other gets 409 and materializes its version as a conflicted-copy file, then syncs the winner. Both contents survive; a human merges.

**"Why did Dropbox split metadata and blocks into different storage systems?"**
Opposite requirements: metadata is small, hot, transactional (CAS commits, journals) → sharded SQL; blocks are huge, immutable, throughput-bound → erasure-coded object store. Coupling them makes each fight the other's tuning; the split also lets LAN sync and CDN-style caching serve blocks without touching consistency.

**"How do you garbage-collect chunks safely with dedup and version history?"**
Refcount per chunk, decremented when a version ages out of retention; delete only at refcount 0 *after* the retention window, via an async sweeper with a tombstone delay. The dangerous race — a new commit referencing a chunk being GC'd — is closed by making `commit` bump refcounts transactionally before acknowledging.

**"A client's disk says one thing, its sync DB another, the server a third — who wins?"**
Server metadata is authoritative for remote state; the local *filesystem* is authoritative for user intent. The sync DB is a recoverable cache: on corruption, rebuild by re-hashing the disk and diffing against server journals. Never trust the DB over a re-hash after a crash.

**"How would you sync a 100 GB file?"**
Same protocol — chunking makes file size irrelevant to correctness: resumable by construction (upload chunks in any order, commit last), parallel chunk uploads for throughput, and only changed chunks on subsequent edits. The knobs are chunk parallelism and making the commit's block list (25 K hashes ≈ 800 KB) a pointer to a stored manifest rather than an inline array.

**"What breaks first at 10× users?"**
The metadata tier's hottest shards (giant shared namespaces) and the notification fan-out for popular teams. Blocks scale linearly (add object-store capacity); metadata scales only with resharding, journal batching, and moving `changes` reads to replicas.

## Resources

- [Rewriting the heart of our sync engine (Dropbox Tech Blog)](https://dropbox.tech/infrastructure/rewriting-the-heart-of-our-sync-engine) — why sync correctness is hard enough to justify a ground-up Rust rewrite; the best public writeup of client sync-DB invariants.
- [Inside the Magic Pocket (Dropbox Tech Blog)](https://dropbox.tech/infrastructure/inside-the-magic-pocket) — the block-store half: content-addressed immutable blocks, erasure coding, and why they left S3 at exabyte scale.
- [Streaming File Synchronization (Dropbox Tech Blog)](https://dropbox.tech/infrastructure/streaming-file-synchronization) — how block-level pipelining cuts sync latency; concrete numbers on the upload→notify→download path.
- [The rsync algorithm — Tridgell & Mackerras](https://rsync.samba.org/tech_report/) — the original rolling-hash delta paper; 10 pages that underpin every delta-sync answer you'll give.
- [FastCDC (USENIX ATC '16)](https://www.usenix.org/conference/atc16/technical-sessions/presentation/xia) — content-defined chunking made ~10× faster than Rabin; the modern answer to "isn't CDC too slow?"
- [How We've Scaled Dropbox — Kevin Modzelewski (talk)](https://www.youtube.com/watch?v=PE4gwstWhmc) — the early architecture evolution: metadata/block split, MySQL sharding, and the notification tier, from someone who built it.
