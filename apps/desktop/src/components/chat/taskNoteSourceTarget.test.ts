import { describe, expect, it } from 'vitest';
import { canonicalSnapshotForMessages } from '../../testSupport/canonicalProjectionFixtures';
import { projectChatFeedState } from '../chatFeedProjection';
import type { ChatMessage } from '../../types';
import { taskNoteSourceTarget } from './taskNoteSourceTarget';

function message(id: string, turnId: string, toolId = 'edit'): ChatMessage {
  return { id, turnId, agent: 'Assistant', text: '', contentBlocks: [
    { id: `block-${id}`, kind: 'tool', toolStepId: toolId, lifecycle: 'sealed' },
  ], toolSteps: [{ id: toolId, tool: 'Edit', kind: 'edit', title: 'Edit', status: 'completed',
    arguments: { path: 'README.md', old_string: `before-${id}`, new_string: `after-${id}` },
  }] };
}
const key = { kind: 'tool' as const, run_id: 'run-test-canonical', turn_id: 'first', tool_id: 'edit' };

describe('task record source navigation from the existing projection', () => {
  it('rejects absent, wrong-run and wrong-turn sources despite matching text or tool ID', () => {
    const projection = projectChatFeedState(canonicalSnapshotForMessages([message('one', 'first')]));
    expect(taskNoteSourceTarget(projection, { ...key, run_id: 'other' })).toBeNull();
    expect(taskNoteSourceTarget(projection, { ...key, turn_id: 'other' })).toBeNull();
    expect(taskNoteSourceTarget(projection, { kind: 'block', run_id: key.run_id, message_id: 'one', block_id: 'removed' })).toBeNull();
    expect(taskNoteSourceTarget(projection, key)?.diff).toMatchObject({ input: { after: 'after-one' } });
  });
  it('does not replace an old invocation with a later tool diff sharing its ID', () => {
    const projection = projectChatFeedState(canonicalSnapshotForMessages([message('one', 'first'), message('two', 'second')]));
    expect(taskNoteSourceTarget(projection, key)?.diff).toMatchObject({ input: { after: 'after-one' } });
    expect(taskNoteSourceTarget(projection, { ...key, turn_id: 'second' })?.diff).toMatchObject({ input: { after: 'after-two' } });
  });
  it('hiding a historical Todo writer leaves a different turn with the same call ID visible', () => {
    const todo = { id: 't', content: 'check', status: 'in_progress' as const };
    const writer = message('writer', 'second');
    writer.toolSteps = [{ id: 'edit', kind: 'other', tool: 'todo_write', status: 'completed', title: 'Update todos', arguments: { todos: [todo] } }];
    const projection = projectChatFeedState(canonicalSnapshotForMessages([message('one', 'first'), writer], 'running', { agent_todos: [todo] }));
    const earlierRow = projection.presentationRows.find(row => row.kind === 'turn' && row.turn.messages.some(item => item.messageId === 'one'));
    expect(projection.messagePresentationById.one.structured.leading?.orderedUnits).toHaveLength(1);
    expect(earlierRow?.kind === 'turn' && earlierRow.orderedPresentation?.leading?.orderedUnits).toHaveLength(1);
    expect(projection.messagePresentationById.writer.structured.leading).toBeNull();
  });
  it('resolves live tool facts without inventing a persisted message or using the text sequence', () => {
    const projection = projectChatFeedState(canonicalSnapshotForMessages([], 'running', {
      assistant_stream: { turn_id: 'first', last_seq: 1, blocks: [
        { block_id: 'live-tool', kind: 'tool', seq: 0, tool_step_id: 'edit', sealed: true },
      ] }, pending_tool_steps: message('live', 'first').toolSteps,
    }));
    expect(taskNoteSourceTarget(projection, key)).toMatchObject({ messageId: 'live:first', blockId: 'live-tool' });
    expect(taskNoteSourceTarget(projection, { kind: 'message', run_id: key.run_id, message_id: 'not-persisted' })).toBeNull();
  });
  it('requires exact message plus block scope, and never treats another product source as a message', () => {
    const projection = projectChatFeedState(canonicalSnapshotForMessages([message('one', 'first')]));
    expect(taskNoteSourceTarget(projection, { kind: 'block', run_id: key.run_id, message_id: 'two', block_id: 'block-one' })).toBeNull();
    expect(taskNoteSourceTarget(projection, { kind: 'entry', run_id: key.run_id, document_id: 'doc', entry_id: 'one' })).toBeNull();
  });
  it('opens only the exact current plan and never substitutes it for a historical plan', () => {
    const plan = (id: string): ChatMessage => ({ id, agent: 'Assistant', text: '',
      planCard: { toolCallId: id, title: id, steps: ['验证'], status: 'approved', kind: 'plan_review' } });
    const projection = projectChatFeedState(canonicalSnapshotForMessages([plan('old'), plan('current')], 'running'));
    expect(taskNoteSourceTarget(projection, { kind: 'interaction', run_id: key.run_id, interaction_id: 'current' })?.dock).toEqual({ panel: 'plan' });
    expect(taskNoteSourceTarget(projection, { kind: 'interaction', run_id: key.run_id, interaction_id: 'old' })?.dock).toBeUndefined();
    expect(taskNoteSourceTarget(projection, { kind: 'interaction', run_id: key.run_id, interaction_id: 'missing' })).toBeNull();
  });
  it('uses the retained Questions Dock receipt, not another question inferred from text', () => {
    const projection = projectChatFeedState(canonicalSnapshotForMessages([{ id: 'answer', agent: 'Assistant', text: '',
      questionCard: { questionId: 'ask', question: '确认？', options: [], status: 'answered' } }]));
    expect(taskNoteSourceTarget(projection, { kind: 'interaction', run_id: key.run_id, interaction_id: 'ask' })?.dock).toEqual({ panel: 'questions', receiptId: 'question:ask' });
    expect(taskNoteSourceTarget({ ...projection, dock: { ...projection.dock, questionReceipts: [] } },
      { kind: 'interaction', run_id: key.run_id, interaction_id: 'ask' })).toBeNull();
  });
});
