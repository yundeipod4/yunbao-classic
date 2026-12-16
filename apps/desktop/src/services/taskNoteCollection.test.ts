import { describe, expect, it } from 'vitest';
import type { TaskNoteCapturedSource, TaskNoteCollection, TaskNoteEvolutionReport, TaskNoteReview, TaskNotesDocument } from '@yunbao/workstation-shared-types';
import fixture from '../../../../packages/shared-types/fixtures/task-notes.json';
import agreementStory from '../../../../packages/shared-types/fixtures/task-note-agreements.json';
import { canonicalSnapshotForMessages } from '../testSupport/canonicalProjectionFixtures';
import { captureCollectionEvolutionMaterial, captureCollectionSelection, captureEvolutionMaterial, captureTaskNoteCorrection, taskNoteCorrectionUses, captureTaskNoteSelection, captureScratchExperience, captureTraceMaterial, taskNoteCollectRequest, taskNoteObservationSources } from './taskNoteMaterial';
const document = fixture.document as TaskNotesDocument;

describe('collection selection uses fixed identity and existing wire contract', () => {
  it('prepares a fixed correction with the original finding, agreements and next step, not a new task or model request', () => {
    const doc = structuredClone(document);
    const fact = doc.entries[0].task_context;
    doc.checks = [{ request_id: 'check-a', created_revision: doc.revision, source_range: doc.source_range!, range: null, entry_ids: null, focus: null,
      findings: [{ id: 'finding-a', conclusion: fact, agreement: fact, change: fact, impact: fact,
        next_step: { ...fact, text: '保留修复，只补安装验证', kind: 'execute' }, target: null, requirement_refs: [] }], unknowns: [] }];
    const material = captureTaskNoteCorrection(doc, { request_id: 'check-a', finding_id: 'finding-a' }, 'now');
    expect(material.experience.correction).toEqual({ target: null, check: { request_id: 'check-a', finding_id: 'finding-a' }, requirement_refs: [] });
    expect(material.experience.text).toContain('保留修复，只补安装验证');
    expect(material.experience.text).toContain('原约定');
    expect(material.experience.text).toContain('已验证成果继续保留');
    const fixed = structuredClone(material);
    doc.checks[0].findings[0].next_step.text = '后来改变的建议';
    expect(material).toEqual(fixed);
    expect(() => captureTaskNoteCorrection(doc, { request_id: 'missing', finding_id: 'finding-a' }, 'now')).toThrow('重新核对');
  });
  it('prepares correction advice with bounded locator excerpts while retaining every source and the full original check', () => {
    const doc = structuredClone(document);
    const sources = [
      { key: { kind: 'tool' as const, run_id: doc.run_id, turn_id: 'round-a', tool_id: 'read-plan' }, excerpt: '文'.repeat(239) + '🧭' + '完整计划'.repeat(6000) },
      { key: { kind: 'tool' as const, run_id: doc.run_id, turn_id: 'round-b', tool_id: 'read-work' }, excerpt: '实际工作记录'.repeat(4000) },
      { key: { kind: 'message' as const, run_id: doc.run_id, message_id: 'request-a' }, excerpt: '不要把合法并行任务视为偏离' },
    ];
    const fact = { ...doc.entries[0].task_context, sources };
    doc.checks = [{ request_id: 'check-a', created_revision: doc.revision, source_range: doc.source_range!, range: null, entry_ids: null, focus: null,
      findings: [{ id: 'finding-a', conclusion: fact, agreement: fact, change: fact, impact: fact,
        next_step: { ...fact, text: '先核对主干最新证据，再决定是否调整下一步', kind: 'execute' }, target: null, requirement_refs: [] }], unknowns: [] }];
    const before = structuredClone(doc);
    const material = captureTaskNoteCorrection(doc, { request_id: 'check-a', finding_id: 'finding-a' }, 'now');
    expect(material.experience.sources.slice(0, 3)).toEqual(sources.map(ref => ({ ...ref, excerpt: Array.from(ref.excerpt).slice(0, 240).join('') })));
    expect(material.experience.sources[0].excerpt).toBe('文'.repeat(239) + '🧭');
    expect(material.experience.text).toContain(fact.text);
    expect(material.experience.text).toContain('先核对主干最新证据，再决定是否调整下一步');
    expect(material.experience.text).toContain('来源仅附定位摘录，不是完整依据');
    expect(material.experience.correction?.check).toEqual({ request_id: 'check-a', finding_id: 'finding-a' });
    expect(doc).toEqual(before);
    // The advice itself remains complete; an oversized body must still fail visibly.
    doc.checks[0].findings[0].next_step.text = '必须完整保留的建议'.repeat(5000);
    expect(() => captureTaskNoteCorrection(doc, { request_id: 'check-a', finding_id: 'finding-a' }, 'now')).toThrow('40,000');
  });
  it('counts only accepted original User messages as proposed, not a queued draft, assistant material or a different source record', () => {
    const doc = structuredClone(document);
    const correction = { target: null, check: { request_id: 'check-a', finding_id: 'finding-a' }, requirement_refs: [] };
    const material = { kind: 'experience' as const, experience: { selection_id: 'correction-a', context: { kind: 'live' as const, run_id: doc.run_id, document_id: doc.id, revision: doc.revision },
      text: '仅补安装验证', sources: [], origin: 'user_selection' as const, correction } };
    const user = { messageId: 'actual-user', turnId: 'turn-a', origin: 'user' as const, transportText: '请按这份纠偏继续', taskNoteMaterials: [material] };
    expect(taskNoteCorrectionUses(doc, [], correction.check)).toEqual([]);
    expect(taskNoteCorrectionUses(doc, [{ ...user, origin: 'assistant' }], correction.check)).toEqual([]);
    expect(taskNoteCorrectionUses(doc, [{ ...user, taskNoteMaterials: [{ ...material, experience: { ...material.experience,
      context: { ...material.experience.context, document_id: 'other-record' } } }] }], correction.check)).toEqual([]);
    const uses = taskNoteCorrectionUses(doc, [user, user], correction.check);
    expect(uses).toHaveLength(1);
    expect(uses[0]).toMatchObject({ material_id: 'correction-a', source: { key: { kind: 'message', run_id: doc.run_id, message_id: 'actual-user' } }, state: 'proposed' });
    const accepted = canonicalSnapshotForMessages([{ id: user.messageId, agent: 'User', text: user.transportText, task_note_materials: [material] }], 'idle', { run_id: doc.run_id });
    expect(taskNoteCorrectionUses(doc, accepted.messageEnvelopes, correction.check)).toMatchObject([{ material_id: 'correction-a', state: 'proposed' }]);
    const review: TaskNoteReview = { ...doc.entries[0].reviews[0], state: 'needs_check', evidence_ids: [],
      correction: { ...correction, material_id: 'correction-a', message: { kind: 'message', run_id: doc.run_id, message_id: 'actual-user' }, response: doc.entries[0].task_context, action: null } };
    doc.entries[0].reviews.push(review);
    expect(taskNoteCorrectionUses(doc, [user], correction.check)[0]).toMatchObject({ state: 'responded' });
    review.correction!.action = doc.entries[0].task_context;
    expect(taskNoteCorrectionUses(doc, [user], correction.check)[0]).toMatchObject({ state: 'acted' });
    expect(taskNoteCorrectionUses(doc, [user], correction.check)[0].state).not.toBe('verified');
  });
  it('closes only all fixed acceptance scopes and never guesses ordering between different record entries', () => {
    const doc = structuredClone(document);
    const entry = doc.entries[0];
    const fact = entry.task_context;
    const scopes = ['regression', 'install'].map(requirement_id => ({ entry_id: entry.id, requirement_id, revision: doc.revision }));
    const correction = { target: null, check: { request_id: 'check-a', finding_id: 'finding-a' }, requirement_refs: scopes,
      material_id: 'sent-material', message: { kind: 'message' as const, run_id: doc.run_id, message_id: 'sent-user' }, response: fact, action: fact };
    const proof = { ...entry.evidence[0], id: 'install-proof', kind: 'human_check' as const, outcome: 'passed' as const };
    entry.evidence.push(proof);
    entry.reviews.push(...scopes.map(ref => ({ ...fact, sources: [{ key: { message_id: 'sent-user', run_id: doc.run_id, kind: 'message' as const }, excerpt: '原纠偏指示' }],
      state: 'resolved' as const, requirement_ref: ref, evidence_ids: [proof.id], remaining_questions: [], next_steps: [], correction })));
    const uses = () => taskNoteCorrectionUses(doc, [], correction.check)[0];
    expect(uses().state).toBe('verified');
    expect(uses().source.excerpt).toBe('原纠偏指示');
    const last = entry.reviews.at(-1)!;
    entry.reviews.push({ ...last, state: 'needs_check', requirement_ref: undefined });
    expect(uses().state).not.toBe('verified');
    entry.reviews.pop();
    last.state = 'reopened';
    expect(uses().state).toBe('acted');
    last.state = 'resolved';
    const other = { ...structuredClone(entry), id: 'other-issue', reviews: [{ ...last, state: 'needs_check' as const }] };
    doc.entries.push(other);
    expect(uses().state).not.toBe('verified');
    doc.entries.reverse();
    expect(uses().state).not.toBe('verified');
    expect(uses().ambiguous).toBe(true);
  });
  it('keeps accepted correction order independent of the entries holding their followups', () => {
    const doc = structuredClone(document);
    const entry = doc.entries[0];
    const fact = entry.task_context;
    const correction = { target: null, check: { request_id: 'check-a', finding_id: 'finding-a' }, requirement_refs: [] };
    const users = ['older', 'newer'].map(id => ({ messageId: `${id}-user`, turnId: `${id}-turn`, origin: 'user' as const,
      transportText: `${id} correction`, taskNoteMaterials: [{ kind: 'experience' as const, experience: {
        selection_id: `${id}-material`, origin: 'user_selection' as const, text: `${id} correction`, sources: [], correction,
        context: { kind: 'live' as const, run_id: doc.run_id, document_id: doc.id, revision: doc.revision },
      } }] }));
    const followup = (id: string): TaskNoteReview => ({ ...fact, state: 'needs_check', evidence_ids: [], remaining_questions: [], next_steps: [],
      correction: { ...correction, material_id: `${id}-material`, message: { kind: 'message', run_id: doc.run_id, message_id: `${id}-user` }, response: fact, action: null } });
    entry.reviews.push(followup('newer'));
    doc.entries.push({ ...structuredClone(entry), id: 'older-followup-entry', reviews: [followup('older')] });
    const before = structuredClone(doc);
    expect(taskNoteCorrectionUses(doc, users, correction.check).map(use => use.material_id)).toEqual(['older-material', 'newer-material']);
    expect(taskNoteCorrectionUses(doc, users.slice(1), correction.check).map(use => use.material_id)).toEqual(['older-material', 'newer-material']);
    doc.entries.reverse();
    expect(taskNoteCorrectionUses(doc, users, correction.check).map(use => use.material_id)).toEqual(['older-material', 'newer-material']);
    doc.entries.reverse();
    expect(doc).toEqual(before);
    expect(taskNoteCorrectionUses(doc, [], correction.check)).toHaveLength(2);
  });
  it('retains current correction followups per acceptance scope, not just the last review of the entry', () => {
    const doc = structuredClone(document);
    const entry = doc.entries[0];
    const fact = entry.task_context;
    const scopes = ['install', 'regression'].map(requirement_id => ({ entry_id: entry.id, requirement_id, revision: doc.revision }));
    const correction = { target: null, check: { request_id: 'check-a', finding_id: 'finding-a' }, requirement_refs: scopes,
      material_id: 'sent-material', message: { kind: 'message' as const, run_id: doc.run_id, message_id: 'sent-user' }, response: fact, action: null };
    const install: TaskNoteReview = { ...fact, text: '安装尝试失败，仍待修复', state: 'reopened', requirement_ref: scopes[0],
      evidence_ids: [], remaining_questions: [{ ...fact, text: '安装仍未通过' }], next_steps: [], correction: { ...correction, action: fact } };
    const regression: TaskNoteReview = { ...install, text: '已回应回归要求，尚无实际行动', state: 'needs_check', requirement_ref: scopes[1],
      remaining_questions: [], correction };
    entry.reviews.push(install, regression);
    const uses = () => taskNoteCorrectionUses(doc, [], correction.check)[0];
    expect(uses().state).toBe('acted');
    expect(uses().currentFollowups.map(item => item.review)).toEqual([install, regression]);
    const changed = { ...install, text: '安装判断更正，实际行动尚待核对', correction };
    entry.reviews.push(changed);
    expect(uses().currentFollowups.map(item => item.review)).toEqual([changed, regression]);
    expect(uses().followups.map(item => item.review)).toEqual([install, regression, changed]);
    expect(uses().state).toBe('responded');
  });
  it('does not reuse superseded scope evidence after an unscoped correction is followed by one scoped review', () => {
    const doc = structuredClone(document);
    const entry = doc.entries[0];
    const fact = entry.task_context;
    const scopes = ['install', 'regression'].map(requirement_id => ({ entry_id: entry.id, requirement_id, revision: doc.revision }));
    const correction = { target: null, check: { request_id: 'check-a', finding_id: 'finding-a' }, requirement_refs: scopes,
      material_id: 'sent-material', message: { kind: 'message' as const, run_id: doc.run_id, message_id: 'sent-user' }, response: fact, action: fact };
    const proof = { ...entry.evidence[0], id: 'checked-proof', kind: 'human_check' as const, outcome: 'passed' as const };
    entry.evidence.push(proof);
    const reviews: TaskNoteReview[] = scopes.map(requirement_ref => ({ ...fact, state: 'resolved', requirement_ref,
      evidence_ids: [proof.id], remaining_questions: [], next_steps: [], correction }));
    entry.reviews.push(...reviews);
    const uses = () => taskNoteCorrectionUses(doc, [], correction.check)[0];
    expect(uses().state).toBe('verified');
    entry.reviews.push({ ...reviews[0], state: 'needs_check', requirement_ref: undefined,
      evidence_ids: [], remaining_questions: [{ ...fact, text: '原核验范围需重新确认' }] });
    expect(uses().state).toBe('acted');
    entry.reviews.push(reviews[1]);
    expect(uses().state).toBe('acted');
    expect(uses().currentFollowups.map(item => item.review)).toEqual([reviews[1]]);
    expect(uses().followups).toHaveLength(4);
  });
  it('includes the selected decision’s recorded document and version, without rewriting a previous selection', () => {
    const doc = structuredClone(document);
    const source = agreementStory.messages.find(item => item.id === 'design-doc')!;
    const fact = (text: string) => ({ text, basis: 'source' as const,
      sources: [{ key: { kind: 'message' as const, run_id: doc.run_id, message_id: source.id }, excerpt: source.text }] });
    const report: TaskNoteEvolutionReport = { summary: fact('安装仍未验证'), instruction: null, choice: fact('沿设计实施手动更新'),
      result: null, status: 'awaiting', evidence_refs: [], remaining_questions: [fact('安装验证仍缺')], return_to_node_id: null, created_revision: 1 };
    doc.evolution = { mainline: ['design'], nodes: [{ id: 'design', title: '确认实现方法', kind: 'stage', origin_node_id: null, reports: [report] }],
      summaries: [{ statement: fact('设计已有依据'), source_range: doc.source_range!, created_revision: 1, documents: [{
        title: agreementStory.document_case.title, location: agreementStory.document_case.location,
        purpose: { ...fact(agreementStory.document_case.purpose), basis: 'inference' }, version: fact(agreementStory.document_case.version),
        requirement_refs: [], decision_refs: [{ node_id: 'design', report_revision: 1 }],
      }] }] };
    const old = captureEvolutionMaterial(doc, 'design', 'before');
    for (const text of [agreementStory.document_case.title, agreementStory.document_case.purpose,
      agreementStory.document_case.location, agreementStory.document_case.version, '不是验收证明']) expect(old.experience.text).toContain(text);
    expect(old.experience.sources).toContainEqual(fact('').sources[0]);
    const original = old.experience.text;
    doc.evolution.summaries.push({ ...doc.evolution.summaries[0], created_revision: 2, documents: [{
      ...doc.evolution.summaries[0].documents![0], version: fact(agreementStory.document_case.updated_version),
    }] });
    expect(captureEvolutionMaterial(doc, 'design', 'after').experience.text).toContain(agreementStory.document_case.updated_version);
    expect(old.experience.text).toBe(original);
  });
  it('captures the corrected current relationship but never changes old material or a saved snapshot', () => {
    const doc = structuredClone(document);
    const statement = { text: '自动回归仍待核对', basis: 'inference' as const, sources: [] };
    const report: TaskNoteEvolutionReport = { summary: statement, instruction: null, choice: null, result: null,
      status: 'blocked', evidence_refs: [], remaining_questions: [statement], return_to_node_id: null, created_revision: 1 };
    doc.evolution = { summaries: [], mainline: agreementStory.structure_case.mainline,
      nodes: agreementStory.structure_case.nodes.map(node => ({ ...node, kind: node.kind as 'goal' | 'stage' | 'branch',
        reports: [{ ...report, return_to_node_id: node.kind === 'branch' ? 'delivery' : null }] })) };
    const oldMaterial = captureEvolutionMaterial(doc, 'regression', 'before');
    const oldText = oldMaterial.experience.text;
    const collection: TaskNoteCollection = { id: 'old-route', type: 'task-note', title: '原历程', room: '', created_at: 'before',
      content: { kind: 'task_note_snapshot', document: structuredClone(doc) } };
    const node = doc.evolution.nodes[1];
    node.reports.push({ ...report, created_revision: 2,
      structure: agreementStory.structure_case.correction as NonNullable<TaskNoteEvolutionReport['structure']> });
    node.reports.push({ ...report, created_revision: 3 });
    const current = captureEvolutionMaterial(doc, 'regression', 'after');
    for (const text of ['工作支线 → 阶段', '只更正记录归属', '用户选择的阶段解释', '阻塞／失败未解']) expect(current.experience.text).toContain(text);
    expect(current.experience.text).not.toContain('分出自：');
    expect(current.experience.sources).toContainEqual(agreementStory.structure_case.correction.reason.sources[0]);
    expect(oldMaterial.experience.text).toBe(oldText);
    expect(oldText).toContain('用户选择的工作支线解释');
    const saved = captureCollectionEvolutionMaterial(collection, 'regression');
    expect(saved.kind === 'experience' && saved.experience.text).toContain('用户选择的工作支线解释');
    expect(saved.kind === 'experience' && saved.experience.text).not.toContain('归属更正');
  });
  it('selects only explicit items from a full snapshot and anchors them to the museum', () => {
    const collection: TaskNoteCollection = { id: 'saved-whole', type: 'task-note', title: '历程', room: '', created_at: 'then',
      content: { kind: 'task_note_snapshot', document: structuredClone(document) } };
    const entry = document.entries[0];
    const picked = captureCollectionSelection(collection, { [entry.id]: entry.updated_revision });
    expect(picked).toMatchObject({ kind: 'task_note_selection', selection: { source: { kind: 'collection', artifact_id: 'saved-whole' }, entries: [entry] } });
    expect(picked).not.toHaveProperty('document');
    expect(() => captureCollectionSelection(collection, {})).toThrow('重新核对');
  });
  it('freezes one selected branch with its interpretation, evidence scope, corrections and exact sources', () => {
    const doc = structuredClone(document);
    const statement = { text: '用户追加兼容要求', basis: 'inference' as const, sources: [{ key: { kind: 'message' as const, run_id: doc.run_id, message_id: 'feedback' }, excerpt: '补上兼容' }] };
    const correction = { ...structuredClone(doc.entries[0]), id: 'correction', origin: 'manual' as const,
      task_context: { text: '不能将返回主线当作安装通过', basis: 'manual' as const, sources: [] },
      evolution_target: { node_id: 'branch', report_revision: 2 } };
    doc.entries.push(correction);
    doc.evolution = { summaries: [], mainline: ['goal'], nodes: [
      { id: 'goal', kind: 'goal', title: '交付主线', origin_node_id: null, reports: [] },
      { id: 'branch', kind: 'branch', title: '兼容支线', origin_node_id: 'goal', reports: [{
        summary: statement, instruction: { ...statement, basis: 'source' }, choice: { ...statement, text: '先排查兼容' },
        result: { ...statement, text: '仅源码已修复' }, status: 'awaiting',
        evidence_refs: [{ entry_id: doc.entries[0].id, evidence_id: doc.entries[0].evidence[0].id }],
        remaining_questions: [{ ...statement, text: '安装验证仍缺' }], return_to_node_id: 'goal', created_revision: 2,
      }] },
    ] };
    doc.source_range = { captured_at: '2026-09-25T00:00:00Z', first_message_id: 'a', last_message_id: 'z', coverage: 'partial', limitations: ['早期记录未保留'] };
    const material = captureEvolutionMaterial(doc, 'branch', '2026-09-27T00:00:00Z');
    expect(material.experience.context).toEqual({ kind: 'live', run_id: doc.run_id, document_id: doc.id, revision: doc.revision });
    for (const text of ['兼容支线', '不是完整走向快照', '归纳解释', '用户追加兼容要求', '先排查兼容', '仅源码已修复', '安装验证仍缺', '早期记录未保留', '2026-09-27T00:00:00Z', '分出自：交付主线', '回归：交付主线', '待后续整理回应', '不能将返回主线当作安装通过', doc.entries[0].evidence[0].scope]) expect(material.experience.text).toContain(text);
    expect(material.experience.sources).toContainEqual(statement.sources[0]);
    expect(material.experience.sources.filter(ref => ref.key.kind === 'message' && ref.key.message_id === 'feedback')).toHaveLength(1);
    expect(material.experience.sources).toContainEqual({ key: { kind: 'entry', run_id: doc.run_id, document_id: doc.id, entry_id: 'correction' }, excerpt: correction.task_context.text });
    const frozen = structuredClone(material);
    const collection: TaskNoteCollection = { id: 'saved-branch', type: 'task-note', title: '完整历程', room: '', created_at: 'then', content: { kind: 'task_note_snapshot', document: structuredClone(doc) } };
    const savedNode = captureCollectionEvolutionMaterial(collection, 'branch');
    expect(savedNode.kind).toBe('experience');
    if (savedNode.kind !== 'experience') throw new Error('wrong material');
    expect(savedNode.experience.context).toEqual({ kind: 'collection', artifact_id: 'saved-branch' });
    expect(savedNode.experience.sources).toContainEqual({ key: { kind: 'artifact', artifact_id: 'saved-branch', content_id: doc.id }, excerpt: '' });
    expect(savedNode.experience.sources).toContainEqual({ key: { kind: 'artifact', artifact_id: 'saved-branch', content_id: 'correction' }, excerpt: correction.task_context.text });
    expect(savedNode.experience.sources).toContainEqual(statement.sources[0]);
    expect(savedNode).not.toHaveProperty('document');
    expect(taskNoteObservationSources(savedNode.experience).every(ref => ref.key.kind === 'artifact')).toBe(true);
    doc.evolution.nodes[1].reports[0].summary.text = '后来改了';
    correction.task_context.text = '后来改了更正';
    statement.sources[0].excerpt = '后来改了来源';
    expect(material).toEqual(frozen);
    expect(taskNoteCollectRequest(material)).toMatchObject({ kind: 'experience', experience: material.experience });
    expect(captureScratchExperience(material, [{ id: 'one', role: 'user', content: '只补安装验证' }], ['one'])).toMatchObject({ experience: { context: material.experience.context, sources: material.experience.sources } });
    doc.evolution.nodes[1].reports.push({ ...doc.evolution.nodes[1].reports[0], created_revision: 4,
      observation_responses: [{ entry_id: 'correction', response: { ...statement, text: '已改正解释，未验证安装' } }] });
    const updated = captureEvolutionMaterial(doc, 'branch', 'later');
    expect(updated.experience.text).toContain('已改正解释，未验证安装');
    expect(updated.experience.text).toContain('回应不等于已解决');
    expect(updated.experience.text).not.toContain('待后续整理回应');
    expect(() => captureEvolutionMaterial(doc, 'removed', 'now')).toThrow('重新选择');
    expect(() => captureEvolutionMaterial(doc, 'goal', 'now')).toThrow('尚无');
    doc.evolution.nodes[1].reports.at(-1)!.summary.text = '字'.repeat(40001);
    expect(() => captureEvolutionMaterial(doc, 'branch', 'now')).toThrow('缩小选择');
  });
  it.each(['instruction', 'choice', 'result'] as const)('scopes an absent %s to the selected explanation without discarding known statements or importing other stages', missing => {
    const doc = structuredClone(document);
    const statements = {
      instruction: { text: '面向负责人给出比较结论，保留来源', basis: 'source' as const, sources: [{ key: { kind: 'message' as const, run_id: doc.run_id, message_id: 'original-request' }, excerpt: '保留来源' }] },
      choice: { text: '先给结论，再列条件与待确认项', basis: 'inference' as const, sources: [{ key: { kind: 'message' as const, run_id: doc.run_id, message_id: 'reported-action' }, excerpt: '先给结论' }] },
      result: { text: '助手报告初稿已整理，尚未经用户确认', basis: 'source' as const, sources: [{ key: { kind: 'message' as const, run_id: doc.run_id, message_id: 'reported-result' }, excerpt: '初稿已整理' }] },
    };
    const report: TaskNoteEvolutionReport = {
      summary: { text: '整理比较简报', basis: 'inference', sources: [] },
      ...statements, [missing]: null, status: 'awaiting', evidence_refs: [],
      remaining_questions: [], return_to_node_id: null, created_revision: doc.revision,
    };
    doc.evolution = { summaries: [], mainline: ['selected', 'other'], nodes: [
      { id: 'selected', kind: 'stage', title: '初稿', origin_node_id: null, reports: [report] },
      { id: 'other', kind: 'stage', title: '其他阶段', origin_node_id: null, reports: [{ ...report, summary: { text: '未选阶段不进入本次材料', basis: 'source', sources: [] } }] },
    ] };
    const before = structuredClone(doc);
    const material = captureEvolutionMaterial(doc, 'selected', 'now');
    const label = { instruction: '当时的用户指示', choice: '助手选择与行动', result: '结果与验证范围' }[missing];
    expect(material.experience.text).toContain(`### ${label}\n本段解释未记录此项，不代表原对话缺失。`);
    for (const [kind, statement] of Object.entries(statements)) {
      if (kind === missing) continue;
      expect(material.experience.text).toContain(statement.text);
      expect(material.experience.sources).toContainEqual(statement.sources[0]);
    }
    expect(material.experience.sources).not.toContainEqual(statements[missing].sources[0]);
    expect(material.experience.text).not.toContain('未选阶段不进入本次材料');
    expect(doc).toEqual(before);
  });
  it('reuses exact trace evidence without inventing a saved record, and keeps it fixed through discussion and collection', () => {
    const source: TaskNoteCapturedSource = { key: { kind: 'tool', run_id: 'run-a', turn_id: 'turn-a', tool_id: 'same-id' }, text: 'exit: 1\n测试未通过', data: {}, limitations: ['仅保留部分输出'] };
    const material = captureTraceMaterial('run-a', source, '2026-09-16T12:00:00Z');
    expect(material.experience.context).toEqual({ kind: 'trace', run_id: 'run-a', captured_at: '2026-09-16T12:00:00Z' });
    expect(material.experience.sources).toEqual([{ key: source.key, excerpt: source.text }]);
    expect(material.experience.text).toContain('仅保留部分输出');
    source.text = '后来成功';
    source.key = { kind: 'tool', run_id: 'run-a', turn_id: 'turn-a', tool_id: 'later' };
    expect(material.experience.text).not.toContain('后来成功');
    expect(material.experience.sources[0].key).toMatchObject({ tool_id: 'same-id', turn_id: 'turn-a' });
    expect(taskNoteCollectRequest(material)).toMatchObject({ kind: 'experience', experience: material.experience });
    const discussion = captureScratchExperience(material, [{ id: 'answer', role: 'assistant', content: '需要补做验证' }], ['answer']);
    if (discussion.kind !== 'experience') throw new Error('wrong kind');
    expect(discussion.experience.context).toEqual(material.experience.context);
    expect(taskNoteObservationSources(discussion.experience)).toEqual(material.experience.sources);
    expect(() => captureTraceMaterial('run-a', { ...source, text: '' }, 'now')).toThrow('没有保留正文');
    expect(() => captureTraceMaterial('run-a', { ...source, text: '字'.repeat(40001) }, 'now')).toThrow('缩小选择');
  });
  it('saves collection observations against the exact collection content, not a deleted original task', () => {
    const sources = [{ key: { kind: 'artifact' as const, artifact_id: 'saved', content_id: 'original' }, excerpt: '经验' },
      { key: { kind: 'message' as const, run_id: 'deleted', message_id: 'm' }, excerpt: '原始反馈' }];
    const experience = { selection_id: 'new', origin: 'user_selection' as const, context: { kind: 'collection' as const, artifact_id: 'saved' }, text: '回答未经核验', sources };
    expect(taskNoteObservationSources(experience)).toEqual([{ ...sources[0], excerpt: '' }]);
    expect(experience.sources).toEqual(sources);
    expect(() => taskNoteObservationSources({ ...experience, sources: [sources[1]] })).toThrow('藏品内容');
    expect(taskNoteObservationSources({ ...experience, context: { kind: 'live', run_id: 'run-a', document_id: 'doc', revision: 1 } })).toEqual(sources);
  });
  it('captures explicitly selected side-chat messages in source order, not the last answer', () => {
    const entry = document.entries[0];
    const context = captureTaskNoteSelection(document, { [entry.id]: entry.updated_revision });
    const messages = [
      { id: 'one', role: 'assistant' as const, content: '最初的判断', lifecycle: 'sealed' as const },
      { id: 'two', role: 'user' as const, content: '这个判断没有证据' },
      { id: 'three', role: 'assistant' as const, content: '最后一句不是整个结论', lifecycle: 'sealed' as const },
    ];
    const material = captureScratchExperience(context, messages, ['two', 'one']);
    expect(material.kind).toBe('experience');
    if (material.kind !== 'experience') throw new Error('wrong kind');
    expect(material.experience.text).toBe('侧聊回答（未经核验）：\n最初的判断\n\n用户选择的发言：\n这个判断没有证据');
    expect(material.experience.context).toEqual(context.selection.source);
    expect(material.experience.sources[0].key).toEqual({ kind: 'entry', run_id: document.run_id, document_id: document.id, entry_id: entry.id });
    messages[0].content = '之后改变';
    expect(material.experience.text).not.toContain('之后改变');
    expect(() => captureScratchExperience(context, messages, ['missing'])).toThrow('重新选择');
    expect(() => captureScratchExperience(context, [{ ...messages[0], lifecycle: 'streaming' }], ['one'])).toThrow('尚未结束');
    expect(() => captureScratchExperience(context, [{ ...messages[0], content: 'a'.repeat(40001) }], ['one'])).toThrow('40,000');
  });
  it('retries the same capture request, without transmitting inferred progress or a replacement body', () => {
    const entry = document.entries[0];
    const material = captureTaskNoteSelection(document, { [entry.id]: entry.updated_revision });
    const request = taskNoteCollectRequest(material);
    expect(taskNoteCollectRequest(structuredClone(material))).toEqual(request);
    expect(request).toMatchObject({ kind: 'entries', run_id: document.run_id, document_id: document.id, selected: [{ entry_id: entry.id, revision: entry.updated_revision }] });
    expect(request).not.toHaveProperty('entries');
  });
  it('selects collection entries with artifact provenance without inventing a live document', () => {
    const entry = document.entries[0];
    const content = captureTaskNoteSelection(document, { [entry.id]: entry.updated_revision });
    const collection: TaskNoteCollection = { id: 'saved-a', type: 'task-note', title: '收藏', room: '', created_at: 'now', content };
    const picked = captureCollectionSelection(collection, { [entry.id]: entry.updated_revision });
    expect(picked.kind).toBe('task_note_selection');
    if (picked.kind !== 'task_note_selection') throw new Error('wrong kind');
    expect(picked.selection.source).toEqual({ kind: 'collection', artifact_id: collection.id });
    expect(picked.selection.entries).toEqual(content.selection.entries);
    picked.selection.entries[0].title = '副本';
    expect(collection.content).toEqual(content);
    expect(content.selection.entries[0].title).toBe(entry.title);
    expect(() => taskNoteCollectRequest(picked)).toThrow('无需重复收藏');
    expect(() => captureCollectionSelection(collection, { [entry.id]: -1 })).toThrow('重新核对');
  });
  it('keeps the original content id when discussing a saved experience', () => {
    const collection: TaskNoteCollection = { id: 'saved-b', type: 'task-note', title: '经验标题', room: '', created_at: 'now', content: { kind: 'experience', experience: {
      selection_id: 'original-content', context: { kind: 'live', run_id: 'deleted-run', document_id: 'deleted-doc', revision: 1 }, text: '固定经验', sources: [], origin: 'user_selection',
    } } };
    const captured = captureCollectionSelection(collection, {});
    const result = captureScratchExperience(captured, [{ id: 'one', role: 'user', content: '这条经验的适用边界还需核对' }], ['one']);
    if (result.kind !== 'experience') throw new Error('wrong kind');
    expect(result.experience.context).toEqual({ kind: 'collection', artifact_id: 'saved-b' });
    expect(result.experience.sources).toEqual([{ key: { kind: 'artifact', artifact_id: 'saved-b', content_id: 'original-content' }, excerpt: '经验标题' }]);
    expect(collection.content.kind === 'experience' && collection.content.experience.sources).toEqual([]);
  });
});
