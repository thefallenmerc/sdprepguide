import { useStore } from '@nanostores/preact';
import { $progress, countCompleted } from '../../lib/progress-store';

interface Props {
  /** Course slug or "course/module" prefix. */
  prefix: string;
  total: number;
  showLabel?: boolean;
}

export default function ProgressBar({ prefix, total, showLabel = false }: Props) {
  const progress = useStore($progress);
  const done = Math.min(countCompleted(progress, prefix), total);
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;

  return (
    <div class="progress-cluster">
      <div
        class="progressbar"
        role="progressbar"
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={`${done} of ${total} chapters complete`}
      >
        <span style={{ width: `${pct}%` }} />
      </div>
      {showLabel && (
        <span class="mono-stat">
          {done}/{total} · {pct}%
        </span>
      )}
    </div>
  );
}
