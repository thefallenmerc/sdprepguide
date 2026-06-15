#!/usr/bin/env node
/** Scaffold a chapter: node scripts/new-chapter.mjs <course>/<module>/<slug> <type> */
import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';

const [key, type = 'concept'] = process.argv.slice(2);
if (!key || key.split('/').length !== 3) {
  console.error('Usage: node scripts/new-chapter.mjs <course>/<module>/<slug> [problem|concept|hands-on|pattern]');
  process.exit(1);
}

const HEADINGS = {
  problem: ['Problem Statement', 'Functional Requirements', 'Non-Functional Requirements', 'Capacity Estimation', 'API Design', 'Data Model', 'High-Level Design', 'Deep Dives & Bottlenecks', 'Trade-offs', 'Interview Follow-up Questions', 'Resources'],
  concept: ['What & Why', 'How It Works', 'Variations & Alternatives', 'Where It Shows Up in Interviews', 'Trade-offs & Failure Modes', 'Interview Follow-up Questions', 'Resources'],
  pattern: ['What & Why', 'How It Works', 'Variations & Alternatives', 'Where It Shows Up in Interviews', 'Trade-offs & Failure Modes', 'Interview Follow-up Questions', 'Resources'],
  'hands-on': ['What & Why', 'How It Works', 'Mac Setup (Apple Silicon / Homebrew)', 'Step-by-Step Lab', 'Trade-offs & Failure Modes', 'Interview Follow-up Questions', 'Resources'],
};

const slug = key.split('/')[2];
const title = slug.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
const file = join(new URL('..', import.meta.url).pathname, 'src/content/courses', `${key}.md`);
if (existsSync(file)) {
  console.error(`Already exists: ${file}`);
  process.exit(1);
}
mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, `---
title: "${title}"
description: ""
order: 99
status: stub
chapterType: ${type}
difficulty: intermediate
tags: []
companies: []
---

${HEADINGS[type].map((h) => `## ${h}\n\n- TODO\n`).join('\n')}`);
console.log(`Created ${file}`);
