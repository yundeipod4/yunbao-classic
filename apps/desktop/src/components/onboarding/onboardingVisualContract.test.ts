import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const shell = readFileSync(new URL('./OnboardingShell.tsx', import.meta.url), 'utf8');
const language = readFileSync(new URL('./OnboardingLanguageToggle.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');

function onboardingSources(): Array<{ path: string; source: string }> {
  const root = new URL('./', import.meta.url).pathname;
  const sources: Array<{ path: string; source: string }> = [];
  const visit = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.name.endsWith('.tsx') && !entry.name.includes('.test.')) {
        sources.push({ path: path.slice(root.length), source: readFileSync(path, 'utf8') });
      }
    }
  };
  visit(root);
  return sources;
}

describe('fixed G2 onboarding visual contract', () => {
  it('uses the shared Dialog as the sole overlay and frame owner', () => {
    expect(shell).toContain("import { Dialog } from '../ui/Dialog';");
    expect(shell).toContain('<Dialog');
    expect(shell).toContain('panelClassName="g2-onboarding-dialog"');
    expect(shell).not.toContain('fixed inset-0');
    expect(shell).not.toContain('backdrop-blur');
    expect(shell).not.toContain('rounded-2xl');
    expect(shell).not.toContain('shadow-xl');
  });

  it('reuses the fixed G2 SegmentedControl for language', () => {
    expect(language).toContain("import { SegmentedControl } from '../ui/SegmentedControl';");
    expect(language).toContain('<SegmentedControl');
    expect(language).not.toContain('<button');
    expect(language).not.toContain('shadow-sm');
  });

  it('keeps onboarding inner chrome flat and tokenized', () => {
    expect(css).toMatch(/\.g2-onboarding-dialog__body\s*\{[^}]*display:\s*flex[^}]*flex-direction:\s*column[^}]*overflow:\s*hidden/su);
    expect(css).toMatch(/\.g2-onboarding-footer\s*\{[^}]*border-top:\s*1px solid var\(--yunbao-g2-line\)[^}]*background:\s*var\(--yunbao-g2-surface\)/su);
  });

  it('keeps every reachable onboarding step on semantic G2 owners', () => {
    const forbidden = /(?<![\w-])(?:space-[xy]-[^\s"'`]+|grid-cols-[^\s"'`]+|items-[^\s"'`]+|justify-[^\s"'`]+|max-w-[^\s"'`]+|mx-[^\s"'`]+|m[trbl]-[^\s"'`]+|p[trblxy]-[^\s"'`]+|gap-[^\s"'`]+|[wh]-[^\s"'`]+|min-w-[^\s"'`]+|flex(?:-[^\s"'`]+)?|shrink-[^\s"'`]+|truncate|break-(?:all|words)|select-[^\s"'`]+|text-(?:left|center|right|primary|on-[^\s"'`]+|status-[^\s"'`]+)|bg-[^\s"'`]+|border-[^\s"'`]+|rounded-[^\s"'`]+|shadow-[^\s"'`]+|overflow-[^\s"'`]+|yunbao-product-[^\s"'`]+|g2-weight-[^\s"'`]+|g2-type-[^\s"'`]+|g2-product-code-[^\s"'`]+)(?![\w-])/gu;
    const violations = onboardingSources().flatMap(({ path, source }) => (
      Array.from(source.matchAll(forbidden), (match) => `${path}:${match[0]}`)
    ));
    expect(violations).toEqual([]);

    expect(css).toMatch(/\.g2-onboarding-step\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*gap:\s*20px;/su);
    expect(css).toMatch(/\.g2-onboarding-intro__title\s*\{[^}]*font:\s*var\(--yunbao-g2-weight-medium\) var\(--yunbao-product-text-title\)\/1\.25 var\(--yunbao-font-ui\)/su);
    expect(css).toMatch(/\.g2-onboarding-intro__description\s*\{[^}]*max-width:\s*400px;[^}]*font:\s*var\(--yunbao-g2-weight-regular\) var\(--yunbao-product-text-control\)\/1\.5 var\(--yunbao-font-ui\)/su);
    expect(css).toMatch(/\.g2-onboarding-stepper__dot\s*\{[^}]*width:\s*8px;[^}]*height:\s*8px;[^}]*border-radius:\s*var\(--yunbao-g2-radius-full\)/su);
    expect(css).toMatch(/@media \(max-width:\s*480px\)\s*\{[\s\S]*?\.g2-onboarding-summary\s*\{[^}]*grid-template-columns:\s*1fr;/su);
  });
});
