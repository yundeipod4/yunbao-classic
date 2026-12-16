import { describe, expect, expectTypeOf, it } from 'vitest';

import type {
  TaskNoteDiagnostics, TaskNoteEntry, TaskNoteEvidence, TaskNoteSourceKey,
  TaskNotesDocument, TaskNoteToolStatistics,
  TaskNoteUpdateRequest,
} from '@yunbao/workstation-shared-types';
import fixture from '../../../../packages/shared-types/fixtures/task-notes.json';

// The Python test validates this exact file against the product boundary models.
// Here we retain the UI consumer's distinctions instead of another fixture/story.
const document = fixture.document as TaskNotesDocument;

describe('task record shared fixture and presentation input', () => {
  it('requires the original session model choice on the update wire', () => {
    const body: TaskNoteUpdateRequest = fixture.update_request;
    expect(body.model_id).toBe('session-choice');
    expectTypeOf<TaskNoteUpdateRequest['model_id']>().toEqualTypeOf<string>();
  });
  it('preserves confirmation, failed attempts, evidence scope and next actions', () => {
    const entry = document.entries[0];
    expect(entry.requirements[0].state).toBe('confirmed');
    expect(entry.feedback.map((feedback) => feedback.intent)).toEqual(['issue', 'continue']);
    expect(entry.attempts.map((attempt) => attempt.result)).toEqual(['失败', '自动回归通过；安装未验']);
    expect(entry.attempts[0].failure_reason).toBeNull();
    expect(entry.evidence.map((evidence) => evidence.outcome)).toEqual(['reported', 'failed', 'passed']);
    expect(entry.reviews.at(-1)?.state).toBe('needs_check');
    expect(entry.reviews.at(-1)?.next_steps.map((step) => step.kind)).toEqual(['execute', 'human_decision']);
  });

  it('keeps product origin and source identities distinct from Runtime statuses', () => {
    expectTypeOf<TaskNoteEntry['origin']>().toEqualTypeOf<'machine' | 'manual'>();
    expectTypeOf<TaskNoteEvidence['kind']>().toEqualTypeOf<'user_report' | 'agent_claim' | 'tool_result' | 'human_check'>();
    expectTypeOf<TaskNoteSourceKey['kind']>().toEqualTypeOf<'message' | 'block' | 'tool' | 'interaction' | 'annotation' | 'entry' | 'artifact' | 'file' | 'native_message' | 'native_user' | 'native_interaction'>();
    const source: TaskNoteSourceKey = { kind: 'block', run_id: 'run-a', message_id: 'm-a', block_id: 'block:0' };
    // @ts-expect-error A block ID alone is not a globally unique source.
    const unscoped: TaskNoteSourceKey = { kind: 'block', block_id: 'block:0' };
    expect(source).not.toEqual(unscoped);
    const read: TaskNoteSourceKey = { kind: 'file', run_id: 'run-a', document_id: 'record-a', request_id: 'check-a', path: 'plan.md' };
    // @ts-expect-error A path is not a stable historical read identity.
    const currentFile: TaskNoteSourceKey = { kind: 'file', run_id: 'run-a', path: 'plan.md' };
    expect(read).not.toEqual(currentFile);
    expect(fixture.input.messages.filter((message) => message.contentBlocks?.[0]?.id === 'block:0')).toHaveLength(3);
  });

  it('retains the stale-selection example for the later collection slice', () => {
    const { request, expected } = fixture.selection_conflict;
    expect(request.selected[0].revision).toBeLessThan(document.entries[0].updated_revision);
    expect(expected.detail.code).toBe('SELECTION_CHANGED');
    expect(expected.detail.changed_entry_ids).toEqual([document.entries[0].id]);
    // Contract fixture, not a claim that the collection endpoint is implemented.
  });

  it('shares diagnostic counts without mistaking disclosure, estimates or unavailable history for evidence', () => {
    const counts: TaskNoteToolStatistics = fixture.diagnostics.tool_statistics;
    expect(counts.total).toBe(6);
    expect(counts.failure_rate).toBe(counts.failed / (counts.completed + counts.failed));
    const pendingOnly: TaskNoteToolStatistics = { ...counts, failure_rate: null };
    expect(pendingOnly.failure_rate).toBeNull();
    expectTypeOf<TaskNoteDiagnostics['source_range']>().toEqualTypeOf<NonNullable<TaskNotesDocument['source_range']>>();
    expectTypeOf<TaskNoteDiagnostics['availability']['request_usage']>().toEqualTypeOf<'unavailable' | 'partial'>();
    expect(fixture.diagnostics.availability.skill_usage).toBe('explicit_only');
    expect(fixture.diagnostics.availability.tool_duration).toBe('unavailable');
  });
});
