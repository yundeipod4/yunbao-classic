import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { ChatContextIndicator } from './ChatContextIndicator';

describe('ChatContextIndicator fixed G2 contract', () => {
  it('adds a quiet sourced-check hint without changing context usage or inventing a verdict', () => {
    const html = renderToStaticMarkup(<ChatContextIndicator used={100} windowSize={1000} percentage={10} estimated={false}
      onOpenTaskNotes={() => {}} taskNoteAttention />);
    expect(html).toContain('检查有新依据，待你核对');
    expect(html).toContain('data-task-note-attention="true"');
    expect(html).toContain('ctx-record-attention');
    expect(html).toContain('context 100/1K · 10%');
    expect(html).not.toContain('已偏离');
    const plain = renderToStaticMarkup(<ChatContextIndicator used={100} windowSize={1000} percentage={10} estimated={false} />);
    expect(plain).not.toContain('ctx-record-attention');
  });
  it('uses the shared 16px ring while keeping exact counts in accessible text only', () => {
    const html = renderToStaticMarkup(
      <ChatContextIndicator
        used={33_000}
        windowSize={1_000_000}
        percentage={3}
        estimated={false}
      />,
    );

    expect(html).toContain('data-surface-owner="g2-tooltip-trigger"');
    expect(html).toContain('data-testid="chat-context-indicator"');
    expect(html).toContain('data-context-ring="g2"');
    expect(html).not.toContain('width="20"');
    expect(html).not.toContain('height="20"');
    expect(html).toContain('class="ctx-ring"');
    expect(html).toContain('context 33K/1.0M · 3%');
    expect(html).not.toContain('class="ctx-num"');
    expect(html).not.toContain('>context 33K/1.0M · 3%</span>');
    expect(html).not.toContain('h-8');
    expect(html).not.toContain('title=');
  });

  it('uses the shared fixed G2 tooltip mechanism and the sampled black-surface text roles', () => {
    const component = readFileSync(new URL('./ChatContextIndicator.tsx', import.meta.url), 'utf8');

    expect(component).toContain("import { G2Tooltip } from '../ui/G2Tooltip';");
    expect(component).toContain('<G2Tooltip');
    expect(component).toContain('g2-context-tooltip__muted');
    expect(component).toContain('g2-context-tooltip__strong');
    expect(component).not.toContain('title={');
  });

  it('keeps visual progress on the exact G2 accent instead of adding local warning colours', () => {
    const source = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
    const component = readFileSync(new URL('./ChatContextIndicator.tsx', import.meta.url), 'utf8');

    expect(source).toMatch(/\.ctx-ring-fill\s*\{[^}]*stroke:\s*var\(--yunbao-g2-accent\)/s);
    expect(source).not.toContain(".ctx-group[data-context-level='warning']");
    expect(source).not.toContain(".ctx-group[data-context-level='danger']");
    expect(component).not.toContain('data-context-level');
  });

  it('ports the fixed Composer trigger geometry without an invented hover surface', () => {
    const source = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
    const start = source.indexOf('.ctx-group {');
    const end = source.indexOf('\n}', start) + 2;
    const rule = source.slice(start, end);

    expect(rule).toContain('display: flex;');
    expect(rule).toContain('gap: 4px;');
    expect(rule).toContain('padding: 2px 0;');
    expect(rule).toContain('border-radius: var(--yunbao-g2-radius-xs);');
    expect(rule).not.toContain('background');
    expect(source).not.toContain('.ctx-group:hover');
  });

  it('belongs to the Composer toolbar instead of the Dock work rail', () => {
    const feed = readFileSync(new URL('../ChatFeed.tsx', import.meta.url), 'utf8');
    const composer = readFileSync(new URL('../ChatInputBar.tsx', import.meta.url), 'utf8');

    expect(feed).toContain('const composerContextIndicator = showEmptyState ? null : contextUsageIndicator;');
    expect(feed).toContain('contextIndicator={composerContextIndicator}');
    expect(feed).not.toContain('trailing={contextUsageIndicator}');
    expect(composer).toContain('data-composer-accessory="context"');
  });
});
