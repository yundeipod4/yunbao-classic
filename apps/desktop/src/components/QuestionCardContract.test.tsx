import { readFileSync } from 'node:fs';

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { QuestionCard } from '../types';
import { G2_LIVE_DIST_CSS, G2_LIVE_DIST_JS, g2LiveCssDeclarations } from '../testSupport/g2LiveDistTestReference';
import { QuestionCardView, questionKeyboardAction } from './QuestionCardView';
import { translateText } from './LanguageContext';
import { pragmaAuthoringReview } from '../services/pragmaAuthoringReview';

const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
const referenceCss = G2_LIVE_DIST_CSS;
const referenceJs = G2_LIVE_DIST_JS;
const t = (key: string) => key;

function cssRule(selector: string): string {
  const escaped = selector.replaceAll('.', '\\.').replaceAll('\n', '\\n');
  return css.match(new RegExp('(?:^|\\n)' + escaped + '\\s*\\{[^}]*\\}', 'su'))?.[0] ?? '';
}

const card: QuestionCard = {
  questionId: 'question-contract',
  question: '选择数据库？',
  options: [],
  questions: [
    {
      id: 'storage',
      header: '数据层',
      question: '选择数据库？',
      options: [
        { id: 'pg', label: 'Postgres', description: '适合多人协作', recommended: true },
        { id: 'sqlite', label: 'SQLite' },
      ],
      allowOther: true,
      otherLabel: '其他数据库',
    },
    {
      id: 'features',
      question: '需要哪些能力？',
      options: [{ id: 'backup', label: '备份' }],
      multiSelect: true,
    },
  ],
  status: 'pending',
};

