import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TaskNoteEvolution } from '@yunbao/workstation-shared-types';
import { searchTaskNoteStages, taskNoteOverviewBranchPaths, taskNoteOverviewReturnPath, taskNoteReturnTarget, taskNoteScrollContainer } from './taskNoteEvolutionReading';

afterEach(() => vi.unstubAllGlobals());

describe('the original reading scroll owner', () => {
  it('uses the viewport when body overflow propagates to it, while retaining a genuinely scrolling body', () => {
    const root = { parentElement: null, clientHeight: 820, scrollHeight: 5400 };
    const body = { parentElement: root, clientHeight: 5400, scrollHeight: 5400 };
    const element = { parentElement: body, ownerDocument: { body, scrollingElement: root } } as unknown as HTMLElement;
    vi.stubGlobal('getComputedStyle', (node: unknown) => ({ overflowY: node === body ? 'auto' : 'visible' }));
    expect(taskNoteScrollContainer(element)).toBe(root);
    body.clientHeight = 820;
    expect(taskNoteScrollContainer(element)).toBe(body);
  });
  it('retains the existing panel scroll owner even before its content overflows', () => {
    const root = { parentElement: null, clientHeight: 820, scrollHeight: 820 };
    const body = { parentElement: root, clientHeight: 820, scrollHeight: 820 };
    const panel = { parentElement: body, clientHeight: 400, scrollHeight: 400 };
    const element = { parentElement: panel, ownerDocument: { body, scrollingElement: root } } as unknown as HTMLElement;
    vi.stubGlobal('getComputedStyle', (node: unknown) => ({ overflowY: node === root ? 'visible' : 'auto' }));
    expect(taskNoteScrollContainer(element)).toBe(panel);
  });
});

const statement = (text: string, excerpt = '') => ({ text, basis: 'source' as const, sources: [{ key: { kind: 'message' as const, run_id: 'run', message_id: 'technical-id' }, excerpt }] });
const report = (text: string, target: string | null = null) => ({ summary: statement(text), instruction: null, choice: null, result: null,
  status: 'awaiting' as const, evidence_refs: [], remaining_questions: [], return_to_node_id: target, created_revision: 1 });
const graph = (): TaskNoteEvolution => ({ mainline: ['goal', 'delivery'], summaries: [], nodes: [
  { id: 'goal', kind: 'goal', title: '守住初始目标', origin_node_id: null, reports: [report('已确认交付')] },
  { id: 'delivery', kind: 'stage', title: '回到交付', origin_node_id: null, reports: [report('同范围验证')] },
  { id: 'branch', kind: 'branch', title: '查清失败原因', origin_node_id: 'goal', reports: [report('已被替代的旧结论'),
    { ...report('核对 HTTPX 取消'), summary: statement('核对 HTTPX 取消', '不把返回主线当已解决') }] },
] });

describe('saved-stage locator', () => {
  it('orders by current mainline and origin, with only stages shown before entering a query', () => {
    const evolution = graph();
    expect(searchTaskNoteStages(evolution, '').map(item => item.node.id)).toEqual(['goal', 'delivery']);
    expect(searchTaskNoteStages(evolution, '  ').map(item => item.node.id)).toEqual(['goal', 'delivery']);
    expect(searchTaskNoteStages(evolution, '交付').map(item => item.node.id)).toEqual(['goal', 'delivery']);
  });
  it('matches current readable statements and excerpts case-insensitively, not IDs or superseded reports', () => {
    const evolution = graph();
    expect(searchTaskNoteStages(evolution, 'httpx').map(item => item.node.id)).toEqual(['branch']);
    expect(searchTaskNoteStages(evolution, '已解决')[0].excerpt).toContain('不把返回主线当已解决');
    for (const query of ['technical-id', 'run', '已被替代的旧结论', '不存在的词']) expect(searchTaskNoteStages(evolution, query)).toEqual([]);
  });
  it('keeps result excerpts short without truncating the selected stored record', () => {
    const evolution = graph();
    evolution.nodes[1].reports[0].summary = statement('开头'.repeat(40) + '独特线索' + '后面'.repeat(90));
    const [{ excerpt, node }] = searchTaskNoteStages(evolution, '独特线索');
    expect(excerpt).toContain('独特线索');
    expect(excerpt.length).toBeLessThanOrEqual(102);
    expect(excerpt.startsWith('…')).toBe(true); expect(excerpt.endsWith('…')).toBe(true);
    expect(node.reports[0].summary.text.length).toBeGreaterThan(200);
  });
});

