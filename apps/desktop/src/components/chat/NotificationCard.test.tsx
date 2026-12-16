import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { NotificationItem } from '../../types';
import { NotificationCard } from './NotificationCard';

const t = (key: string) => key;

const completed: NotificationItem = {
  id: 'task-1',
  type: 'task.completed',
  sourceKind: 'task',
  sourceId: 'bg-1',
  title: '索引完成',
  body: '已写入结果',
  severity: 'info',
  createdAt: '2026-08-28T01:00:00Z',
  outputFile: { path: 'out/index.json' },
  raw: '{"status":"completed"}',
  status: 'completed',
};

describe('fixed G2 NotificationCard', () => {
  it('renders one notification with the fixed status, metadata and detail anatomy', () => {
    const html = renderToStaticMarkup(<NotificationCard items={[completed]} t={t} />);

    expect(html).toContain('data-surface-owner="g2-notification-card"');
    expect(html).toContain('class="g2-notification-card is-ok"');
    expect(html).toContain('data-g2-icon-name="check"');
    expect(html).toContain('Background task completed');
    expect(html).toContain('索引完成');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('class="g2-notification-detail" hidden=""');
    expect(html).toContain('task.completed');
    expect(html).toContain('task · bg-1');
    expect(html).toContain('out/index.json');
    expect(html).toContain('Raw payload');
  });

  it('groups contiguous items with the fixed G2 group head and severity dots', () => {
    const failed: NotificationItem = {
      ...completed,
      id: 'task-2',
      type: 'subagent.failed',
      sourceKind: 'subagent',
      sourceId: 'sub-2',
      title: '检查失败',
      status: 'failed',
      severity: 'error',
    };
    const html = renderToStaticMarkup(
      <NotificationCard items={[completed, failed]} t={t} />,
    );

    expect(html).toContain('data-surface-owner="g2-notification-group"');
    expect(html).toContain('2 notifications');
    expect(html).toContain('索引完成 · 检查失败');
    expect(html).toContain('class="g2-notification-dot is-done"');
    expect(html).toContain('class="g2-notification-dot is-error"');
    expect(html).toContain('data-g2-icon-name="terminal"');
  });

  it('uses one fixed-G2 CSS owner without the retired approximation', () => {
    const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
    const source = readFileSync(new URL('./NotificationCard.tsx', import.meta.url), 'utf8');

    expect(css).toMatch(/\.g2-notification-card\s*,\s*\.g2-notification-group\s*\{[^}]*animation:\s*kimi-card-in/su);
    expect(css).toMatch(/\.g2-notification-head\s*\{[^}]*padding:\s*8px 12px/su);
    expect(css).toMatch(/\.g2-notification-chip\s*\{[^}]*width:\s*28px[^}]*height:\s*28px/su);
    expect(source).not.toContain('g2-structured-notice');
  });
});
