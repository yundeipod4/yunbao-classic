import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { TaskNoteExperienceContent, TaskNoteMaterial, TaskNoteReview, TaskNotesDocument, YunbaoMessageEnvelope } from '@yunbao/workstation-shared-types';
import fixture from '../../../../packages/shared-types/fixtures/task-notes.json';
import example from '../../../../packages/shared-types/fixtures/task-note-experience.json';
import { canonicalSnapshotForMessages } from '../testSupport/canonicalProjectionFixtures';
import { taskNoteExperienceUses, taskNoteExperienceText } from './taskNoteMaterial';
import { ExperienceUse, TaskNoteExperienceUses } from '../components/TaskNoteExperiencePanel';

const original = fixture.document as TaskNotesDocument;
function material(id = 'use-a', revision = 7): Extract<TaskNoteMaterial, { kind: 'experience' }> {
  const content = example.content as TaskNoteExperienceContent;
  return { kind: 'experience', use: { purpose: 'reference', text: '采用安装核验清单' }, experience: {
    selection_id: id, context: { kind: 'collection', artifact_id: 'fixed-v1' },
    reference: { run_id: 'source-task', document_id: 'source-record', experience_id: 'lesson', revision },
    origin: 'user_selection', text: taskNoteExperienceText(content), sources: [], content,
  } };
}
function accepted(value = material(), id = 'actual-user'): YunbaoMessageEnvelope {
  return { messageId: id, turnId: id, origin: 'user', transportText: '参考清单，只补安装核验', taskNoteMaterials: [value] };
}
function review(outcome: 'unknown' | 'effective' | 'not_applicable' | 'failed' = 'unknown', acted = false): TaskNoteReview {
  const fixed = material();
  const user = { key: { kind: 'message' as const, run_id: original.run_id, message_id: 'actual-user' }, excerpt: '参考清单，只补安装核验' };
  const action = { text: '已执行本次安装核验', basis: 'source' as const, sources: [{ key: { kind: 'tool' as const, run_id: original.run_id, turn_id: 'later-turn', tool_id: 'test' }, excerpt: '安装核验通过' }] };
  return { text: '只核对本次安装范围', basis: 'inference', sources: [user],
    state: outcome === 'effective' ? 'resolved' : 'needs_check', evidence_ids: [], remaining_questions: [], next_steps: [],
    experience_use: { material_id: fixed.experience.selection_id, message: user.key, context: fixed.experience.context,
      reference: fixed.experience.reference, title: fixed.experience.content!.title, purpose: fixed.use!.purpose,
      action: acted ? action : null, conditions: outcome === 'unknown' ? null : action, outcome },
  };
}

