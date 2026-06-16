---
title: "LLD: Music Player (Spotify-style)"
description: "Playback engine object model: queues, playlists, shuffle/repeat strategies, and player state."
order: 22
status: stub
chapterType: problem
difficulty: intermediate
tags: [lld, state-pattern, strategy-pattern, media]
companies: [Spotify, JioSaavn, Amazon, Gaana]
---

## Problem Statement

- Design the client-side object model of a music player: library, playlists, a play queue, playback controls, and shuffle/repeat behavior.

## Functional Requirements

- Play/pause/next/previous/seek; play from song, album, playlist, or artist context; up-next queue with user-added tracks vs context tracks.
- Playlist CRUD; shuffle and repeat (off/one/all) modes; play history.

## Non-Functional Requirements

- Playback state machine with no illegal transitions; new play-order strategies (smart shuffle) addable without touching the player core.

## Capacity Estimation

- Client-scale sanity: 10k-song library, queue depth, history buffer — memory trivial; the design cost is state complexity, not data.

## API Design

- `play(context, startIndex)`, `pause()`, `next()`, `previous()`, `seek(position)`, `setShuffle(mode)`, `setRepeat(mode)`, `addToQueue(song)`, queue/history accessors.

## Data Model

- Class diagram outline: Song, Album, Artist, Playlist (Composite candidate for folders), PlayQueue (user queue + context queue), PlaybackSession, PlayerState.
- Separation: catalog entities vs playback entities.

## High-Level Design

- Key classes/interfaces: MusicPlayer (facade), PlayerState hierarchy (Playing, Paused, Stopped, Buffering — State pattern), PlaybackStrategy (sequential, shuffle, repeat-one/all — Strategy), PlayerObserver for UI/lock-screen updates, AudioEngine interface.
- Mermaid classDiagram: player-state-strategy relationships, queue composition, observer registrations.

## Deep Dives & Bottlenecks

- Shuffle correctness: Fisher-Yates over remaining tracks, no repeats until exhaustion, previous-button semantics in shuffle (history stack, not reverse-order).
- Queue semantics: user-queued tracks interleaving with context; what next() drains first.

## Trade-offs

- State pattern per playback state vs enum + guards; precomputed shuffle order (stable prev/next) vs lazy random pick (fresh but history-dependent).

## Interview Follow-up Questions

- 5-8 pushes: gapless playback/prefetch seam, offline downloads in the model, collaborative queue (party mode), crossfade as a decorator on AudioEngine, resuming session after app restart.

## Resources

- State/Strategy refreshers (refactoring.guru), Spotify engineering posts on shuffle (the "not random enough" story), awesome-low-level-design music player solutions, Fisher-Yates explainer.
