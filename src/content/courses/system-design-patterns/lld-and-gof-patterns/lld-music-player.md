---
title: "LLD: Music Player (Spotify-style)"
description: "Playback engine object model: catalog vs playback entities, the player State machine, Strategy-driven shuffle/repeat, queue vs playlist, and observer-driven now-playing."
order: 22
status: complete
chapterType: problem
difficulty: intermediate
tags: [lld, state-pattern, strategy-pattern, observer-pattern, media]
companies: [Spotify, JioSaavn, Amazon, Gaana, Apple]
---

## Problem Statement

Design the **client-side object model of a music player** (think Spotify / Apple Music / JioSaavn): a catalog of songs, albums, artists, and playlists; a playback engine with play/pause/next/previous/seek; a **play queue** distinct from playlists; and **shuffle / repeat** behavior — all wired so that new play-orders and new player states drop in without rewriting the core.

This is a design-heavy LLD, not a DSA puzzle. The interviewer is watching for two things: (1) do you cleanly separate **catalog entities** (immutable-ish library data) from **playback entities** (mutable session state), and (2) do you reach for the **State** pattern for the player lifecycle and the **Strategy** pattern for play order — the two textbook patterns this problem was designed to elicit.

> **Interview tip:** Draw the boundary first: "Song/Album/Artist/Playlist are catalog — shared, read-mostly. The queue, the current index, shuffle order, and player state are per-session and mutable. I'll keep those in a `PlaybackSession` so the catalog stays clean." That single sentence frames the whole design.

## Functional Requirements

- **Transport controls:** `play`, `pause`, `resume`, `stop`, `next`, `previous`, `seek(position)`.
- **Play contexts:** start playback from a song, an album, a playlist, or an artist's top tracks. The chosen context seeds the queue.
- **Queue:** an **up-next queue** the user explicitly adds to, layered over the **context queue** derived from what they pressed play on. User-queued tracks play before the context resumes.
- **Play modes:** shuffle (on/off) and repeat (off / repeat-one / repeat-all), independently toggleable mid-playback.
- **Playlist CRUD:** create, rename, reorder, add/remove tracks; optional folder nesting.
- **Now-playing + history:** expose the current track and a back-stack of played tracks; the UI, lock screen, and scrobbler all observe changes.
- **Search** across the catalog by title/artist/album.

## Non-Functional Requirements

- **No illegal state transitions** — you cannot `seek` while `Stopped`, cannot `next` past end without a repeat rule. The player is a **finite state machine**, and illegal transitions are rejected, not crashed.
- **Open/closed play order** — adding "smart shuffle" or "DJ mode" must not touch the player core (Strategy).
- **Decoupled UI updates** — components refresh via observation, not polling.
- **Deterministic previous** in shuffle — pressing back returns the *actually-played* previous track, not a fresh random one.

## Capacity Estimation

For LLD this heading is **Scale & Constraints** — the challenge is state-space complexity, not data volume.

```
Library ............ ~10k songs cached client-side
  Song metadata .... ~300 bytes each  -> ~3 MB, trivial
Queue depth ........ tens to low hundreds of entries
History buffer ..... bounded ring, e.g. last 100 tracks
Shuffle order ...... one permutation array, |context| ints
Player states ...... 4-5 (Stopped/Playing/Paused/Buffering/Ended)
Transport events ... a handful of controls x state = the real matrix
```

- **Memory is a non-issue**; the design cost is the **state × event matrix** and getting shuffle's previous-button semantics right.
- **Concurrency:** the audio engine runs on its own thread and fires "track ended" callbacks; those must be marshaled to mutate session state safely, or you get races between a user pressing `next` and the engine auto-advancing.
- **Object counts:** exactly one active `PlaybackSession`; catalog entities are shared and referenced, never copied into the queue (queue holds references/ids).

## API Design

