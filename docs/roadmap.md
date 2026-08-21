# Roadmap

Phase 1 (done) shipped the platform plus the full curriculum skeleton
(~240 chapters, stubs outlined) with 12 deep-authored System Design chapters.

Each later phase converts one course's stubs into full chapters, authored by
parallel subagents against `docs/authoring-guide.md` (the heading templates are
machine-validated by `npm run check:links`, so authored chapters can't drift).

## Phase 2 — finish the System Design course (done)

- All 57 System Design chapters are deep-authored and template-validated,
  with cross-links into the patterns course.

## Phase 3 — System Design Patterns & Building Blocks (done)

- All 112 pattern chapters deep-authored and template-validated, each
  linking back to the design problems that exercise it.
- LLD problems ship full worked class designs (mermaid `classDiagram`) and
  language-agnostic pseudocode; the GoF module covers all 23 patterns.

## Phase 4 — Tech Deep Dives

- Deep-author internals + hands-on labs; verify every Mac (Apple Silicon)
  setup command on a real machine before publishing.

## Phase 5 — DSA & DAA (done)

- All 62 DSA/DAA chapters deep-authored and template-validated: worked problems,
  complexity ladders, and language-agnostic pseudocode, with cross-links across
  the module graph.

## Platform upgrades (any phase)

- **Build-time mermaid**: swap client-side rendering for `rehype-mermaid`
  (strategy `img-svg`, dark variant) by moving the build to GitHub Actions
  (playwright available) and deploying with `wrangler pages deploy dist`.
  Content is unchanged — both paths consume the same ` ```mermaid ` fences.
- **Search facets**: add `data-pagefind-filter` attributes for course and
  difficulty filtering in the search modal.
- **Spaced-repetition review queue**: localStorage-based "review due" list
  computed from completion timestamps.
- **Export/import progress**: JSON download/upload so progress can move
  between browsers without a backend.
