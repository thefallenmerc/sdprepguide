import { useEffect, useRef, useState } from 'preact/hooks';

interface PagefindResult {
  id: string;
  data: () => Promise<{
    url: string;
    meta: { title?: string };
    excerpt: string;
    filters: Record<string, string[]>;
  }>;
}

interface PagefindApi {
  debouncedSearch: (q: string) => Promise<{ results: PagefindResult[] } | null>;
}

interface ResultItem {
  url: string;
  title: string;
  excerpt: string;
}

/**
 * Cmd/Ctrl-K search over the Pagefind index. The index only exists after a
 * production build (`pagefind --site dist`), so in `astro dev` this degrades
 * to a hint instead of results.
 */
export default function SearchModal() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<ResultItem[]>([]);
  const [unavailable, setUnavailable] = useState(false);
  const pagefindRef = useRef<PagefindApi | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        setOpen((v) => !v);
      }
      if (e.key === 'Escape') setOpen(false);
    };
    const onOpenEvent = () => setOpen(true);
    window.addEventListener('keydown', onKey);
    window.addEventListener('sdpg:opensearch', onOpenEvent);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('sdpg:opensearch', onOpenEvent);
    };
  }, []);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  async function ensurePagefind(): Promise<PagefindApi | null> {
    if (pagefindRef.current) return pagefindRef.current;
    try {
      // The index only exists post-build. Import via a variable so Vite's
      // static analysis can't try to resolve it at transform time (esbuild
      // may strip the @vite-ignore comment from a literal import in dev).
      const pagefindPath = '/pagefind/pagefind.js';
      const pagefind = await import(/* @vite-ignore */ pagefindPath);
      pagefindRef.current = pagefind as PagefindApi;
      return pagefindRef.current;
    } catch {
      setUnavailable(true);
      return null;
    }
  }

  async function runSearch(q: string) {
    setQuery(q);
    if (!q.trim()) {
      setResults([]);
      return;
    }
    const pagefind = await ensurePagefind();
    if (!pagefind) return;
    const res = await pagefind.debouncedSearch(q);
    if (!res) return; // superseded by a newer keystroke
    const items = await Promise.all(
      res.results.slice(0, 10).map(async (r) => {
        const d = await r.data();
        return { url: d.url, title: d.meta.title ?? d.url, excerpt: d.excerpt };
      })
    );
    setResults(items);
  }

  if (!open) return null;

  return (
    <div
      class="search-overlay"
      onClick={(e) => {
        if (!dialogRef.current?.contains(e.target as Node)) setOpen(false);
      }}
    >
      <div class="search-dialog card" role="dialog" aria-label="Search" ref={dialogRef}>
        <div class="search-input-row">
          <span aria-hidden="true" class="search-glyph">⌕</span>
          <input
            ref={inputRef}
            type="search"
            placeholder="Search chapters — try “consistent hashing”"
            value={query}
            onInput={(e) => runSearch((e.target as HTMLInputElement).value)}
          />
          <kbd>esc</kbd>
        </div>
        <div class="search-results">
          {unavailable && (
            <p class="search-hint">
              Search indexes the built site — run <code>npm run build && npm run preview</code> to
              try it locally. It works on the deployed site.
            </p>
          )}
          {!unavailable && query && results.length === 0 && (
            <p class="search-hint">No chapters match “{query}”.</p>
          )}
          {results.map((r) => (
            <a class="search-result" href={r.url} key={r.url}>
              <span class="search-result-title">{r.title}</span>
              {/* Pagefind excerpts contain <mark> highlights */}
              <span class="search-result-excerpt" dangerouslySetInnerHTML={{ __html: r.excerpt }} />
            </a>
          ))}
        </div>
      </div>
    </div>
  );
}