```java
interface MusicPlayer {                       // Facade over engine + session
    void play(PlayContext context, int startIndex);
    void pause();
    void resume();
    void stop();
    void next();
    void previous();
    void seek(Duration position);

    void setRepeat(RepeatMode mode);           // OFF | ONE | ALL
    void setShuffle(boolean on);

    void addToQueue(Song song);                // user up-next
    void playNext(Song song);                  // jump the queue

    Optional<Song> nowPlaying();
    List<Song> upNext();
    void addObserver(PlayerObserver o);        // UI / lockscreen / scrobbler
}

// Pluggable play order:
interface PlaybackStrategy {
    int nextIndex(int current, int size);      // -1 => end of context
    int previousIndex(int current, int size);
    void onContextChanged(int size);           // reshuffle hook
}
```

Signature choices to defend:
- `play(context, startIndex)` takes a **context object** (album/playlist/artist wrapper) rather than a raw list, so the session remembers *where* playback came from for "go to album."
- `playNext` vs `addToQueue` are separate because "play next" inserts at the front of the user queue while "add to queue" appends — a real product distinction.
- Observers register on the player; transport methods return `void` and *notify*, they don't return new state to poll.

## Data Model

```mermaid
classDiagram
    class Song {
        +String id
        +String title
        +Duration length
        +String artistId
        +String albumId
    }
    class Album {
        +String id
        +String title
        +List~Song~ tracks
    }
    class Artist {
        +String id
        +String name
        +List~Album~ albums
    }
    class Playlist {
        +String id
        +String name
        +List~Song~ songs
        +add(Song) void
        +reorder(int, int) void
    }
    class PlayContext {
        <<interface>>
        +tracks() List~Song~
        +sourceLabel() String
    }
    class PlayQueue {
        -Deque~Song~ userQueue
        -List~Song~ contextQueue
        -int contextIndex
        +poll(PlaybackStrategy) Song
        +addUser(Song) void
    }
    class PlaybackSession {
        -PlayQueue queue
        -Deque~Song~ history
        -RepeatMode repeat
        -boolean shuffle
        +current Song
    }
    class MusicPlayer {
        -PlayerState state
        -PlaybackStrategy strategy
        -AudioEngine engine
    }
    class PlayerState {
        <<interface>>
        +play(ctx) void
        +pause() void
        +next() void
    }
    class PlaybackStrategy {
        <<interface>>
        +nextIndex(int,int) int
    }
    class AudioEngine {
        <<interface>>
        +load(Song) void
        +start() void
        +pause() void
    }
    Album *-- Song
    Artist *-- Album
    Playlist o-- Song
    PlayContext <|.. Playlist
    PlayContext <|.. Album
    MusicPlayer *-- PlaybackSession
    MusicPlayer o-- PlayerState
    MusicPlayer o-- PlaybackStrategy
    MusicPlayer o-- AudioEngine
    PlaybackSession *-- PlayQueue
```

> **Pitfall:** A **playlist is not a queue.** A playlist is durable, user-owned catalog data you can edit and share. The queue is ephemeral session state seeded *from* a context. Editing a playlist while it's playing must not silently rewrite the live queue (and vice versa). Modeling them as the same class is the most common design smell in this problem.

## High-Level Design

Three collaborators, each a well-known pattern:

**1. Player lifecycle → State pattern.** The player delegates every transport call to its current `PlayerState` object. `Playing.pause()` transitions to `Paused`; `Stopped.pause()` is a no-op (or throws). This replaces a swamp of `if (state == PLAYING && ...)` guards with polymorphism, and makes illegal transitions structurally impossible — a state simply doesn't implement the move it forbids.

```mermaid
stateDiagram-v2
    [*] --> Stopped
    Stopped --> Buffering : play()
    Buffering --> Playing : loaded
    Playing --> Paused : pause()
    Paused --> Playing : resume()
    Playing --> Buffering : next() / previous()
    Playing --> Ended : track finished, no repeat
    Ended --> Buffering : next() with repeat-all
    Ended --> Stopped : queue exhausted
    Paused --> Stopped : stop()
    Playing --> Stopped : stop()
```

