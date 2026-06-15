import { persistentAtom } from '@nanostores/persistent';

/**
 * localStorage-backed progress state. Keys are chapter content paths
 * ("<course>/<module>/<chapter>") — permanent once published.
 * Totals/denominators always come from build-time props, never from here.
 */

export interface ProgressState {
  completed: Record<string, number>; // key -> epoch ms
  lastVisited: Record<string, { path: string; title: string; at: number }>;
}

const EMPTY: ProgressState = { completed: {}, lastVisited: {} };

export const $progress = persistentAtom<ProgressState>('sdpg:progress:v1', EMPTY, {
  encode: JSON.stringify,
  decode(raw) {
    try {
      const parsed = JSON.parse(raw);
      return {
        completed: typeof parsed?.completed === 'object' && parsed.completed ? parsed.completed : {},
        lastVisited:
          typeof parsed?.lastVisited === 'object' && parsed.lastVisited ? parsed.lastVisited : {},
      };
    } catch {
      return EMPTY;
    }
  },
});

export function toggleComplete(key: string): void {
  const state = $progress.get();
  const completed = { ...state.completed };
  if (completed[key]) delete completed[key];
  else completed[key] = Date.now();
  $progress.set({ ...state, completed });
  // notify vanilla listeners (pipeline-spine nodes) in this tab
  window.dispatchEvent(new CustomEvent('sdpg:progresschange'));
}

export function isComplete(state: ProgressState, key: string): boolean {
  return Boolean(state.completed[key]);
}

/** Count completed chapters under a course or course/module prefix. */
export function countCompleted(state: ProgressState, prefix: string): number {
  const p = `${prefix}/`;
  return Object.keys(state.completed).filter((k) => k.startsWith(p)).length;
}

export function recordVisit(courseSlug: string, path: string, title: string): void {
  const state = $progress.get();
  $progress.set({
    ...state,
    lastVisited: { ...state.lastVisited, [courseSlug]: { path, title, at: Date.now() } },
  });
}

/** Most recent visit across all courses (for the home resume card). */
export function latestVisit(
  state: ProgressState
): { course: string; path: string; title: string; at: number } | null {
  let best: { course: string; path: string; title: string; at: number } | null = null;
  for (const [course, v] of Object.entries(state.lastVisited)) {
    if (!best || v.at > best.at) best = { course, ...v };
  }
  return best;
}

export interface Prefs {
  theme: 'light' | 'dark' | 'system';
  speech: { rate: number; voiceURI: string | null };
}

export const $prefs = persistentAtom<Prefs>(
  'sdpg:prefs:v1',
  { theme: 'system', speech: { rate: 1, voiceURI: null } },
  {
    encode: JSON.stringify,
    decode(raw) {
      try {
        const p = JSON.parse(raw);
        return {
          theme: ['light', 'dark', 'system'].includes(p?.theme) ? p.theme : 'system',
          speech: {
            rate: typeof p?.speech?.rate === 'number' ? p.speech.rate : 1,
            voiceURI: typeof p?.speech?.voiceURI === 'string' ? p.speech.voiceURI : null,
          },
        };
      } catch {
        return { theme: 'system', speech: { rate: 1, voiceURI: null } };
      }
    },
  }
);
