import { useEffect, useState } from 'preact/hooks';
import { useStore } from '@nanostores/preact';
import { $progress, latestVisit, recordVisit } from '../../lib/progress-store';

interface Props {
  /** Restrict to one course (course page); omit for the global card (home). */
  courseSlug?: string;
  /** When set, this island only RECORDS a visit (chapter pages). */
  record?: { courseSlug: string; path: string; title: string };
}

export default function ResumeCard({ courseSlug, record }: Props) {
  const progress = useStore($progress);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (record) recordVisit(record.courseSlug, record.path, record.title);
  }, [record?.path]);

  if (record) return null;
  if (!mounted) return null; // avoid hydration flash — server renders nothing

  const visit = courseSlug
    ? progress.lastVisited[courseSlug] && { course: courseSlug, ...progress.lastVisited[courseSlug]! }
    : latestVisit(progress);
  if (!visit) return null;

  return (
    <a class="resume-card card" href={visit.path}>
      <span class="eyebrow">Continue where you left off</span>
      <span class="resume-title">{visit.title}</span>
      <span class="resume-arrow" aria-hidden="true">&rarr;</span>
    </a>
  );
}
