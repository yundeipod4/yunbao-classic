import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const sourceRoot = fileURLToPath(new URL('../', import.meta.url));
const styleFiles = [
  fileURLToPath(new URL('../index.css', import.meta.url)),
  fileURLToPath(new URL('../styles/chatTokens.css', import.meta.url)),
];

function productionSource(directory: string): string {
  const chunks: string[] = [];
  const visit = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) {
        visit(path);
      } else if (
        /\.(?:html|ts|tsx)$/u.test(entry.name)
        && !/\.(?:test|spec)\./u.test(entry.name)
      ) {
        chunks.push(readFileSync(path, 'utf8'));
      }
    }
  };
  visit(directory);
  return chunks.join('\n');
}

/** Small lexical pass: collect class names only from selector preludes, never declarations. */
function cssSelectorClasses(css: string): Set<string> {
  const classes = new Set<string>();
  let prelude = '';
  let quote: '"' | "'" | null = null;
  let escaped = false;
  let comment = false;

  for (let index = 0; index < css.length; index += 1) {
    const character = css[index] ?? '';
    const next = css[index + 1] ?? '';
    if (comment) {
      if (character === '*' && next === '/') {
        comment = false;
        index += 1;
      }
      continue;
    }
    if (!quote && character === '/' && next === '*') {
      comment = true;
      index += 1;
      continue;
    }
    if (quote) {
      prelude += character;
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      prelude += character;
      continue;
    }
    if (character === '{') {
      const candidate = prelude.trim();
      if (candidate && !candidate.startsWith('@')) {
        for (const match of candidate.matchAll(/\.(-?[_a-zA-Z]+[_a-zA-Z0-9-]*)/gu)) {
          classes.add(match[1] ?? '');
        }
      }
      prelude = '';
      continue;
    }
    if (character === ';' || character === '}') {
      prelude = '';
      continue;
    }
    prelude += character;
  }
  classes.delete('');
  return classes;
}

/** Collect exact `.component` selector branches, including branches nested in media rules. */
function exactComponentSelectorClasses(css: string): Set<string> {
  const classes = new Set<string>();
  let prelude = '';
  let quote: '"' | "'" | null = null;
  let escaped = false;
  let comment = false;

  for (let index = 0; index < css.length; index += 1) {
    const character = css[index] ?? '';
    const next = css[index + 1] ?? '';
    if (comment) {
      if (character === '*' && next === '/') {
        comment = false;
        index += 1;
      }
      continue;
    }
    if (!quote && character === '/' && next === '*') {
      comment = true;
      index += 1;
      continue;
    }
    if (quote) {
      prelude += character;
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      prelude += character;
      continue;
    }
    if (character === '{') {
      const candidate = prelude.trim();
      if (candidate && !candidate.startsWith('@')) {
        for (const branch of candidate.split(',')) {
          const match = branch.trim().match(/^\.(-?[_a-zA-Z]+[_a-zA-Z0-9-]*)$/u);
          if (match?.[1]) classes.add(match[1]);
        }
      }
      prelude = '';
      continue;
    }
    if (character === ';' || character === '}') {
      prelude = '';
      continue;
    }
    prelude += character;
  }
  return classes;
}

// These selectors are intentionally produced by template modifiers or an embedded library.
const DYNAMIC_OR_EXTERNAL_CLASSES = new Set([
  // @xyflow/react renders these descendants of the workflow canvas.
  'react-flow__controls',
  'react-flow__controls-button',
  'react-flow__edge',
  'react-flow__edge-path',
  'react-flow__edge-text',
  'react-flow__node',
  // Card's closed sm/md density union; the default md uses the base selector.
  'ui-card--sm',
  'drop-after',
  'drop-before',
  'ui-badge--danger',
  'ui-badge--info',
  'ui-badge--md',
  'ui-badge--lg',
  'ui-badge--neutral',
  'ui-badge--sm',
  'ui-badge--solid',
  'ui-badge--soft',
  'ui-badge--success',
  'ui-badge--warning',
  'g2-banner-danger',
  'g2-banner-info',
  'g2-banner-warning',
  'ui-dialog--lg',
  'ui-dialog--md',
  'ui-dialog--xl',
  'ui-input--md',
  'ui-input--sm',
  'ui-menu-item--lg',
  'g2-link--muted',
  'ui-seg--md',
  'ui-seg--sm',
  'ui-icon-button--lg',
  'ui-icon-button--md',
  'ui-icon-button--sm',
  'ui-seg--xs',
  'ui-spinner--lg',
  'ui-spinner--md',
  'ui-spinner--sm',
  'ui-spinner--xs',
  'g2-status-dot--error',
  'g2-status-dot--ok',
  'g2-status-dot--running',
  'g2-status-dot--suspended',
  'g2-toast--danger',
  'g2-toast--success',
  'g2-toast--warning',
  'is-in_progress',
  // Runtime lifecycle unions generate these exact fixed-G2 modifiers.
  'is-done',
  'is-leaving',
  'is-emerald',
  'is-rose',
  'is-warning',
  'phase-completed',
  'phase-failed',
  'phase-suspended',
  'phase-working',
  'panel-bash',
  'panel-goal',
  'panel-plan',
  'panel-questions',
  'panel-subagent',
  'panel-todos',
  's-in_progress',
  's-done',
  's-pending',
  's-cancelled',
  'xterm-viewport',
  // KaTeX renderToString emits this display wrapper inside MarkdownMath.
  'katex-display',
  // @codemirror/search renders its own panel inside the existing NotesEditor.
  'cm-search',
  'g2-select--md',
  'g2-select--sm',
  // G2Menu generates the directional class from its closed motion union.
  'g2-popover-in-down-right',
  'yunbao-stream-text-delta--a',
  'yunbao-stream-text-delta--b',
]);

describe('fixed G2 CSS selector ownership', () => {
  it('declares every template-generated direct-dist spinner size explicitly', () => {
    const css = styleFiles.map((path) => readFileSync(path, 'utf8')).join('\n');
    for (const size of ['xs', 'sm', 'md', 'lg']) {
      const className = `ui-spinner--${size}`;
      expect(DYNAMIC_OR_EXTERNAL_CLASSES.has(className)).toBe(true);
      expect(cssSelectorClasses(css).has(className)).toBe(true);
    }
  });

  it('does not retain unreachable feature or animation selectors', () => {
    const source = productionSource(sourceRoot);
    const selectorClasses = new Set(
      styleFiles.flatMap((path) => [...cssSelectorClasses(readFileSync(path, 'utf8'))]),
    );
    const unreachable = [...selectorClasses]
      .filter((className) => !source.includes(className))
      .filter((className) => !DYNAMIC_OR_EXTERNAL_CLASSES.has(className))
      .sort();

    expect(unreachable).toEqual([]);
  });

  it('does not split an exact component selector across both stylesheet owners', () => {
    const [indexClasses, tokenClasses] = styleFiles.map((path) => (
      exactComponentSelectorClasses(readFileSync(path, 'utf8'))
    ));
    const splitOwners = [...(indexClasses ?? [])]
      .filter((className) => tokenClasses?.has(className))
      .sort();

    expect(splitOwners).toEqual([]);
  });

  it('does not retain the retired CSS mascot or generic product-shell approximations', () => {
    const css = styleFiles.map((path) => readFileSync(path, 'utf8')).join('\n');
    expect(css).not.toMatch(/yunbao-thinking-breath|yunbao-product-editor|yunbao-product-composer/u);
    expect(css).not.toMatch(/animate-(?:shimmer|subtle-pulse|progress-loading|scale-up)/u);
  });
});