describe('actual experience uses in the target record', () => {
  it('requires original accepted User material, never queue/transfer or assistant metadata', () => {
    expect(taskNoteExperienceUses(original.run_id, original, [])).toEqual([]);
    expect(taskNoteExperienceUses(original.run_id, original, [{ ...accepted(), origin: 'assistant' }])).toEqual([]);
    expect(taskNoteExperienceUses(original.run_id, original, [{ ...accepted(), taskNoteMaterials: [{ kind: 'experience', experience: material().experience }] }])).toEqual([]);
    const actual = canonicalSnapshotForMessages([{ id: 'actual-user', agent: 'User', text: '参考清单', task_note_materials: [material()] }], 'idle', { run_id: original.run_id });
    const result = taskNoteExperienceUses(original.run_id, original, [...actual.messageEnvelopes, ...actual.messageEnvelopes]);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ source: { key: { kind: 'message', run_id: original.run_id, message_id: 'actual-user' } }, state: 'proposed', reference: { revision: 7 } });
  });
  it('keeps versions and separate sending identities, never groups equal lesson titles', () => {
    const result = taskNoteExperienceUses(original.run_id, original, [accepted(), accepted(material('use-b', 8), 'second-user')]);
    expect(result.map(item => [item.material_id, item.reference?.revision])).toEqual([['use-a', 7], ['use-b', 8]]);
  });
  it('uses accepted message order for the recent list, not the entries holding saved results', () => {
    const doc = structuredClone(original);
    const older = review('effective', true);
    const newer = review('unknown');
    const newerMaterial = material('use-b', 8);
    newerMaterial.experience.content = { ...newerMaterial.experience.content!, title: '再次使用：安装核验清单' };
    newerMaterial.experience.text = taskNoteExperienceText(newerMaterial.experience.content);
    newer.experience_use = { ...newer.experience_use!, material_id: 'use-b',
      reference: newerMaterial.experience.reference, title: newerMaterial.experience.content.title,
      message: { ...newer.experience_use!.message, message_id: 'second-user' } };
    newer.sources = [{ key: newer.experience_use.message, excerpt: '再次参考清单，行动仍待核对' }];
    doc.entries[0].reviews.push(newer);
    doc.entries.push({ ...structuredClone(doc.entries[0]), id: 'older-result-entry', reviews: [older] });
    const messages = [accepted(), accepted(newerMaterial, 'second-user')];
    const before = structuredClone(doc);
    const uses = () => taskNoteExperienceUses(doc.run_id, doc, messages);
    expect(uses().map(use => [use.material_id, use.state])).toEqual([['use-a', 'effective'], ['use-b', 'proposed']]);
    const html = renderToStaticMarkup(<TaskNoteExperienceUses runId={doc.run_id} document={doc} messages={messages} />);
    expect(html).toContain(newerMaterial.experience.content.title);
    expect(html).toContain(example.content.title);
    expect(html.indexOf(newerMaterial.experience.content.title)).toBeLessThan(html.indexOf(example.content.title));
    expect(taskNoteExperienceUses(doc.run_id, doc, messages.slice(1)).map(use => use.material_id)).toEqual(['use-a', 'use-b']);
    doc.entries.reverse();
    expect(uses().map(use => use.material_id)).toEqual(['use-a', 'use-b']);
    doc.entries.reverse();
    expect(doc).toEqual(before);
    expect(taskNoteExperienceUses(doc.run_id, doc, [])).toHaveLength(2);
  });
  it('keeps adoption separate from verified effects and retains results after message compression', () => {
    const doc = structuredClone(original);
    doc.entries[0].reviews.push(review('unknown', true));
    expect(taskNoteExperienceUses(doc.run_id, doc, [accepted()])[0].state).toBe('adopted');
    doc.entries[0].reviews.push(review('effective', true));
    expect(taskNoteExperienceUses(doc.run_id, doc, [accepted()])[0].state).toBe('effective');
    const archived = taskNoteExperienceUses(doc.run_id, doc, []);
    expect(archived[0].state).toBe('effective');
    expect(archived[0].followups).toHaveLength(2);
    expect(archived[0].reference?.revision).toBe(7);
    doc.entries[0].reviews.push(review('failed', true));
    expect(taskNoteExperienceUses(doc.run_id, doc, [accepted()])[0].state).toBe('failed');
    expect(doc.entries[0].reviews.at(-2)?.experience_use?.outcome).toBe('effective');
  });
  it('shows non-applicability without pretending the method was adopted or the target issue resolved', () => {
    const doc = structuredClone(original);
    doc.entries[0].reviews.push(review('not_applicable'));
    expect(taskNoteExperienceUses(doc.run_id, doc, [accepted()])[0].state).toBe('not_applicable');
    expect(doc.entries[0].reviews.at(-1)?.state).toBe('needs_check');
  });
  it('does not choose a winner from conflicting entry order or read a different run review', () => {
    const doc = structuredClone(original);
    doc.entries[0].reviews.push(review('effective', true));
    doc.entries.push({ ...doc.entries[0], id: 'other-scope', reviews: [review('failed', true)] });
    const result = taskNoteExperienceUses(doc.run_id, doc, [accepted()])[0];
    expect(result.state).toBe('adopted'); expect(result.ambiguous).toBe(true);
    expect(taskNoteExperienceUses('other-task', doc, [])).toEqual([]);
  });
  it('retains separate acceptance scopes within an entry rather than picking its last success', () => {
    const doc = structuredClone(original);
    const failed = { ...review('failed', true), requirement_ref: { entry_id: doc.entries[0].id, requirement_id: 'install', revision: 1 } };
    const passed = { ...review('effective', true), requirement_ref: { entry_id: doc.entries[0].id, requirement_id: 'test', revision: 1 } };
    doc.entries[0].reviews.push(failed, passed);
    const result = taskNoteExperienceUses(doc.run_id, doc, [accepted()])[0];
    expect(result.state).toBe('adopted'); expect(result.ambiguous).toBe(true);
    expect(result.currentFollowups.map(item => item.review.requirement_ref?.requirement_id)).toEqual(['install', 'test']);
  });
  it('starts with concise use labels and inline disclosure, no inputs or automatic callbacks', () => {
    let callbacks = 0;
    const html = renderToStaticMarkup(<TaskNoteExperienceUses runId={original.run_id} document={original} messages={[accepted()]} onSource={() => { callbacks++; }} />);
    expect(html).toContain(example.content.title);
    expect(html).toContain('已提出，行动待核对');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('<textarea'); expect(html).not.toContain('<input');
    expect(html).not.toContain('已执行本次安装核验'); expect(callbacks).toBe(0);
    expect(renderToStaticMarkup(<TaskNoteExperienceUses runId={original.run_id} document={original} messages={[]} />)).toBe('');
  });
  it('shows the concrete product and separate evidence stages without implying activation or effects', () => {
    const doc = structuredClone(original), followup = review('unknown', true);
    followup.experience_use!.purpose = 'make';
    followup.experience_use!.products = [{ path: 'tools/check.py', generated_evidence_ids: ['generated'], tested_evidence_ids: [], loaded_evidence_ids: [] }];
    followup.evidence_ids = ['generated'];
    doc.entries[0].evidence.push({ ...followup.experience_use!.action!, id: 'generated', kind: 'tool_result', scope: 'tools/check.py 生成', outcome: 'passed' });
    doc.entries[0].reviews.push(followup);
    const use = taskNoteExperienceUses(doc.run_id, doc, [])[0];
    let located = 0;
    const html = renderToStaticMarkup(<ExperienceUse detailsOnly active={false} use={use} onSource={() => { located++; }} />);
    expect(html).toContain('具体产物'); expect(html).toContain('tools/check.py');
    expect(html).toContain('生成：已确认'); expect(html).toContain('测试：未关联验证'); expect(html).toContain('加载：未关联验证');
    expect(html).toContain('已见行动，效果待核对'); expect(use.state).toBe('adopted');
    expect(html).not.toContain('本次关联范围有效'); expect(html).not.toContain('已启用');
    expect(html).not.toContain('<input'); expect(html).not.toContain('<textarea'); expect(located).toBe(0);
    expect(renderToStaticMarkup(<TaskNoteExperienceUses runId={doc.run_id} document={doc} messages={[]} />)).not.toContain('tools/check.py');
  });
  it.each(['failed', 'cancelled', 'unknown'] as const)('preserves %s stage without painting a success or changing overall outcome', outcome => {
    const doc = structuredClone(original), followup = review('unknown', true);
    followup.experience_use!.purpose = 'make';
    followup.experience_use!.products = [{ path: 'tools/check.py', generated_evidence_ids: ['generated'], tested_evidence_ids: ['tested'], loaded_evidence_ids: [] }];
    followup.evidence_ids = ['generated', 'tested'];
    doc.entries[0].evidence.push(...(['generated', 'tested'] as const).map(id => ({ ...followup.experience_use!.action!, id, kind: 'tool_result' as const, scope: `tools/check.py ${id}`, outcome: id === 'generated' ? 'passed' as const : outcome })));
    doc.entries[0].reviews.push(followup);
    const use = taskNoteExperienceUses(doc.run_id, doc, [])[0];
    const html = renderToStaticMarkup(<ExperienceUse detailsOnly active={false} use={use} />);
    expect(html).toContain(`测试：${outcome === 'failed' ? '失败' : outcome === 'cancelled' ? '已取消' : '待核对'}`);
    expect(html).toContain('加载：未关联验证'); expect(use.state).toBe('adopted');
  });
  it('keeps legacy make reviews readable without manufacturing a product', () => {
    const doc = structuredClone(original), followup = review('unknown', true);
    followup.experience_use!.purpose = 'make'; doc.entries[0].reviews.push(followup);
    const html = renderToStaticMarkup(<ExperienceUse detailsOnly active={false} use={taskNoteExperienceUses(doc.run_id, doc, [])[0]} />);
    expect(html).toContain('尚未关联具体产物');
    expect(html).not.toContain('生成：已确认'); expect(html).not.toContain('tools/check.py');
  });
  it('does not choose a success from conflicting product verification scopes', () => {
    const doc = structuredClone(original), followup = review('unknown', true);
    followup.experience_use!.purpose = 'make';
    followup.experience_use!.products = [{ path: 'tools/check.py', generated_evidence_ids: ['generated'], tested_evidence_ids: ['test-a', 'test-b'], loaded_evidence_ids: [] }];
    followup.evidence_ids = ['generated', 'test-a', 'test-b'];
    doc.entries[0].evidence.push(...followup.evidence_ids.map(id => ({ ...followup.experience_use!.action!, id, kind: 'tool_result' as const, scope: id, outcome: id === 'test-b' ? 'failed' as const : 'passed' as const })));
    doc.entries[0].reviews.push(followup);
    const html = renderToStaticMarkup(<ExperienceUse detailsOnly active={false} use={taskNoteExperienceUses(doc.run_id, doc, [])[0]} />);
    expect(html).toContain('测试：结论不一致'); expect(html).not.toContain('测试：该范围通过');
    expect(html).toContain('task-record-meta task-record-error');
  });
});
