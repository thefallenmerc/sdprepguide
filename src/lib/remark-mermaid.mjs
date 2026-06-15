import { visit } from 'unist-util-visit';

/**
 * Turns ```mermaid fences into <pre class="mermaid"> blocks that the
 * client-side renderer (MermaidLoader) picks up. Build-time rendering is
 * intentionally avoided: rehype-mermaid needs playwright, which is fragile
 * in the Cloudflare Pages build image (see docs/roadmap.md).
 */
export function remarkMermaid() {
  return (tree, file) => {
    let count = 0;
    visit(tree, 'code', (node) => {
      if (node.lang !== 'mermaid') return;
      count += 1;
      node.type = 'html';
      node.value = `<div class="mermaid-figure"><pre class="mermaid">${escapeHtml(node.value)}</pre></div>`;
    });
    file.data.astro.frontmatter.hasMermaid = count > 0;
  };
}

function escapeHtml(str) {
  return str
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}
