import { getCollection, type CollectionEntry } from 'astro:content';

/**
 * Joins the three collections (courses, modules, chapters) into one ordered
 * tree. Slugs are derived from file paths — the single source of truth.
 * Entry ids look like:
 *   courses:  "system-design/course"
 *   modules:  "system-design/interview-foundations/module"
 *   chapters: "system-design/interview-foundations/how-to-approach-a-system-design-interview"
 */

export interface ChapterNode {
  entry: CollectionEntry<'chapters'>;
  courseSlug: string;
  moduleSlug: string;
  slug: string;
  /** Progress key: "<course>/<module>/<chapter>" — permanent once published. */
  key: string;
  /** Site path with trailing slash. */
  path: string;
}

export interface ModuleNode {
  entry: CollectionEntry<'modules'>;
  courseSlug: string;
  slug: string;
  path: string;
  chapters: ChapterNode[];
}

export interface CourseNode {
  entry: CollectionEntry<'courses'>;
  slug: string;
  path: string;
  modules: ModuleNode[];
  chapterCount: number;
}

let cache: Promise<CourseNode[]> | null = null;

export function getCurriculum(): Promise<CourseNode[]> {
  cache ??= buildCurriculum();
  return cache;
}

async function buildCurriculum(): Promise<CourseNode[]> {
  const [courses, modules, chapters] = await Promise.all([
    getCollection('courses'),
    getCollection('modules'),
    getCollection('chapters', ({ data }) => !data.draft),
  ]);

  const byOrder = <T extends { data: { order: number } }>(a: T, b: T) =>
    a.data.order - b.data.order;

  return courses.sort(byOrder).map((course) => {
    const courseSlug = course.id.split('/')[0]!;
    const courseModules = modules
      .filter((m) => m.id.startsWith(`${courseSlug}/`))
      .sort(byOrder)
      .map((mod): ModuleNode => {
        const moduleSlug = mod.id.split('/')[1]!;
        const moduleChapters = chapters
          .filter((c) => c.id.startsWith(`${courseSlug}/${moduleSlug}/`))
          .sort(byOrder)
          .map((ch): ChapterNode => {
            const slug = ch.id.split('/')[2]!;
            return {
              entry: ch,
              courseSlug,
              moduleSlug,
              slug,
              key: ch.id,
              path: `/courses/${courseSlug}/${moduleSlug}/${slug}/`,
            };
          });
        return {
          entry: mod,
          courseSlug,
          slug: moduleSlug,
          path: `/courses/${courseSlug}/#${moduleSlug}`,
          chapters: moduleChapters,
        };
      });
    return {
      entry: course,
      slug: courseSlug,
      path: `/courses/${courseSlug}/`,
      modules: courseModules,
      chapterCount: courseModules.reduce((n, m) => n + m.chapters.length, 0),
    };
  });
}

export async function getCourse(slug: string): Promise<CourseNode | undefined> {
  return (await getCurriculum()).find((c) => c.slug === slug);
}

/** Flat, ordered chapter list for one course (used for prev/next). */
export async function getCourseChapters(courseSlug: string): Promise<ChapterNode[]> {
  const course = await getCourse(courseSlug);
  return course ? course.modules.flatMap((m) => m.chapters) : [];
}

export async function getPrevNext(chapterKey: string): Promise<{
  prev: ChapterNode | null;
  next: ChapterNode | null;
}> {
  const courseSlug = chapterKey.split('/')[0]!;
  const flat = await getCourseChapters(courseSlug);
  const i = flat.findIndex((c) => c.key === chapterKey);
  return {
    prev: i > 0 ? flat[i - 1]! : null,
    next: i >= 0 && i < flat.length - 1 ? flat[i + 1]! : null,
  };
}
