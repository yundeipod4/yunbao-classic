import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';
import { parseHandoffSummarySections } from '../services/handoffPresentation';

const source = readFileSync(new URL('./HandoffCard.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

describe('handoff G2 information contract', () => {
  it('keeps Markdown headings inside bracket-anchored section bodies', () => {
    expect(parseHandoffSummarySections([
      '【任务目标与要求】保留检查结构',
      '## 消息契约',
      '- narration 先出现',
      '【任务计划】先验证，再修复',
    ].join('\n'))).toEqual([
      {
        title: '任务目标与要求',
        body: '保留检查结构\n## 消息契约\n- narration 先出现',
      },
      { title: '任务计划', body: '先验证，再修复' },
    ]);
  });

  it('keeps every section body readable and editable without an accordion owner', () => {
    expect(source).toContain('g2-handoff-summary-list');
    expect(source).toContain('g2-handoff-summary-section');
    expect(source).toContain('<Textarea');
    expect(source).not.toContain('<Card');
    expect(source).not.toContain('handoffAccordionLayout');
    expect(source).not.toContain('handoff-summary-slot');
    expect(source).not.toContain('aria-hidden={interactive ? undefined : true}');
  });

  it('uses the shared dialog and exact G2 field primitives without a local Card owner', () => {
    expect(source).toContain('<Dialog');
    expect(source).toContain('purpose="handoff"');
    expect(source).not.toContain("from './ui/Card'");
    expect(source).toContain("from './ui/Textarea'");
    expect(source).toContain('<Textarea');
    expect(source).toContain("from './ui/Button'");
    expect(source).toContain("from './ui/G2Select'");
    expect(source).toContain("from './ui/SegmentedControl'");
    expect(source).toContain("from './ui/G2Spinner'");
    expect(source).toContain("from '../services/handoffPresentation'");
    expect(source).not.toMatch(/function sectionsToBracketText|const re = \/【/u);
    expect(source).toContain('<SegmentedControl');
    expect(source.match(/<Button/gu)?.length ?? 0).toBeGreaterThanOrEqual(3);
    expect(source).not.toContain('agentMenuOpen');
    expect(source).not.toMatch(/\bfont-bold\b|\bfont-semibold\b|\buppercase\b|\btracking-widest\b/u);
    expect(source).not.toMatch(/rounded-xl px-3\.5 py-2\.5|rounded-xl bg-\[var\(--yunbao-action-fill\)\]/u);
    expect(source).not.toMatch(/\bbg-black\b|\bbg-white\b/u);
  });

  it('uses one semantic flat form anatomy with no utility or local typography classes', () => {
    for (const className of [
      'g2-handoff-summary-label',
      'g2-handoff-summary-state',
      'g2-handoff-summary-state__copy',
      'g2-handoff-summary-manual',
      'g2-handoff-field',
      'g2-handoff-field__label',
      'g2-handoff-mode-hint',
    ]) expect(source).toContain(className);

    const classPayloads = [...source.matchAll(/className\s*=\s*"([^"]*)"/gsu)]
      .map((match) => match[1] ?? '')
      .join(' ');
    expect(classPayloads).not.toMatch(
      /(?:^|\s)(?:flex|flex-[\w-]+|items-[\w-]+|justify-[\w-]+|gap-[\d.]+|space-[xy]-[\d.]+|h-\d+|w-full|p[trblxy]?-[\d.]+|m[trblxy]?-[\d.]+|text-(?:center|on-[\w/-]+)|g2-chat-type-[\w-]+|g2-weight-[\w-]+)(?=\s|$)/u,
    );
  });

  it('owns fixed G2 flat sections, state, field and narrow-width geometry in CSS', () => {
    expect(css).toMatch(/\.g2-handoff-summary-list\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*border-top:\s*1px solid var\(--yunbao-g2-line\);[^}]*border-bottom:\s*1px solid var\(--yunbao-g2-line\);/su);
    expect(css).toMatch(/\.g2-handoff-summary-section\s*\{[^}]*padding:\s*12px 0;/su);
    expect(css).toMatch(/\.g2-handoff-summary-state\s*\{[^}]*display:\s*flex;[^}]*min-height:\s*192px;[^}]*align-items:\s*center;[^}]*justify-content:\s*center;/su);
    expect(css).toMatch(/\.g2-handoff-field__label,\s*\.g2-handoff-summary-label\s*\{[^}]*font:\s*var\(--yunbao-g2-weight-medium\) var\(--yunbao-product-text-meta\)\/var\(--yunbao-g2-leading-normal\) var\(--yunbao-font-ui\);/su);
    expect(css).toMatch(/@media \(max-width:\s*640px\)[\s\S]*?\.g2-handoff-dialog__scroll\s*\{[^}]*padding-inline:\s*14px;/su);
    expect(css).toMatch(/@media \(max-width:\s*480px\)[\s\S]*?\.g2-handoff-summary-state\s*\{[^}]*min-height:\s*148px;/su);
  });
});
