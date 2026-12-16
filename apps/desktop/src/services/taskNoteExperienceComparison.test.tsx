import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { TaskNoteCollection, TaskNoteExperienceComparison, TaskNoteExperienceContent, TaskNoteMaterial } from '@yunbao/workstation-shared-types';
import example from '../../../../packages/shared-types/fixtures/task-note-experience.json';
import { captureCollectionSelection, captureTaskNoteExperienceUse, taskNoteExperienceForTarget, taskNoteExperienceText } from './taskNoteMaterial';
import { TaskNoteExperienceComparison as ComparisonPanel } from '../components/TaskNoteExperienceComparison';
import { TaskNoteMaterialPreview } from '../components/TaskNotesPanel';

const content = example.content as TaskNoteExperienceContent;
const fact = { text: '当前任务仍要求分开核对回归与安装', basis: 'inference' as const,
  sources: [{ key: { kind: 'message' as const, run_id: 'target', message_id: 'correction' }, excerpt: '安装仍需验证' }] };
const candidate: TaskNoteExperienceComparison = {
  artifact_id: 'card', fit: 'adapt', reason: fact, step: '先补安装验证，不重新开发已通过的回归。',
  conditions: [
    { field: 'applicable_when', index: 0, state: 'met', target: fact, suggestion: null },
    { field: 'applicable_when', index: 1, state: 'unknown', target: null, suggestion: '先确认安装验证入口' },
    { field: 'not_applicable_when', index: 0, state: 'unmet', target: fact, suggestion: null },
    { field: 'requirements', index: 0, state: 'met', target: fact, suggestion: null },
  ],
};
const collection: TaskNoteCollection = { id: 'card', type: 'task-note', title: content.title, room: '', created_at: 'now',
  content: { kind: 'experience', experience: { text: taskNoteExperienceText(content), content,
    context: { kind: 'live', run_id: 'source', document_id: 'record', revision: 4 }, origin: 'user_selection', selection_id: 'original', sources: [] } },
};

describe('specific fit advice without editing the saved lesson or adding a form', () => {
  it('keeps the concrete original and sends proposed steps and differences through the fixed use wrapper', () => {
    const fixed = captureCollectionSelection(collection, {});
    const before = structuredClone(fixed);
    const use = captureTaskNoteExperienceUse(fixed, 'reference', { runId: 'target', candidate });
    expect(use.experience.text).toBe(collection.content.kind === 'experience' ? collection.content.experience.text : '');
    expect(use.experience.content).toEqual(content);
    expect(use.experience.context).toEqual({ kind: 'collection', artifact_id: 'card' });
    expect(use.use).toMatchObject({ target_run_id: 'target', sources: fact.sources });
    for (const text of ['需调整后参考', candidate.step!, '还缺依据', '先确认安装验证入口', '不是执行或验证结果']) expect(use.use.text).toContain(text);
    expect(use.experience.selection_id).not.toBe(fixed.kind === 'experience' ? fixed.experience.selection_id : '');
    expect(fixed).toEqual(before);
  });
  it('preserves original content, reference, purpose and unrelated drafts when changing task, but never reuses old target advice', () => {
    const fixed = captureCollectionSelection(collection, {}) as Extract<TaskNoteMaterial, { kind: 'experience' }>;
    fixed.experience.reference = { run_id: 'source', document_id: 'record', experience_id: 'lesson', revision: 4 };
    const use = captureTaskNoteExperienceUse(fixed, 'make', { runId: 'target', candidate });
    expect(taskNoteExperienceForTarget(use, 'target')).toBe(use);
    for (const target of [null, 'other-task']) {
      const moved = taskNoteExperienceForTarget(use, target) as Extract<TaskNoteMaterial, { kind: 'experience' }>;
      expect(moved.use?.purpose).toBe('make');
      expect(moved.use).not.toHaveProperty('target_run_id');
      expect(moved.use).not.toHaveProperty('sources');
      expect(moved.use?.text).not.toContain(candidate.step!);
      expect(moved.experience.reference).toEqual(fixed.experience.reference);
      expect(moved.experience.content).toEqual(content);
      expect(moved.experience.text).toBe(fixed.experience.text);
      expect(moved.experience.selection_id).not.toBe(use.experience.selection_id);
    }
    const generic = captureTaskNoteExperienceUse(fixed, 'reference');
    expect(taskNoteExperienceForTarget(generic, 'different')).toBe(generic);
  });
  it('does not attach another card’s comparison or truncate a long list of conditions', () => {
    const material = captureCollectionSelection(collection, {});
    expect(() => captureTaskNoteExperienceUse(material, 'reference', { runId: 'target', candidate: { ...candidate, artifact_id: 'wrong' } })).toThrow('不属于');
    expect(() => captureTaskNoteExperienceUse(material, 'reference', { runId: 'target', candidate: { ...candidate,
      conditions: candidate.conditions.map(item => ({ ...item, suggestion: '不能截断'.repeat(500) })) } })).toThrow('未截断');
  });
  it('shows short advice and inline original conditions, no empty inputs or back-navigation step', () => {
    const html = renderToStaticMarkup(<ComparisonPanel candidate={candidate} content={content} targetTitle="安装验证任务" onSource={() => {}} />);
    for (const text of ['需调整后参考', '安装验证任务', '建议下一步', '还缺依据', '排除条件', '制作前提', '查看任务依据', content.applicable_when[0]]) expect(html).toContain(text);
    expect(html).toContain('<details'); expect(html).not.toContain('<input'); expect(html).not.toContain('<textarea');
    expect(html).toContain('旧结果不算本次验证');
  });
  it('makes unknown visible, not a green completion or implicit recommendation', () => {
    const html = renderToStaticMarkup(<ComparisonPanel candidate={{ ...candidate, fit: 'unknown', reason: null, step: null,
      conditions: candidate.conditions.map(item => ({ ...item, state: 'unknown', target: null, suggestion: null })) }} content={content} targetTitle="当前任务" onSource={() => {}} />);
    expect(html).toContain('依据不足'); expect(html).toContain('不直接沿用'); expect(html).not.toContain('建议下一步');
  });
  it('carries the fixed target excerpts and renders specific advice in the original preview', () => {
    const material = captureTaskNoteExperienceUse(captureCollectionSelection(collection, {}), 'reference', { runId: 'target', candidate });
    const html = renderToStaticMarkup(<TaskNoteMaterialPreview material={material} onClose={() => {}} />);
    expect(html).toContain('拟采用步骤'); expect(html).toContain('本次条件判断的固定摘录'); expect(html).toContain('安装仍需验证');
    expect(html).toContain('换目标需重新核对'); expect(html).not.toContain('尚未自动核对差异');
  });
});
