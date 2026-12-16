import { describe, expect, it } from 'vitest';

import type { SessionRecord } from './runApi';
import { cleanSessionDisplayTitle, sessionDisplayTitle } from './sessionDisplayTitle';

const session = (patch: Partial<SessionRecord> = {}): SessionRecord => ({
  run_id: 'run-1',
  workflow_id: '',
  status: 'idle',
  started_at: '2026-07-25T00:00:00Z',
  ...patch,
});

describe('sessionDisplayTitle', () => {
  it('does not repeat the built-in agent name as the task title', () => {
    expect(sessionDisplayTitle(session({ title: '@云宝助手' }))).toBe('新建会话');
    expect(sessionDisplayTitle(session({ title: '云宝助手' }))).toBe('新建会话');
  });

  it('keeps the actual task summary after a leading agent mention', () => {
    expect(sessionDisplayTitle(session({ title: '@云宝助手 评估接入方案' }))).toBe(
      '评估接入方案',
    );
  });

  it('removes legacy segment suffixes without changing meaningful titles', () => {
    expect(cleanSessionDisplayTitle('版本 · 段2')).toBe('版本');
    expect(sessionDisplayTitle(session({ title: '云宝助手能力分析' }))).toBe(
      '云宝助手能力分析',
    );
  });

  it('falls back to workflow names before the generic new-session label', () => {
    expect(sessionDisplayTitle(session({ workflow_id: '病理云方案' }))).toBe('病理云方案');
  });

  it('treats punctuation-only persisted titles as invalid', () => {
    expect(sessionDisplayTitle(session({ title: '。' }))).toBe('新建会话');
    expect(sessionDisplayTitle(session({ title: '……', workflow_id: '病理云方案' }))).toBe(
      '病理云方案',
    );
  });
});
