#!/usr/bin/env node
/**
 * Post-build validator. Run after `npm run build`:
 *   1. Every internal href/src in dist/ HTML resolves to a file in dist/.
 *   2. Every non-draft chapter markdown file produced an HTML page.
 *   3. Every `status: complete` problem/concept chapter contains the
 *      required template headings (cheap grep-level check).
 */
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const DIST = join(ROOT, 'dist');
const CONTENT = join(ROOT, 'src/content/courses');

const REQUIRED_HEADINGS = {
  problem: [
    'Problem Statement',
    'Functional Requirements',
    'Non-Functional Requirements',
    'Capacity Estimation',
    'API Design',
    'Data Model',
    'High-Level Design',
    'Deep Dives',
    'Trade-offs',
    'Interview Follow-up Questions',
    'Resources',
  ],
  concept: ['What & Why', 'How It Works', 'Trade-offs', 'Resources'],
  pattern: ['What & Why', 'How It Works', 'Trade-offs', 'Resources'],
  'hands-on': ['What & Why', 'Mac Setup', 'Resources'],
};

const errors = [];

function walk(dir, ext) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p, ext));
    else if (p.endsWith(ext)) out.push(p);
  }
  return out;
}

if (!existsSync(DIST)) {
  console.error('dist/ not found — run `npm run build` first.');
  process.exit(1);
}

// --- 1. internal links resolve ---
const htmlFiles = walk(DIST, '.html');
const hrefRe = /(?:href|src)="([^"]+)"/g;
for (const file of htmlFiles) {
  const html = readFileSync(file, 'utf8');
  for (const [, url] of html.matchAll(hrefRe)) {
    if (/^(https?:|mailto:|#|data:|\/\/)/.test(url)) continue;
    const clean = url.split('#')[0].split('?')[0];
    if (!clean) continue;
    const target = clean.startsWith('/') ? join(DIST, clean) : join(file, '..', clean);
    const candidates = [target, join(target, 'index.html'), `${target}.html`];
    if (!candidates.some((c) => existsSync(c))) {
      errors.push(`${relative(DIST, file)}: broken link -> ${url}`);
    }
  }
}

// --- 2 & 3. chapter coverage + template headings ---
const mdFiles = walk(CONTENT, '.md');
for (const file of mdFiles) {
  const raw = readFileSync(file, 'utf8');
  const fm = raw.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? '';
  if (/^draft:\s*true/m.test(fm)) continue;

  const rel = relative(CONTENT, file).replace(/\.md$/, '');
  const page = join(DIST, 'courses', rel, 'index.html');
  if (!existsSync(page)) {
    errors.push(`chapter ${rel}: no HTML page generated`);
    continue;
  }

  const status = fm.match(/^status:\s*(\S+)/m)?.[1];
  const type = fm.match(/^chapterType:\s*(\S+)/m)?.[1];
  if (status === 'complete' && REQUIRED_HEADINGS[type]) {
    for (const heading of REQUIRED_HEADINGS[type]) {
      if (!raw.includes(`## ${heading}`)) {
        errors.push(`chapter ${rel}: missing required heading "## ${heading}"`);
      }
    }
  }
}

if (errors.length) {
  console.error(`check-links: ${errors.length} problem(s)\n`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
console.log(`check-links: OK (${htmlFiles.length} pages, ${mdFiles.length} chapters)`);
