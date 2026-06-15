import { useStore } from '@nanostores/preact';
import { $progress, toggleComplete, isComplete } from '../../lib/progress-store';

interface Props {
  chapterKey: string;
  /** "check" renders a bare checkbox (lists); "button" a labeled control (chapter page). */
  variant?: 'check' | 'button';
}

export default function ProgressCheckbox({ chapterKey, variant = 'check' }: Props) {
  const progress = useStore($progress);
  const done = isComplete(progress, chapterKey);

  if (variant === 'button') {
    return (
      <button
        type="button"
        class={`btn ghost mark-done ${done ? 'is-done' : ''}`}
        aria-pressed={done}
        onClick={() => toggleComplete(chapterKey)}
      >
        <span class="mark-done-box" aria-hidden="true">{done ? '✓' : ''}</span>
        {done ? 'Completed' : 'Mark as complete'}
      </button>
    );
  }

  return (
    <input
      type="checkbox"
      class="chapter-check"
      checked={done}
      aria-label={done ? 'Mark chapter as not complete' : 'Mark chapter as complete'}
      onChange={() => toggleComplete(chapterKey)}
    />
  );
}
