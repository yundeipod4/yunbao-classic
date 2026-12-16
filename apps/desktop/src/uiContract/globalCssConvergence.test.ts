import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';
import { g2LiveCssDeclarations } from '../testSupport/g2LiveDistTestReference';

const indexCss = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
const chatTokensCss = readFileSync(new URL('../styles/chatTokens.css', import.meta.url), 'utf8');

function cssSlice(start: string, end: string): string {
  const startIndex = indexCss.indexOf(start);
  const endIndex = indexCss.indexOf(end, startIndex + start.length);
  expect(startIndex, `missing CSS slice start: ${start}`).toBeGreaterThanOrEqual(0);
  expect(endIndex, `missing CSS slice end: ${end}`).toBeGreaterThan(startIndex);
  return indexCss.slice(startIndex, endIndex);
}

function topLevelSelectors(css: string): string[] {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//gu, '');
  const selectors: string[] = [];
  let depth = 0;
  let blockStart = 0;
  let quote: '"' | "'" | null = null;
  let escaped = false;

  for (let index = 0; index < withoutComments.length; index += 1) {
    const character = withoutComments[index];
    if (quote) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character === '{') {
      const prelude = withoutComments.slice(blockStart, index).trim();
      if (depth === 0 && prelude && !prelude.startsWith('@')) {
        selectors.push(prelude.replace(/\s+/gu, ' '));
      }
      depth += 1;
      blockStart = index + 1;
    } else if (character === '}') {
      depth = Math.max(0, depth - 1);
      blockStart = index + 1;
    }
  }
  return selectors;
}

