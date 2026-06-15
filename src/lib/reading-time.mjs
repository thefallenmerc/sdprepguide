import { toString } from 'mdast-util-to-string';

const WORDS_PER_MINUTE = 200;

/** Injects estMinutes into frontmatter when the author didn't set it. */
export function remarkReadingTime() {
  return (tree, file) => {
    const fm = file.data.astro.frontmatter;
    if (typeof fm.estMinutes === 'number') return;
    const words = toString(tree).split(/\s+/).filter(Boolean).length;
    fm.estMinutes = Math.max(1, Math.round(words / WORDS_PER_MINUTE));
  };
}