**2. Play order → Strategy pattern.** `PlaybackStrategy` computes the next/previous index. `SequentialStrategy` returns `current+1`; `ShuffleStrategy` walks a precomputed Fisher-Yates permutation; `RepeatOneStrategy` returns `current`. Toggling shuffle swaps the strategy object; the player core never changes. Adding "smart shuffle" is a new class.

**3. Now-playing fan-out → Observer pattern.** The player is a subject; the UI, lock-screen widget, Discord/rich-presence, and the scrobbler are observers notified on every track change and state change. No component polls.

| Pattern | Role here | Cross-reference |
| --- | --- | --- |
| **State** | Player lifecycle (Playing/Paused/Stopped/Buffering/Ended) | [Behavioral Patterns II — State](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-ii/) |
| **Strategy** | Play order (sequential/shuffle/repeat) | [Behavioral Patterns I — Strategy](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-i/) |
| **Observer** | Now-playing fan-out to UI/scrobbler | [Behavioral Patterns I — Observer](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-i/) |
| **Facade** | `MusicPlayer` hides engine + session + strategy | [Structural Patterns I — Facade](/courses/system-design-patterns/lld-and-gof-patterns/structural-patterns-i/) |
| **Composite** | Playlist folders (playlist-of-playlists) | [Structural Patterns II — Composite](/courses/system-design-patterns/lld-and-gof-patterns/structural-patterns-ii/) |
| **Decorator** | Crossfade / replay-gain wrapping `AudioEngine` | [Structural Patterns I — Decorator](/courses/system-design-patterns/lld-and-gof-patterns/structural-patterns-i/) |

## Deep Dives & Bottlenecks

### Queue semantics — what `next()` drains

The `PlayQueue` holds two logical layers: the **user queue** (explicit "add to queue") and the **context queue** (the album/playlist you pressed play on). `next()` drains the user queue first; only when it's empty does it advance the context via the current strategy.

```
next():
  if userQueue not empty:  return userQueue.poll()
  else:                    return contextQueue[ strategy.nextIndex(contextIndex, size) ]
```

This is exactly Spotify's behavior: songs you queued jump ahead, then playback returns to where the album left off. State the drain order explicitly — interviewers probe it.

### Shuffle correctness — the interview's favorite trap

Naive shuffle = "pick a random track each `next()`." It's wrong: it repeats tracks before exhausting the list, and `previous()` can't retrace. The correct model:

- **Precompute a Fisher-Yates permutation** of the context's indices when shuffle turns on. `next()` walks this array in order — every track plays exactly once before any repeats.
- **`previous()` uses a history stack, not reverse order.** Push each played track onto `history`; `previous()` pops it. This makes back deterministic regardless of shuffle, and correctly handles user-queued tracks in the back-stack.
- **Toggling shuffle mid-playback** re-permutes the *remaining* tracks while pinning the current one at the new front, so the song playing now doesn't jump.

> **Deep dive:** Spotify famously *rewrote* its shuffle because pure Fisher-Yates *felt* non-random — true randomness clusters same-artist tracks together. Their production shuffle spreads tracks by the same artist evenly across the timeline (a dithering / spacing algorithm). Mention this: it shows you know "correct" and "feels correct" diverge, and it's a clean Strategy swap — `EvenSpreadShuffleStrategy` is just another implementation.

### The engine callback race

The `AudioEngine` runs on its own thread and fires `onTrackEnded`. If the user hits `next()` at the same instant, two threads both try to advance. Guard session mutation behind the player's single-threaded event loop (marshal engine callbacks onto it) or a lock, so "track ended" and "user pressed next" serialize and you don't skip two tracks.

### Extension points