function unresolvedRequiredYunbaoVariables(stylesheets: readonly string[]): string[] {
  const combined = stylesheets.join('\n');
  const definitions = new Set(
    Array.from(combined.matchAll(/(--yunbao-[a-z0-9-]+)\s*:/gu), (match) => match[1]),
  );
  const requiredReferences = Array.from(
    combined.matchAll(/var\((--yunbao-[a-z0-9-]+)(\s*,)?/gu),
    (match) => ({ name: match[1], hasFallback: Boolean(match[2]) }),
  );

  return Array.from(new Set(
    requiredReferences
      .filter(({ name, hasFallback }) => !hasFallback && !definitions.has(name))
      .map(({ name }) => name),
  )).sort();
}

function withoutAtRuleBlocks(css: string, prelude: string): string {
  let result = css;
  let start = result.indexOf(prelude);
  while (start >= 0) {
    const openingBrace = result.indexOf('{', start + prelude.length);
    expect(openingBrace, `missing block for ${prelude}`).toBeGreaterThan(start);
    let depth = 1;
    let cursor = openingBrace + 1;
    while (cursor < result.length && depth > 0) {
      if (result[cursor] === '{') depth += 1;
      else if (result[cursor] === '}') depth -= 1;
      cursor += 1;
    }
    expect(depth, `unterminated block for ${prelude}`).toBe(0);
    result = `${result.slice(0, start)}${result.slice(cursor)}`;
    start = result.indexOf(prelude);
  }
  return result;
}

describe('global fixed-G2 CSS convergence', () => {
  it('makes Tailwind compatibility utilities terminate at the fixed G2 geometry owner', () => {
    expect(indexCss).toMatch(/@theme\s*\{[^}]*--breakpoint-sm:\s*640px;[^}]*--breakpoint-md:\s*980px;/su);
    expect(indexCss).not.toContain('@media (max-width: 438px)');
    expect(indexCss).toContain('@media (max-width: 480px)');
    expect(indexCss).toMatch(/@theme\s*\{[^}]*--radius-xs:\s*var\(--yunbao-g2-radius-xs\);[^}]*--radius-sm:\s*var\(--yunbao-g2-radius-sm\);[^}]*--radius-md:\s*var\(--yunbao-g2-radius-md\);[^}]*--radius-lg:\s*var\(--yunbao-g2-radius-lg\);[^}]*--radius-xl:\s*var\(--yunbao-g2-radius-xl\);[^}]*--radius-2xl:\s*var\(--yunbao-g2-radius-2xl\);/su);
    expect(indexCss).toMatch(/@theme\s*\{[^}]*--shadow-xs:\s*var\(--yunbao-g2-shadow-xs\);[^}]*--shadow-sm:\s*var\(--yunbao-g2-shadow-sm\);[^}]*--shadow-md:\s*var\(--yunbao-g2-shadow-md\);[^}]*--shadow-lg:\s*var\(--yunbao-g2-shadow-lg\);[^}]*--shadow-xl:\s*var\(--yunbao-g2-shadow-xl\);/su);

    expect(chatTokensCss).toContain('--yunbao-g2-radius-lg: 12px;');
    expect(chatTokensCss).toContain('--yunbao-g2-radius-xl: 16px;');
    expect(chatTokensCss).toContain('--yunbao-g2-radius-2xl: 20px;');
    expect(chatTokensCss).toContain('--yunbao-g2-radius-full: 999px;');
  });

  it('removes retired typography and Clutch presentation owners', () => {
    expect(indexCss).not.toContain('--app-text-');
    expect(indexCss).not.toContain('.clutch-icon');
    expect(indexCss).not.toMatch(/font-weight:\s*(?:550|650)\b/u);
    expect(indexCss).not.toMatch(/font:\s*(?:550|650)\b/u);
    expect(indexCss).not.toContain('13.5px');
    expect(indexCss).not.toMatch(/font-weight:\s*\d/u);
    expect(indexCss).not.toMatch(/font:\s*\d/u);
    const directNumericFontSizes = Array.from(
      indexCss.matchAll(/font-size:\s*(10|11|12|13|14|15|16)px/gu),
      (match) => match[1],
    );
    // The remaining fixed metric is the voice glyph, never the text of a control.
    expect(directNumericFontSizes).toEqual(['16']);
    expect(indexCss).toMatch(/\.g2-composer-action\.is-voice > \.yunbao-icon\s*\{[^}]*font-size:\s*16px/u);
  });

  it('does not leave required G2 custom properties unresolved at runtime', () => {
    expect(unresolvedRequiredYunbaoVariables([indexCss, chatTokensCss])).toEqual([]);
  });

  it('keeps the generic reading surface under one stylesheet owner', () => {
    expect(chatTokensCss).toMatch(/\.chat-reading-content\s*\{[^}]*min-width:\s*0[^}]*max-width:\s*100%/su);
    expect(indexCss).not.toMatch(/(?:^|\n)\.chat-reading-content\s*\{/u);
    expect(indexCss).not.toMatch(/(?:^|\n)\.chat-reading-content\s*>\s*\*/u);
  });

  it('does not stack multiple top-level owners for the same selector', () => {
    for (const [name, css] of [['index.css', indexCss], ['chatTokens.css', chatTokensCss]] as const) {
      const selectors = topLevelSelectors(css);
      const duplicates = selectors.filter((selector, index) => selectors.indexOf(selector) !== index);
      expect(duplicates, `${name} duplicate top-level selectors`).toEqual([]);
    }
  });

  it('keeps compact root overrides under one responsive token owner', () => {
    const compactRootOwners = Array.from(
      indexCss.matchAll(/@media \(max-width: 640px\)\s*\{\s*:root\s*\{/gu),
    );

    expect(compactRootOwners).toHaveLength(1);
    expect(indexCss).toMatch(
      /@media \(max-width: 640px\)\s*\{\s*:root\s*\{[^}]*--yunbao-chat-frame-max:\s*100%;/su,
    );
    expect(indexCss).not.toContain('--yunbao-chat-header-offset');
  });

  it('does not use cascade force to preserve old responsive owners', () => {
    const indexWithoutMotion = withoutAtRuleBlocks(
      indexCss,
      '@media (prefers-reduced-motion: reduce)',
    );
    const tokensWithoutMotion = withoutAtRuleBlocks(
      chatTokensCss,
      '@media (prefers-reduced-motion: reduce)',
    );

    expect(tokensWithoutMotion).not.toContain('!important');
    expect(indexWithoutMotion).not.toContain('!important');
    expect(indexWithoutMotion).not.toContain('.terminal-xterm-host');
  });

  it('uses the published 2.3.1 global and Sidebar scrollbar hierarchy', () => {
    expect(indexCss).toMatch(
      /\*::-webkit-scrollbar\s*\{\s*width:\s*6px;\s*height:\s*6px;/su,
    );
    for (const selector of ['*::-webkit-scrollbar-thumb', '*::-webkit-scrollbar-thumb:hover']) {
      const declarations = g2LiveCssDeclarations(selector, 'background');
      expect(declarations).toHaveLength(1);
      expect(declarations[0]).toMatchObject({ conditions: [], important: false });
      const background = declarations[0].value;
      const start = indexCss.indexOf(`${selector} {`);
      expect(start).toBeGreaterThanOrEqual(0);
      expect(indexCss.slice(start, indexCss.indexOf('}', start)).replace(/\s+/gu, ''))
        .toContain(`background:${background}`.replace(/\s+/gu, ''));
    }
    expect(chatTokensCss).toMatch(
      /\.yunbao-g2-sidebar-scroll::-webkit-scrollbar\s*\{[^}]*width:\s*4px[^}]*height:\s*4px/su,
    );
    expect(chatTokensCss).toMatch(
      /\.yunbao-g2-sidebar-scroll::-webkit-scrollbar-thumb\s*\{[^}]*color-mix\(in srgb, var\(--yunbao-g2-text\) 12%, transparent\)/su,
    );
    expect(chatTokensCss).toMatch(
      /\.yunbao-g2-sidebar-scroll::-webkit-scrollbar-thumb:hover\s*\{[^}]*color-mix\(in srgb, var\(--yunbao-g2-text\) 25%, transparent\)/su,
    );
    expect(indexCss).not.toContain('.terminal-scroll::-webkit-scrollbar');
  });

  it('keeps the direct Dialog scrim and Yunbao extension colours under one owner', () => {
    expect(chatTokensCss).toContain('--yunbao-g2-sheet-scrim: rgba(0, 0, 0, 0.6);');
    expect(chatTokensCss).toMatch(
      /html\[data-color-scheme="dark"\]\s*\{[^}]*--yunbao-g2-sheet-scrim:\s*rgba\(0, 0, 0, 0\.75\);/su,
    );
    expect(chatTokensCss).toMatch(
      /html\[data-color-scheme="system"\]\s*\{[^}]*--yunbao-g2-sheet-scrim:\s*rgba\(0, 0, 0, 0\.75\);/su,
    );
    expect(chatTokensCss).toContain('--yunbao-coral: #f06f5f;');
    expect(chatTokensCss).toContain('--yunbao-coral-soft: rgba(240, 111, 95, 0.20);');
    expect(indexCss).not.toMatch(/--yunbao-coral(?:-strong|-soft|-soft-strong)?\s*:/u);
    expect(chatTokensCss).not.toContain('--yunbao-g2-dialog-scrim');
    expect(indexCss.match(/background:\s*#0d111747;/gu)).toHaveLength(1);
    expect(indexCss.match(/background:\s*var\(--yunbao-g2-sheet-scrim\);/gu)).toHaveLength(1);
    expect(indexCss).not.toContain('var(--color-background, #ffffff)');
    expect(indexCss).not.toContain('var(--color-on-background, #1a1c1c)');
    expect(indexCss).toMatch(
      /\.g2-message-action-count\s*\{[^}]*box-shadow:\s*var\(--yunbao-g2-shadow-xs\)/su,
    );
  });

  it('routes the Notes tree through the fixed sidebar roles', () => {
    const css = cssSlice(
      '.notes-tree {',
      ".notes-editor-drop-zone[data-has-document-map='true']",
    );

    expect(css).toMatch(/\.notes-tree__item:hover\s*\{[^}]*background:\s*var\(--yunbao-product-tint\)/su);
    expect(css).toMatch(/\.notes-tree__item\.is-selected\s*\{[^}]*color:\s*var\(--yunbao-product-accent-ink\)[^}]*background:\s*var\(--yunbao-product-accent-soft\)/su);
    expect(css).toMatch(/\.notes-tree__note-title\s*\{[^}]*font:\s*var\(--yunbao-g2-weight-session\) var\(--yunbao-nav-primary-size\)\/var\(--yunbao-g2-leading-tight\) var\(--yunbao-font-ui\)/su);
    expect(css).toMatch(/\.notes-tree__folder-title\s*\{[^}]*font:\s*var\(--yunbao-g2-weight-regular\) var\(--yunbao-nav-primary-size\)\/var\(--yunbao-g2-leading-tight\) var\(--yunbao-font-ui\)/su);
    expect(css).toMatch(/\.notes-tree__count\s*\{[^}]*font:\s*var\(--yunbao-g2-weight-regular\) var\(--yunbao-product-text-meta\)\/var\(--yunbao-g2-leading-tight\) var\(--yunbao-font-ui\)/su);
    expect(css).not.toMatch(/rgba?\(/u);
  });

  it('uses the fixed G2 elevation scale instead of local numeric layer ladders', () => {
    const markdownLocalStack = cssSlice(
      ".g2-markdown-code-block__body[data-md-nums='on']::after {",
      '/* Yunbao MCP semantics',
    );
    expect(markdownLocalStack).toMatch(/::after\s*\{[^}]*z-index:\s*1;/su);
    expect(markdownLocalStack).toMatch(/::before\s*\{[^}]*z-index:\s*2;/su);

    const numericLayer = /z-index:\s*(?!0\b|1\b)\d+\b/gu;
    const indexWithoutPinnedMarkdownLocalStack = indexCss.replace(markdownLocalStack, '');
    const violations = [
      ...Array.from(indexWithoutPinnedMarkdownLocalStack.matchAll(numericLayer), (match) => `index.css:${match[0]}`),
      ...Array.from(chatTokensCss.matchAll(numericLayer), (match) => `chatTokens.css:${match[0]}`),
    ];
    expect(violations).toEqual([]);
    expect(chatTokensCss).toContain('--yunbao-g2-z-sticky: 100;');
    expect(chatTokensCss).toContain('--yunbao-g2-z-dropdown: 200;');
    expect(chatTokensCss).toContain('--yunbao-g2-z-tooltip: 250;');
    expect(chatTokensCss).toContain('--yunbao-g2-z-overlay: 300;');
    expect(chatTokensCss).toContain('--yunbao-g2-z-modal: 400;');
    expect(chatTokensCss).toContain('--yunbao-g2-z-toast: 600;');
  });

  it('keeps the Notes document map on one tokenized 6-to-17px composite-only contract', () => {
    const css = cssSlice('.notes-document-map {', '.chat-message-rail {');

    expect(css).toContain('scaleX(var(--note-map-stroke-scale, 0.2142857))');
    expect(css).toContain('background: var(--yunbao-g2-text-faint);');
    expect(css).toContain('background: var(--yunbao-g2-text);');
    expect(css).toContain('background: var(--yunbao-coral);');
    expect(css).not.toMatch(/rgba?\(/u);
    expect(css).not.toContain('backdrop-filter');
    expect(css).not.toContain('box-shadow:');
    expect(indexCss).not.toContain('notes-collapsed-rail-current');
  });

  it('makes Museum revision UI compose the shared G2 primitives', () => {
    const css = cssSlice('.artifact-revision-panel {', '@keyframes artifact-revision-enter');

    expect(css).not.toMatch(/(?:border|background|box-shadow):\s*rgba?\(/u);
    expect(css).not.toMatch(/font-size:\s*(?:11|12|13)px/u);
    expect(css).not.toMatch(/color:\s*(?:white|#[0-9a-f]{3,8})/iu);
    expect(css).toContain('color: var(--yunbao-chat-state-danger);');
    expect(css).toContain('background: var(--yunbao-g2-accent-soft);');
  });
});
