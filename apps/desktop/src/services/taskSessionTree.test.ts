import { describe, expect, it } from 'vitest';

import type { SessionRecord } from './runApi';
import {
  descendantRunIds,
  flattenTaskSessionTree,
  taskRootRunId,
  taskSessionsForRun,
} from './taskSessionTree';

const session = (run_id: string, patch: Partial<SessionRecord> = {}): SessionRecord => ({
  run_id,
  workflow_id: '',
  status: 'idle',
  started_at: '2026-07-24T00:00:00Z',
  ...patch,
});

describe('taskSessionTree', () => {
  const sessions = [
    session('root', { segment: 1 }),
    session('second', { chain_id: 'root', segment: 2, handoff_from: 'root' }),
    session('third', { chain_id: 'root', segment: 3, handoff_from: 'second' }),
    session('fourth', { chain_id: 'root', segment: 4, handoff_from: 'root' }),
    session('branch', { branch_of: 'second' }),
    session('note-companion', {
      conversation_scope: 'note_companion',
      branch_of: 'second',
    }),
    session('other'),
  ];

  it('groups a one-to-many handoff tree around its root', () => {
    expect(taskRootRunId(sessions, 'third')).toBe('root');
    expect(taskSessionsForRun(sessions, 'fourth').map((item) => item.run_id)).toEqual([
      'root',
      'branch',
      'second',
      'third',
      'fourth',
    ]);
    expect(flattenTaskSessionTree(sessions).some(
      (node) => node.session.run_id === 'note-companion',
    )).toBe(false);
  });

  it('flattens tree depth and returns deletion subtrees', () => {
    const flattened = flattenTaskSessionTree(taskSessionsForRun(sessions, 'root'));
    expect(flattened.find((node) => node.session.run_id === 'third')?.depth).toBe(2);
    expect(new Set(descendantRunIds(sessions, 'second'))).toEqual(
      new Set(['second', 'third', 'branch']),
    );
  });
});