describe('current direct dist-web QuestionCard presentation', () => {
  it('renders original prepared resource punctuation literally without injecting Markdown', () => {
    const name = 'connection-a_v1.2 (测试) [model](https://example.com) **原名**';
    const review = pragmaAuthoringReview({ authoringReview: { status: 'ready', changeSetId: 'change-1', projectRevision: 1,
      changes: [{ ref: 'expert:one', action: 'created', resourceKind: 'Expert', name }] } } as Parameters<typeof pragmaAuthoringReview>[0]);
    for (const status of ['pending', 'answered'] as const) {
      const html = renderToStaticMarkup(<QuestionCardView card={{ ...card, status, questions: [{ ...card.questions![0], ...review }] }} t={t} />);
      expect(html).toContain(`新建 · 专家 · ${name}`);
      expect(html).not.toContain('href="https://example.com"');
      expect(html).not.toContain('<strong>原名</strong>');
    }
  });
  it('keeps evidence disclosures collapsed and available in both the pending decision and original receipt', () => {
    const review = { ...card, questions: [{ ...card.questions![0], body: '更新一位专家',
      disclosures: [{ title: '字段变更摘要', body: '原值与新值' }] }] };
    for (const status of ['pending', 'answered'] as const) {
      const html = renderToStaticMarkup(<QuestionCardView card={{ ...review, status }} t={t} />);
      expect(html).toContain('<summary>字段变更摘要</summary>');
      expect(html).toContain('原值与新值');
      expect(html).not.toMatch(/<details[^>]*\bopen(?:=|\s|>)/);
      expect(html).toContain('更新一位专家');
    }
  });
  it('shows read-only member origin in the same pending card and collected receipt', () => {
    const original = { ...card, source: { id: 'member-b', label: '原研发专家', detail: '核对材料 B' } };
    for (const status of ['pending', 'answered'] as const) {
      const html = renderToStaticMarkup(<QuestionCardView card={{ ...original, status }} t={t} />);
      expect(html).toContain('data-testid="question-source"');
      expect(html).toContain('原研发专家 · 核对材料 B');
      expect(html).toContain('title="原研发专家 · 核对材料 B\nmember-b"');
      expect(html).toContain('选择数据库？');
    }
    expect(renderToStaticMarkup(<QuestionCardView card={card} t={t} />)).not.toContain('question-source');
  });
  it('keeps a nameless invocation available for inspection without printing its ID as a user-facing heading', () => {
    const id = '4657e900-56bd-4e56-a85c-b64fb7649f44';
    for (const status of ['pending', 'answered'] as const) {
      const html = renderToStaticMarkup(<QuestionCardView card={{ ...card, status, source: { id, label: id } }} t={t} />);
      expect(html).toContain(`title="${id}"`);
      expect(html).not.toContain(`>${id}<`);
      expect(html).not.toContain('placeholder="其他数据库"');
      expect(html).toContain('选择数据库？');
    }
  });
  it('keeps mandatory native decisions in the original card without dismissing them as answers', () => {
    const required = { ...card, allowSkip: false };
    const html = renderToStaticMarkup(<QuestionCardView card={required} t={t} onAnswer={() => {}} />);
    expect(html).toContain('class="qcard"');
    expect(html).not.toContain('title="Dismiss"');
    expect(html).not.toContain('>Dismiss<');
    const args = { key: 'Escape', step: 0, answers: {}, minimized: false, busy: false, inField: false };
    expect(questionKeyboardAction({ ...args, card: required })).toEqual({ type: 'none' });
    expect(questionKeyboardAction({ ...args, card })).toEqual({ type: 'dismiss' });
  });
  it('renders each collected selection separately in option order and preserves free text', () => {
    const receipt: QuestionCard = {
      ...card, status: 'answered',
      questions: card.questions!.map(question => ({ ...question, multiSelect: true })),
      answers: { storage: { kind: 'multiWithOther', optionIds: ['sqlite', 'pg'], otherText: '自有数据' },
        features: { kind: 'skipped' } },
    };
    const original = JSON.stringify(receipt);
    const html = renderToStaticMarkup(<QuestionCardView card={receipt} t={key => translateText(key, 'zh')} />);
    expect(html.match(/class="rc-answer"/g)).toHaveLength(3);
    expect(html).not.toContain('rc-g');
    expect(html).toContain('已收集回答 · 2 个问题');
    expect(html.indexOf('>Postgres<')).toBeLessThan(html.indexOf('>SQLite<'));
    expect(html).toContain('class="rc-ds">（自由输入）');
    expect(html).toContain('class="rc-qskip">未作答');
    expect(html).toContain('自有数据');
    expect(JSON.stringify(receipt)).toBe(original);
  });

  it('tracks the current standalone hierarchy and direct scoped selectors', () => {
    expect(referenceJs).toContain('__name:"QuestionCard"');
    expect(g2LiveCssDeclarations('.qcard', 'background')).toEqual([{ value: 'var(--color-bg-translucent)', important: false, conditions: [] }]);
    expect(g2LiveCssDeclarations('.qcard', 'border')).toEqual([{ value: 'var(--p-hairline) solid var(--color-text-quaternary)', important: false, conditions: [] }]);
    expect(g2LiveCssDeclarations('.qcard', 'border-radius')).toEqual([{ value: 'var(--radius-2xl)', important: false, conditions: [] }]);
    expect(g2LiveCssDeclarations('.qcard', 'box-shadow')).toEqual([{ value: 'var(--shadow-input)', important: false, conditions: [] }]);
    for (const selector of ['qh', 'qh-chip', 'qh-ic', 'qtitle', 'qmin', 'qclose', 'qbody', 'qopts', 'qopt', 'qopt-key', 'qopt-glyph', 'qfoot', 'qbtns']) {
      expect(referenceCss).toMatch(new RegExp('\\.' + selector + '\\[data-v-[^\\]]+\\]', 'u'));
    }
    expect(css).not.toContain('.qcard.ui-card');
  });

  it('renders direct header, body, option glyph and footer anatomy', () => {
    const html = renderToStaticMarkup(
      <QuestionCardView card={card} t={t} interactive onAnswer={() => undefined} />,
    );

    expect(html).toContain('class="qcard"');
    expect(html).not.toContain('ui-card');
    expect(html).toContain('class="qh"');
    expect(html).toContain('class="qh-chip"');
    expect(html).toContain('class="qtitle">数据层 · 选择数据库？</span>');
    expect(html).toMatch(/class="[^"]*\bqmin\b[^"]*"/u);
    expect(html).toMatch(/class="[^"]*\bqclose\b[^"]*"/u);
    expect(html).toContain('class="qbody"');
    expect(html).toContain('class="qopts"');
    expect(html).toContain('class="qopt selected"');
    expect(html).toContain('class="qopt-key">1</span>');
    expect(html).not.toContain('qopt-glyph');
    expect(html.indexOf('class="qopt-text"')).toBeLessThan(html.indexOf('class="qopt-key"'));
    expect(html).toContain('class="qh-ic"');
    expect(html).toContain('class="qopt-text"');
    expect(html).toContain('class="qfoot"');
    expect(html).toContain('class="qbtns"');
    expect(html).toContain('data-button-size="md"');
    expect(html).toContain('data-button-variant="primary"');
    expect(html).toContain('data-button-variant="ghost"');
    expect(html).toContain('cbtn cbtn--primary');
    expect(html).not.toContain('class="qhint"');
  });

  it('copies the direct standalone question geometry without a second card owner', () => {
    const cardRule = cssRule('.qcard');
    const headerRule = cssRule('.qh');
    const chipRule = cssRule('.qh-chip');
    const bodyRule = cssRule('.qbody');
    const optionRule = cssRule('.qopt');
    const footerRule = cssRule('.qfoot');

    expect(cardRule).toContain('margin: var(--space-2) 0');
    expect(cardRule).toContain('border: var(--p-hairline) solid var(--color-text-quaternary)');
    expect(cardRule).toContain('border-radius: var(--radius-2xl)');
    expect(cardRule).toContain('box-shadow: var(--shadow-input)');
    expect(headerRule).toContain('align-items: center');
    expect(headerRule).toContain('padding: var(--space-3) var(--space-3) 0');
    expect(chipRule).toContain('width: var(--p-chip-num)');
    expect(bodyRule).toContain('min-height: min(var(--question-card-body-min-h)');
    expect(bodyRule).toContain('padding: 0 var(--space-3)');
    expect(optionRule).toContain('gap: var(--space-2)');
    expect(optionRule).toContain('padding: 6px var(--space-2)');
    expect(optionRule).not.toContain('border:');
    expect(footerRule).toContain('gap: var(--space-2)');
    expect(footerRule).toContain('margin-top: 10px');
    expect(footerRule).not.toContain('border-top:');
  });

  it('uses the real 2.3.1 checkbox glyph for multi-select and no fake radio/checkbox drawing', () => {
    const multi: QuestionCard = { ...card, questions: [card.questions![1]] };
    const html = renderToStaticMarkup(<QuestionCardView card={multi} t={t} interactive onAnswer={() => undefined} />);
    expect(html).toContain('class="qopt-glyph"');
    expect(html).toContain('data-g2-icon-name="checkbox-empty"');
    expect(cssRule('.qopt-glyph')).toContain('width: 22px');
    expect(cssRule('.qopt-key')).toContain('margin-left: auto');
    expect(g2LiveCssDeclarations('.qopt-key', 'width')).toEqual([{ value: '22px', important: false, conditions: [] }]);
    expect(g2LiveCssDeclarations('.qopt-key', 'height')).toEqual([{ value: '22px', important: false, conditions: [] }]);
    expect(css).not.toContain('.qopt-glyph.rad');
    expect(css).not.toContain('.qopt-glyph.chk::after');
  });
});