describe('grounded return and measured link geometry', () => {
  it('returns above the goal axis through the destination gutter, including same-origin returns', () => {
    const branch = { x: 64, y: 120 };
    for (const target of [{ x: 280, y: 190 }, { x: 36, y: 190 }, { x: 64, y: 190 }]) {
      const path = taskNoteOverviewReturnPath(branch, target);
      expect(path).toMatch(/^M64 120 H/);
      expect(path).toContain(' C');
      expect(path.endsWith(`${target.x} 190`)).toBe(true);
      expect(path).not.toMatch(/NaN|Infinity/);
    }
  });
  it('draws smooth symmetrical overview branch curves on narrow 430px columns with missing and same-origin returns', () => {
    const origin = { x: 112, y: 180 };
    const upperBranch = { x: 148, y: 118 };
    const upperTarget = { x: 184, y: 180 };
    const upper = taskNoteOverviewBranchPaths(origin, upperBranch, upperTarget);
    // Upper split must curve directly from origin.x to branch.x without backtracking to branch.left (76).
    expect(upper.split).toBe('M112 180 H112 C130 180 130 118 148 118 L148 118');
    expect(upper.returned).toBe('M148 118 H148 C166 118 166 180 184 180 L184 180');
    const noReturn = taskNoteOverviewBranchPaths(origin, upperBranch);
    expect(noReturn.split).toBe(upper.split);
    expect(noReturn.returned).toBeUndefined();
    const sameOrigin = taskNoteOverviewBranchPaths(origin, upperBranch, origin);
    expect(sameOrigin.returned).toMatch(/L112 180$/);
  });
  it('uses only a current mainline target at or after the branch origin', () => {
    const evolution = graph(); const branch = evolution.nodes[2];
    for (const id of ['goal', 'delivery']) { branch.reports.at(-1)!.return_to_node_id = id; expect(taskNoteReturnTarget(branch, evolution)).toBe(id); }
    for (const id of [null, 'removed', 'branch']) { branch.reports.at(-1)!.return_to_node_id = id; expect(taskNoteReturnTarget(branch, evolution)).toBeNull(); }
    branch.origin_node_id = 'delivery'; branch.reports.at(-1)!.return_to_node_id = 'goal';
    expect(taskNoteReturnTarget(branch, evolution)).toBeNull();
    branch.origin_node_id = 'removed'; expect(taskNoteReturnTarget(branch, evolution)).toBeNull();
    expect(taskNoteReturnTarget(evolution.nodes[0], evolution)).toBeNull();
  });
  it('routes stacked branches outside the lower card in either direction', () => {
    const low = { x: 200, y: 220 };
    const high = { x: 268, y: 70 };
    const labels = [{ left: 164, right: 362, top: 100, bottom: 160 }];
    const paths = taskNoteOverviewBranchPaths(low, high, low, labels);
    expect(paths.split).toMatch(/^M200 220 .*156 .*H268$/);
    expect(paths.returned).toMatch(/^M268 70 .*156 .*H200$/);
    expect(taskNoteOverviewBranchPaths(low, high, undefined, labels).returned).toBeUndefined();
  });

  it('keeps a distant return outside the next change label', () => {
    const branch = { x: 151, y: 43 }, delivery = { x: 355, y: 116 };
    const labels = [{ left: 229, right: 265, top: 59, bottom: 80 }];
    expect(taskNoteOverviewReturnPath(branch, delivery, labels)).toMatch(/^M151 43 H271 .*L355 116$/);
  });
});
