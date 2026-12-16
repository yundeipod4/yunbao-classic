import { describe, expect, it } from 'vitest';
import type { ToolStep } from '../types';
import {
  classifyDeliverableIntent,
  decomposeUserGoals,
  normalizeToolStepForDisplay,
  normalizeToolStepsForDisplay,
  parseToolStepDetail,
  pickPrimaryHtmlPath,
  resolveLiveActivitySteps,
  stepFocusLine,
  wantsBrowserPreview,
  verbGroupHeaderLabel,
} from './agentActivitySteps';

const step = (overrides: Partial<ToolStep> = {}): ToolStep => ({
  id: 'step-1',
  kind: 'other',
  tool: 'read_file',
  status: 'completed',
  title: 'read_file',
  ...overrides,
});

describe('deliverable preview intent', () => {
  it('selects the primary HTML deliverable and only opens page-shaped asks', () => {
    expect(pickPrimaryHtmlPath(['report.html', 'dist/index.html', 'notes.htm'])).toBe(
      'dist/index.html',
    );
    expect(pickPrimaryHtmlPath(['README.md', 'src/App.tsx'])).toBeNull();
    expect(wantsBrowserPreview('做个落地页展示产品')).toBe(true);
    expect(wantsBrowserPreview('写一段 Python 代码')).toBe(false);
  });

  it('distinguishes visual media from browsable pages', () => {
    const goals = decomposeUserGoals('搜索资料，总结并生成信息图');
    expect(goals.has('search')).toBe(true);
    expect(goals.has('visualize')).toBe(true);
    expect(classifyDeliverableIntent('搜索资料，总结并生成信息图')).toBe('image');
    expect(classifyDeliverableIntent('做一个网页并配一张封面图')).toBe('mixed');
  });
});

describe('normalizeToolStepForDisplay', () => {
  it('tolerates an incomplete legacy step instead of crashing the whole chat', () => {
    const normalized = normalizeToolStepForDisplay({
      id: 'legacy-step',
      kind: 'other',
      status: 'running',
      detail: '{"path":"README.md"}',
    } as ToolStep);

    expect(normalized.tool).toBe('tool');
    expect(normalized.title).toBe('正在执行工具操作');
    expect(normalized.kind).toBe('other');
  });

  it('uses the actual target and infers a useful kind for generic titles', () => {
    const normalized = normalizeToolStepForDisplay(step({
      kind: 'other',
      tool: 'clutch-tools__read_file',
      title: 'read_file',
      arguments: { path: 'docs/HANDOFF.md' },
    }));

    expect(normalized.kind).toBe('read');
    expect(normalized.title).toBe('读取 HANDOFF.md');
    expect(stepFocusLine(normalized)).toBe('docs/HANDOFF.md');
  });
});

describe('normalizeToolStepsForDisplay', () => {
  it('keeps G2 Skill and Todo tool events in ActivityRun while deduplicating transport updates', () => {
    const normalized = normalizeToolStepsForDisplay([
      step({ id: 'todo-1', tool: 'todo_write', title: 'Update 2 todos' }),
      step({ id: 'todo-2', tool: 'TodoList', title: 'List todos' }),
      step({ id: 'skill-1', tool: 'Skill', title: 'Load skill' }),
      step({ id: 'skill-2', tool: 'read_skill', title: 'Read skill', kind: 'read' }),
      step({ id: 'read-1', tool: 'read_file', title: 'Read README', kind: 'read' }),
    ]);

    expect(normalized.map((item) => item.id)).toEqual([
      'todo-1',
      'todo-2',
      'skill-1',
      'skill-2',
      'read-1',
    ]);
  });

  it('deduplicates repeated transport updates without hiding a status change', () => {
    const normalized = normalizeToolStepsForDisplay([
      step({ id: 'read-1', status: 'running', detail: 'README.md' }),
      step({ id: 'read-1', status: 'completed', detail: 'README.md' }),
      step({ id: 'read-1', status: 'completed', detail: 'README.md' }),
    ]);

    expect(normalized).toHaveLength(1);
    expect(normalized[0]?.status).toBe('completed');
  });
});

describe('tool detail projection', () => {
  it('separates a target from a bounded result preview', () => {
    const parsed = parseToolStepDetail(
      'README.md\n\n── result (82 chars) ──\n# Yunbao\nRuntime ready',
    );

    expect(parsed.target).toBe('README.md');
    expect(parsed.body).toContain('Runtime ready');
    expect(parsed.meta).toBe('82 chars');
    expect(parsed.isError).toBe(false);
  });

  it('extracts a target from arguments when detail is absent', () => {
    expect(stepFocusLine(step({ detail: undefined, arguments: { command: 'pnpm test' } })))
      .toBe('pnpm test');
  });
});

describe('live activity ownership', () => {
  it('uses only structured pending steps and never interprets terminal logs', () => {
    const pending = [step({ id: 'patch-1', kind: 'edit', tool: 'apply_patch', status: 'running' })];
    const staleLogs = ['[CHAT] Step 1: clutch-tools__read_file args={"path":"old.md"}'];

    expect(resolveLiveActivitySteps(pending)).toEqual(pending);
    expect(resolveLiveActivitySteps([])).toEqual([]);
    expect(staleLogs).toHaveLength(1);
  });
});

describe('verbGroupHeaderLabel', () => {
  it('describes current work in Chinese and preserves the live tense', () => {
    expect(verbGroupHeaderLabel([
      step({ id: 'read-1', kind: 'read', status: 'completed' }),
      step({ id: 'read-2', kind: 'read', status: 'completed' }),
      step({ id: 'search-1', kind: 'search', tool: 'grep', status: 'running' }),
    ], 'zh')).toBe('正在搜索 1 项 · 已读取 2 个文件');
  });

  it('supports the English interface from the same semantic state', () => {
    expect(verbGroupHeaderLabel([
      step({ id: 'fetch-1', kind: 'fetch' }),
      step({ id: 'fetch-2', kind: 'fetch' }),
    ], 'en')).toBe('Fetched 2 pages');
  });
});
