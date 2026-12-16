import { describe, expect, it } from 'vitest';
import type { TaskNoteCapturedSource, TaskNoteEvolutionNode, TaskNotesDocument } from '@yunbao/workstation-shared-types';
import fixture from '../../../../packages/shared-types/fixtures/task-notes.json';
import { taskNoteRelationContext, taskNoteRelationSource, matchingRelationContext, taskNoteNodeChatSources } from './taskNoteRelations';

const document = fixture.document as TaskNotesDocument;
describe('node shortcuts preserve exact scoped sources rather than guessing the latest chat', () => {
  const fact = (id: string) => ({ text: id, basis: 'source' as const, sources: [{ key: { kind: 'message' as const, run_id: document.run_id, message_id: id }, excerpt: `原消息 ${id}` }] });
  const node: TaskNoteEvolutionNode = { id: 'stage', title: '核对纠偏后的行动', kind: 'stage', origin_node_id: null, reports: [{
    summary: fact('instruction'), instruction: fact('instruction'), choice: fact('instruction'), result: fact('result'),
    status: 'awaiting', evidence_refs: [], remaining_questions: [], return_to_node_id: null, created_revision: 1,
  }] };
  it('deduplicates the same source and exposes distinct instruction/result choices without mutating history', () => {
    const before = structuredClone(node);
    expect(taskNoteNodeChatSources(node, document.run_id)).toEqual([
      { label: '用户指示', source: fact('instruction').sources[0] },
      { label: '结果', source: fact('result').sources[0] },
    ]);
    expect(node).toEqual(before);
    const next = structuredClone(node);
    next.reports.push({ ...node.reports[0], instruction: fact('new-instruction'), choice: null, summary: fact('new-instruction'), result: null, created_revision: 2 });
    expect(taskNoteNodeChatSources(next, document.run_id)).toEqual([{ label: '用户指示', source: fact('new-instruction').sources[0] }]);
  });
  it('does not navigate record metadata or another task and keeps a missing-source node readable', () => {
    expect(taskNoteNodeChatSources(node, 'another-task')).toEqual([]);
    expect(taskNoteNodeChatSources({ ...node, reports: [] }, document.run_id)).toEqual([]);
    const next = structuredClone(node);
    const report = next.reports[0];
    report.instruction = null; report.choice = null; report.result = null;
    report.summary.sources = [{ key: { kind: 'entry', run_id: document.run_id, document_id: document.id, entry_id: 'old' }, excerpt: '记录解释' }];
    expect(taskNoteNodeChatSources(next, document.run_id)).toEqual([]);
  });
});
describe('existing record relation navigation', () => {
  it('keeps live targets scoped by task and document without text matching', () => {
    const context = taskNoteRelationContext(document);
    const entry = document.entries[0];
    expect(taskNoteRelationSource(context, entry.id)).toEqual({ key: { kind: 'entry', run_id: document.run_id, document_id: document.id, entry_id: entry.id }, excerpt: entry.title });
    expect(taskNoteRelationSource(context, 'missing')).toBeNull();
    const captured: TaskNoteCapturedSource = { key: { kind: 'entry', run_id: document.run_id, document_id: document.id, entry_id: entry.id }, data: { revision: document.revision }, text: '', limitations: [] };
    expect(matchingRelationContext(context, captured)).toBe(context);
    expect(matchingRelationContext(context, { ...captured, data: { revision: document.revision + 1 } })).toBeUndefined();
    expect(matchingRelationContext(context, { ...captured, key: { ...captured.key, run_id: 'other' } as typeof captured.key })).toBeUndefined();
  });
  it('never resolves a missing fixed target against the current live document', () => {
    const entry = document.entries[0];
    const collection = { id: 'saved', type: 'task-note' as const, title: '固定', room: '', created_at: '', content: { kind: 'task_note_selection' as const,
      selection: { selection_id: 'selection', selected_at: '', source: { kind: 'live' as const, run_id: document.run_id, document_id: document.id, revision: document.revision }, entries: [entry] } } };
    const context = taskNoteRelationContext({ ...document, entries: [...document.entries, { ...entry, id: 'live-only' }] }, collection);
    expect(taskNoteRelationSource(context, entry.id)?.key).toEqual({ kind: 'artifact', artifact_id: 'saved', content_id: entry.id });
    expect(taskNoteRelationSource(context, 'live-only')).toBeNull();
    const captured: TaskNoteCapturedSource = { key: { kind: 'artifact', artifact_id: 'saved', content_id: entry.id }, data: {}, text: '', limitations: [] };
    expect(matchingRelationContext(context, captured)).toBe(context);
    expect(matchingRelationContext(context, { ...captured, key: { kind: 'artifact', artifact_id: 'other', content_id: entry.id } })).toBeUndefined();
    expect(taskNoteRelationSource({ entries: [entry] }, entry.id)).toBeNull(); // Fixed preview has no navigation action.
  });
});
