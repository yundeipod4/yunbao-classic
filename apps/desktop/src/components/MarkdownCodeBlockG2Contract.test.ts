import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { G2_ICON_BODIES } from './ui/G2IconGlyph';
import { G2_LIVE_DIST_CSS, G2_LIVE_DIST_MANIFEST } from '../testSupport/g2LiveDistTestReference';

const renderer = readFileSync(new URL('./chatContentRender.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

function codeBlockSource(): string {
  const start = renderer.indexOf('export function ChatCodeBlock');
  const end = renderer.indexOf('\nfunction sanitizeRenderedText', start);
  return renderer.slice(start, end);
}

describe('active direct-dist Markdown code block contract', () => {
  it('keeps existing code actions and disclosure state in the shared renderer', () => {
    const codeBlock = codeBlockSource();
    expect(renderer).toContain("import { IconButton } from './ui/IconButton'");
    expect(renderer).toContain("import { G2IconGlyph } from './ui/G2IconGlyph'");
    expect(codeBlock.match(/<IconButton/gu)?.length ?? 0).toBe(3);
    expect(codeBlock).toContain("const enhancedCode = codeRenderer === 'shiki'");
    expect(codeBlock.match(/size="sm"/gu)?.length ?? 0).toBe(3);
    expect(codeBlock).toContain('name="list-numbers"');
    expect(codeBlock).toContain("name={wrapCode ? 'text-wrap-disabled' : 'text-wrap'}");
    expect(codeBlock).toContain("name={copied ? 'code-copied' : 'code-copy'}");
    expect(codeBlock).toContain('useChatReadingState(`${readingKey}:line-numbers`, false, code)');
    expect(codeBlock).toContain('useChatReadingState(`${readingKey}:wrap`, false, code)');
    expect(codeBlock).not.toContain('const [showLineNumbers, setShowLineNumbers] = useState(false)');
    expect(codeBlock).toContain("data-overflow={(wrap ?? wrapCode) ? 'wrap' : 'scroll'}");
    expect(codeBlock).toContain('await navigator.clipboard.writeText(code)');
    expect(codeBlock).toContain('window.setTimeout(() => setCopied(false), 1000)');
    expect(codeBlock).toContain('data-line');
    expect(codeBlock).not.toContain('open_in_new');
    expect(codeBlock).not.toContain('onPreviewSnippet');
    expect(renderer).not.toContain('CODE_BLOCK_COLLAPSE_LINES');
    expect(renderer).not.toContain("import { Button } from './ui/Button'");
    expect(renderer).not.toContain('g2-markdown-code-block__toggle');
  });

  it('uses actual 2.4.0 code geometry instead of the legacy compact card', () => {
    expect(G2_LIVE_DIST_MANIFEST.authority.referenceVersion).toBe('2.4.0');
    expect(G2_LIVE_DIST_CSS).toMatch(/\.md\[[^\]]+\] \.code-block-header\{[^}]*padding:var\(--markdown-code-header-padding-block\) var\(--markdown-code-header-padding-end\)/su);
    expect(G2_LIVE_DIST_CSS).toContain('--markdown-code-header-padding-start: 1rem');
    expect(css).toMatch(/\.g2-markdown-code-block\s*\{[^}]*border-radius:\s*var\(--radius-xl\)[^}]*background:\s*var\(--yunbao-g2-surface-raised\)[^}]*box-shadow:\s*none/su);
    expect(css).toMatch(/\.g2-markdown-code-block__header\s*\{[^}]*gap:\s*16px[^}]*padding:\s*8px 8px 8px 16px[^}]*border-bottom:\s*0/su);
    expect(css).toMatch(/\.g2-markdown-code-block__language-icon\s*\{[^}]*color:\s*var\(--yunbao-g2-text-muted\)/su);
    expect(css).toMatch(/\.g2-markdown-code-block__language\s*\{[^}]*font-family:\s*var\(--yunbao-font-ui\)[^}]*font-size:\s*var\(--text-base\)[^}]*font-weight:\s*var\(--yunbao-g2-weight-regular\)/su);
    expect(css).toMatch(/\.g2-markdown-code-block__actions\s*\{[^}]*gap:\s*2px/su);
    expect(css).toMatch(/\.g2-markdown-code-block__body\s*\{[^}]*padding:\s*0[^}]*overflow:\s*visible[^}]*font:\s*var\(--yunbao-g2-weight-regular\) var\(--text-base\)\/calc\(22 \/ 14\) var\(--yunbao-font-mono\)/su);
    expect(css).toMatch(/\.g2-markdown-code-block__body > code\s*\{[^}]*overflow:\s*auto[^}]*scrollbar-gutter:\s*stable[^}]*padding:\s*0 0 16px/su);
    expect(css).toMatch(/\.g2-markdown-code-block__body > code::-webkit-scrollbar\s*\{[^}]*display:\s*none/su);
    expect(codeBlockSource()).toContain('<MarkdownScrollbars viewportRef={codeViewportRef}');
    expect(css).toMatch(/\.g2-markdown-code-block__line\s*\{[^}]*display:\s*block[^}]*padding-inline:\s*16px/su);
    expect(css).toMatch(/\.g2-markdown-code-block__body\[data-md-nums=['"]on['"]\]\s*\{[^}]*counter-reset:\s*g2-code-line[^}]*isolation:\s*isolate/su);
    expect(css).toMatch(/\.g2-markdown-code-block__body\[data-md-nums=['"]on['"]\]::after\s*\{[^}]*z-index:\s*1/su);
    expect(css).toMatch(/\.g2-markdown-code-block__body\[data-md-nums=['"]on['"]\] \.g2-markdown-code-block__line::before\s*\{[^}]*z-index:\s*2/su);
    expect(css).toMatch(/\.g2-markdown-code-block__body\[data-overflow=['"]wrap['"]\]\s+\.g2-markdown-code-block__line\s*\{[^}]*white-space:\s*pre-wrap[^}]*overflow-wrap:\s*anywhere[^}]*word-break:\s*normal/su);
    expect(css).not.toMatch(/\.g2-markdown-code-block__body\s*\{[^}]*max-height:\s*256px/su);
    expect(css).toMatch(/\.ui-icon-button\.g2-markdown-code-action\s*\{[^}]*width:\s*26px[^}]*height:\s*26px[^}]*border-radius:\s*var\(--radius-md\)[^}]*color:\s*var\(--g2-code-icon-color\)[^}]*background:\s*transparent/su);
  });

  it('keeps Yunbao code actions inside the one G2 extension registry', () => {
    for (const name of ['text-wrap', 'text-wrap-disabled', 'list-numbers'] as const) {
      expect(G2_ICON_BODIES[name]).toContain('<path');
      expect(G2_ICON_BODIES[name]).toContain('currentColor');
    }
  });
});
