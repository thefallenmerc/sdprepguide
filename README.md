# sdprepguide

A free, fully static interview-prep learning platform for tech-lead / SDE-3 /
staff-level interviews. Four courses — **System Design**, **System Design
Patterns & Building Blocks**, **Tech Deep Dives**, and **DSA & DAA** — organized
as courses → modules → chapters, with progress tracking, per-chapter audio
narration, mermaid diagrams, and full-text search.

Built with [Astro 5](https://astro.build) content collections + Preact islands.
No backend: progress lives in `localStorage`, search runs on a
[Pagefind](https://pagefind.app) index generated at build time.

## Develop

```sh
nvm use            # Node 22 (see .nvmrc)
npm install
npm run dev        # http://localhost:4321 (search is unavailable in dev — see below)
```

## Build & verify

```sh
npm run build      # astro check + astro build + pagefind index
npm run preview    # serve dist/ — search works here
npm run check:links  # validate internal links, page coverage, template headings
python3 -m unittest discover -s tests -p '*_test.py'  # DSA example oracles
```

## Deploy — Cloudflare Pages

Connect the repo in the Cloudflare dashboard with:

| Setting          | Value           |
| ---------------- | --------------- |
| Build command    | `npm run build` |
| Output directory | `dist`          |
| Env var          | `NODE_VERSION=22` |

Regenerate `package-lock.json` with Node 22 (`nvm use`) before pushing.
If a Cloudflare build still fails on `npm ci`, clear **Dependencies** + **Build output** caches and retry.

The site is fully static (no functions). `trailingSlash: 'always'` matches how
Cloudflare serves `foo/index.html`, so keep internal links in the
`/path/to/page/` form.

## Content authoring

All content lives in `src/content/courses/<course>/<module>/<chapter>.md`.
**Read [`docs/authoring-guide.md`](docs/authoring-guide.md) before writing** —
it defines the frontmatter schema (zod-validated at build) and the required
body templates (validated by `npm run check:links`).

Scaffold a chapter:

```sh
npm run new:chapter -- system-design/foundational-problems/design-pastebin problem
```

Key invariants:

- Chapter slugs are **permanent once published** — reader progress is keyed on
  `<course>/<module>/<chapter>`.
- Ordering lives in frontmatter `order`, never in filenames.
- `status: stub` chapters render a "Coming soon" badge with their outline;
  `draft: true` removes a chapter from the build entirely.

## Architecture notes

- **Progress**: `@nanostores/persistent` atoms in `src/lib/progress-store.ts`
  (`sdpg:progress:v1`, `sdpg:prefs:v1`). Denominators come from build-time
  chapter counts, never from localStorage.
- **Audio**: Web Speech API with sentence-chunked utterances
  (`src/lib/speech.ts`) — Chrome kills long utterances, chunking avoids it.
- **Mermaid**: rendered client-side, lazily, only on pages with diagrams
  (` ```mermaid ` fences → `remark-mermaid.mjs`). Build-time rendering needs
  playwright, which is fragile on Cloudflare's build image — see
  `docs/roadmap.md` for the upgrade path.
- **Search**: Pagefind indexes `dist/` post-build; the modal degrades
  gracefully under `astro dev`.

See [`docs/roadmap.md`](docs/roadmap.md) for the phased content plan.

The [DSA & DAA content review](docs/dsa-daa-content-review.md) records the coverage audit, corrections, additions, and remaining limits.
