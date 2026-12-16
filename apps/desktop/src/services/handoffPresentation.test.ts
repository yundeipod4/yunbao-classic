import { describe, expect, it } from 'vitest';

import type { SessionRecord } from './runApi';
import {
  parseHandoffSummarySections,
  projectHandoffDetail,
  serializeHandoffSummarySections,
  handoffEditorSections,
  serializeHandoffDraft,
} from './handoffPresentation';

function session(
  runId: string,
  patch: Partial<SessionRecord> = {},
): SessionRecord {
  return {
    run_id: runId,
    project_id: 'project-1',
    title: runId,
    status: 'idle',
    started_at: '2026-08-30T00:00:00.000Z',
    ...patch,
  } as SessionRecord;
}

describe('handoff presentation projection', () => {
  it('edits only six sections while retaining identity, references and empty edits', () => {
    const original = { id: 'fixed', created_at: 123, source: { run_id: 'source' },
      refs: { task_note_materials: [{ label: '未验收', content: { text: 'agent_claim' } }], handoff_file: 'old.md' },
      chain: { chain_id: 'root' }, summary: { plan: 'old', progress: 'claimed' } };
    const raw = JSON.stringify(original);
    const sections = handoffEditorSections('', raw);
    expect(sections).toHaveLength(6);
    sections[1].body = 'new\n## 仍是正文';
    sections[2].body = '';
    const result = JSON.parse(serializeHandoffDraft(sections, raw));
    expect(result).toMatchObject({ ...original, summary: { plan: 'new\n## 仍是正文', progress: '' } });
    expect(JSON.parse(raw)).toEqual(original);
    expect(serializeHandoffDraft(sections)).toContain('new\n## 仍是正文');
  });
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

  it('serializes only non-empty editable sections into the backend bracket contract', () => {
    expect(serializeHandoffSummarySections([
      { title: '任务目标与要求', body: '  保留数据  ' },
      { title: '任务计划', body: '   ' },
      { title: '注意事项', body: '不要丢会话' },
    ])).toBe('【任务目标与要求】保留数据\n【注意事项】不要丢会话');
  });

  it('projects raw lineage and serialized summary into stable G2 view data', () => {
    const projected = projectHandoffDetail({
      sessions: [
        session('root', { chain_id: 'root', segment: 1, title: '起点' }),
        session('handoff', {
          chain_id: 'root',
          segment: 2,
          handoff_from: 'root',
          title: '第二棒',
          frozen: true,
          handoff_summary: JSON.stringify({
            summary: {
              goal_and_requirements: '守住唯一消息链',
              progress: '完成投影',
            },
          }),
        }),
        session('branch', {
          chain_id: 'root',
          segment: 3,
          branch_of: 'handoff',
          title: '分支',
          handoff_summary: '纯文本摘要',
        }),
      ],
      currentRunId: 'root',
      inspectedRunId: 'handoff',
      nowMs: Date.parse('2026-08-30T01:00:00.000Z'),
    });

    expect(projected.handoffCount).toBe(2);
    expect(projected.items.map((item) => ({
      runId: item.runId,
      relation: item.relation,
      selected: item.selected,
      statusLabel: item.statusLabel,
      summary: item.summaryPreview,
    }))).toEqual([
      {
        runId: 'root',
        relation: 'root',
        selected: false,
        statusLabel: '当前会话',
        summary: '任务起点，保留最初目标与完整上下文。',
      },
      {
        runId: 'handoff',
        relation: 'handoff',
        selected: true,
        statusLabel: '已冻结',
        summary: '完成投影',
      },
      {
        runId: 'branch',
        relation: 'branch',
        selected: false,
        statusLabel: '分支',
        summary: '纯文本摘要',
      },
    ]);
    expect(projected.selected?.summaryFull).toContain('【任务目标与要求】');
    expect(projected.selected?.summaryFull).toContain('守住唯一消息链');
    expect(projected.selected?.elapsedLabel).toBe('1h');
  });
});