- **Gapless playback / prefetch:** `AudioEngine` exposes `preload(nextSong)`; the player asks the strategy for `peekNext()` and preloads during the current track. A prefetch seam, not a core change.
- **Crossfade:** a `CrossfadeAudioEngine` **decorator** wraps the real engine, overlapping the tail of one track with the head of the next — no player changes.
- **Offline downloads:** a `DownloadState` per song (NONE/DOWNLOADING/AVAILABLE) on the catalog side; the engine's source resolver prefers local files.
- **Collaborative "party" queue:** the `PlayQueue` becomes a shared, server-synced object; local ops become optimistic mutations reconciled against the server.
- **Resume after restart:** persist a `PlaybackSession` snapshot (context id, index, position, shuffle seed, repeat) — a **Memento** — and rehydrate on launch.

## Trade-offs

| Decision | Option A | Option B | When to pick |
| --- | --- | --- | --- |
| Player lifecycle | State pattern (one class per state) | Enum + guard conditions | State for 4+ states and rich transitions; enum for a trivial 2-state toggle |
| Shuffle order | Precomputed permutation (stable prev/next) | Lazy random pick per `next()` | Precompute — required for deterministic previous and no early repeats |
| Playlist vs queue | Separate types | One reusable list class | Separate — different lifecycles, ownership, and edit semantics |
| Previous button | History stack | Reverse-iterate current order | History stack — the only correct answer under shuffle + user queue |
| UI updates | Observer push | Poll `nowPlaying()` | Observer — decoupled, no wasted refresh |
| Playlist nesting | Composite (folders) | Flat list | Composite only if the product supports folders |
| Crossfade / effects | Decorator on engine | Flags inside the player | Decorator — keeps player core closed to modification |

## Interview Follow-up Questions

1. **Why State over an enum with `if` checks?**
   With 4-5 states and many transport events, guards explode combinatorially and illegal transitions leak through. State makes each transition a method on a state object; a forbidden move simply isn't implemented, so it's impossible by construction and trivially extensible.

2. **Pressing previous in shuffle — what should happen?**
   Return the track that *actually just played*, via a history stack you pop — never a fresh random pick and never reverse-index order. This is deterministic and also correctly retraces user-queued tracks.

3. **User adds a song to the queue mid-album — where does it play?**
   Into the user queue, which `next()` drains before resuming the context queue. "Play next" inserts at the queue front; "add to queue" appends.

4. **Add smart/DJ shuffle without touching the player.**
   New `PlaybackStrategy` implementation; the player just swaps the strategy object. That's the whole point of putting play order behind Strategy.

5. **The engine's auto-advance races with the user pressing next.**
   Marshal engine callbacks onto the player's single event loop (or lock session mutation) so "track ended" and "user next" serialize — otherwise you skip two tracks or corrupt the index.

6. **Model gapless playback and crossfade.**
   Gapless: `preload(peekNext())` during the current track. Crossfade: a Decorator around `AudioEngine` overlapping track boundaries — neither requires changing the player core.

7. **Resume the exact session after the app is killed.**
   Persist a Memento of the session (context id, index, position, shuffle seed, repeat mode) and rehydrate on launch; the shuffle *seed* recreates the same permutation.

8. **Repeat-one vs repeat-all vs off — where does that logic live?**
   In the strategy / session, not the player. Repeat-one is a strategy returning `current`; repeat-all wraps the index modulo size; off returns -1 at the end, driving the state machine to `Ended`.

## Resources

- **Spotify Engineering — "How to shuffle songs?"** — the canonical write-up on why pure Fisher-Yates feels non-random and the even-spread algorithm they shipped instead. Perfect "correct vs feels-correct" story.
- **refactoring.guru — State pattern** — clean State machine walkthrough; maps directly onto the player lifecycle here.
- **refactoring.guru — Strategy pattern** — the swappable-algorithm model behind shuffle/repeat.
- **Mike Bostock — "Fisher–Yates Shuffle" (visual explainer)** — proves why the classic algorithm is unbiased and O(n), and where naive shuffles go wrong.
- **awesome-low-level-design (music player solutions)** — reference class breakdowns and interview variations to compare your model against.
- **Design pattern refreshers:** [Behavioral Patterns I](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-i/) (Strategy, Observer) and [Behavioral Patterns II](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-ii/) (State) for the two patterns this problem is built to test.
