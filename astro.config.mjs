// @ts-check
import { defineConfig } from 'astro/config';
import preact from '@astrojs/preact';
import sitemap from '@astrojs/sitemap';
import { remarkMermaid } from './src/lib/remark-mermaid.mjs';
import { remarkReadingTime } from './src/lib/reading-time.mjs';

export default defineConfig({
  site: 'https://sdprepguide.pages.dev',
  trailingSlash: 'always',
  integrations: [preact(), sitemap()],
  vite: {
    build: {
      rollupOptions: {
        // loaded at runtime from the post-build Pagefind index, not bundled
        external: ['/pagefind/pagefind.js'],
      },
    },
  },
  markdown: {
    remarkPlugins: [remarkMermaid, remarkReadingTime],
    shikiConfig: {
      themes: { light: 'github-light', dark: 'github-dark' },
    },
  },
});
